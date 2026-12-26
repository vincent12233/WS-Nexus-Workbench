using System.Text.Json;

namespace Nexus;

public static partial class Assistant
{
    const int PhraseLength=500,PhraseBatch=200;
    // Same spelling as next/ui/phrases.js. The editor fills these before a person sends.
    static readonly string[] PhraseFields=["{客户姓名}","{助理名称}"];

    // The last stop before a reply is saved or sent. An unfilled field must never reach a customer.
    internal static void CheckFilled(string text)
    {
        if(PhraseFields.FirstOrDefault(text.Contains) is { } field)
            throw new InvalidOperationException("草稿中的 "+field+" 尚未填写，请改成实际称呼或删去。");
    }

    const string PhraseWriter="""
        SELECT coalesce(m.role,'assistant'),coalesce(m.nickname,''),coalesce(m.generation,0)
        FROM ws_account w LEFT JOIN maintenance_account m ON m.code=w.code
        WHERE w.code=$p0 AND w.code<>'' AND (m.code IS NULL OR
            m.enabled=1 AND m.binding<>'' AND m.transport<>'deleted' AND m.role IN ('assistant','third'))
        """;

    static (string Role,string Name,long Generation) PhraseAccount(ModuleDb sql,string account) =>
        sql.Rows(PhraseWriter,r=>((string,string,long)?)(r.GetString(0),r.GetString(1),r.GetInt64(2)),account).SingleOrDefault()
            ??throw new InvalidOperationException("账号已停用、撤权或不存在，请刷新。");

    static string PhraseBody(string? text)
    {
        text=(text??"").Replace("\r\n","\n").Trim();
        if(text.Length is 0 or >PhraseLength || text.Contains('\0'))throw new ArgumentException("常用语需为 1 到 500 字。");
        return text;
    }

    static int AddPhrase(ModuleDb sql,string account,string body)
    {
        if(sql.Id("SELECT 1 FROM as_phrase WHERE account=$p0 AND body=$p1",account,body)==1)return 0;
        sql.Exec("INSERT INTO as_phrase(account,body) VALUES($p0,$p1)",account,body);
        return 1;
    }

    // Phrases belong to one account. Copying is the only operation that names another one,
    // and it stays inside the same role.
    static object Phrases(ModuleDb sql,JsonElement args)
    {
        string account=args.Text("account",30),operation=args.Text("operation");
        var owner=PhraseAccount(sql,account);
        if(operation!="" && args.Int("generation",-1)!=owner.Generation)
            throw new InvalidOperationException("账号授权已变化，请重新打开常用语。");
        int added=0,skipped=0;
        void Expect()
        {
            if(sql.Id("SELECT 1 FROM as_phrase WHERE account=$p0 AND id=$p1 AND body=$p2",
                account,args.Int("id"),args.Text("original",PhraseLength))!=1)
                throw new InvalidOperationException("这条常用语已变化，请重新核对。");
        }
        JsonElement[] List(string name,int limit)
        {
            if(!args.TryGetProperty(name,out var list) || list.ValueKind!=JsonValueKind.Array ||
                list.GetArrayLength() is var count && (count==0 || count>limit))
                throw new ArgumentException("请选择 1 到 "+limit+" 项。");
            return list.EnumerateArray().ToArray();
        }
        switch(operation)
        {
            case "": break;
            case "add":
                foreach(var item in List("items",PhraseBatch))
                    if(AddPhrase(sql,account,PhraseBody(item.GetString()))==1)added++;else skipped++;
                break;
            case "edit":
                Expect();
                var body=PhraseBody(args.Text("body",PhraseLength+1));
                if(sql.Id("SELECT 1 FROM as_phrase WHERE account=$p0 AND body=$p1 AND id<>$p2",account,body,args.Int("id"))==1)
                    throw new InvalidOperationException("已有相同的常用语。");
                sql.Exec("UPDATE as_phrase SET body=$p2 WHERE account=$p0 AND id=$p1",account,args.Int("id"),body);
                break;
            case "remove":
                Expect();
                sql.Exec("DELETE FROM as_phrase WHERE account=$p0 AND id=$p1",account,args.Int("id"));
                break;
            case "copy":
                if(!args.Flag("confirm"))throw new InvalidOperationException("请先确认要复制到的账号。");
                var bodies=List("ids",PhraseBatch).Select(x=>sql.Scalar(
                    "SELECT body FROM as_phrase WHERE account=$p0 AND id=$p1",account,x.GetInt32()) as string
                    ??throw new InvalidOperationException("所选常用语已变化，请重新选择。")).Distinct().ToArray();
                foreach(var item in List("targets",50))
                {
                    string code=item.Text("code",30);
                    var target=PhraseAccount(sql,code);
                    if(code==account || target.Role!=owner.Role || target.Generation!=item.Int("generation",-1))
                        throw new InvalidOperationException("目标账号已变化或角色不同，未复制。");
                    foreach(var text in bodies)
                        if(AddPhrase(sql,code,text)==1)added++;else skipped++;
                }
                break;
            default: throw new ArgumentException("无效的常用语操作。");
        }
        return new {
            account,role=owner.Role,name=owner.Name,generation=owner.Generation,added,skipped,
            phrases=sql.Rows("SELECT id,body FROM as_phrase WHERE account=$p0 ORDER BY id DESC",
                r=>new {id=r.GetInt32(0),body=r.GetString(1)},account),
            targets=sql.Rows("""
                SELECT w.code,coalesce(m.nickname,''),coalesce(m.generation,0) FROM ws_account w
                LEFT JOIN maintenance_account m ON m.code=w.code
                WHERE w.code NOT IN ('',$p0) AND coalesce(m.role,'assistant')=$p1 AND (m.code IS NULL OR
                    m.enabled=1 AND m.binding<>'' AND m.transport<>'deleted')
                ORDER BY w.code
                """,r=>new {code=r.GetString(0),name=r.GetString(1),generation=r.GetInt64(2)},account,owner.Role)
        };
    }
}
