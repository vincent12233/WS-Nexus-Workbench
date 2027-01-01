using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Nexus;

internal static class PackageFeedChecks
{
    sealed class Handler(Func<HttpRequestMessage,HttpResponseMessage> respond):HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            return Task.FromResult(respond(request));
        }
    }

    static void Check(bool ok,string message)
    {
        if(!ok)throw new Exception("更新检查失败 · "+message);
    }

    static async Task Reject<T>(Func<Task> run) where T:Exception
    {
        try {await run();}
        catch(T){return;}
        throw new Exception("更新检查应当拒绝此次操作 · "+typeof(T).Name);
    }

    // Fake ZIP entries contain a single zero byte. Nothing is extracted or run.
    static byte[] Package()
    {
        using var data=new MemoryStream();
        using(var zip=new ZipArchive(data,ZipArchiveMode.Create,leaveOpen:true))
            foreach(var filename in new[]{"Nexus.Windows.exe","Install.cmd","Nexus.files.sha256"})
            {
                using var entry=zip.CreateEntry(filename).Open();
                entry.WriteByte(0);
            }
        return data.ToArray();
    }

    static async Task ManagedUpdates(RSA key,byte[] zip)
    {
        const string origin="https://updates.example.org";
        const string route=origin+"/api/downloads/windows";
        const string stem="WS-Nexus-999.5.4-Windows-x64";
        var digest=Convert.ToHexStringLower(SHA256.HashData(zip));
        var token=new string('a',43);
        var data=zip;
        var protocol="WS-Nexus-Desktop/stable/signpath/v2";
        var valid=string.Join('\n',protocol,"vincent12233/WS-Nexus-Workbench","531","v999.5.4",
            new string('b',40),stem+"-Setup.exe sha256:"+digest,stem+".zip sha256:"+digest,"SHA256SUMS.txt sha256:"+digest);
        byte[] Metadata(string text,bool corrupt=false)
        {
            var proof=Encoding.ASCII.GetBytes(text);
            var signature=key.SignData(proof,HashAlgorithmName.SHA256,RSASignaturePadding.Pss);
            if(corrupt)signature[1]^=1;
            return JsonSerializer.SerializeToUtf8Bytes(new {proof,signature,zipBytes=zip.LongLength});
        }
        var metadata=Metadata(valid);
        var status=HttpStatusCode.OK;
        HttpResponseMessage Respond(HttpRequestMessage request)
        {
            var uri=request.RequestUri!.AbsoluteUri;
            Check(request.Method==HttpMethod.Get && request.Headers.Authorization?.ToString()=="Bearer "+token,"设备授权");
            Check(uri==route || uri==route+"/"+stem+".zip","企业更新仅访问配对站点");
            if(status!=HttpStatusCode.OK)return new(status){Headers={Location=new Uri("https://other.example.org/")}};
            return new(HttpStatusCode.OK){Content=new ByteArrayContent(uri==route?metadata:data)};
        }
        using var feed=new PackageFeed(new Handler(Respond),key.ExportParameters(false),origin);
        Task<PackageFeed.Release> Latest()=>feed.LatestAsync(token,default);
        await Reject<InvalidOperationException>(()=>feed.LatestAsync("",default));
        foreach(var code in new[]{HttpStatusCode.Found,HttpStatusCode.Forbidden,HttpStatusCode.ServiceUnavailable})
        {
            status=code;
            await Reject<InvalidOperationException>(Latest);
        }
        status=HttpStatusCode.OK;
        foreach(var bytes in new[]{Metadata(valid,true),Metadata(valid.Replace("vincent12233/","other/")),
            Metadata(valid.Replace("v999.5.4","v999.5.4-rc")),Metadata(valid.Replace(protocol,"WS-Nexus-Desktop/stable/v1")),
            Metadata(valid.Replace(".zip ",".exe ")),Metadata(valid+"\n")})
        {
            metadata=bytes;
            await Reject<InvalidDataException>(Latest);
        }
        // Releases up to 0.4.3 came from the original repository, later ones only from Workbench.
        string Proof(string repo,string version)=>valid.Replace("WS-Nexus-Workbench",repo).Replace("999.5.4",version);
        foreach(var (repo,version) in new[]{("WS-Nexus-Desktop","0.4.3"),("WS-Nexus-Workbench","0.4.4"),("WS-Nexus-Workbench","0.5.0")})
        {
            metadata=Metadata(Proof(repo,version));
            Check((await Latest()).Version==new Version(version),"发布仓库与版本对应 "+version);
        }
        foreach(var (repo,version) in new[]{("WS-Nexus-Workbench","0.4.3"),("WS-Nexus-Desktop","0.4.4"),("WS-Nexus-Desktop","0.5.0")})
        {
            metadata=Metadata(Proof(repo,version));
            await Reject<InvalidDataException>(Latest);
        }
        metadata=Metadata(valid);
        var updates=new UpdateJob(()=>new PackageFeed(new Handler(Respond),key.ExportParameters(false),origin));
        var request=JsonSerializer.SerializeToElement(new {managed=true,confirmed=true,token="ignored"});
        Check(updates.NeedsPairing("update.check",request) && !updates.NeedsPairing("update.stop",request),"配对读取范围");
        await Reject<InvalidOperationException>(()=>Task.FromResult(updates.Run("update.check",request)));
        var start=JsonSerializer.SerializeToElement(updates.Run("update.check",request,(origin,token)));
        try
        {
            Check(!start.GetRawText().Contains(token) && updates.NeedsPairing("update.poll",start),"配对凭据仅在本机后端使用");
            await Reject<InvalidOperationException>(()=>Task.FromResult(updates.Run("update.poll",start,(origin,new string('b',43)))));
            Check(!updates.NeedsPairing("update.poll",start),"替换设备授权后停止更新任务");
        }
        finally {updates.Stop();}
        var release=await Latest();
        Check(release.Digest==digest && release.AssetId==531,"企业正式版发布证明");
        var folder=Directory.CreateTempSubdirectory("ws-managed-test-");
        try
        {
            Task<string> Download()=>feed.DownloadAsync(release,folder.FullName,token,_=>{},default);
            data=zip.ToArray();
            data[0]^=1;
            await Reject<InvalidDataException>(Download);
            Check(!folder.EnumerateFiles().Any(),"校验失败不得保留下载");
            data=zip;
            Check(File.ReadAllBytes(await Download()).SequenceEqual(zip),"企业更新校验并保存");
        }
        finally {folder.Delete(true);}
    }

    internal static async Task Run()
    {
        const string api="https://api.github.com/repos/vincent12233/WS-Nexus-Next/releases/";
        const string cdn="https://release-assets.githubusercontent.com/github-production-release-asset/42/abc";
        const string current="999.5.4";
        string token="github_pat_synthetic";
        string location=cdn;
        byte[] release=[],manifest=[],bytes=[];
        var zip=Package();
        using var testKey=RSA.Create(2048);
        await ManagedUpdates(testKey,zip);
        void Publish(string version=current,string? name=null,bool oldSignature=false,bool prerelease=false,
            bool draft=false,string? tag=null,byte[]? payload=null)
        {
            bytes=payload??zip;
            var size=bytes.Length;
            var sha256=Convert.ToHexStringLower(SHA256.HashData(bytes));
            string domain=oldSignature?"WSNexus/update/v1":"WSNexus/next/update/v1";
            var signed=Encoding.ASCII.GetBytes(FormattableString.Invariant($"{domain}\nwin-x64\n{version}\n{size}\n{sha256}\n"));
            var signature=Convert.ToBase64String(testKey.SignData(signed,HashAlgorithmName.SHA256,RSASignaturePadding.Pss));
            manifest=JsonSerializer.SerializeToUtf8Bytes(new{version,size,sha256,signature});
            release=JsonSerializer.SerializeToUtf8Bytes(new{tag_name=tag??"v"+version,draft,prerelease,assets=new[]{
                new {id=11,state="uploaded",name="update-next.json",size=manifest.Length},
                new {id=22,state="uploaded",name=name??$"WS-Nexus-{version}-Windows-x64.zip",size}
            }});
        }

        var status=HttpStatusCode.OK;
        int downloaded=0;
        HttpResponseMessage Respond(HttpRequestMessage request)
        {
            string uri=request.RequestUri!.AbsoluteUri;
            bool authorized=uri.StartsWith(api,StringComparison.Ordinal) && token!="";
            Check(request.Method==HttpMethod.Get && !uri.Contains("synthetic"),"只允许固定 GET 查询");
            Check(request.Headers.Authorization?.ToString()==(authorized?"Bearer "+token:null),"凭据跨域或沿用");
            if(status!=HttpStatusCode.OK)return new(status);
            if(uri==api+"assets/22")return new(HttpStatusCode.Found){Headers={Location=new Uri(location)}};
            byte[] data=uri switch {
                api+"latest"=>release,
                api+"assets/11"=>manifest,
                cdn=>bytes,
                _=>throw new Exception("意外的更新地址")
            };
            if(uri==cdn)downloaded++;
            var content=new ByteArrayContent(data);
            content.Headers.ContentLength=null; // Exercise streaming limits without a length header.
            return new(HttpStatusCode.OK){Content=content};
        }

        var directory=Directory.CreateTempSubdirectory("ws-update-test-").FullName;
        try
        {
            using var feed=new PackageFeed(new Handler(Respond),testKey.ExportParameters(false));
            Task<PackageFeed.Release> Latest()=>feed.LatestAsync(token,default);
            Task<string> Download(PackageFeed.Release item)=>feed.DownloadAsync(item,directory,token,_=>{},default);
            Publish();
            var item=await Latest();
            Check(item.Filename=="WS-Nexus-999.5.4-Windows-x64.zip" && item.Size==zip.Length && downloaded==0,"仅核对签名");
            await Reject<InvalidOperationException>(()=>Download(item with {AssetId=99}));
            foreach(var target in new[]{"https://example.org/","http://release-assets.githubusercontent.com/down",
                "https://release-assets.githubusercontent.com:8443/down","https://api.github.com/user"})
            {
                location=target;
                await Reject<InvalidDataException>(()=>Download(item));
            }
            location=cdn;
            bytes=zip[..^1];
            await Reject<InvalidDataException>(()=>Download(item));
            bytes=[..zip,0];
            await Reject<InvalidDataException>(()=>Download(item));
            bytes=zip.ToArray();
            bytes[^1]^=1;
            await Reject<InvalidDataException>(()=>Download(item));
            bytes=zip;
            using var cancel=new CancellationTokenSource();
            await Reject<OperationCanceledException>(()=>feed.DownloadAsync(item,directory,token,_=>cancel.Cancel(),cancel.Token));
            Check(!Directory.EnumerateFileSystemEntries(directory).Any(),"失败或取消不得留下残包");

            long progress=0;
            string path=await feed.DownloadAsync(item,directory,token,n=>progress=n,default);
            Check(path==Path.Combine(directory,item.Filename) && progress==zip.Length &&
                File.ReadAllBytes(path).SequenceEqual(zip),"校验后完整保存到指定目录");
            await Reject<InvalidOperationException>(()=>Download(item));
            Check(Directory.GetFiles(directory).Length==1 && File.ReadAllBytes(path).SequenceEqual(zip),"不覆盖已有包");
            File.Delete(path);

            token="";
            Publish("0.0.1");
            var older=await Latest();
            await Reject<InvalidOperationException>(()=>Download(older));
            Publish(payload:"MZ-not-a-ZIP"u8.ToArray());
            var executable=await Latest();
            await Reject<InvalidDataException>(()=>Download(executable));
            Check(!Directory.EnumerateFileSystemEntries(directory).Any(),"拒绝伪装为 ZIP 的程序");
            Publish(payload:"PK\x03\x04"u8.ToArray());
            var corrupt=await Latest();
            await Reject<InvalidDataException>(()=>Download(corrupt));
            Publish(name:"WS Nexus.exe");
            await Reject<InvalidDataException>(Latest);
            Publish(prerelease:true);
            await Reject<InvalidDataException>(Latest);
            Publish(draft:true);
            await Reject<InvalidDataException>(Latest);
            Publish(tag:"v999.5.5");
            await Reject<InvalidDataException>(Latest);
            Publish(oldSignature:true);
            await Reject<InvalidDataException>(Latest);
            Publish();
            manifest=[..manifest,32];
            await Reject<InvalidDataException>(Latest);
            manifest=new byte[16385];
            await Reject<InvalidDataException>(Latest);
            status=HttpStatusCode.Forbidden;
            await Reject<InvalidOperationException>(Latest);
            await Reject<InvalidOperationException>(()=>Download(item));

            status=HttpStatusCode.OK;
            token="fake_job_token";
            Publish();
            PackageFeed Create()=>new(new Handler(Respond),testKey.ExportParameters(false));
            var job=new UpdateJob(Create,directory);
            JsonElement Call(string action,object args)=>JsonSerializer.SerializeToElement(
                job.Run("update."+action,JsonSerializer.SerializeToElement(args)),JsonSerializerOptions.Web);
            async Task<JsonElement> Poll(string ticket,string pending)
            {
                using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(10));
                while(true)
                {
                    var result=Call("poll",new {ticket});
                    Check(!result.GetRawText().Contains(token),"不回传令牌");
                    if(result.Text("state")!=pending)return result;
                    await Task.Delay(10,timeout.Token);
                }
            }
            try
            {
                await Reject<ArgumentException>(()=>Task.FromResult(Call("check",new {token})));
                string ticket=Call("check",new {token,confirmed=true}).Text("ticket");
                var ready=await Poll(ticket,"checking");
                string digest=ready.Text("digest");
                Check(ready.Text("state")=="checked" && ready.Flag("newer") && digest==item.Digest,"从核对任务读取更新");
                await Reject<InvalidOperationException>(()=>Task.FromResult(Call("download",new {ticket,digest})));
                await Reject<InvalidOperationException>(()=>Task.FromResult(Call("download",new {ticket,confirmed=true,digest="changed"})));
                Call("download",new {ticket,digest,token,confirmed=true});
                var result=await Poll(ticket,"downloading");
                Check(result.Text("state")=="saved" && result.Text("path",1024)==path &&
                    File.ReadAllBytes(path).SequenceEqual(zip),"检查、确认、下载和进度读取");
                await Reject<InvalidOperationException>(()=>Task.FromResult(Call("poll",new {ticket})));
                ticket=Call("check",new {token,confirmed=true}).Text("ticket");
                await Poll(ticket,"checking");
                Call("stop",new {ticket});
                await Reject<InvalidOperationException>(()=>Task.FromResult(Call("download",new {ticket,digest,token,confirmed=true})));
            }
            finally {job.Stop();}
            Console.WriteLine("离线更新检查 · 发布者签名、下载来源、完整性、双重确认、取消和防回退通过");
        }
        finally {Directory.Delete(directory,true);}
    }
}
