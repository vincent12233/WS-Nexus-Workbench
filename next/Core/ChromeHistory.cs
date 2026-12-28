using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

// A snapshot of local evidence, independent of the live Chrome session. No read
// markers, receipt tickets, outgoing jobs or changes to drafts are created here.
internal static class ChromeHistory
{
    const string Directory = """
        SELECT 'thread' AS kind,t.id,t.account,c.name AS title,c.phone AS peer,t.draft,
          coalesce((SELECT stamp FROM ws_message WHERE thread=t.id ORDER BY stamp DESC,id DESC LIMIT 1),'') AS stamp,
          EXISTS(SELECT 1 FROM wa_delivery WHERE thread=t.id AND phase IN ('sending','unknown')) AS uncertain,
          coalesce((SELECT filename FROM as_draft_file WHERE thread=t.id),'') AS draftFile
        FROM ws_thread t JOIN ws_customer c ON c.id=t.customer
        UNION ALL
        SELECT 'room',r.id,r.account,coalesce(nullif(l.title,''),r.name),'',r.draft,
          coalesce((SELECT stamp FROM as_room_message WHERE room=r.id ORDER BY stamp DESC,id DESC LIMIT 1),''),
          EXISTS(SELECT 1 FROM seat_delivery WHERE room=r.id AND phase IN ('sending','unknown')),''
        FROM as_room r LEFT JOIN seat_link l ON l.room=r.id
        UNION ALL
        SELECT 'waiting',0,w.account,w.phone,w.phone,coalesce(d.body,''),coalesce(w.stamp,''),
          EXISTS(SELECT 1 FROM wa_waiting_delivery WHERE account=w.account AND peer=w.phone AND phase IN ('sending','unknown')),
          coalesce(d.filename,'')
        FROM (SELECT account,phone,max(stamp) stamp FROM as_pending WHERE message IS NULL GROUP BY account,phone) w
        LEFT JOIN wa_waiting_draft d ON d.account=w.account AND d.peer=w.phone
        """;

    internal static object Read(SqliteConnection db,JsonElement args)
    {
        using var tx=db.BeginTransaction(deferred:true);
        var sql=new ModuleDb(db,tx);
        var account=args.Text("account",30);
        var kind=args.Text("kind",10);
        var offset=Math.Max(0,args.Int("offset"));
        var target=args.Int("target");
        var peer=args.Text("peer",40);
        if(kind=="")
        {
            var rows=sql.Rows($"""
                SELECT kind,id,account,title,peer,stamp,uncertain,length(draft)>0 OR draftFile<>''
                FROM ({Directory}) WHERE ($p0='' OR account=$p0) AND
                  ($p1='' OR instr(lower(title||' '||peer||' '||account),lower($p1))>0)
                ORDER BY stamp DESC,kind,id DESC,account,peer LIMIT 51 OFFSET $p2
                """,r=>new {kind=r.GetString(0),target=r.GetInt64(1),account=r.GetString(2),title=r.GetString(3),
                    peer=r.GetString(4),stamp=r.GetString(5),uncertain=r.GetBoolean(6),draft=r.GetBoolean(7)},
                account,args.Text("query",80),offset);
            return new {rows=rows.Take(50),more=rows.Count>50};
        }
        var info=sql.Rows($"""
            SELECT account,title,peer,draft,draftFile,uncertain FROM ({Directory})
            WHERE kind=$p0 AND id=$p1 AND ($p2='' OR account=$p2) AND ($p0<>'waiting' OR (account=$p2 AND peer=$p3))
            """,r=>new {account=r.GetString(0),title=r.GetString(1),peer=r.GetString(2),draft=r.GetString(3),
                draftFile=r.GetString(4),uncertain=r.GetBoolean(5)},kind,target,account,peer).SingleOrDefault()
            ??throw new InvalidOperationException("历史记录已变化，请重新选择。");
        var (source,where,sender,changes)=kind switch
        {
            "thread"=>("""
                ws_message m LEFT JOIN as_meta f ON f.message=m.id
                LEFT JOIN as_pending p ON p.message=m.id AND NOT EXISTS(SELECT 1 FROM maintenance_cleared WHERE message=m.id)
                LEFT JOIN wa_change ch ON ch.pending=p.id
                ""","m.thread=$p0","''","coalesce(ch.kind,''),coalesce(ch.preserved,0)"),
            "room"=>("as_room_message m LEFT JOIN seat_media f ON f.message=m.id","m.room=$p0","m.sender","'',0"),
            "waiting"=>("as_pending m LEFT JOIN wa_waiting_media f ON f.pending=m.id LEFT JOIN wa_change ch ON ch.pending=m.id",
                "m.account=$p1 AND m.phone=$p2 AND m.message IS NULL","''","coalesce(ch.kind,''),coalesce(ch.preserved,0)"),
            _=>throw new ArgumentException("历史记录类型无效。")
        };
        var file=args.Int("file");
        if(file>0)
        {
            var data=sql.Rows($"SELECT f.filename,f.attachment FROM {source} WHERE {where} AND m.id=$p3 AND f.attachment IS NOT NULL",
                r=>new {filename=r.GetString(0),data=(byte[])r[1]},target,info.account,info.peer,file);
            return data.SingleOrDefault()??throw new InvalidOperationException("附件不存在或已移除。");
        }
        var messages=sql.Rows($"""
            SELECT m.id,m.stamp,m.body,m.outgoing,{sender},coalesce(f.filename,''),{changes}
            FROM {source} WHERE {where} ORDER BY m.stamp DESC,m.id DESC LIMIT 51 OFFSET $p3
            """,r=>new {id=r.GetInt64(0),stamp=r.GetString(1),body=r.GetString(2),outgoing=r.GetBoolean(3),
                sender=r.GetString(4),filename=r.GetString(5),change=r.GetString(6),preserved=r.GetBoolean(7)},target,info.account,info.peer,offset);
        return new {info,messages=messages.Take(50).Reverse(),more=messages.Count>50};
    }
}
