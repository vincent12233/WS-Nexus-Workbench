using System.Diagnostics;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;

namespace Nexus;

/// <summary>Opens one web address from a saved message in the system browser, after it was shown to the user.
/// The page only names the message and the words in it. The address always comes from the saved text.</summary>
internal static class MessageLinks
{
    static InvalidOperationException Changed()=>new("原消息已变化或没有这个网址，请重新打开会话。");
    static InvalidOperationException Refused()=>new("此网址不能从工作台打开，请核对后复制。");

    internal static object Open(SqliteConnection db,JsonElement args)
    {
        string kind=args.Text("kind",20),written=args.Text("text",2048),host=args.Text("host",260);
        int id=args.Int("id");
        if(!args.Flag("confirm") || id<1 || args.EnumerateObject().Any(p=>p.Name is not ("kind" or "id" or "text" or "host" or "confirm")))
            throw new ArgumentException("请重新核对网址。");
        string query=kind switch
        {
            "message"=>"""
                SELECT m.body FROM ws_message m WHERE m.id=$p0
                  AND NOT EXISTS(SELECT 1 FROM maintenance_cleared WHERE message=m.id)
                  AND NOT EXISTS(SELECT 1 FROM as_pending p JOIN wa_change v ON v.pending=p.id WHERE p.message=m.id AND v.kind='revoke')
                """,
            "pending"=>"""
                SELECT p.body FROM as_pending p WHERE p.id=$p0 AND p.message IS NULL
                  AND NOT EXISTS(SELECT 1 FROM wa_change WHERE pending=p.id AND kind='revoke')
                """,
            // A recalled group message keeps no text.
            "room"=>"SELECT body FROM as_room_message WHERE id=$p0",
            _=>throw new ArgumentException("请重新核对网址。")
        };
        string body=new ModuleDb(db).Rows(query,r=>r.GetString(0),id).SingleOrDefault()??throw Changed();
        string target=Address(body,written,host);
        try {using var browser=Process.Start(new ProcessStartInfo(target){UseShellExecute=true});}
        catch {throw new InvalidOperationException("未能打开浏览器，请复制网址后手动打开。");}
        return new {};
    }

    /// <summary>The address to open, or an exception. Only a public web name in plain letters is accepted, and it has
    /// to be the one the user was shown: readers disagree about unusual addresses, and a guess could open another site.</summary>
    internal static string Address(string body,string written,string host)
    {
        bool complete=Regex.IsMatch(written,@"\Ahttps?://",RegexOptions.IgnoreCase);
        if(!complete && !written.StartsWith("www.",StringComparison.OrdinalIgnoreCase) ||
            written.Any(c=>char.IsControl(c) || char.IsWhiteSpace(c) || c is '\\' or '"' or '<' or '>'))throw Refused();
        if(!body.Contains(written,StringComparison.Ordinal))throw Changed();
        if(!Uri.TryCreate(complete?written:"https://"+written,UriKind.Absolute,out var uri) ||
            uri.Scheme is not ("https" or "http") || uri.UserInfo!="" || uri.HostNameType!=UriHostNameType.Dns ||
            !Regex.IsMatch(uri.Host,@"\A([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]\z") ||
            uri.Host.Split('.').Any(part=>part.StartsWith("xn--",StringComparison.Ordinal)) ||
            Regex.IsMatch(uri.Host,@"\.(local|localhost|internal|lan|home|arpa)\z") || uri.Host!=host)throw Refused();
        string address=uri.AbsoluteUri;
        return address.Length<=2048 && Regex.IsMatch(address,@"\Ahttps?://[!#-;=?-\[\]_a-z~]+\z")?address:throw Refused();
    }
}
