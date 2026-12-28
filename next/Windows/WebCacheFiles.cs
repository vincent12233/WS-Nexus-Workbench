using Microsoft.Win32.SafeHandles;
using System.Runtime.InteropServices;

namespace Nexus.Windows;

// Never traverse a whole browser profile. In particular CacheStorage, Session
// Storage, downloads, IndexedDB and the receive/backup folders have no route here.
internal sealed partial class WebChatProfiles
{
    readonly string[] resourceFolders;
    static readonly string[] ChromeResources = [
        @"Default\Code Cache\js", @"Default\Code Cache\wasm", @"Default\Cache\Cache_Data"
    ];
    static readonly string[] WebViewResources = [
        @"EBWebView\Default\Code Cache\js", @"EBWebView\Default\Code Cache\wasm",
        @"EBWebView\Default\Cache\Cache_Data"
    ];
    readonly Dictionary<string,long> openPages = new();
    internal void PageActive(string key,bool active)
    {
        // A closed view may still be flushing Chromium's handles.
        lock(Gate)openPages[key]=active ? long.MaxValue : Environment.TickCount64+60_000;
    }
    bool InUse(string key)=>openPages.GetValueOrDefault(key)>Environment.TickCount64;

    internal sealed record CacheItem(string Key,int Kind,string Name,ulong FileId,uint Volume,long Size,long Modified);
    internal sealed class Estimate
    {
        internal readonly Dictionary<string,List<CacheItem>> Files=new();
        internal readonly HashSet<string> Deferred=[];
        internal int Busy=>Deferred.Count;
        internal int Unsafe, Locked;
        internal long Bytes;
        internal int Count=>Files.Values.Sum(items=>items.Count);
    }

    // Simple-cache entry files only. Never touch the block cache, indexes,
    // service worker stores, arbitrary files, or nested folders.
    static bool Entry(string name)=>name.Length==18 && name[16]=='_' && name[17] is '0' or '1' or 's' &&
        name.AsSpan(0,16).IndexOfAnyExcept("0123456789abcdef")<0;

    string? CurrentProfile(string key)
    {
        if(!IsKey(key))throw Invalid();
        if(!Folder(active,false))return null;
        var marker=Path.Combine(active,key);
        if(!Exists(marker,false))return null;
        var profile=Path.Combine(Owned(Read(marker),key),"profile");
        return Exists(profile,true)?profile:throw Invalid();
    }

    static bool Skippable(Exception e)=>e is IOException or UnauthorizedAccessException or InvalidDataException;
    sealed class PageBecameActive : Exception;

    internal Estimate Scan(IReadOnlyDictionary<string,string> bindings,Func<string,string,bool> ready,
        CancellationToken cancel)
    {
        var report=new Estimate();
        foreach(var (account,key) in bindings)
        {
            cancel.ThrowIfCancellationRequested();
            try
            {
                string? profile;
                lock(Gate)
                {
                    profile=CurrentProfile(key);
                    if(profile==null)continue;
                    if(InUse(key)){report.Deferred.Add(key);continue;}
                }
                if(!ready(account,key)){report.Deferred.Add(key);continue;}
                var items=new List<CacheItem>();
                int checkedFiles=0;
                for(int kind=0;kind<resourceFolders.Length;kind++)
                {
                    var path=Path.Combine(profile,resourceFolders[kind]);
                    try
                    {
                        if(!Folder(path,false))continue;
                        using var pin=new PinnedPath(path);
                        foreach(var entry in new DirectoryInfo(path).EnumerateFileSystemInfos())
                        {
                            cancel.ThrowIfCancellationRequested();
                            if(!Entry(entry.Name))continue;
                            if(++checkedFiles%64==0 && !ready(account,key))throw new PageBecameActive();
                            try
                            {
                                lock(Gate)
                                {
                                    if(InUse(key))throw new PageBecameActive();
                                    if(entry.Attributes.HasFlag(FileAttributes.ReparsePoint) || entry is not FileInfo)
                                    {report.Unsafe++;continue;}
                                    using var handle=Inspect(entry.FullName,key,kind,entry.Name,out var item);
                                    if(item.Size>0)items.Add(item);
                                }
                            }
                            catch(InvalidDataException){report.Unsafe++;}
                            catch(Exception e) when(Skippable(e)){report.Locked++;}
                        }
                    }
                    catch(InvalidDataException){report.Unsafe++;}
                    catch(Exception e) when(Skippable(e)){report.Locked++;}
                }
                if(items.Count>0)
                {
                    report.Files[account]=items;
                    report.Bytes+=items.Sum(x=>x.Size);
                }
            }
            catch(PageBecameActive){report.Deferred.Add(key);}
            catch(InvalidDataException){report.Unsafe++;}
            catch(Exception e) when(Skippable(e)){report.Locked++;}
        }
        return report;
    }

    internal sealed class Cleanup(Estimate plan)
    {
        internal long Bytes;
        internal readonly HashSet<string> Deferred=new(plan.Deferred);
        internal int Busy=>Deferred.Count;
        internal int Count, Changed, Unsafe=plan.Unsafe, Locked=plan.Locked;
    }

    internal Cleanup Clear(Estimate plan,Func<string,string,bool> ready,CancellationToken cancel)
    {
        var report=new Cleanup(plan);
        foreach(var (account,items) in plan.Files)
        {
            var key=items[0].Key;
            foreach(var batch in items.Chunk(32))
            {
                cancel.ThrowIfCancellationRequested();
                if(!ready(account,key)){report.Deferred.Add(key);break;}
                try
                {
                    string? profile;
                    lock(Gate)profile=CurrentProfile(key);
                    if(profile==null){report.Changed++;break;}
                    foreach(var group in batch.GroupBy(x=>x.Kind))
                    {
                        var path=Path.Combine(profile,resourceFolders[group.Key]);
                        using var pin=new PinnedPath(path);
                        foreach(var item in group)
                        {
                            cancel.ThrowIfCancellationRequested();
                            try
                            {
                                lock(Gate)
                                {
                                    if(InUse(key))throw new PageBecameActive();
                                    if(!Entry(item.Name) || key!=item.Key)throw Invalid();
                                    string file=Path.Combine(path,item.Name);
                                    using var handle=Inspect(file,key,item.Kind,item.Name,out var current);
                                    if(current!=item){report.Changed++;continue;}
                                    // Delete exactly the checked object, never a path reopened after validation.
                                    int remove=1;
                                    if(!SetFileInformationByHandle(handle,4,ref remove,sizeof(int)))throw new IOException();
                                    report.Bytes+=item.Size;
                                    report.Count++;
                                }
                            }
                            catch(InvalidDataException){report.Unsafe++;}
                            catch(Exception e) when(Skippable(e)){report.Locked++;}
                        }
                    }
                }
                catch(PageBecameActive){report.Deferred.Add(key);break;}
                catch(InvalidDataException){report.Unsafe++;}
                catch(Exception e) when(Skippable(e)){report.Locked++;}
            }
        }
        return report;
    }

    // Open each directory without following a junction. Retain a handle denying
    // rename/delete for the full lifetime of the scan or removal batch.
    sealed class PinnedPath : IDisposable
    {
        readonly List<SafeFileHandle> pins=[];
        internal PinnedPath(string path)
        {
            if(!OperatingSystem.IsWindows())throw Invalid();
            var parents=new Stack<string>();
            for(var dir=new DirectoryInfo(path);dir!=null;dir=dir.Parent)parents.Push(dir.FullName);
            try
            {
                foreach(var name in parents)
                {
                    var handle=CreateFileW(name,ReadAttributes,FileShare.ReadWrite,0,OpenExisting,OpenLink|BackupSemantics,0);
                    pins.Add(handle);
                    if(handle.IsInvalid || !GetFileInformationByHandle(handle,out var info))throw new IOException();
                    if((info.Attributes&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=FileAttributes.Directory)throw Invalid();
                }
            }
            catch {Dispose();throw;}
        }
        public void Dispose(){foreach(var handle in pins)handle.Dispose();}
    }

    static SafeFileHandle Inspect(string path,string key,int kind,string name,out CacheItem item)
    {
        var handle=CreateFileW(path,ReadAttributes|Delete,FileShare.None,0,OpenExisting,OpenLink,0);
        try
        {
            if(handle.IsInvalid || !GetFileInformationByHandle(handle,out var info))throw new IOException();
            if(info.Links!=1 || (info.Attributes&(FileAttributes.Directory|FileAttributes.ReparsePoint|
                FileAttributes.ReadOnly|FileAttributes.Offline|FileAttributes.System))!=0)throw Invalid();
            item=new(key,kind,name,((ulong)info.IndexHigh<<32)|info.IndexLow,info.Volume,
                ((long)info.High<<32)|info.Low,info.Written);
            return handle;
        }
        catch{handle.Dispose();throw;}
    }

    const uint ReadAttributes=0x80,Delete=0x10000,OpenExisting=3,OpenLink=0x00200000,BackupSemantics=0x02000000;
    [StructLayout(LayoutKind.Sequential,Pack=4)]
    struct FileInfoByHandle
    {
        public FileAttributes Attributes;
        public long Created, Accessed, Written;
        public uint Volume, High, Low, Links, IndexHigh, IndexLow;
    }
    [DllImport("kernel32",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern SafeFileHandle CreateFileW(string name,uint access,FileShare share,nint security,uint mode,uint flags,nint template);
    [DllImport("kernel32")] static extern bool GetFileInformationByHandle(SafeFileHandle file,out FileInfoByHandle info);
    [DllImport("kernel32")] static extern bool SetFileInformationByHandle(SafeFileHandle file,int kind,ref int remove,int size);
}
