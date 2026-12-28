using Nexus.WebProtocol;
using System.Security.Cryptography;

namespace Nexus.WebAdmin;

// The administrator provisions a verified copy of one published release. No
// GitHub credentials, user-supplied paths, uploads or executable actions here.
internal static class CustomerDownloads
{
    const string Route="/api/downloads/windows";
    sealed record Catalog(string Folder,WindowsReleaseProof Release,byte[] Proof,byte[] Signature,long ZipBytes);

    static Catalog Load(string? folder)
    {
        if(string.IsNullOrEmpty(folder))throw new ApiError(503,"本企业尚未配置 Windows 正式版。请联系管理员。");
        byte[] Read(string name)
        {
            var path=Path.Combine(folder,name);
            if(new FileInfo(path).Length is <1 or >4096)throw new InvalidDataException();
            return File.ReadAllBytes(path);
        }
        try
        {
            var proof=Read("release-proof.bin");
            var signature=Read("release-proof.sig");
            var release=WindowsReleaseProof.Verify(proof,signature);
            long length=new FileInfo(Path.Combine(folder,release.Zip)).Length;
            if(length is <1 or >WindowsReleaseProof.MaxBytes ||
                !File.Exists(Path.Combine(folder,release.Setup)) || !File.Exists(Path.Combine(folder,WindowsReleaseProof.Sums)))
                throw new InvalidDataException();
            return new(folder,release,proof,signature,length);
        }
        catch(Exception e) when(e is IOException or UnauthorizedAccessException or CryptographicException or InvalidDataException)
        {
            throw new ApiError(503,"正式版附件不完整或签名无效，请管理员核对发布目录。");
        }
    }

    static async Task<IResult> FileResult(Catalog catalog,string name,CancellationToken ct)
    {
        var r=catalog.Release;
        var hash=name==r.Setup?r.SetupHash:name==r.Zip?r.ZipHash:name==WindowsReleaseProof.Sums?r.SumsHash:
            throw new ApiError(404,"此文件不属于当前正式版。");
        var file=new FileStream(Path.Combine(catalog.Folder,name),FileMode.Open,FileAccess.Read,FileShare.Read,81920,
            FileOptions.Asynchronous|FileOptions.SequentialScan);
        try
        {
            if(file.Length is <1 or >WindowsReleaseProof.MaxBytes ||
                (name==WindowsReleaseProof.Sums && file.Length>4096) ||
                Convert.ToHexStringLower(await SHA256.HashDataAsync(file,ct))!=hash)
                throw new ApiError(503,"文件校验未通过，已停止下载。");
            file.Position=0;
            return Results.File(file,"application/octet-stream",name,enableRangeProcessing:true);
        }
        catch {await file.DisposeAsync(); throw;}
    }

    internal static void MapCustomerDownloads(this WebApplication app,Sessions sessions,Store db)
    {
        var dir=Environment.GetEnvironmentVariable("NEXUS_WEB_DOWNLOADS");
        if(!string.IsNullOrEmpty(dir))
        {
            string root=app.Environment.WebRootPath??Path.Combine(app.Environment.ContentRootPath,"wwwroot");
            if(!Path.IsPathFullyQualified(dir) || Path.GetRelativePath(root,dir).Split(Path.DirectorySeparatorChar)[0]!="..")
                throw new InvalidOperationException("下载目录必须是网站公共目录以外的独立绝对路径。");
        }
        Catalog Authorized(HttpContext c)
        {
            if(c.Request.Headers.ContainsKey("Authorization"))
            {
                string header=c.Request.Headers.Authorization.ToString();
                if(c.Request.Headers.ContainsKey("Origin") || !header.StartsWith("Bearer ",StringComparison.Ordinal) ||
                    !Wire.Secret(header[7..],43))throw new ApiError(401,"请在桌面端重新配对。");
                db.RequireDevice(Secrets.Hash(header[7..]));
            }
            else sessions.RequireDownload(c,db);
            return Load(dir);
        }
        app.MapGet(Route,(HttpContext c)=>{
            var data=Authorized(c);
            return Results.Json(new {data.Proof,data.Signature,data.ZipBytes});
        }).RequireRateLimiting("sync");
        app.MapGet(Route+"/{name}",(HttpContext c,string name)=>
            FileResult(Authorized(c),name,c.RequestAborted)).RequireRateLimiting("sync");
        app.MapGet("/downloads",(HttpContext c)=>{
            if(!sessions.Has(c))return Results.Redirect("/");
            sessions.RequireDownload(c,db);
            string page;
            try
            {
                var catalog=Load(dir);
                var r=catalog.Release;
                // All substitutions are derived from the pinned signature and
                // canonical version, file names, numeric sizes and hex hashes.
                page=$"""
                    <h1>WS Nexus {r.Version} 正式版</h1>
                    <p>适用于 Windows 11 x64，需安装 Microsoft Edge WebView2。</p>
                    <p><a href="{Route}/{r.Setup}" download>下载完整安装程序</a>　<a href="{Route}/{r.Zip}" download>下载 ZIP 压缩包</a>　<a href="{Route}/{WindowsReleaseProof.Sums}" download>下载 SHA-256 校验清单</a></p>
                    <h2>升级前请先备份</h2>
                    <p>保留加密备份和密码，再从托盘完全退出旧版。跨资料库版本回退时，请使用升级前的备份。</p>
                    <p>{(r.Version==new Version(0,4,1)?"本版采用项目自签名证书，Windows 可能提示未知发布者。":"")}请核对数字签名和校验清单，保留系统安全设置。</p>
                    <details><summary>核对文件摘要</summary>
                    <p>{r.Setup}<br><code>{r.SetupHash}</code></p>
                    <p>{r.Zip}<br><code>{r.ZipHash}</code></p>
                    <p>源码提交 <code>{r.Commit}</code></p></details>
                    """;
            }
            catch(ApiError e) when(e.Status==503){page="<h1>Windows 下载</h1><p>"+e.Message+"</p>";}
            return Results.Content($"""
                <!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
                <title>Windows 下载 · WS Nexus</title><link rel="stylesheet" href="/console.css"></head>
                <body><main><a href="/">← 返回管理后台</a><section class="panel">{page}</section></main></body></html>
                ""","text/html; charset=utf-8");
        });
    }
}
