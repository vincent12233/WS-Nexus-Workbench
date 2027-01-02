using Microsoft.Data.Sqlite;
using System.Globalization;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text.Json;

namespace Nexus;

// Each remote group belongs to exactly one seat generation and one local room.
// Neither a subject nor a participant is a routing key.
internal static class SeatOnline
{
    internal const string MediaSchema = """
        CREATE TABLE IF NOT EXISTS seat_media(
            message INTEGER PRIMARY KEY REFERENCES as_room_message(id) ON DELETE CASCADE,
            filename TEXT NOT NULL,attachment BLOB NOT NULL);
        """;

    internal const string Schema = """
        CREATE TABLE IF NOT EXISTS seat_link(
            room INTEGER PRIMARY KEY REFERENCES as_room(id) ON DELETE CASCADE,
            account TEXT NOT NULL,generation INTEGER NOT NULL,jid TEXT NOT NULL,title TEXT NOT NULL,
            edge TEXT NOT NULL DEFAULT '',full_at INTEGER NOT NULL DEFAULT 0,UNIQUE(account,generation,jid));
        CREATE TABLE IF NOT EXISTS seat_seen(
            room INTEGER NOT NULL REFERENCES seat_link(room) ON DELETE CASCADE,external TEXT NOT NULL,
            message INTEGER NOT NULL UNIQUE REFERENCES as_room_message(id) ON DELETE CASCADE,
            ack INTEGER,quiet INTEGER NOT NULL,PRIMARY KEY(room,external)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS seat_delivery(
            operation TEXT NOT NULL PRIMARY KEY,room INTEGER NOT NULL REFERENCES seat_link(room) ON DELETE CASCADE,
            digest TEXT NOT NULL,phase TEXT NOT NULL CHECK(phase IN ('sending','unknown','failed','sent','checked_sent','checked_failed')),
            stamp TEXT NOT NULL DEFAULT(datetime('now','localtime')),message INTEGER UNIQUE REFERENCES as_room_message(id) ON DELETE SET NULL);
        CREATE UNIQUE INDEX IF NOT EXISTS seat_pending ON seat_delivery(room,digest) WHERE phase IN ('sending','unknown');
        CREATE INDEX IF NOT EXISTS seat_attempts ON seat_delivery(room,stamp DESC);
        CREATE INDEX IF NOT EXISTS seat_time ON as_room_message(room,stamp DESC,id DESC);
        """;

    internal sealed record Seat(string Account,string Role,long Generation);
    internal sealed record Link(int Id,string Jid,string Title,string Edge,long FullAt);
    internal sealed record Quote(string Id,bool Outgoing,string Sender,string Text);
    internal sealed record Outbound(Seat Seat,int Id,string Jid,string Title,string Draft,string Text,string Operation,
        string? UnconfirmedAt,string Digest,string Filename,byte[]? Bytes,string OriginalFilename,Quote? ReplyTo)
    {
        // Filenames cannot contain ':'. Keep the v7 key for standalone files and
        // bind a caption by hash without weakening the file-only duplicate key.
        // Only plain direct messages can be verified from a text echo. Save the
        // device id before dispatch, plus the exact draft hash (including spaces).
        internal string? Submission {get;init;}
        // Members named by "@number" in the text, and numbers that stay ordinary text.
        internal string[] Mentions {get;init;}=[];
        internal string[] Unmatched {get;init;}=[];
        internal object[] MentionNames {get;init;}=[];
        internal string PendingKey=>Submission!=null?Operation+":device:"+Submission+":"+Hash(Draft):
            Bytes==null?Operation:Operation+":"+Filename+(Text==""?"":":"+Hash(Text));
        internal string Body=>Bytes==null?Text:FileBody(Filename,Text);
        internal object Preview()=>new {id=Id,jid=Jid,title=Title,text=Text,operation=Operation,unconfirmedAt=UnconfirmedAt,
            filename=Filename,originalFilename=OriginalFilename,size=Bytes?.Length??0,sha256=Bytes==null?"":Digest[5..],
            quote=ReplyTo==null || UnconfirmedAt!=null?null:new {ReplyTo.Sender,ReplyTo.Text,ReplyTo.Outgoing},mentions=MentionNames,unmatched=Unmatched};
        public override string ToString()=>"群聊回复";
    }

    internal static string FileBody(string name,string text)=>"[附件] "+name+(text==""?"":"\n"+text);

    // The sender can have been excluded since capture. Keep outgoing keys for delivery receipts.
    internal const string VisibleSender = """
        (m.outgoing OR (m.sender GLOB '+*' AND NOT EXISTS(
            SELECT 1 FROM crm_excluded WHERE phone IN (m.sender,substr(m.sender,2)))))
        """;

    internal static string? QuoteKey(string jid,string external,bool outgoing,string body)=>
        body.StartsWith("[附件] ",StringComparison.Ordinal) || DeviceImport.PrivacyNotice(body)
            ?null:DirectClient.ReferenceKey(external,jid,outgoing,true);

    static Quote Original(ModuleDb sql,Link link,int message)
    {
        var row=sql.Rows($"""
            SELECT s.external,m.outgoing,m.sender,m.body FROM seat_seen s JOIN as_room_message m ON m.id=s.message
            WHERE s.room=$p0 AND m.room=s.room AND s.message=$p1 AND {VisibleSender} AND NOT {SeatChanges.IsRevoked}
            """,r=>new Quote(r.GetString(0),r.GetBoolean(1),r.GetString(2),r.GetString(3)),link.Id,message).SingleOrDefault();
        if(row==null || QuoteKey(link.Jid,row.Id,row.Outgoing,row.Text) is not {} key)throw Changed();
        return row with {Id=key};
    }

    internal static bool CanReceiveFile(ModuleDb sql,int room,string external,string sender)=>
        sender.StartsWith('+') && sql.Id("""
            SELECT NOT EXISTS(SELECT 1 FROM seat_seen WHERE room=$p0 AND external=$p1)
               AND NOT EXISTS(SELECT 1 FROM crm_excluded WHERE phone IN ($p2,$p3))
            """,room,external,sender,sender[1..])==1;

    static InvalidOperationException Changed()=>new("席位、群聊或消息已有变化，请刷新后重新核对。");

    static void RequireSeat(ModuleDb sql,Seat seat)
    {
        if(seat.Role is not ("support" or "vip") || seat.Generation!=Maintenance.Generation(sql,seat.Account))throw Changed();
        Maintenance.RequireReceiver(sql,seat.Account,seat.Role);
    }

    internal static int Bind(ModuleDb sql,Seat seat,WahaClient.GroupHeader group,int room=0,string expectedName="")
    {
        RequireSeat(sql,seat);
        if(!GroupsCatalog.GroupId(group.group) || group.title.Length is 0 or >120 || group.title.Any(char.IsControl))
            throw new ArgumentException("请重新选择群聊。");
        int known=(int)sql.Id("SELECT room FROM seat_link WHERE account=$p0 AND generation=$p1 AND jid=$p2",
            seat.Account,seat.Generation,group.group);
        if(room!=0 && (known!=0 && room!=known || sql.Id("""
            SELECT 1 FROM as_room WHERE id=$p0 AND account=$p1 AND generation=$p2 AND name=$p3
            """,room,seat.Account,seat.Generation,expectedName)!=1))throw Changed();
        if(known!=0)
        {
            sql.Exec("UPDATE seat_link SET title=$p1 WHERE room=$p0 AND title<>$p1",known,group.title);
            return known;
        }
        if(room==0)
        {
            // as_room has a legacy unique local name. A collision must never attach
            // the online group to a manually created conversation.
            int Create(string name)=>(int)sql.Id("""
                INSERT INTO as_room(account,generation,name) VALUES($p0,$p1,$p2)
                ON CONFLICT(account,generation,name) DO NOTHING RETURNING id
                """,seat.Account,seat.Generation,name);
            room=Create(group.title);
            if(room==0)room=Create(group.group);
            if(room==0)room=Create(group.group+" · "+Guid.NewGuid().ToString("N")[..8]);
        }
        if(room==0 || sql.Exec("""
            INSERT INTO seat_link(room,account,generation,jid,title) VALUES($p0,$p1,$p2,$p3,$p4)
            ON CONFLICT(room) DO NOTHING
            """,room,seat.Account,seat.Generation,group.group,group.title)!=1)throw Changed();
        return room;
    }

    internal static Link Read(ModuleDb sql,Seat seat,int id)
    {
        RequireSeat(sql,seat);
        return sql.Rows("""
            SELECT l.jid,l.title,l.edge,l.full_at FROM seat_link l
            JOIN as_room r ON r.id=l.room AND r.account=l.account AND r.generation=l.generation
            WHERE l.room=$p0 AND l.account=$p1 AND l.generation=$p2
            """,r=>new Link(id,r.GetString(0),r.GetString(1),r.GetString(2),r.GetInt64(3)),id,seat.Account,seat.Generation)
            .SingleOrDefault()??throw Changed();
    }

    // Keep partial member evidence outside the existing platform status range.
    // A whole-message delivery/read status has priority over one recipient's receipt.
    internal const int MemberReceived=5,MemberRead=6;
    internal static int DirectAck(int status)=>status switch { 2=>MemberReceived, 3 or 4=>MemberRead, _=>status };
    internal static int UpdateAck(ModuleDb sql,int room,string external,int ack)
    {
        int changed=sql.Exec($"""
        UPDATE seat_seen SET ack=$p2 WHERE room=$p0 AND external=$p1
            AND EXISTS (SELECT 1 FROM as_room_message WHERE id=seat_seen.message AND outgoing=1)
            AND (ack IS NULL OR ($p2=-1 AND ack IN (0,1)) OR
                (ack=0 AND $p2=1) OR (ack<=1 AND $p2>=2) OR (ack BETWEEN 2 AND 4 AND $p2 BETWEEN ack+1 AND 4) OR
                (ack IN ({MemberReceived},{MemberRead}) AND $p2 BETWEEN 2 AND 4) OR
                (ack={MemberReceived} AND $p2={MemberRead}))
            AND ack IS NOT $p2
        """,room,external,ack);
        if(changed>0 && ack>0)
        {
            ConfirmEcho(sql,room,external);
            Assistant.ResolveGroupQuote(sql,room,external);
        }
        return changed;
    }

    // Either the echo or the receipt can arrive first, even after a restart.
    // The room, sender, current seat generation, device id, text and positive
    // stored ACK must all agree. Never infer success from repeated words.
    static void ConfirmEcho(ModuleDb sql,int room,string external)
    {
        if(!Guid.TryParseExact(external.AsSpan(external.LastIndexOf('_')+1),"N",out _))return;
        var row=sql.Rows("""
            SELECT d.operation,d.digest,s.message,m.body,r.draft,l.account,l.generation,a.role
            FROM seat_delivery d INDEXED BY seat_pending
            JOIN seat_link l ON l.room=d.room
            JOIN as_room r ON r.id=l.room AND r.account=l.account AND r.generation=l.generation
            JOIN maintenance_account a ON a.code=l.account AND a.generation=l.generation
            JOIN seat_seen s ON s.room=l.room AND s.external=$p1 AND s.ack BETWEEN 1 AND 6
            JOIN as_room_message m ON m.id=s.message AND m.room=l.room AND m.outgoing=1 AND m.sender=l.account
            WHERE d.room=$p0 AND d.phase IN ('sending','unknown') AND d.phase='unknown'
              AND a.role IN ('support','vip') AND a.enabled=1 AND a.scope='all' AND a.binding<>''
              AND d.digest NOT GLOB 'file:*' AND substr(d.operation,33,8)=':device:'
              AND s.external='true_'||l.jid||'_'||substr(d.operation,41,32)
              AND NOT EXISTS(SELECT 1 FROM seat_media WHERE message=s.message)
              AND NOT EXISTS(SELECT 1 FROM seat_delivery WHERE message=s.message)
            """,r=>new {op=r.GetString(0),digest=r.GetString(1),id=r.GetInt64(2),text=r.GetString(3),
                draft=r.GetString(4),account=r.GetString(5),generation=r.GetInt64(6),role=r.GetString(7)},
            room,external).SingleOrDefault();
        if(row==null || Hash(row.text)!=row.digest)return;
        sql.Exec("""
            UPDATE seat_delivery SET phase='sent',digest='',message=$p1,operation=substr(operation,1,32)
            WHERE operation=$p0 AND phase='unknown'
            """,row.op,row.id);
        if(row.op.EndsWith(":"+Hash(row.draft),StringComparison.Ordinal))
            sql.Exec("UPDATE as_room SET draft='' WHERE id=$p0 AND draft=$p1",room,row.draft);
        sql.Exec("""
            DELETE FROM ws_recovered_draft WHERE token=$p0 AND target=$p1 AND account=$p2 AND generation=$p3 AND kind=$p4
            """,row.op[..32],room,row.account,row.generation,row.role);
        sql.Log("核实群聊回复","已通过手机回显和平台回执确认上次群聊发送");
    }

    // seat_seen.quiet is an integer. 0 is live, 1 is quiet, 2 is quiet history.
    // 3 is a live gap recovery tied with the reconnect boundary. Like 0 it can
    // be unread and submit a visible receipt. Like 2 it sorts behind the live
    // preview on same-second ties. A linked-device read changes 3 to 2.
    internal const int Backfill=2,RecoveredTie=3;

    internal static (int added,int duplicate,int skipped) Save(ModuleDb sql,Seat seat,Link link,
        IEnumerable<WahaClient.RoomMessage> messages,long liveAfter,string? edge=null,long fullAt=0,bool backfill=false,
        Action<string>? onConflict=null,ISet<string>? incomingDuplicates=null,long? gapEnd=null)
    {
        if(Read(sql,seat,link.Id).Jid!=link.Jid)throw Changed();
        int added=0,duplicate=0,skipped=0;
        long latest=0;
        foreach(var row in messages.OrderBy(x=>x.At))
        {
            if(row.ReceiptOnly)
            {
                if(row.FromMe && row.Ack is int ack)UpdateAck(sql,link.Id,row.Id,ack);
                skipped++;
                continue;
            }
            string prefix=(row.FromMe?"true_":"false_")+link.Jid+"_";
            if(!row.Id.StartsWith(prefix,StringComparison.Ordinal) || row.Id.Length==prefix.Length ||
                row.At<=0 || row.Sender=="" || string.IsNullOrWhiteSpace(row.Body) || row.Body.Length>16000 || row.Body.Contains('\0'))
                throw Changed();
            if(!row.FromMe && row.Sender.StartsWith('+') &&
                sql.Id("SELECT 1 FROM crm_excluded WHERE phone IN ($p0,$p1) LIMIT 1",row.Sender,row.Sender[1..])!=0)
            {
                skipped++;
                continue;
            }
            string sender=row.FromMe?seat.Account:row.Sender;
            // The device stamps incoming notifications on a different clock from the
            // local grant. Bound skew to two minutes without widening history access.
            bool quiet=liveAfter==0 || row.At<liveAfter && (!row.Fresh || row.At<liveAfter-120);
            bool needsReply=!row.FromMe && !backfill && !quiet &&
                (row.MentionsMe || row.QuotedOwnId!="");
            var known=sql.Scalar("""
                SELECT CASE WHEN m.room<>$p0 OR m.outgoing<>$p2 THEN -1
                    WHEN m.sender=$p4 AND (m.body=$p3 OR EXISTS(
                        SELECT 1 FROM seat_media f WHERE f.message=m.id AND m.body='[附件] '||f.filename||char(10)||$p3)
                        -- The platform can replay the original after its edit or recall.
                        OR EXISTS(SELECT 1 FROM seat_change c WHERE c.message=m.id))
                    THEN 1 ELSE 0 END
                FROM seat_seen s JOIN as_room_message m ON m.id=s.message WHERE s.room=$p0 AND s.external=$p1
                """,link.Id,row.Id,row.FromMe,row.Body,sender);
            if(known!=null)
            {
                // Only receive jobs may isolate a conflicting replay. A send must never adopt
                // an unrelated echo, and a broken room/direction binding always fails closed.
                int match=Convert.ToInt32(known);
                if(match!=1)
                {
                    if(match<0 || onConflict==null)throw Changed();
                    onConflict(row.Id);
                    continue;
                }
                if(row.FromMe && row.Ack is >=-1 and <=MemberRead)UpdateAck(sql,link.Id,row.Id,row.Ack.Value);
                // A later live copy may be the first with verified metadata.
                // Do not promote a quiet archive, or re-open a completed task.
                if(needsReply)
                {
                    long original=sql.Id("""
                        SELECT message FROM seat_seen WHERE room=$p0 AND external=$p1 AND quiet IN (0,3)
                          AND NOT EXISTS(SELECT 1 FROM seat_change c WHERE c.message=seat_seen.message AND c.kind='revoke')
                        """,link.Id,row.Id);
                    if(original>0)Assistant.QueueGroupReply(sql,original,link.Id,link.Jid,row);
                }
                MessageReplies.SaveRoom(sql,link.Id,row.Id,row.ReplyTo);
                SeatMentions.Save(sql,link.Id,row.Id,row.Mentions);
                MessagePolls.SaveRoom(sql,link.Id,row.Id,row.Poll);
                if(!row.FromMe)incomingDuplicates?.Add(row.Id);
                duplicate++;
                continue;
            }
            var stamp=DateTimeOffset.FromUnixTimeSeconds(row.At).LocalDateTime.ToString("yyyy-MM-dd HH:mm:ss",CultureInfo.InvariantCulture);
            latest=sql.Id("""
                INSERT INTO as_room_message(room,outgoing,sender,body,stamp) VALUES($p0,$p1,$p2,$p3,$p4) RETURNING id
                """,link.Id,row.FromMe,sender,row.Body,stamp);
            int mode=backfill?Backfill:quiet?1:0;
            if(row.At==gapEnd)mode=quiet || row.FromMe?Backfill:RecoveredTie;
            sql.Exec("INSERT INTO seat_seen(room,external,message,ack,quiet) VALUES($p0,$p1,$p2,$p3,$p4)",
                link.Id,row.Id,latest,row.FromMe?row.Ack:null,mode);
            MessageReplies.SaveRoom(sql,link.Id,row.Id,row.ReplyTo);
            SeatMentions.Save(sql,link.Id,row.Id,row.Mentions);
            MessagePolls.SaveRoom(sql,link.Id,row.Id,row.Poll);
            if(row.Bytes!=null)
                sql.Exec("INSERT INTO seat_media(message,filename,attachment) VALUES($p0,$p1,$p2)",latest,row.Filename,row.Bytes);
            if(row.FromMe && row.Ack>0)ConfirmEcho(sql,link.Id,row.Id);
            if(row.FromMe)Assistant.ResolveGroupQuote(sql,link.Id,row.Id);
            else if(needsReply)
                Assistant.QueueGroupReply(sql,latest,link.Id,link.Jid,row);
            added++;
        }
        // Skip already quiet pages in subsequent inbox counts without reading past
        // a live notification, including one received before this historical page.
        if(latest!=0)sql.Exec($"UPDATE as_room AS r SET last_read=$p1 WHERE r.id=$p0 AND NOT EXISTS(SELECT 1 {Incoming})",
            link.Id,latest);
        if(edge!=null)sql.Exec("UPDATE seat_link SET edge=$p1,full_at=$p2 WHERE room=$p0",link.Id,edge,fullAt);
        return (added,duplicate,skipped);
    }

    // New arrival IDs and historical backfills can interleave. Only incoming live
    // records advance the unread count, even if an earlier page is saved later.
    const string Incoming = """
        FROM as_room_message i LEFT JOIN seat_seen s ON s.message=i.id
        WHERE i.room=r.id AND i.id>r.last_read AND i.outgoing=0 AND coalesce(s.quiet,0) IN (0,3)
        """;
    internal const string Unread = "(SELECT count(*) "+Incoming+")";
    internal const string Join = """

        LEFT JOIN seat_link l ON l.room=r.id
        LEFT JOIN seat_delivery d ON d.rowid=coalesce(
            (SELECT rowid FROM seat_delivery INDEXED BY seat_pending WHERE room=l.room AND phase IN ('sending','unknown') LIMIT 1),
            (SELECT rowid FROM seat_delivery WHERE room=l.room ORDER BY stamp DESC,rowid DESC LIMIT 1))

        """;
    internal static string Warning(string phase,string stamp,bool file,string originalFilename)=>phase switch {
        "unknown" or "sending" when file=>stamp+" 的附件"+(originalFilename==""?"":"「"+originalFilename.Split(':')[0]+"」")+
            "发送结果尚未确认。请先在手机核对，再重新选择原文件登记结果。",
        "unknown" or "sending"=>stamp+" 的发送结果尚未确认。请在手机核对后用原草稿登记结果。原稿被修改时，可在草稿副本里找回。",
        "failed"=>stamp+" 的请求未发出。请核对回复内容后重试。",
        _=>""
    };

    internal static string Hash(object input)=>Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(input)));

    // Preserve an in-flight original only if someone edits or clears it. Reuse the
    // encrypted, generation-scoped recovery list instead of retaining text in the outbox.
    internal static bool PreserveDraft(ModuleDb sql,int id,string draft)
    {
        if(draft=="")return false;
        return sql.Exec("""
            INSERT OR IGNORE INTO ws_recovered_draft(kind,target,account,customer,generation,token,body,stamp)
            SELECT a.role,r.id,r.account,0,r.generation,substr(d.operation,1,32),r.draft,datetime('now','localtime')
            FROM as_room r JOIN maintenance_account a ON r.account=a.code
            JOIN seat_delivery d ON d.room=r.id AND d.phase IN ('sending','unknown')
            WHERE r.id=$p0 AND (d.digest=$p1 OR substr(d.operation,-65)=':'||$p1)
            """,id,Hash(draft.Trim()))>0;
    }

    static void ClearDraft(ModuleDb sql,Outbound item,string operation)
    {
        if(item.Text=="")return;
        sql.Exec("UPDATE as_room SET draft='' WHERE id=$p0 AND draft=$p1",item.Id,item.Draft);
        sql.Exec("""
            DELETE FROM ws_recovered_draft WHERE token=$p0 AND target=$p1 AND kind=$p2 AND account=$p3 AND generation=$p4 AND body=$p5
            """,operation[..32],item.Id,item.Seat.Role,item.Seat.Account,item.Seat.Generation,item.Draft);
    }

    sealed record Approval(string Operation,string Fingerprint,long Expires);
    static readonly ConditionalWeakTable<SqliteConnection,Dictionary<Seat,Approval>> Approvals=new();

    internal static Outbound Prepare(SqliteConnection db,Seat seat,JsonElement args,bool begin=false,bool resolve=false,bool sendFiles=false,bool direct=false,
        bool mention=false,string phone="",IReadOnlySet<string>? members=null)
    {
        var approvals=Approvals.GetOrCreateValue(db);
        approvals.Remove(seat,out var approval);
        if(begin && (!args.Flag("confirm") || approval==null || approval.Expires<Environment.TickCount64 ||
            args.Text("operation",32)!=approval.Operation))throw new InvalidOperationException("发送确认已失效，请重新核对。");
        using var tx=db.BeginTransaction(deferred:!begin);
        var sql=new ModuleDb(db,tx);
        var link=Read(sql,seat,args.Int("id"));
        string draft=args.TryGetProperty("expectedDraft",out var field)?field.GetString()??"":"";
        bool attached=args.TryGetProperty("file",out var file) && file.ValueKind!=JsonValueKind.Null;
        if(attached && !sendFiles)throw new InvalidOperationException("请先为本次群聊连接授权逐条发送附件。");
        int quoteId=args.Int("quoteId");
        if(attached && quoteId!=0)throw new InvalidOperationException("群附件不能同时引用消息，请重新核对。");
        var replyTo=quoteId==0?null:Original(sql,link,quoteId);
        string text=attached?"":draft.Trim();
        int through=args.Int("through",-1);
        bool allowUnread=args.Flag("allowUnread");
        if(!attached && text=="" || draft.Length>16000 || draft.Contains('\0'))throw new ArgumentException("请填写群消息，最多 16,000 字。");
        // An explicit reply can refer to an older page, including an initially empty
        // room. Keep its anchor bound to the room and approval, never to last_read.
        string boundary=allowUnread
            ? "($p2=0 OR EXISTS(SELECT 1 FROM as_room_message WHERE room=r.id AND id=$p2))"
            : $"{Unread}=0 AND coalesce((SELECT max(id) FROM as_room_message WHERE room=r.id),0)=$p2";
        if(link.Jid!=args.Text("jid") || sql.Id($"""
            SELECT 1 FROM as_room r WHERE r.id=$p0 AND r.draft=$p1 AND {boundary}
            """,link.Id,draft,through)!=1)throw new InvalidOperationException(allowUnread
                ? "请重新核对群聊和草稿。" : "请读完最新消息并重新核对群聊和草稿。");
        string filename="";
        byte[]? bytes=null;
        if(attached)
        {
            if(file.ValueKind!=JsonValueKind.Object)throw new ArgumentException("请重新选择附件。");
            text=file.Text("caption",1024);
            if(text!="" && text!=draft.Trim())throw new ArgumentException("附件说明与当前草稿不同，请重新核对。");
            (filename,bytes)=Assistant.Attachment(file);
            if(!WahaClient.ValidMedia(bytes,filename.ToLowerInvariant()))
                throw new ArgumentException("文件内容和附件类型不符，请检查原文件。");
        }
        if(!resolve)
        {
            Workspace.CheckReply(sql,0,text);
            Workspace.CheckReply(sql,0,filename);
            if(replyTo!=null)Workspace.CheckReply(sql,0,replyTo.Text);
        }
        // The pending key depends only on the payload. Renaming or changing an unrelated
        // text draft cannot bypass a lost file receipt. The approval also binds the name.
        string digest=bytes==null?Hash(text):"file:"+Convert.ToHexString(SHA256.HashData(bytes));
        var prior=sql.Rows("""
            SELECT operation,stamp,substr(operation,34) FROM seat_delivery
            WHERE room=$p0 AND digest=$p1 AND phase IN ('sending','unknown')
            """,r=>new {key=r.GetString(0),stamp=r.GetString(1),name=r.GetString(2)},link.Id,digest).SingleOrDefault();
        // Checking an earlier result never addresses anyone again.
        var (mentions,unmatched)=mention && !attached && prior==null?SeatMentions.Find(sql,link.Id,text,phone,members):([],[]);
        string fingerprint=Hash(new {seat,mentions,link.Id,link.Jid,link.Title,draft,through,allowUnread,filename,digest,text,quoteId,replyTo,prior=prior?.key});
        var original=attached?prior?.name.Split(':',2):null;
        if(attached && original!=null)
        {
            // Manual verification describes the original attempt, never a freshly edited draft.
            text=original.Length==1?"":draft.Trim();
            if(original.Length==2 && Hash(text)!=original[1])
            {
                draft=sql.Scalar("""
                    SELECT body FROM ws_recovered_draft WHERE token=$p0 AND kind=$p1 AND account=$p2 AND target=$p3 AND generation=$p4
                    """,prior!.key[..32],seat.Role,seat.Account,link.Id,seat.Generation) as string??"";
                text=draft.Trim();
                if(Hash(text)!=original[1])throw new InvalidOperationException("请先将原附件说明恢复到回复草稿，再核对上次结果。");
            }
        }
        var item=new Outbound(seat,link.Id,link.Jid,link.Title,draft,text,
            begin?approval!.Operation:Guid.NewGuid().ToString("N"),prior?.stamp,digest,filename,bytes,original?[0]??"",replyTo) {
            Mentions=mentions,Unmatched=unmatched,
            MentionNames=begin || mentions.Length==0?[]:mentions.Select(SeatNotices.Names(sql)).OfType<object>().ToArray()};
        if(begin)
        {
            if(approval!.Fingerprint!=fingerprint)throw Changed();
            if(resolve)
            {
                string verified=args.Text("verified",10);
                if(prior==null || verified is not ("sent" or "failed"))
                    throw new InvalidOperationException("请先在手机核对上次群消息的发送结果。");
                long? message=null;
                if(verified=="sent" && attached)
                {
                    // This is a local observation. Never invent an external ID or an ACK.
                    string name=item.OriginalFilename==""?"原文件名未记录，本次选择 "+filename:item.OriginalFilename;
                    message=sql.Id("""
                        INSERT INTO as_room_message(room,outgoing,sender,body,stamp)
                        VALUES($p0,1,$p1,$p2,datetime('now','localtime')) RETURNING id
                        """,item.Id,seat.Account,FileBody(name,text));
                }
                sql.Exec("""
                    UPDATE seat_delivery SET phase=$p1,digest='',operation=substr(operation,1,32),message=$p2
                    WHERE operation=$p0
                    """,prior.key,verified=="sent"?"checked_sent":"checked_failed",message);
                if(verified=="sent")ClearDraft(sql,item,prior.key);
                sql.Log("人工核对群消息",verified=="sent"?"手机显示已发出，非平台回执":"手机确认未发出，保留草稿");
            }
            else
            {
                if(prior!=null)throw new InvalidOperationException("发送结果尚未确认，已阻止重发。请在手机核对。");
                if(direct && !attached && replyTo==null)
                    item=item with {Submission=Guid.NewGuid().ToString("N").ToUpperInvariant()};
                sql.Exec("INSERT INTO seat_delivery(operation,room,digest,phase) VALUES($p0,$p1,$p2,'sending')",
                    item.PendingKey,item.Id,digest);
            }
        }
        tx.Commit();
        if(!begin)approvals[seat]=new(item.Operation,fingerprint,Environment.TickCount64+120_000);
        return item;
    }

    internal static void Finish(SqliteConnection db,Outbound item,string phase,WahaClient.Sent? result=null)
    {
        if(phase is not ("sent" or "unknown" or "failed"))throw new ArgumentException("发送结果无效。");
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        if(sql.Exec("""
            UPDATE seat_delivery SET phase=$p1,digest=CASE WHEN $p1='unknown' THEN digest ELSE '' END,
                operation=CASE WHEN $p1='unknown' THEN operation ELSE $p4 END
            WHERE operation=$p0 AND phase='sending' AND room=$p2 AND digest=$p3
            """,item.PendingKey,phase,item.Id,item.Digest,item.Operation)!=1)throw Changed();
        if(phase=="sent")
        {
            if(result==null || result.Ack==-1)throw Changed();
            // If a poll won the race, use that same message and retain its newer receipt.
            var link=new Link(item.Id,item.Jid,item.Title,"",0);
            Save(sql,item.Seat,link,[new(result.Id,item.Body,true,result.At,item.Seat.Account,result.Ack,ReplyTo:item.ReplyTo?.Id??"",
                Mentions:SeatMentions.Sent(item.Mentions))],0);
            sql.Exec("""
                UPDATE seat_delivery SET message=(SELECT message FROM seat_seen WHERE room=$p1 AND external=$p2)
                WHERE operation=$p0
                """,item.Operation,item.Id,result.Id);
            // Show the sent file in its bubble. A poll that won the race has only its name.
            if(item.Bytes!=null)
                sql.Exec("""
                    INSERT OR IGNORE INTO seat_media(message,filename,attachment)
                    SELECT message,$p2,$p3 FROM seat_seen WHERE room=$p0 AND external=$p1
                    """,item.Id,result.Id,item.Filename,item.Bytes);
            ClearDraft(sql,item,item.Operation);
        }
        sql.Log("在线群聊回复",phase switch {
            "sent"=>"已提交，送达及阅读以平台回执为准","failed"=>"未发出，保留草稿",_=>"结果未确认，已阻止重复发送"
        });
        if(phase=="unknown" && item.Submission!=null)
            ConfirmEcho(sql,item.Id,WahaClient.RoomKey(item.Jid,true,item.Submission));
        tx.Commit();
    }
}
