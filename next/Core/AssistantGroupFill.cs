using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;

namespace Nexus;

public static partial class Assistant
{
    // A group has no reliable "previous question" for a particular member.
    // Match first-person declarations only. The private extractor's questions
    // below are validation templates, never presented as conversation evidence.
    static Hint? GroupDeclaration(string body)
    {
        if(body.Length is 0 or >120 || body.Contains('\n') || body.Contains('\r'))return null;
        var text=body.Trim().TrimEnd('.','。','!','！','।').TrimEnd();
        if(Inspect("",text,"") is {} direct && direct.Field=="investor")return direct;
        var match=Regex.Match(text,@"\A(?:
            (?:我(?:目前|现在)?(?:居住在|住在)|I\ (?:currently\ )?live\ in\ |I\ moved\ to\ )(?<city>.+?)(?:\ last\ month)?
            |(?:我的职业是|I\ work\ as\ (?:an?\ )?|My\ (?:occupation|job)\ is\ )(?<job>.+)
            |(?:我(?:今年)?|I(?:\ am|['’]m)\ )(?<age>\S{1,4}(?:岁|\ years?\ old))
            |(?:我(?:投资|入市|炒股)(?:已经|有)?|I\ have\ been\ investing\ for\ )(?<years>\S{1,4}\s?(?:年了?|years?))
            |I\ am\ (?<investor>not\ )?an\ investor
        )\z",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant|RegexOptions.IgnorePatternWhitespace);
        if(!match.Success)return null;
        var (question,answer)=match switch {
            _ when match.Groups["city"].Success=>("Where do you live?",match.Groups["city"].Value),
            _ when match.Groups["job"].Success=>("What is your job?",match.Groups["job"].Value),
            _ when match.Groups["age"].Success=>("How old are you?",match.Groups["age"].Value),
            _ when match.Groups["years"].Success=>("How long have you been investing?",match.Groups["years"].Value),
            _=>("Are you an investor?",match.Groups["investor"].Success?"no":"yes")
        };
        var hint=Inspect(question,answer,"");
        return hint!=null && ExplicitPair(hint.Field,question,answer)?hint:null;
    }

    // Preview and apply run the same query in Assistant.Run's transaction.
    // Neither operation opens a conversation or marks a message as read.
    static object GroupFill(SqliteConnection db,SqliteTransaction tx,ModuleDb sql,JsonElement args)
    {
        static InvalidOperationException Changed()=>new("客户、群聊授权或证据已变化，请重新预览。");
        int customerId=args.Int("customerId"),version=args.Int("version");
        string op=args.Text("op");
        if(op is not ("preview" or "apply"))throw new ArgumentException("请选择预览或确认补档。");
        if(op=="apply" && !args.Flag("confirm"))throw new ArgumentException("请先确认选中的补档项。");
        var customer=sql.Rows($"""
            SELECT c.phone,c.name,c.city,c.job,c.years,coalesce(p.age,'') AS age,coalesce(p.investor,'') AS investor
            FROM ws_customer c LEFT JOIN crm_profile p ON p.customer=c.id
            WHERE c.id=$p0 AND c.version=$p1 AND coalesce(p.locked,0)=0 AND p.merged_into IS NULL
              AND {EligiblePhone} AND {UniqueProfile} AND NOT {Maintenance.FilingExcluded("c.phone")}
              AND NOT EXISTS(SELECT 1 FROM wa_identity i JOIN maintenance_account a
                ON a.code=i.account AND a.generation=i.generation WHERE i.phone=c.phone)
            """,r=>new {phone=r.GetString(0),name=r.GetString(1),
                fields=Enumerable.Range(2,5).ToDictionary(i=>r.GetName(i),i=>r.GetString(i))},customerId,version)
            .SingleOrDefault()??throw Changed();
        if(!Regex.IsMatch(customer.phone,@"\A\+[1-9][0-9]{6,14}\z"))throw Changed();
        var evidence=sql.Rows($"""
            SELECT m.id,m.stamp,substr(m.body,1,121),a.role,a.code,a.generation,a.revision,
                r.id,l.title,l.jid,s.external
            FROM as_room_message m {GroupReplyRoom}
            JOIN seat_link l ON l.room=r.id AND l.account=r.account AND l.generation=r.generation
            JOIN seat_seen s ON s.room=r.id AND s.message=m.id
            WHERE m.sender=$p0 AND m.outgoing=0 AND {GroupReplyAccount}
              AND s.external GLOB 'false_'||l.jid||'_*'
              AND NOT EXISTS(SELECT 1 FROM seat_media f WHERE f.message=m.id)
              AND NOT EXISTS(SELECT 1 FROM auto_feed f WHERE f.account=a.code AND f.generation=a.generation AND f.paused=1)
            ORDER BY m.stamp DESC,m.id DESC
            """,r=>new {id=r.GetInt64(0),stamp=r.GetString(1),body=r.GetString(2),role=r.GetString(3),
                account=r.GetString(4),generation=r.GetInt64(5),revision=r.GetInt64(6),roomId=r.GetInt32(7),
                room=r.GetString(8),jid=r.GetString(9),external=r.GetString(10)},customer.phone);
        var owner=(byte[])sql.Scalar("SELECT owner FROM maintenance_local WHERE id=1")!;
        int conflicts=0;
        var rows=new List<object>();
        var candidates=new Dictionary<string,(string Value,string Token)>();
        foreach(var field in evidence.Select(m=>(message:m,hint:GroupDeclaration(m.body)))
            .Where(x=>x.hint!=null && customer.fields.GetValueOrDefault(x.hint.Field)=="")
            .GroupBy(x=>x.hint!.Field))
        {
            var (m,hint)=field.First();
            var value=hint!.Value;
            if(field.Any(x=>!string.Equals(x.hint!.Value,value,StringComparison.OrdinalIgnoreCase)))
            {
                conflicts++;
                continue;
            }
            string token=Convert.ToHexString(HMACSHA256.HashData(owner,JsonSerializer.SerializeToUtf8Bytes(
                new {purpose="group-fill-v1",customerId,version,customer.phone,customer.name,m,field=field.Key,value})));
            candidates.Add(field.Key,(value,token));
            rows.Add(new {field=field.Key,value,m.role,m.account,m.roomId,m.room,m.stamp,m.body,question="",token});
        }
        if(op=="preview")return new {customerId,version,messages=evidence.Count,
            groups=evidence.Select(m=>m.roomId).Distinct().Count(),rows,conflicts};
        if(!args.TryGetProperty("rows",out var selected) || selected.ValueKind!=JsonValueKind.Array ||
            selected.GetArrayLength() is <1 or >5)throw Changed();
        var patch=new Dictionary<string,object>{{"id",customerId},{"version",version}};
        foreach(var item in selected.EnumerateArray())
        {
            if(item.ValueKind!=JsonValueKind.Object)throw Changed();
            string field=item.Text("field");
            if(!candidates.TryGetValue(field,out var choice) || item.Text("token")!=choice.Token ||
                !patch.TryAdd(field,choice.Value))throw Changed();
        }
        // Reuse CRM validation, revision guard and per-field change history.
        Customers.InTransaction(db,tx,"customers.save",JsonSerializer.SerializeToElement(patch));
        if(sql.Id("SELECT 1 FROM ws_customer WHERE id=$p0 AND version=$p1 AND phone=$p2",
            customerId,version+1,customer.phone)!=1)throw Changed();
        int count=selected.GetArrayLength();
        sql.Log("确认群聊补档",$"客户 #{customerId} · 补齐 {count} 项");
        return new {count,version=version+1};
    }
}
