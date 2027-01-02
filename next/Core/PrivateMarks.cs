using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

// This workspace's own star and pin on a private message. Neither is sent to the peer or to the
// phone. A filed message keeps them in as_meta. An unfiled one keeps them here until its chat is filed.
internal static class PrivateMarks
{
    internal const string Schema = """
        CREATE TABLE IF NOT EXISTS wa_waiting_mark(
            pending INTEGER PRIMARY KEY REFERENCES as_pending(id) ON DELETE CASCADE,
            star INTEGER NOT NULL DEFAULT 0 CHECK(star IN (0,1)), pin INTEGER NOT NULL DEFAULT 0 CHECK(pin IN (0,1)));
        CREATE INDEX IF NOT EXISTS as_pinned ON as_meta(message) WHERE pin=1;
        """;

    // Column expressions for an unfiled message (p).
    internal const string Star = "EXISTS(SELECT 1 FROM wa_waiting_mark k WHERE k.pending=p.id AND k.star=1)";
    internal const string Pin = "EXISTS(SELECT 1 FROM wa_waiting_mark k WHERE k.pending=p.id AND k.pin=1)";
    internal const string Present = "NOT EXISTS(SELECT 1 FROM wa_change WHERE pending=p.id AND kind='revoke')";

    internal static string Match(string kind)=>
        $"p.id IN (SELECT pending FROM wa_waiting_mark WHERE {(kind=="star"?"star":"pin")}=1)";

    internal static bool CanMark(ModuleDb sql,string account,string role,long generation)=>sql.Id(
        $"SELECT 1 FROM {Workspace.ChatBindings} WHERE code=$p0 AND ($p1='' OR role=$p1) AND generation=$p2",account,role,generation)==1;

    // Runs once the numbers' messages have moved. A file may already have created the row.
    internal static void Move(ModuleDb sql,string ids,int first)=>sql.Exec("""
        INSERT INTO as_meta(message,star,pin)
        SELECT $p1+j.key,k.star,k.pin FROM json_each($p0) j CROSS JOIN wa_waiting_mark k ON k.pending=j.value WHERE 1
        ON CONFLICT(message) DO UPDATE SET star=excluded.star,pin=excluded.pin;
        DELETE FROM wa_waiting_mark WHERE pending IN (SELECT value FROM json_each($p0));
        """,ids,first);

    internal static object Set(SqliteConnection db,JsonElement args)
    {
        string role=args.Text("role",20),account=args.Text("account",30),phone=args.Text("phone",24),op=args.Text("op",10);
        int message=args.Int("messageId"),thread=args.Int("threadId"),generation=args.Int("generation",-1);
        bool waiting=args.Flag("waiting");
        if(role is not ("assistant" or "third") || op is not ("star" or "pin") || !args.TryGetProperty("value",out var value) ||
            value.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
            throw new ArgumentException("请重新选择要标记的消息。");
        bool on=value.GetBoolean();
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        if(waiting?thread!=0 || phone=="" || !CanMark(sql,account,role,generation):!Workspace.DirectFileOwner(sql,args,phone))
            throw new InvalidOperationException("账号或会话已变化，请重新打开会话。");
        if(!waiting)Workspace.RequireWritable(sql,thread);

        // A recalled original kept as evidence can lose a mark, but never gain one.
        if(sql.Id(waiting?$"""
            SELECT 1 FROM as_pending p WHERE p.id=$p0 AND p.account=$p1 AND p.phone=$p2 AND p.message IS NULL AND ($p3=0 OR {Present})
            """:$"""
            SELECT 1 FROM ws_message m LEFT JOIN as_pending p ON p.message=m.id WHERE m.id=$p0 AND m.thread=$p1
              AND NOT EXISTS(SELECT 1 FROM maintenance_cleared WHERE message=m.id) AND ($p2=0 OR {Present})
            """,waiting?[message,account,phone,on]:[message,thread,on])!=1)
            throw new InvalidOperationException("原消息已变化，请重新打开会话。");
        object[] scope=waiting?[account,phone,message]:[thread,message];
        if(op=="pin" && on && sql.Id(waiting?"""
            SELECT count(*) FROM wa_waiting_mark k CROSS JOIN as_pending p ON p.id=k.pending
            WHERE k.pin=1 AND p.account=$p0 AND p.phone=$p1 AND p.message IS NULL AND p.id<>$p2
            """:"""
            SELECT count(*) FROM as_meta a INDEXED BY as_pinned CROSS JOIN ws_message m ON m.id=a.message
            WHERE a.pin=1 AND m.thread=$p0 AND m.id<>$p1
            """,scope)>=SeatMarks.PinLimit)
            throw new InvalidOperationException($"每个会话最多置顶 {SeatMarks.PinLimit} 条消息，请先取消一条。");

        string table=waiting?"wa_waiting_mark":"as_meta",key=waiting?"pending":"message";
        sql.Exec($"INSERT OR IGNORE INTO {table}({key}) VALUES($p0)",message);
        sql.Exec($"UPDATE {table} SET {op}=$p1 WHERE {key}=$p0",message,on?1:0);
        var state=sql.Rows($"SELECT star=1,pin=1 FROM {table} WHERE {key}=$p0",r=>(Star:r.GetBoolean(0),Pin:r.GetBoolean(1)),message).Single();
        if(waiting)sql.Exec("DELETE FROM wa_waiting_mark WHERE pending=$p0 AND star=0 AND pin=0",message);
        var pins=waiting?WaitingPins(sql,account,phone):Pins(sql,thread);
        tx.Commit();
        return new {id=message,star=state.Star,pin=state.Pin,pins};
    }

    static object Row(SqliteDataReader r)
    {
        // Who pinned it for everyone: null for a mark of this workspace alone.
        string? by=r.IsDBNull(6)?null:r.GetString(6);
        return new {id=r.GetInt32(0),outgoing=r.GetBoolean(1),text=r.GetString(2),filename=r.GetString(3),poll=r.GetBoolean(4),
            local=r.GetBoolean(5),shared=by!=null,mine=by=="me",peer=by=="peer"};
    }

    // Shown above the conversation: what is pinned for everyone, then the marks made here.
    internal static object[] Pins(ModuleDb sql,int thread)=>sql.Rows($"""
        WITH shared AS MATERIALIZED ({PhonePins.Private("p.message","EXISTS(SELECT 1 FROM ws_message WHERE id=p.message AND thread=$p0)")})
        SELECT m.id,m.outgoing,substr(m.body,1,300),coalesce(a.filename,''),
            EXISTS(SELECT 1 FROM as_pending p JOIN wa_poll q ON q.pending=p.id WHERE p.message=m.id),coalesce(a.pin,0)=1,s.person
        FROM (SELECT id FROM shared UNION SELECT k.message FROM as_meta k INDEXED BY as_pinned CROSS JOIN ws_message o ON o.id=k.message
              WHERE k.pin=1 AND o.thread=$p0) x
        CROSS JOIN ws_message m ON m.id=x.id LEFT JOIN as_meta a ON a.message=m.id LEFT JOIN shared s ON s.id=m.id
        WHERE NOT EXISTS(SELECT 1 FROM maintenance_cleared WHERE message=m.id)
        ORDER BY s.at DESC NULLS LAST,m.stamp DESC,m.id DESC
        """,Row,thread).ToArray();

    internal static object[] WaitingPins(ModuleDb sql,string account,string phone)=>sql.Rows($"""
        WITH shared AS MATERIALIZED ({PhonePins.Private("p.id","p.account=$p0 AND p.phone=$p1 AND p.message IS NULL")})
        SELECT p.id,p.outgoing,substr(p.body,1,300),coalesce(f.filename,''),EXISTS(SELECT 1 FROM wa_poll WHERE pending=p.id),{Pin},s.person
        FROM (SELECT id FROM shared UNION SELECT k.pending FROM wa_waiting_mark k CROSS JOIN as_pending o ON o.id=k.pending
              WHERE k.pin=1 AND o.account=$p0 AND o.phone=$p1 AND o.message IS NULL) x
        CROSS JOIN as_pending p ON p.id=x.id LEFT JOIN wa_waiting_media f ON f.pending=p.id LEFT JOIN shared s ON s.id=p.id
        ORDER BY s.at DESC NULLS LAST,p.stamp DESC,p.id DESC
        """,Row,account,phone).ToArray();
}
