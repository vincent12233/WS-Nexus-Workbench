using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Nexus;

// A single offline worker per unlocked desktop. Only a text line, its
// languages and a fresh correlation ID cross the anonymous pipe.
internal sealed class BundledTranslation
{
    internal const string Missing="内置翻译组件不完整或已变化。请重新解压完整安装包，或手动选择本机模型。";
    internal const string Failed="内置翻译未完成，已保留原文。请稍后重试。";
    static readonly UTF8Encoding Utf8=new(false,true);
    static readonly string Root=Path.Combine(AppContext.BaseDirectory,"Translation");
    static readonly string Manifest=Path.Combine(Root,"files.sha256");
    static readonly string[] Required=[
        "translate.cjs","ort-wasm-simd-threaded.mjs","ort-wasm-simd-threaded.wasm","LICENSES.txt",
        "model/MODEL-LICENSE.txt","model/config.json","model/generation_config.json","model/special_tokens_map.json",
        "model/tokenizer.json","model/tokenizer_config.json","model/onnx/encoder_model_quantized.onnx",
        "model/onnx/decoder_model_merged_quantized.onnx"
    ];
    static readonly Assembly? Entry=Assembly.GetEntryAssembly();
    static string? Metadata(string key)=>Entry?.GetCustomAttributes<AssemblyMetadataAttribute>()
        .SingleOrDefault(a=>a.Key==key)?.Value;
    static readonly string? ManifestHash=Metadata("TranslationManifestSHA256");
    // Only the disposable Linux Checks pipe can run a system Node executable.
    // No user preference, environment variable or PATH can select a runtime.
    static readonly bool Test=OperatingSystem.IsLinux() && Entry?.GetName().Name=="Nexus.Checks" &&
        Environment.GetCommandLineArgs() is [_, "--workbench-fixture", "pipe"];
    static readonly string? Node=Test?Metadata("TranslationTestNode"):
        OperatingSystem.IsWindows()?Path.Combine(AppContext.BaseDirectory,"Device","node.exe"):null;
    static readonly string? NodeHash=Metadata(Test?"TranslationTestNodeSHA256":"DeviceNodeSHA256");

    static void Require(bool value)
    {
        if(!value)throw new InvalidDataException(Missing);
    }

    static bool Regular(string path)=>File.Exists(path) && !File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint);

    // State queries check the small pinned index, not the model weights.
    // A launch additionally verifies and pins every byte until the child exits.
    static Dictionary<string,string> Files()
    {
        Require(NodeHash?.Length==64 && Node!=null && Path.IsPathFullyQualified(Node) && Regular(Node) &&
            ManifestHash?.Length==64 && Regular(Manifest) && new FileInfo(Manifest).Length is >0 and <=65536 &&
            !File.GetAttributes(Root).HasFlag(FileAttributes.ReparsePoint) &&
            !File.GetAttributes(Path.GetDirectoryName(Node)!).HasFlag(FileAttributes.ReparsePoint));
        var bytes=File.ReadAllBytes(Manifest);
        Require(Convert.ToHexString(SHA256.HashData(bytes))==ManifestHash);
        var files=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        using var lines=new StringReader(Utf8.GetString(bytes));
        while(lines.ReadLine() is {} line)
        {
            Require(line.Length>66 && line[64..66]=="  " && line[..64].All(Uri.IsHexDigit));
            string name=line[66..];
            Require(name.Split('/').All(p=>p.Length>0 && !p.EndsWith('.') &&
                p.All(c=>char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or '-')));
            Require(files.TryAdd(name,line[..64]));
        }
        Require(Required.All(files.ContainsKey) && !files.ContainsKey("files.sha256"));
        // Reject unindexed code or directories, including junctions and symlinks.
        int found=0;
        void Visit(string dir)
        {
            foreach(var item in Directory.EnumerateFileSystemEntries(dir))
            {
                var attrs=File.GetAttributes(item);
                Require(!attrs.HasFlag(FileAttributes.ReparsePoint));
                if(item==Manifest)continue;
                var name=Path.GetRelativePath(Root,item).Replace(Path.DirectorySeparatorChar,'/');
                if(attrs.HasFlag(FileAttributes.Directory))
                {
                    Require(files.Keys.Any(key=>key.StartsWith(name+"/",StringComparison.Ordinal)));
                    Visit(item);
                }
                else { Require(files.ContainsKey(name)); found++; }
            }
        }
        Visit(Root);
        Require(files.Count==found);
        return files;
    }

    internal static bool Available
    {
        get
        {
            if(ManifestHash==null || Node==null)return false;
            try { Files(); return true; }
            catch(Exception e) when(e is IOException or InvalidDataException or UnauthorizedAccessException or ArgumentException)
            { return false; }
        }
    }

    readonly object gate=new();
    Process? child;
    List<FileStream> pinned=[];
    Timer? idle;
    void ClearIdle()
    {
        idle?.Dispose();
        idle=null;
    }
    void ReleaseLater(Process worker)
    {
        lock(gate)
        {
            if(child!=worker)return;
            Timer? timer=null;
            idle=timer=new Timer(_=>{
                lock(gate)if(idle==timer)Stop();
            },null,90_000,Timeout.Infinite);
        }
    }

    internal void Stop()
    {
        lock(gate)
        {
            ClearIdle();
            if(child==null)return;
            try { if(!child.HasExited)child.Kill(); }
            catch(Exception e) when(e is InvalidOperationException or System.ComponentModel.Win32Exception) { }
            child.Dispose();
            child=null;
            foreach(var file in pinned)file.Dispose();
            pinned.Clear();
        }
    }

    async Task<Process> Start(CancellationToken token)
    {
        lock(gate)
        {
            token.ThrowIfCancellationRequested();
            ClearIdle();
            if(child is {HasExited:false})return child;
            Stop();
        }
        List<FileStream> handles=[];
        async Task Pin(string path,string hash)
        {
            token.ThrowIfCancellationRequested();
            var file=File.OpenRead(path);
            handles.Add(file);
            Require(Convert.ToHexString(await SHA256.HashDataAsync(file,token).ConfigureAwait(false))==hash);
        }
        try
        {
            var files=Files();
            await Pin(Node!,NodeHash!);
            foreach(var file in files)await Pin(Path.Combine(Root,file.Key),file.Value);
            var start=new ProcessStartInfo(Node!)
            {
                WorkingDirectory=Root,UseShellExecute=false,CreateNoWindow=true,
                RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,
                StandardInputEncoding=Utf8,StandardOutputEncoding=Utf8,
                ArgumentList={"--no-global-search-paths","--permission",
                    "--allow-fs-read="+Root,Path.Combine(Root,"translate.cjs")}
            };
            start.Environment.Clear();
            foreach(var key in new[]{"SystemRoot","WINDIR","TEMP","TMP"})
                if(Environment.GetEnvironmentVariable(key) is {} value)start.Environment[key]=value;
            lock(gate)
            {
                token.ThrowIfCancellationRequested();
                child=Process.Start(start)??throw new IOException();
                pinned=handles;
                handles=[];
                _=child.StandardError.BaseStream.CopyToAsync(Stream.Null);
                return child;
            }
        }
        finally { foreach(var file in handles)file.Dispose(); }
    }

    void Drop(Process worker)
    {
        lock(gate)if(child==worker)Stop();
    }

    internal async Task<(string Text,string Error)> Run(string text,bool draft,string targetLanguage,CancellationToken token)
    {
        Process? worker=null;
        try
        {
            worker=await Start(token).ConfigureAwait(false);
            using var cancel=token.Register(()=>Drop(worker));
            var id=Guid.NewGuid().ToString("N");
            var request=JsonSerializer.Serialize(new {id,text,sourceLanguage=draft?"中文":"自动",targetLanguage});
            await worker.StandardInput.WriteLineAsync(request.AsMemory(),token).ConfigureAwait(false);
            var line=await worker.StandardOutput.ReadLineAsync(token).ConfigureAwait(false);
            token.ThrowIfCancellationRequested();
            if(line==null || line.Length>128*1024)throw new IOException();
            using var reply=JsonDocument.Parse(line);
            var root=reply.RootElement;
            if(root.GetProperty("id").GetString()!=id)throw new IOException();
            if(root.TryGetProperty("error",out var error))
            {
                ReleaseLater(worker);
                return ("",error.GetString() switch {
                    "language"=>"内置翻译暂不支持这个语种，请手动选择其他语言或本机模型。",
                    "too_long"=>"原文较长，请分段翻译。",
                    "incomplete"=>"译文可能不完整，请缩短原文后重试。",
                    _=>Failed
                });
            }
            string answer=root.Text("text",16000);
            if(answer.Length==0)throw new IOException();
            ReleaseLater(worker);
            return (answer,"");
        }
        catch(Exception e)
        {
            if(worker!=null)Drop(worker);
            return ("",token.IsCancellationRequested?"内置翻译超时或已停止。":
                e is InvalidDataException or FileNotFoundException or DirectoryNotFoundException?Missing:Failed);
        }
    }
}
