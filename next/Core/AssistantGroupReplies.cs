using System.Text.Json;

namespace Nexus;

public static partial class Assistant
{
    // One task per incoming message. Ownership, reading and sending are independent.
    // Quotes may arrive before the paired device's original. Only a verified match
    // in seat_seen can turn that pending reference into an actionable task.
    internal const string GroupReplySchema = """
        CREATE TABLE IF NOT EXISTS as_group_reply(
            message INTEGER PRIMARY KEY REFERENCES as_room_message(id) ON DELETE CASCADE,
            reason TEXT NOT NULL CHECK(reason IN ('mention','quote','manual')),
            owner TEXT NOT NULL DEFAULT '',done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0,1)),
            version INTEGER NOT NULL DEFAULT 1);
        CREATE INDEX IF NOT EXISTS as_group_reply_open ON as_group_reply(reason,message) WHERE done=0;
        CREATE TABLE IF NOT EXISTS as_group_quote(
            message INTEGER PRIMARY KEY REFERENCES as_room_message(id) ON DELETE CASCADE,
            room INTEGER NOT NULL REFERENCES seat_link(room) ON DELETE CASCADE,external TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS as_group_quote_target ON as_group_quote(room,external);
        """;

    const int GroupReplyTimeout=15;
    const string GroupReplyAge="max(0,(unixepoch()-coalesce(unixepoch(m.stamp,'utc'),unixepoch()))/60)";
    // Most platform senders are already canonical. Only formatted addresses
    // from a local entry or a text import need the managed phone parser.
    const string GroupReplyIncoming="""
        (m.outgoing=0 AND CASE
            WHEN NOT EXISTS(SELECT 1 FROM crm_excluded) THEN 1
            WHEN m.sender GLOB '+[1-9]*' AND substr(m.sender,2) NOT GLOB '*[^0-9]*' THEN
                NOT EXISTS(SELECT 1 FROM crm_excluded WHERE phone IN (m.sender,substr(m.sender,2)))
            WHEN m.sender NOT GLOB '*[^0-9]*' THEN
                NOT EXISTS(SELECT 1 FROM crm_excluded WHERE phone IN (m.sender,'+'||m.sender))
            WHEN m.sender GLOB '*@lid' THEN 1
            ELSE NOT EXISTS(SELECT 1 FROM crm_excluded
                WHERE phone IN (group_reply_phone(m.sender),'+'||group_reply_phone(m.sender)))
        END)
        """;
    const string GroupReplyAccount="""
        a.role IN ('support','vip') AND a.enabled=1 AND a.scope='all' AND a.binding<>'' AND a.transport<>'deleted'
        """;
    const string GroupReplyRoom="""
        JOIN as_room r ON r.id=m.room
        JOIN maintenance_account a ON a.code=r.account AND a.generation=r.generation
        """;

    internal static void QueueGroupReply(ModuleDb sql,long message,int room,string jid,WahaClient.RoomMessage incoming)
    {
        if(incoming.MentionsMe)
        {
            sql.Exec("INSERT INTO as_group_reply(message,reason) VALUES($p0,'mention') ON CONFLICT(message) DO NOTHING",message);
            sql.Exec("DELETE FROM as_group_quote WHERE message=$p0",message);
        }
        else if(DirectClient.ReferenceKey(incoming.QuotedOwnId,jid,true,true)!=null)
        {
            sql.Exec("""
                INSERT INTO as_group_quote(message,room,external)
                SELECT $p0,$p1,$p2 WHERE NOT EXISTS(SELECT 1 FROM as_group_reply WHERE message=$p0)
                ON CONFLICT(message) DO NOTHING
                """,message,room,incoming.QuotedOwnId);
            ResolveGroupQuote(sql,room,incoming.QuotedOwnId);
        }
    }

    internal static void ResolveGroupQuote(ModuleDb sql,int room,string external)
    {
        if(sql.Id("SELECT 1 FROM as_group_quote WHERE room=$p0 AND external=$p1 LIMIT 1",room,external)==0)return;
        if(sql.Id("""
            SELECT 1 FROM seat_seen s JOIN seat_link l ON l.room=s.room
            JOIN as_room_message original ON original.id=s.message AND original.room=l.room
            WHERE s.room=$p0 AND s.external=$p1 AND original.outgoing=1 AND original.sender=l.account
              AND s.ack IS NOT -1
            """,room,external)==0)return;
        sql.Exec($"""
            INSERT INTO as_group_reply(message,reason)
            SELECT q.message,'quote' FROM as_group_quote q
            JOIN as_room_message m ON m.id=q.message AND m.room=q.room
            {GroupReplyRoom}
            WHERE q.room=$p0 AND q.external=$p1 AND {GroupReplyAccount} AND {GroupReplyIncoming}
            ON CONFLICT(message) DO NOTHING
            """,room,external);
        sql.Exec("DELETE FROM as_group_quote WHERE room=$p0 AND external=$p1",room,external);
    }

    static InvalidOperationException ChangedReply()=>new("群聊授权、原消息或待回复状态已有变化，请刷新后重试。");

    static object ChangeGroupReply(ModuleDb sql,JsonElement args,string op)
    {
        string account=args.Text("account",30),role=args.Text("role",20);
        int message=args.Int("messageId"),id=args.Int("id"),generation=args.Int("generation"),version=args.Int("version",-1);
        if(message<=0 || id<=0 || generation<=0 || version<0 || sql.Id($"""
            SELECT 1 FROM as_room_message m {GroupReplyRoom}
            WHERE m.id=$p0 AND r.id=$p1 AND a.code=$p2 AND a.role=$p3 AND a.generation=$p4
              AND {GroupReplyAccount} AND {GroupReplyIncoming}
            """,message,id,account,role,generation)!=1)throw ChangedReply();
        string verb;
        if(op=="mark")
        {
            if(version!=0 || sql.Exec("""
                INSERT INTO as_group_reply(message,reason) VALUES($p0,'manual') ON CONFLICT(message) DO NOTHING
                """,message)!=1)throw ChangedReply();
            sql.Exec("DELETE FROM as_group_quote WHERE message=$p0",message);
            verb="标记群待回复";
        }
        else if(op=="assign")
        {
            if(!args.TryGetProperty("owner",out var value) || value.ValueKind!=JsonValueKind.String)
                throw new ArgumentException("请指定负责人，清除时请填写空白。");
            string owner=args.Text("owner",60);
            if(owner.Any(char.IsControl))throw new ArgumentException("请检查负责人名称。");
            if(sql.Exec("""
                UPDATE as_group_reply SET owner=$p2,version=version+1 WHERE message=$p0 AND version=$p1 AND done=0
                """,message,version,owner)!=1)throw ChangedReply();
            verb=owner==""?"清除群待回复负责人":"指定群待回复负责人";
        }
        else if(op is "done" or "reopen")
        {
            if(sql.Exec("""
                UPDATE as_group_reply SET done=$p2,version=version+1 WHERE message=$p0 AND version=$p1 AND done<>$p2
                """,message,version,op=="done")!=1)throw ChangedReply();
            verb=op=="done"?"完成群待回复":"恢复群待回复";
        }
        else throw new ArgumentException("请检查群待回复操作。");
        sql.Log(verb,$"{(role=="vip"?"VIP":"客服")} · 群 #{id} · 消息 #{message}");
        return new {ok=true};
    }

    static object GroupReplies(ModuleDb sql,JsonElement args)
    {
        string op=args.Text("op");
        if(op is not ("" or "list"))return ChangeGroupReply(sql,args,op);
        string role=args.Text("role",20),account=args.Text("account",30),filter=args.Text("filter",20,"open");
        string reason=args.Text("reason",20),owner=args.Text("owner",60),query=args.Text("query",120);
        int id=args.Int("id"),offset=Math.Max(0,args.Int("offset")),limit=Math.Clamp(args.Int("limit",50),0,100);
        if(role is not ("" or "support" or "vip") || id<0 || reason is not ("" or "mention" or "quote" or "manual") ||
            filter is not ("" or "open" or "overdue" or "done" or "all" or "mention" or "quote" or "manual"))
            throw new ArgumentException("请检查群待回复筛选条件。");
        var accounts=sql.Rows($"""
            SELECT a.code,a.nickname,a.role FROM maintenance_account a
            WHERE {GroupReplyAccount} AND ($p0='' OR a.role=$p0) ORDER BY a.code
            """,r=>new {code=r.GetString(0),nickname=r.GetString(1),role=r.GetString(2)},role);
        bool openSummary=limit==0 && filter is not ("done" or "all");
        string scope=$"""
            FROM as_group_reply q {(openSummary?"INDEXED BY as_group_reply_open":"")}
            JOIN as_room_message m ON m.id=q.message
            {GroupReplyRoom}
            LEFT JOIN seat_link l ON l.room=r.id AND l.generation=r.generation AND l.account=r.account
            WHERE {GroupReplyAccount} AND {GroupReplyIncoming} {(openSummary?"AND q.done=0":"")}
              AND ($p0='' OR a.role=$p0) AND ($p1='' OR a.code=$p1) AND ($p2=0 OR r.id=$p2)
              AND ($p3='' OR q.owner=$p3) AND ($p4='' OR q.reason=$p4)
              AND ($p5='' OR '#'||r.id=$p5 OR instr(lower(r.name),lower($p5)) OR instr(lower(l.title),lower($p5))
                   OR instr(l.jid,$p5) OR instr(lower(m.sender),lower($p5)) OR instr(lower(q.owner),lower($p5)))
            """;
        // Derive the counters independently of the displayed page. Reading a
        // queue does not touch last_read, log an operation or write any state.
        string late=$"(q.done=0 AND {GroupReplyAge}>={GroupReplyTimeout})";
        string selection=filter switch {
            "overdue"=>late, "done"=>"q.done=1", "all"=>"1",
            "mention" or "quote" or "manual"=>$"(q.done=0 AND q.reason='{filter}')",
            _=>"q.done=0"
        };
        var totals=sql.Rows($"""
            SELECT a.role,a.code,sum(q.done=0),sum(q.done),sum({late}),
                max(CASE WHEN q.done=0 THEN {GroupReplyAge} ELSE 0 END),sum({selection}),sum(q.done=0 AND q.reason='mention')
            {scope} GROUP BY a.role,a.code ORDER BY a.role,a.code
            """,r=>new {role=r.GetString(0),account=r.GetString(1),count=r.GetInt32(2),done=r.GetInt32(3),
                overdue=r.GetInt32(4),minutes=r.GetInt32(5),total=r.GetInt32(6),mentions=r.GetInt32(7)},role,account,id,owner,reason,query);
        var counts=totals.Where(x=>x.count>0).Select(x=>new {x.role,x.account,x.count,x.minutes,x.overdue,x.mentions}).ToArray();
        int total=totals.Sum(x=>x.total);
        var rows=limit==0 || offset>=total ? [] : sql.Rows($"""
            SELECT r.id,m.id,a.code,a.role,r.generation,coalesce(l.jid,''),r.name,coalesce(l.title,''),
                m.sender,substr(m.body,1,240),m.stamp,q.reason,q.owner,q.done,q.version,{GroupReplyAge} AS age,
                {GroupPictures.SeatKey}
            {scope} AND {selection}
            ORDER BY q.done,CASE WHEN age>=60 THEN 2 WHEN age>={GroupReplyTimeout} THEN 1 ELSE 0 END DESC,
                a.role='vip' DESC,m.stamp,m.id LIMIT $p6 OFFSET $p7
            """,r=>new {id=r.GetInt32(0),messageId=r.GetInt32(1),account=r.GetString(2),role=r.GetString(3),
                generation=r.GetInt64(4),jid=r.GetString(5),name=r.GetString(6),title=r.GetString(7),picture=r.IsDBNull(16)?null:r.GetString(16),
                sender=r.GetString(8),text=r.GetString(9),time=r.GetString(10),reason=r.GetString(11),owner=r.GetString(12),
                done=r.GetBoolean(13),version=r.GetInt32(14),ageMinutes=r.GetInt32(15),
                overdue=!r.GetBoolean(13) && r.GetInt32(15)>=GroupReplyTimeout},role,account,id,owner,reason,query,limit,offset);
        return new {accounts,counts,rows,total,more=offset+rows.Count<total,open=totals.Sum(x=>x.count),
            overdue=totals.Sum(x=>x.overdue),done=openSummary?(int?)null:totals.Sum(x=>x.done),timeoutMinutes=GroupReplyTimeout};
    }
}
