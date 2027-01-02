using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Nexus;

// Lines such as "A added B" in a watched group. They sit between the messages of
// the timeline only. A notice never counts as unread and never creates a customer.
internal static class SeatNotices
{
    internal const string Schema = """
        CREATE TABLE IF NOT EXISTS seat_notice(
            id INTEGER PRIMARY KEY, room INTEGER NOT NULL REFERENCES seat_link(room) ON DELETE CASCADE,
            external TEXT NOT NULL, stamp TEXT NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL,
            people TEXT NOT NULL, total INTEGER NOT NULL, text TEXT NOT NULL, UNIQUE(room,external));
        CREATE INDEX IF NOT EXISTS seat_notice_time ON seat_notice(room,stamp,id);
        """;

    // An actor or member is "me", a verified +number or an opaque address. Empty is unknown.
    internal sealed record Notice(string Id,long At,string Kind,string Actor,string[] People,int Total,string Text)
    {
        public override string ToString()=>"群系统消息";
    }

    static bool About(string kind)=>kind is "add" or "join" or "leave" or "remove" or "promote" or "demote";

    static string Person(JsonElement row,string phone)
    {
        if(row.ValueKind!=JsonValueKind.Object)return "";
        if(row.TryGetProperty("me",out var own))return own.ValueKind==JsonValueKind.True?"me":"";
        string person=Number(DirectClient.WireText(row,"phone",16));
        if(person=="")person=WahaClient.RoomAuthor(DirectClient.WireText(row,"identity",128));
        return person==phone?"me":person;
    }

    internal static string Number(string phone)=>phone.StartsWith('+')?WahaClient.RoomAuthor(phone[1..]+"@s.whatsapp.net"):"";

    internal static Notice? Parse(JsonElement packet,string phone)
    {
        string id=DirectClient.PacketKey(packet,"id"),kind=DirectClient.WireText(packet,"kind",20);
        if(id=="" || !packet.TryGetProperty("at",out var time) || time.ValueKind!=JsonValueKind.Number || !time.TryGetInt64(out long at) ||
            at<1_230_768_000 || at>DateTimeOffset.UtcNow.ToUnixTimeSeconds()+86400)return null;
        string actor=packet.TryGetProperty("actor",out var who)?Person(who,phone):"";
        if(About(kind))
        {
            if(!packet.TryGetProperty("people",out var list) || list.ValueKind!=JsonValueKind.Array || list.GetArrayLength()>50)return null;
            var people=list.EnumerateArray().Select(row=>Person(row,phone)).Where(x=>x!="").Distinct().ToArray();
            int total=Math.Clamp(packet.Int("total"),people.Length,4096);
            return people.Length==0?null:new(id,at,kind,actor,people,total,"");
        }
        string text=kind=="subject"?GroupsCatalog.Title(DirectClient.WireText(packet,"text",120)):"";
        return kind=="subject"?text==""?null:new(id,at,kind,actor,[],0,text):
            kind is "description" or "announcement" or "not_announcement" or "locked" or "unlocked"?new(id,at,kind,actor,[],0,""):null;
    }

    static bool Excluded(ModuleDb sql,string person)=>person.StartsWith('+') && Maintenance.IsExcluded(sql,person);

    // The caller verified this seat and its current watch in the same transaction.
    internal static void Save(ModuleDb sql,int room,Notice notice)
    {
        // People who must not be recorded stay out of the group's history as well.
        var people=notice.People.Where(p=>!Excluded(sql,p)).ToArray();
        if(people.Length==0 && notice.People.Length>0)return;
        sql.Exec("""
            INSERT INTO seat_notice(room,external,stamp,kind,actor,people,total,text) VALUES($p0,$p1,$p2,$p3,$p4,$p5,$p6,$p7)
            ON CONFLICT(room,external) DO NOTHING
            """,room,notice.Id,DateTimeOffset.FromUnixTimeSeconds(notice.At).LocalDateTime.ToString("yyyy-MM-dd HH:mm:ss",CultureInfo.InvariantCulture),
            notice.Kind,Excluded(sql,notice.Actor)?"":notice.Actor,JsonSerializer.Serialize(people),
            notice.Total-(notice.People.Length-people.Length),notice.Text);
    }

    internal sealed record Member(string Phone,string Name,int? Customer,bool Me);

    // Only a unique current profile can name a number, as for message authors.
    internal static Func<string,Member?> Names(ModuleDb sql)
    {
        var known=new Dictionary<string,Member?>();
        return person=>{
            if(known.TryGetValue(person,out var member))return member;
            if(!person.StartsWith('+'))member=new("","",null,person=="me");
            else if(Excluded(sql,person))member=null;
            else
            {
                var row=sql.Rows($"SELECT c.id,c.name FROM ws_customer c WHERE c.phone=$p0 AND {Assistant.EligiblePhone} AND {Assistant.UniqueProfile}",
                    r=>(Id:r.GetInt32(0),Name:r.GetString(1)),person);
                member=row.Count==1?new(person,row[0].Name,row[0].Id,false):new(person,"",null,false);
            }
            return known[person]=member;
        };
    }

    // From is inclusive and before is exclusive, so neighbouring pages never repeat a line.
    internal static object[] Read(ModuleDb sql,int room,string from,string before,Func<string,Member?> name)
    {
        var rows=sql.Rows("""
            SELECT id,stamp,kind,actor,people,total,text FROM seat_notice
            WHERE room=$p0 AND stamp>=$p1 AND ($p2='' OR stamp<$p2) ORDER BY stamp DESC,id DESC LIMIT 100
            """,r=>new {id=r.GetInt64(0),time=r.GetString(1),kind=r.GetString(2),actor=r.GetString(3),
                people=JsonSerializer.Deserialize<string[]>(r.GetString(4))!,total=r.GetInt32(5),text=r.GetString(6)},room,from,before);
        rows.Reverse();
        return rows.Select(r=>{
            var people=r.people.Select(name).ToArray();
            var shown=people.Where(p=>p!=null).ToArray();
            return shown.Length==0 && people.Length>0?null:(object)new {r.id,r.time,r.kind,r.text,
                actor=r.actor==""?null:name(r.actor),people=shown,total=r.total-(people.Length-shown.Length)};
        }).OfType<object>().ToArray();
    }
}

// "@number" in a group text. The number is part of the message itself, so a draft,
// a lost result and the sent bubble all describe the same mention.
internal static partial class SeatMentions
{
    internal const string Schema = """
        CREATE TABLE IF NOT EXISTS seat_mention(
            message INTEGER NOT NULL REFERENCES as_room_message(id) ON DELETE CASCADE, token TEXT NOT NULL,
            person TEXT NOT NULL, PRIMARY KEY(message,token)) WITHOUT ROWID;
        """;

    // NULL means none. A later message can reveal the number behind the same opaque token.
    internal const string Room = """
        (SELECT json_group_array(json_array(x.token,coalesce(nullif(x.person,''),
            (SELECT o.person FROM seat_mention o JOIN as_room_message n ON n.id=o.message
                WHERE o.token=x.token AND o.person<>'' AND n.room=m.room LIMIT 1),'')))
            FROM seat_mention x WHERE x.message=m.id)
        """;

    [GeneratedRegex(@"(?<![A-Za-z0-9_@.])@([1-9]\d{6,14})(?!\d)",RegexOptions.CultureInvariant)]
    private static partial Regex Numbers();
    [GeneratedRegex(@"^\d{1,22}$",RegexOptions.CultureInvariant)]
    private static partial Regex Token();

    // Pairs of token and person, separated by spaces. An optional field that fails
    // this check is ignored. It never discards the message itself.
    internal static string Parse(JsonElement packet,string phone)
    {
        if(!packet.TryGetProperty("mentions",out var list) || list.ValueKind!=JsonValueKind.Array || list.GetArrayLength()>50)return "";
        var found=new Dictionary<string,string>();
        foreach(var row in list.EnumerateArray())
        {
            if(row.ValueKind!=JsonValueKind.Object)continue;
            string token=DirectClient.WireText(row,"token",22),number=DirectClient.WireText(row,"phone",16);
            if(!Token().IsMatch(token))continue;
            bool me=row.TryGetProperty("me",out var own) && own.ValueKind==JsonValueKind.True;
            found[token]=me || number==phone?"me":SeatNotices.Number(number);
        }
        return Pack(found);
    }
    static string Pack(IEnumerable<KeyValuePair<string,string>> rows)=>string.Join(' ',rows.Select(x=>x.Key+"="+x.Value));
    internal static string Sent(IEnumerable<string> phones)=>Pack(phones.Select(p=>KeyValuePair.Create(p[1..],p)));

    internal static void Save(ModuleDb sql,int room,string external,string mentions)
    {
        foreach(var row in mentions.Split(' ',StringSplitOptions.RemoveEmptyEntries))
        {
            var pair=row.Split('=',2);
            sql.Exec("""
                INSERT INTO seat_mention(message,token,person) SELECT message,$p2,$p3 FROM seat_seen m WHERE room=$p0 AND external=$p1
                  AND NOT EXISTS(SELECT 1 FROM seat_change c WHERE c.message=m.message AND c.kind='revoke')
                ON CONFLICT(message,token) DO UPDATE SET person=excluded.person WHERE person='' AND excluded.person<>''
                """,room,external,pair[0],pair[1]);
        }
    }

    // Numbers in a draft that belong to this group, either seen as an author here or read
    // from its member list on this connection. Anything else stays ordinary text.
    internal static (string[] Known,string[] Other) Find(ModuleDb sql,int room,string text,string phone,IReadOnlySet<string>? members)
    {
        var numbers=Numbers().Matches(text).Select(m=>"+"+m.Groups[1].Value).Where(p=>p!=phone).Distinct().ToArray();
        bool Known(string p)=>!Maintenance.IsExcluded(sql,p) && (members?.Contains(p)==true ||
            sql.Id("SELECT 1 FROM as_room_message WHERE room=$p0 AND outgoing=0 AND sender=$p1 LIMIT 1",room,p)==1);
        var known=numbers.Where(Known).Take(50).ToArray();
        return (known,numbers.Except(known).ToArray());
    }

    internal static object[] Read(Microsoft.Data.Sqlite.SqliteDataReader row,int column,Func<string,SeatNotices.Member?> name)
    {
        using var list=JsonDocument.Parse(row.GetString(column));
        return list.RootElement.EnumerateArray().Select(x=>{
            string person=x[1].GetString()!;
            var member=person==""?null:name(person);
            return (object)new {token=x[0].GetString(),name=member?.Name??"",phone=member?.Phone??"",me=member?.Me==true};
        }).ToArray();
    }
}
