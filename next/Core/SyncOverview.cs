using System.Text.Json;

namespace Nexus;

internal sealed partial class DeviceImport
{
    // A locally stored echo can be highlighted even without a positive ACK.
    // A matching line of text alone can never identify or confirm a send.
    static int EchoAnchor(ModuleDb sql,Access owner,int target,string operation)
    {
        var rows=sql.Rows(owner.IsSeat?"""
            SELECT m.id,m.body,d.digest,substr(d.operation,41,32)
            FROM seat_delivery d JOIN seat_link l ON l.room=d.room
            JOIN seat_seen s ON s.room=d.room AND s.external='true_'||l.jid||'_'||substr(d.operation,41,32)
            JOIN as_room_message m ON m.id=s.message AND m.room=d.room AND m.outgoing=1 AND m.sender=l.account
            WHERE d.operation=$p0 AND d.room=$p1 AND l.account=$p2 AND l.generation=$p3 AND d.phase='unknown'
              AND d.digest NOT GLOB 'file:*' AND substr(d.operation,33,8)=':device:'
              AND NOT EXISTS(SELECT 1 FROM seat_media WHERE message=m.id)
              AND NOT EXISTS(SELECT 1 FROM seat_delivery WHERE message=m.id)
            """:$"""
            SELECT m.id,m.body,d.digest,substr(p.external,-32)
            FROM wa_delivery d JOIN ws_thread t ON t.id=d.thread AND t.account=d.account
            JOIN as_pending p ON p.account=d.account AND p.phone=d.peer AND p.outgoing=1
            JOIN ws_message m ON m.id=p.message AND m.thread=d.thread AND m.outgoing=1
            WHERE d.operation=$p0 AND d.thread=$p1 AND d.account=$p2 AND d.phase='unknown'
              AND p.external='wa:true_'||substr(d.peer,2)||'@c.us_'||substr(p.external,-32)
              AND d.operation='device:'||$p3||':'||t.customer||':'||substr(p.external,-32)||':'
              AND NOT EXISTS(SELECT 1 FROM as_meta WHERE message=m.id AND attachment IS NOT NULL)
              AND {Workspace.AvailableEvidence}
            """,r=>new {id=r.GetInt32(0),body=r.GetString(1),digest=r.GetString(2),key=r.GetString(3)},
            operation,target,owner.Account,owner.Generation);
        if(rows.Count!=1 || !Guid.TryParseExact(rows[0].key,"N",out _))return 0;
        var echo=rows[0];
        return echo.digest==(owner.IsSeat?SeatOnline.Hash(echo.body):Workspace.Digest(echo.body,null))?echo.id:0;
    }

    // Historical failures are queried only on the explicit sending-issues tab.
    // An imported negative acknowledgement may not have a local operation id.
    const string FailedOutbox="""
        SELECT 'thread' kind,d.thread id,d.account,d.peer,d.stamp,'private/'||d.id operation,d.message
        FROM wa_delivery d JOIN maintenance_account a ON a.code=d.account
        WHERE a.generation=1 AND (d.phase='failed' OR d.ack=-1 AND d.phase NOT IN ('unknown','sending'))
            AND d.stamp>=date('now','localtime','-6 days')
        UNION ALL
        SELECT 'waiting',0,d.account,d.peer,d.stamp,'pending/'||d.operation,NULL
        FROM wa_waiting_delivery d JOIN maintenance_account a ON a.code=d.account AND a.generation=d.generation
        WHERE d.phase='failed' AND d.stamp>=date('now','localtime','-6 days')
        UNION ALL
        SELECT 'room',d.room,l.account,'',d.stamp,'room/'||d.operation,d.message
        FROM seat_delivery d JOIN seat_link l ON l.room=d.room
        JOIN maintenance_account a ON a.code=l.account AND a.generation=l.generation
        LEFT JOIN seat_seen s ON s.room=d.room AND s.message=d.message
        WHERE (d.phase='failed' OR s.ack=-1 AND d.phase NOT IN ('unknown','sending'))
            AND d.stamp>=date('now','localtime','-6 days')
        """;

    // The aggregate status poll stays anonymous. Only an explicit, current
    // account selection may resolve an operation to its original conversation.
    static object SyncDetails(ModuleDb sql,JsonElement args)
    {
        var a=Read(sql,args.Text("account",30));
        if(a.Role!=args.Text("role",20) || a.Generation!=args.Int("generation",-1) ||
            !a.IsSeat && !a.Archive)throw Changed();
        int offset=args.Int("offset",0);
        if(offset<0 || offset%20!=0)throw Changed();
        bool open=args.Flag("locate");
        bool failures=args.Flag("failures");
        // An interrupted send can remain in 'sending' until a verified session
        // claims the account. Include it for read-only review on request, without
        // taking the account lease or changing a different window's live send.
        string phase=args.Flag("includeSending")?"":"AND d.phase='unknown'";
        var rows=sql.Rows(failures?$"""
            WITH failed AS ({FailedOutbox})
            SELECT d.kind,d.id,d.peer,d.stamp,d.operation,coalesce(c.name,l.title,''),
                CASE d.kind
                    WHEN 'room' THEN l.account=d.account AND l.generation=$p1
                    WHEN 'waiting' THEN EXISTS(SELECT 1 FROM as_pending p WHERE p.account=d.account AND p.phone=d.peer AND p.message IS NULL)
                    ELSE c.id IS NOT NULL AND c.archived=0 AND c.phone=d.peer AND t.account=d.account
                END,
                CASE WHEN d.kind='thread' AND EXISTS(SELECT 1 FROM ws_message m WHERE m.id=d.message AND m.thread=t.id AND m.outgoing=1
                    AND NOT EXISTS(SELECT 1 FROM maintenance_cleared z WHERE z.message=m.id)) THEN d.message
                    WHEN d.kind='room' AND EXISTS(SELECT 1 FROM as_room_message m WHERE m.id=d.message AND m.room=l.room AND m.outgoing=1)
                    THEN d.message ELSE 0 END,0,coalesce(c.id,0)
            FROM failed d
            LEFT JOIN ws_thread t ON d.kind='thread' AND t.id=d.id
            LEFT JOIN ws_customer c ON c.id=t.customer
            LEFT JOIN seat_link l ON d.kind='room' AND l.room=d.id
            WHERE d.account=$p0 ORDER BY d.stamp DESC,d.operation LIMIT 21 OFFSET $p2
            """:$"""
            WITH pending AS (
                SELECT 'thread' kind,d.thread id,d.peer,d.stamp,d.operation,coalesce(c.name,'') title,
                    c.id IS NOT NULL AND c.archived=0 AND c.phone=d.peer AND t.account=d.account
                    -- Legacy linked sends do not carry a generation. Only the
                    -- original binding owns them. A revoked code cannot be reused.
                    AND CASE WHEN d.operation GLOB 'device:*' THEN
                        d.operation GLOB 'device:'||$p1||':'||c.id||':*' ELSE $p1=1 END valid,
                    coalesce((SELECT m.id FROM as_pending p JOIN ws_message m ON m.id=p.message
                        WHERE p.id=cast(substr(d.digest,8) AS INTEGER) AND d.digest GLOB 'change:'||p.id||':*'
                        AND p.account=d.account AND p.phone=d.peer AND m.thread=d.thread AND m.outgoing=p.outgoing
                        AND NOT EXISTS(SELECT 1 FROM maintenance_cleared z WHERE z.message=m.id)),0) anchor,
                    d.digest GLOB 'change:*' edited,coalesce(c.id,0) customer
                FROM wa_delivery d INDEXED BY wa_delivery_pending
                LEFT JOIN ws_thread t ON t.id=d.thread LEFT JOIN ws_customer c ON c.id=t.customer
                WHERE d.account=$p0 AND d.phase IN ('sending','unknown') {phase}
                UNION ALL
                SELECT 'waiting',0,d.peer,d.stamp,d.operation,'',
                    EXISTS(SELECT 1 FROM as_pending p WHERE p.account=d.account AND p.phone=d.peer AND p.message IS NULL),0,0,0
                FROM wa_waiting_delivery d INDEXED BY wa_waiting_block
                WHERE d.account=$p0 AND d.generation=$p1 AND d.phase IN ('sending','unknown') {phase}
                UNION ALL
                SELECT 'room',d.room,'',d.stamp,d.operation,l.title,r.account=l.account AND r.generation=l.generation,
                    0,0,0
                FROM seat_delivery d INDEXED BY seat_pending
                JOIN seat_link l ON l.room=d.room JOIN as_room r ON r.id=l.room
                WHERE l.account=$p0 AND l.generation=$p1 AND d.phase IN ('sending','unknown') {phase}
            )
            SELECT kind,id,peer,stamp,operation,title,valid,anchor,coalesce(edited,0),customer
            FROM pending ORDER BY stamp DESC,operation LIMIT 21 OFFSET $p2
            """,r=>new {kind=r.GetString(0),id=r.GetInt32(1),peer=r.GetString(2),stamp=r.GetString(3),
                operation=r.GetString(4),title=r.GetString(5),valid=r.GetBoolean(6),anchor=r.GetInt32(7),
                edited=r.GetBoolean(8),customerId=r.GetInt32(9)},a.Account,a.Generation,offset);
        var results=new List<object>();
        foreach(var row in rows.Take(20))
        {
            var key=Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
                JsonSerializer.SerializeToUtf8Bytes(new {a.Account,a.Generation,row.kind,row.id,row.operation,failures})));
            bool available=row.valid && (row.kind=="room"?a.IsSeat:
                !a.IsSeat && (!row.edited || row.anchor!=0) && ValidPhone(row.peer) && !Maintenance.IsExcluded(sql,row.peer));
            if(open)
            {
                if(key!=args.Text("key",64))continue;
                if(!available)throw Changed();
                int anchor=failures||row.edited?row.anchor:row.kind=="waiting"?0:EchoAnchor(sql,a,row.id,row.operation);
                return new {row.kind,threadId=row.kind=="thread"?row.id:0,roomId=row.kind=="room"?row.id:0,
                    roomAnchor=row.kind=="room"?anchor:0,messageId=row.kind=="thread"?anchor:0,
                    row.customerId,phone=row.kind=="waiting"?row.peer:""};
            }
            string label=!available?"原会话已不可用":row.kind=="room"?row.title:
                (row.kind=="waiting"?"待关联":row.title)+" · ••••"+row.peer[^4..];
            results.Add(new {key,row.kind,row.stamp,row.edited,label,available});
        }
        if(open)throw Changed();
        return new {rows=results,more=rows.Count>20};
    }
    // Only queried while the center is open. Read the three partial outbox indexes
    // in one snapshot, including unresolved sends that survived a restart. Never
    // expose a peer, draft, group title, operation or device credential here.
    static object SyncOverview(ModuleDb sql,bool withFailures,Func<string,long,bool>? savedPlan=null) => new {
        rows=sql.Rows($"""
            WITH gaps AS (
                SELECT detail,min(id) marker,min(stamp) since,count(*) n
                FROM ({OpenGaps}) GROUP BY detail
            ), outstanding AS (
                SELECT account,phase,stamp FROM wa_delivery INDEXED BY wa_delivery_pending
                WHERE phase IN ('sending','unknown')
                UNION ALL
                SELECT d.account,d.phase,d.stamp FROM wa_waiting_delivery d INDEXED BY wa_waiting_block
                JOIN maintenance_account a ON a.code=d.account AND a.generation=d.generation
                WHERE d.phase IN ('sending','unknown')
                UNION ALL
                SELECT l.account,d.phase,d.stamp FROM seat_delivery d INDEXED BY seat_pending
                JOIN seat_link l ON l.room=d.room
                JOIN maintenance_account a ON a.code=l.account AND a.generation=l.generation
                WHERE d.phase IN ('sending','unknown')
                {(withFailures?"UNION ALL SELECT account,'failed',stamp FROM ("+FailedOutbox+")":"")}
            )
            SELECT a.code,a.role,a.generation,count(o.phase) FILTER(WHERE o.phase='unknown'),
                count(o.phase) FILTER(WHERE o.phase='sending'),coalesce(max(o.stamp) FILTER(WHERE o.phase<>'failed'),''),
                coalesce(g.marker,0),coalesce(g.since,''),coalesce(g.n,0),count(o.phase) FILTER(WHERE o.phase='failed'),
                a.revision
            FROM maintenance_account a LEFT JOIN outstanding o ON o.account=a.code
            LEFT JOIN gaps g ON g.detail=a.code||' · '||a.role||' · '||a.generation
                AND (a.role IN ('support','vip') OR EXISTS(SELECT 1 FROM as_auth h WHERE h.account=a.code AND h.archive=1))
            WHERE a.role IN ('assistant','third','support','vip') AND a.binding<>''
                AND a.enabled=1 AND a.scope='all'
            GROUP BY a.code ORDER BY a.code
            """,r=>new {
                account=r.GetString(0),role=r.GetString(1),generation=r.GetInt64(2),
                unconfirmed=r.GetInt32(3),sending=r.GetInt32(4),lastAttempt=r.GetString(5),
                gapId=r.GetInt64(6),gapSince=r.GetString(7),gapCount=r.GetInt32(8),failed=r.GetInt32(9),
                revision=r.GetInt64(10),savedPlan=savedPlan?.Invoke(r.GetString(0),r.GetInt64(2))==true
            })
    };
}
