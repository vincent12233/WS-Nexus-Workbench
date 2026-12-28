using Nexus.Windows;
using System.Runtime.InteropServices;
using System.Text.Json;

internal static class WebCacheTests
{
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    static extern bool CreateHardLink(string file,string target,nint reserved);
    static void Check(bool ok,string message)
    {
        if(!ok)throw new Exception(message);
    }

    static string Put(string root,string relative,int bytes=1024)
    {
        string path=Path.GetFullPath(Path.Combine(root,relative));
        if(!path.StartsWith(root+Path.DirectorySeparatorChar,StringComparison.Ordinal))throw new Exception();
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        using(var stream=File.Create(path))stream.SetLength(bytes);
        return path;
    }
    static JsonElement Status(WebCacheMaintenance worker)
    {
        JsonElement status=default;
        Check(SpinWait.SpinUntil(()=>
        {
            status=JsonSerializer.SerializeToElement(worker.Request("cache.status"));
            return !status.GetProperty("running").GetBoolean();
        },TimeSpan.FromSeconds(10)),"worker did not finish");
        Check(status.GetProperty("error").GetString()=="","worker error");
        return status;
    }
    static void Reject(Action run)
    {
        try {run();}
        catch(InvalidOperationException){return;}
        throw new Exception("unexpected request accepted");
    }
    internal static void Run()
    {
        var temp=Directory.CreateTempSubdirectory("ws-resource-cache-");
        try
        {
            var root=Path.Combine(temp.FullName,"web");
            var store=new WebChatProfiles(root);
            string ka=new('A',64),kb=new('B',64),kx=new('F',64);
            string a=store.Open(ka),b=store.Open(kb),other=store.Open(kx);
            const string js=@"EBWebView\Default\Code Cache\js\";
            const string disk=@"EBWebView\Default\Cache\Cache_Data\";
            const string entry="abcdef0123456789_0";
            var protectedFiles=new[]
            {
                Put(a,@"EBWebView\Default\Network\Cookies"), Put(a,@"EBWebView\Default\IndexedDB\"+entry),
                Put(a,@"EBWebView\Default\Service Worker\CacheStorage\"+entry), Put(a,@"EBWebView\Default\Session Storage\"+entry),
                Put(a,"incoming.sealed"),Put(a,"workspace.db"),Put(a,"draft"),Put(a,"credentials"),
                Put(a,js+"unrelated.bin"),Put(a,js+"index"),Put(b,disk+"attachment.jpg"),Put(b,disk+@"nested\"+entry),
                Put(other,js+entry), Put(temp.FullName,"backup.zip")
            };
            var hard=Path.Combine(a,js+"2222222222222222_0");
            Check(CreateHardLink(hard,protectedFiles.Last(),0),"hardlink fixture unavailable");
            string fileA=Put(a,js+entry),fileB=Put(b,disk+entry);
            var busy=Put(b,disk+"2222222222222222_1");
            var changed=Put(b,disk+"1111111111111111_1");
            var bindings=new Dictionary<string,string>{{"a",ka},{"b",kb}};
            bool Ready(string account,string key)=>bindings.GetValueOrDefault(account)==key;
            using(var pin=File.Open(busy,FileMode.Open,FileAccess.Read,FileShare.None))
            {
                var plan=store.Scan(bindings,Ready,default);
                Check(plan.Bytes==3072 && plan.Count==3 && plan.Locked==1 && plan.Unsafe==1,
                    $"unexpected scope {plan.Bytes}/{plan.Count} locked {plan.Locked} rejected {plan.Unsafe}");
                Put(b,disk+"1111111111111111_1",300);
                store.PageActive(ka,true);
                var result=store.Clear(plan,Ready,default);
                Check(result.Bytes==1024 && result.Count==1 && result.Busy==1 && result.Changed==1,"clear preview");
                Check(!File.Exists(fileB)&&File.Exists(fileA)&&File.Exists(busy)&&File.Exists(changed),"busy or changed file");
                Check(store.Clear(plan,Ready,default).Bytes==0,"duplicate accounting");
            }
            Check(store.Scan(bindings,Ready,default).Busy==1,"background browser not excluded");
            store.PageActive(ka,false);
            Check(store.Scan(bindings,Ready,default).Busy==1,"recently closed browser");
            store=new WebChatProfiles(root);
            var draft=store.Scan(bindings,Ready,default);
            using(var pin=File.Open(busy,FileMode.Open,FileAccess.Read,FileShare.None))
            {
                var cleared=store.Clear(draft,(account,key)=>account=="b",default);
                Check(cleared.Busy==1&&cleared.Locked==1&&File.Exists(busy)&&File.Exists(fileA),"new lock or revocation");
            }
            string original=File.ReadAllText(Path.Combine(root,"active",ka));
            File.WriteAllText(Path.Combine(root,"active",ka),File.ReadAllText(Path.Combine(root,"active",kb)));
            Check(store.Scan(bindings,Ready,default).Unsafe>0 && File.Exists(fileA),"owner mismatch");
            File.WriteAllText(Path.Combine(root,"active",ka),original);
            string target=Put(temp.FullName,@"fixture\"+entry);
            string link=Path.Combine(a,@"EBWebView\Default\Code Cache\wasm");
            // A junction works on Windows without the developer-mode symlink privilege.
            var start=new System.Diagnostics.ProcessStartInfo("cmd.exe")
            {
                UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true
            };
            start.ArgumentList.Add("/d");
            start.ArgumentList.Add("/c");
            start.ArgumentList.Add("mklink");
            start.ArgumentList.Add("/J");
            start.ArgumentList.Add(link);
            start.ArgumentList.Add(Path.GetDirectoryName(target)!);
            using(var process=System.Diagnostics.Process.Start(start)!)
            {
                process.WaitForExit();
                Check(process.ExitCode==0,"junction fixture unavailable");
            }
            Check(store.Scan(bindings,Ready,default).Unsafe>=2,"redirected folder");
            string keep=Put(b,disk+entry,16*1024*1024);
            int saved=0;
            long ticks=0;
            bool idle=false,busyA=true;
            using(var job=new WebCacheMaintenance(store,()=>bindings,(account,key)=>Ready(account,key)&&!(busyA&&account=="a"),
                ()=>idle,16,value=>saved=value,schedule:false,clock:()=>ticks))
            {
                Reject(()=>job.Request("cache.settings",0,true));
                Reject(()=>job.Request("cache.settings",8193,true));
                job.Check();
                Check(File.Exists(keep),"cleared during activity");
                idle=true;
                job.Request("cache.settings",16,false);
                Check(saved==-16,"disabled setting");
                job.Check();
                Check(File.Exists(keep),"disabled auto clean");
                job.Request("cache.settings",16,true);
                job.Check();
                var result=Status(job).GetProperty("last");
                Check(result.GetProperty("automatic").GetBoolean() && !File.Exists(keep)&&File.Exists(fileA),"per-account cleanup");
                busyA=false;
                string newB=Put(b,disk+entry);
                ticks+=10*60_000;
                job.Check();
                Check(Status(job).GetProperty("last").GetProperty("files").GetInt32()==1 &&
                    !File.Exists(fileA) && File.Exists(newB),"only the deferred account resumes below limit");
                ticks+=30*60_000;
                job.Check();
                Status(job);
                Check(File.Exists(newB),"below threshold");
                job.Request("cache.estimate");
                var status=Status(job);
                string preview=status.GetProperty("preview").GetString()!;
                Check(status.GetProperty("estimate").GetProperty("files").GetInt32()==1,"manual estimate");
                Reject(()=>job.Request("cache.clear",ticket:"invalid"));
                ticks+=5*60_000;
                Reject(()=>job.Request("cache.clear",ticket:preview));
                job.Request("cache.estimate");
                preview=Status(job).GetProperty("preview").GetString()!;
                job.Request("cache.clear",ticket:preview);
                var last=Status(job).GetProperty("last");
                Check(last.GetProperty("bytes").GetInt64()==1024 && !File.Exists(newB),"manual clear");
                Reject(()=>job.Request("cache.clear",ticket:preview));
            }
            Check(protectedFiles.All(File.Exists)&&File.Exists(target)&&File.Exists(hard),"protected content removed");
            Check(store.HasProfile(ka)&&store.HasProfile(kb),"login lost");
            Directory.Delete(link);
            Console.WriteLine("Windows WebView cache isolation, previews, active accounts, locks, links and idle limits passed.");
        }
        finally {temp.Delete(recursive:true);}
    }
}
