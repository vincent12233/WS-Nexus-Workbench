using System.Globalization;
using System.Text.Json;

namespace Nexus;

public static partial class Assistant
{
    // Only captured WhatsApp events count. A draft, local note or read flag is
    // not evidence of a reply. Use the original pending ID across CRM linkage.
    static object ReplyQueue(ModuleDb sql,JsonElement args)
    {
        // The web page proves its own signed-in accounts. The inbox instead covers
        // every authorized private account, whichever connection received it.
        var role=args.Text("role",12);
        if(role is not ("" or "all" or "assistant" or "third"))throw new ArgumentException("请选择助理或三方私聊。");
        args.TryGetProperty("bindings",out var bindings);
        if(role=="" && bindings.ValueKind!=JsonValueKind.Array)
            throw new ArgumentException("请先核对助理登录账号。");
        IEnumerable<JsonElement> logins=role=="" ? bindings.EnumerateArray() : [];
        var scope=logins.Select(b=>new {
            account=b.Text("account",30),generation=b.Int("generation",-1),owner=b.Text("owner",24),
            peer=b.Text("peer",24),knownOnly=b.Flag("knownOnly")
        }).DistinctBy(b=>(b.account,b.generation,b.owner)).ToArray();
        var now=DateTime.Now;
        string StampAt(DateTime value)=>value.ToString("yyyy-MM-dd HH:mm:ss",CultureInfo.InvariantCulture);
        var source=role==""
            ? """
                SELECT m.code account,m.role,m.generation,i.phone owner,j.value->>'peer' peer,j.value->>'knownOnly' knownOnly
                FROM json_each($p0) j
                JOIN maintenance_account m ON m.code=j.value->>'account' AND m.generation=j.value->>'generation' AND m.role='assistant'
                JOIN wa_identity i ON i.account=m.code AND i.generation=m.generation AND i.phone=j.value->>'owner'
                """
            : """
                SELECT m.code account,m.role,m.generation,i.phone owner,'' peer,0 knownOnly
                FROM maintenance_account m JOIN wa_identity i ON i.account=m.code AND i.generation=m.generation
                    AND m.role IN ('assistant','third') AND $p5 IN ('all',m.role)
                """;
        var account=args.Text("account",30);
        var phone=args.Text("phone",24);
        int anchor=args.Int("lastPendingId");
        if(anchor!=0 && (account=="" || phone==""))throw new ArgumentException("请重新选择待回复会话。");

        // Seek to the most recent confirmed reply in each chat. A global time
        // cutoff silently loses unresolved customers. Keep same-second events
        // for the id tie-breaker below. No message bodies cross the pipe.
        var items=sql.Rows($"""
            WITH allowed AS MATERIALIZED (
                {source}
                JOIN as_auth h ON h.account=m.code AND h.archive=1
                WHERE m.enabled=1 AND m.scope='all' AND m.binding<>'' AND m.transport<>'deleted'
                    AND ($p2='' OR m.code=$p2)
                    AND NOT EXISTS(SELECT 1 FROM auto_feed f WHERE f.account=m.code AND f.generation=m.generation AND f.paused=1)
            ), linked AS MATERIALIZED (
                -- A corrected customer number can reuse an existing thread.
                -- An old peer's outgoing message must not hide the new peer's backlog.
                SELECT t.id,t.account,c.phone,coalesce((
                    SELECT m.stamp FROM ws_message m INDEXED BY as_order
                    JOIN as_pending p ON p.message=m.id AND p.account=t.account
                    LEFT JOIN wa_delivery d ON d.message=m.id
                    WHERE m.thread=t.id AND p.phone=c.phone AND p.outgoing=1 AND p.external GLOB 'wa:*'
                      AND p.stamp<=$p1 AND coalesce(d.ack,1)>0
                      AND NOT EXISTS(SELECT 1 FROM maintenance_cleared WHERE message=m.id)
                      AND NOT EXISTS(SELECT 1 FROM wa_change WHERE pending=p.id AND kind='revoke')
                    ORDER BY m.stamp DESC,m.id DESC LIMIT 1),'') boundary
                FROM ws_thread t JOIN ws_customer c ON c.id=t.customer
                WHERE t.account IN (SELECT account FROM allowed) AND c.archived=0 AND c.phone<>''
                  AND ($p3='' OR c.phone=$p3)
            ), unlinked AS MATERIALIZED (
                SELECT p.phone,p.account,coalesce(max(CASE WHEN p.outgoing=1 AND coalesce(d.ack,1)>0
                    AND NOT EXISTS(SELECT 1 FROM wa_change WHERE pending=p.id AND kind='revoke')
                    THEN p.stamp END),'') boundary
                FROM as_pending p INDEXED BY as_waiting LEFT JOIN wa_pending_ack d ON d.pending=p.id
                WHERE p.message IS NULL AND p.stamp<=$p1 AND p.account IN (SELECT account FROM allowed)
                    AND p.external GLOB 'wa:*' AND ($p3='' OR p.phone=$p3)
                GROUP BY p.phone,p.account
            ), events AS (
                SELECT p.id,p.account,p.phone,p.stamp,p.outgoing,t.id thread,d.ack
                FROM linked t
                CROSS JOIN ws_message m INDEXED BY as_order ON m.thread=t.id AND m.stamp>=t.boundary
                CROSS JOIN as_pending p ON p.message=m.id AND p.account=t.account AND p.phone=t.phone
                LEFT JOIN wa_delivery d ON d.message=m.id
                WHERE p.external GLOB 'wa:*'
                    AND NOT EXISTS(SELECT 1 FROM maintenance_cleared WHERE message=m.id)
                UNION ALL
                SELECT p.id,p.account,p.phone,p.stamp,p.outgoing,0,d.ack
                FROM unlinked u CROSS JOIN as_pending p INDEXED BY as_waiting
                    ON p.phone=u.phone AND p.account=u.account AND p.stamp>=u.boundary
                LEFT JOIN wa_pending_ack d ON d.pending=p.id
                WHERE p.message IS NULL AND p.external GLOB 'wa:*'
            ), ordered AS (
                SELECT e.*,sum(outgoing AND coalesce(ack,1)>0) OVER recent replies,
                    first_value(CASE WHEN outgoing THEN ack END) OVER recent latestAck
                FROM events e WHERE stamp<=$p1
                  AND NOT EXISTS(SELECT 1 FROM wa_change ch WHERE ch.pending=e.id AND ch.kind='revoke')
                WINDOW recent AS (PARTITION BY account,phone ORDER BY stamp DESC,id DESC ROWS UNBOUNDED PRECEDING)
            ), waiting AS (
                SELECT account,phone,max(thread) thread,min(stamp) since,max(id) anchor,count(*) messages,max(latestAck) latestAck,
                    max(stamp||' '||printf('%012d',id)) newest
                FROM ordered WHERE replies=0 AND outgoing=0 GROUP BY account,phone
            )
            SELECT w.account,a.generation,w.phone,w.thread,coalesce(c.name,''),w.anchor,w.messages,w.since,
                CASE WHEN w.latestAck=0 OR EXISTS(
                    SELECT 1 FROM wa_delivery d INDEXED BY wa_delivery_pending
                    WHERE d.thread=w.thread AND d.peer=w.phone AND d.account=w.account AND d.phase IN ('sending','unknown')
                      AND d.digest NOT GLOB 'change:*'
                ) OR EXISTS(
                    SELECT 1 FROM wa_waiting_delivery d WHERE d.account=w.account AND d.generation=a.generation
                    AND d.peer=w.phone AND d.phase IN ('sending','unknown')
                ) THEN 'unconfirmed' WHEN w.latestAck=-1 THEN 'failed' ELSE '' END,
                a.role,w.newest
            FROM waiting w JOIN allowed a ON a.account=w.account
            LEFT JOIN ws_thread t ON t.id=w.thread AND t.account=w.account
            LEFT JOIN ws_customer c ON c.id=t.customer AND c.phone=w.phone
            WHERE length(w.phone) BETWEEN 8 AND 16 AND w.phone GLOB '+[1-9]*'
                AND substr(w.phone,2) NOT GLOB '*[^0-9]*' AND w.phone<>a.owner
                AND (a.peer='' OR w.phone=a.peer) AND (NOT a.knownOnly OR w.thread<>0)
                AND ($p4=0 OR w.anchor=$p4) AND (
                (w.thread<>0 AND {EligiblePhone}) OR (w.thread=0 AND
                    NOT EXISTS(SELECT 1 FROM crm_excluded WHERE phone IN (w.phone,substr(w.phone,2))) AND
                    NOT EXISTS(SELECT 1 FROM ws_customer WHERE phone IN (w.phone,substr(w.phone,2))) AND
                    NOT EXISTS(SELECT 1 FROM as_pending p WHERE p.message IS NOT NULL AND p.phone IN (w.phone,substr(w.phone,2)))))
            ORDER BY w.since,w.account,w.phone
            """,r=>new {
                account=r.GetString(0),generation=r.GetInt64(1),phone=r.GetString(2),threadId=r.GetInt32(3),
                name=r.GetString(4),lastPendingId=r.GetInt32(5),messages=r.GetInt32(6),delivery=r.GetString(8),
                minutes=Math.Max(0,(int)(now-DateTime.Parse(r.GetString(7),CultureInfo.InvariantCulture)).TotalMinutes),
                role=r.GetString(9),newest=r.GetString(10)
            },JsonSerializer.Serialize(scope),StampAt(now.AddMinutes(5)),anchor!=0?account:"",phone,anchor,role);
        // Filtering the dialog must not change the totals on other account cards.
        var query=args.Text("query",120);
        var selected=items.Where(x=>(account=="" || x.account==account) && (query=="" || x.phone.Contains(query) ||
            x.name.Contains(query,StringComparison.OrdinalIgnoreCase))).ToList();
        int offset=Math.Max(0,args.Int("offset"));
        var page=selected.Skip(offset).Take(anchor!=0?1:args.Flag("details")?30:0)
            .Select(x=>new {x.account,x.generation,x.phone,x.threadId,x.name,x.lastPendingId,x.messages,x.delivery,x.minutes});
        return new {
            total=selected.Count,
            counts=items.GroupBy(x=>x.account).Select(g=>new {account=g.Key,g.First().role,count=g.Count(),minutes=g.First().minutes}),
            rows=args.Flag("chats") && role!=""
                ? ReplyChats(sql,selected.Skip(offset).Take(30).Select(x=>new ReplyRow(x.account,x.role,x.phone,x.threadId,x.name,
                    x.lastPendingId,x.messages,x.delivery,x.minutes,x.newest)).ToArray())
                : (object)page
        };
    }

    record ReplyRow(string Account,string Role,string Phone,int ThreadId,string Name,int LastPendingId,int Messages,string Delivery,int Minutes,string Newest);

    // The conversation column shows the same preview and portrait as its other
    // filters. Load them only for the visible page.
    static object ReplyChats(ModuleDb sql,ReplyRow[] page)
    {
        var chats=sql.Rows($"""
            SELECT p.id,substr(coalesce(m.body,p.body),1,160),coalesce(ch.kind,''),coalesce(ch.preserved,0),
                coalesce(c.id,0),coalesce(c.version,0),c.avatar,
                EXISTS(SELECT 1 FROM crm_profile v WHERE v.customer=c.id AND v.avatar_data<>''),
                CASE WHEN t.id IS NOT NULL THEN max(coalesce(s.unread_count,0),t.unread) ELSE (
                    SELECT count(*) FROM as_pending q INDEXED BY as_waiting JOIN wa_waiting_unread u ON u.pending=q.id
                    WHERE q.message IS NULL AND q.phone=p.phone AND q.account=p.account) END,
                CASE WHEN t.id IS NOT NULL THEN t.draft<>'' OR EXISTS(SELECT 1 FROM as_draft_file WHERE thread=t.id)
                    ELSE EXISTS(SELECT 1 FROM wa_waiting_draft d WHERE d.account=p.account AND d.peer=p.phone
                        AND d.generation=(SELECT generation FROM maintenance_account WHERE code=p.account)) END,
                CASE WHEN t.id IS NULL THEN coalesce((SELECT v.id FROM {Workspace.WaitingPortraitSource}
                    WHERE v.account=p.account AND v.peer=p.phone),0) ELSE 0 END
            FROM json_each($p0) j JOIN as_pending p ON p.id=j.value
            LEFT JOIN ws_message m ON m.id=p.message LEFT JOIN ws_thread t ON t.id=m.thread
            LEFT JOIN ws_customer c ON c.id=t.customer LEFT JOIN as_pref s ON s.thread=t.id
            LEFT JOIN wa_change ch ON ch.pending=p.id
            """,r=>new {
                pending=r.GetInt64(0),preview=r.GetString(1),change=r.GetString(2),preserved=r.GetBoolean(3),
                id=r.GetInt32(4),version=r.GetInt32(5),avatar=r.IsDBNull(6)?(int?)null:r.GetInt32(6),hasPhoto=r.GetBoolean(7),
                unread=r.GetInt32(8),hasDraft=r.GetBoolean(9),portraitId=r.GetInt64(10)
            },JsonSerializer.Serialize(page.Select(x=>long.Parse(x.Newest[20..],CultureInfo.InvariantCulture)))).ToDictionary(x=>x.pending);
        return page.Select(x=>{
            var chat=chats[long.Parse(x.Newest[20..],CultureInfo.InvariantCulture)];
            return new {account=x.Account,role=x.Role,phone=x.Phone,threadId=x.ThreadId,lastPendingId=x.LastPendingId,
                name=x.ThreadId==0?x.Phone:x.Name,unlinked=x.ThreadId==0,last=x.Newest[..19],
                messages=x.Messages,replyIssue=x.Delivery,minutes=x.Minutes,
                chat.preview,chat.change,chat.preserved,chat.id,chat.version,chat.avatar,chat.hasPhoto,
                unread=chat.unread>0,unreadMessages=chat.unread,chat.hasDraft,chat.portraitId};
        });
    }
}
