using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Data.Sqlite;

namespace Nexus;

// Reactions, edits and recalls of stored group messages. A change never creates
// a message, and a recalled one keeps neither its words nor its file.
internal static class SeatChanges
{
    internal const string Schema = """
        CREATE TABLE IF NOT EXISTS seat_change(
            message INTEGER PRIMARY KEY REFERENCES as_room_message(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK(kind IN ('edit','revoke')), changed_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS seat_reaction(
            message INTEGER NOT NULL REFERENCES as_room_message(id) ON DELETE CASCADE, sender TEXT NOT NULL,
            emoji TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(message,sender)) WITHOUT ROWID;
        """;

    internal const string Revoked="[消息已撤回]";
    internal const string IsRevoked="EXISTS(SELECT 1 FROM seat_change WHERE message=m.id AND kind='revoke')";
    internal const string Kind="coalesce((SELECT kind FROM seat_change WHERE message=m.id),'')";
    // An excluded member's reaction stays hidden like their messages. NULL means none.
    internal const string Reactions = """
        (SELECT json_group_array(json_object('sender',x.sender,'emoji',x.emoji)) FROM
            (SELECT sender,emoji FROM seat_reaction WHERE message=m.id AND emoji<>''
              AND NOT EXISTS(SELECT 1 FROM crm_excluded WHERE phone IN (sender,substr(sender,2)))
            ORDER BY at) x)
        """;

    internal static JsonNode Read(SqliteDataReader row,int column)=>JsonNode.Parse(row.GetString(column))!;

    // Sender is this seat's account for a change made on its own phone. Phone is the
    // verified number behind an opaque sender, which is how files name their author.
    internal sealed record Change(string Key,bool Mine,string Sender,string Kind,string Text,long At,bool Admin=false,string Phone="")
    {
        public override string ToString()=>"群消息变更";
    }

    internal static Change? Parse(JsonElement packet,string phone,string account)
    {
        string key=DirectClient.PacketKey(packet,"id"),kind=DirectClient.WireText(packet,"change",10);
        string author=DirectClient.WireText(packet,"author",128);
        if(key=="" || !DirectClient.TryFlag(packet,"outgoing",out var mine) || !DirectClient.OptionalFlag(packet,"admin",out var admin) ||
            !packet.TryGetProperty("at",out var time) || time.ValueKind!=JsonValueKind.Number || !time.TryGetInt64(out var at))return null;
        string sender=mine && author=="我"?phone:WahaClient.RoomAuthor(author);
        if(sender=="" || (sender==phone)!=mine)return null;
        long limit=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+86400;
        string text="";
        if(kind=="react")
        {
            text=DirectClient.WireText(packet,"emoji",32);
            if(!DirectClient.ReactionTime(at) || !Workspace.ValidReaction(text))return null;
        }
        else if(at<1_230_768_000 || at>limit)return null;
        else if(kind=="edit")
        {
            text=packet.TryGetProperty("body",out var body) && body.ValueKind==JsonValueKind.String?body.GetString()!:"";
            if(string.IsNullOrWhiteSpace(text) || text.Length>16000 || text.Contains('\0'))return null;
        }
        else if(kind!="revoke")return null;
        string linked=mine || sender.StartsWith('+')?"":WahaClient.RoomAuthor(DirectClient.WireText(packet,"phone",128));
        if(linked!="" && (!linked.StartsWith('+') || linked==phone))return null;
        return new(key,mine,mine?account:sender,kind,text,at,admin,linked);
    }

    // The caller verified this seat and its current watch in the same transaction.
    internal static bool Apply(ModuleDb sql,int room,string jid,Change change)
    {
        string number=change.Mine?"":change.Sender.StartsWith('+')?change.Sender:change.Phone;
        if(number!="" && sql.Id("SELECT 1 FROM crm_excluded WHERE phone IN ($p0,$p1) LIMIT 1",number,number[1..])!=0)return false;
        var found=sql.Rows("""
            SELECT m.id,m.outgoing,m.sender,coalesce(c.kind,''),coalesce(c.changed_at,0),
                EXISTS(SELECT 1 FROM seat_media WHERE message=m.id)
            FROM seat_seen s JOIN as_room_message m ON m.id=s.message AND m.room=s.room
            LEFT JOIN seat_change c ON c.message=m.id
            WHERE s.room=$p0 AND s.external IN ($p1,$p2)
            """,r=>new {id=r.GetInt64(0),outgoing=r.GetBoolean(1),sender=r.GetString(2),kind=r.GetString(3),at=r.GetInt64(4),
                file=r.GetBoolean(5)},room,WahaClient.RoomKey(jid,true,change.Key),WahaClient.RoomKey(jid,false,change.Key));
        // One key must name one stored message. Never guess between two directions.
        if(found.Count!=1 || found[0] is not {kind:not "revoke"} target)return false;
        if(change.Kind=="react")
            return sql.Exec("""
                INSERT INTO seat_reaction(message,sender,emoji,at) VALUES($p0,$p1,$p2,$p3)
                ON CONFLICT(message,sender) DO UPDATE SET emoji=excluded.emoji,at=excluded.at WHERE excluded.at>at
                """,target.id,change.Sender,change.Text,change.At)>0;
        bool author=change.Mine?target.outgoing:!target.outgoing && (target.sender==change.Sender || change.Phone!="" && target.sender==change.Phone);
        if(change.Kind=="edit")
        {
            if(!author || target.file || change.At<=target.at)return false;
            sql.Exec("UPDATE as_room_message SET body=$p1 WHERE id=$p0",target.id,change.Text);
        }
        else
        {
            // Our phone and verified admins can also recall somebody else's message.
            if(!author && !change.Mine && !change.Admin)return false;
            sql.Exec("UPDATE as_room_message SET body=$p1 WHERE id=$p0",target.id,Revoked);
            foreach(var table in new[]{"seat_media","seat_reaction","seat_reply","seat_mention","seat_poll","seat_mark","seat_pin","as_group_quote"})
                sql.Exec($"DELETE FROM {table} WHERE message=$p0",target.id);
        }
        sql.Exec("""
            INSERT INTO seat_change(message,kind,changed_at) VALUES($p0,$p1,$p2)
            ON CONFLICT(message) DO UPDATE SET kind=excluded.kind,changed_at=excluded.changed_at
            """,target.id,change.Kind,change.At);
        return true;
    }

    internal sealed record Target(int Room,string Jid,string Title,int Message,string Key,bool Outgoing,string Sender,
        string Body,DateTime Stamp,bool File,string Mine)
    {
        internal bool Within(int minutes)=>Recent(Stamp,minutes);
        public override string ToString()=>"群消息变更";
    }

    internal const int EditMinutes=15,RevokeMinutes=2880;
    static bool Recent(DateTime stamp,int minutes)=>stamp<=DateTime.Now.AddMinutes(1) && stamp>DateTime.Now.AddMinutes(-minutes);
    internal static bool Recent(string stamp,int minutes)=>
        DateTime.TryParseExact(stamp,"yyyy-MM-dd HH:mm:ss",CultureInfo.InvariantCulture,DateTimeStyles.AssumeLocal,out var at) && Recent(at,minutes);

    // Only a message delivered by this seat's own device can be changed online.
    internal static Target Source(ModuleDb sql,SeatOnline.Link link,JsonElement args)
    {
        int id=args.Int("messageId");
        var row=sql.Rows($"""
            SELECT s.external,m.outgoing,m.sender,m.body,m.stamp,EXISTS(SELECT 1 FROM seat_media WHERE message=m.id),
                coalesce((SELECT emoji FROM seat_reaction x JOIN as_room r ON r.id=m.room WHERE x.message=m.id AND x.sender=r.account),'')
            FROM seat_seen s JOIN as_room_message m ON m.id=s.message
            WHERE s.room=$p0 AND m.room=s.room AND s.message=$p1 AND s.ack IS NOT -1 AND {SeatOnline.VisibleSender} AND NOT {IsRevoked}
            """,r=>new {external=r.GetString(0),outgoing=r.GetBoolean(1),sender=r.GetString(2),body=r.GetString(3),
                stamp=r.GetString(4),file=r.GetBoolean(5),mine=r.GetString(6)},link.Id,id).SingleOrDefault();
        var expected=args.TryGetProperty("expectedText",out var field) && field.ValueKind==JsonValueKind.String?field.GetString():null;
        if(row==null || row.body!=expected || DirectClient.ReferenceKey(row.external,link.Jid,row.outgoing,true) is not {} key ||
            !DateTime.TryParseExact(row.stamp,"yyyy-MM-dd HH:mm:ss",CultureInfo.InvariantCulture,DateTimeStyles.AssumeLocal,out var stamp))
            throw new InvalidOperationException("原消息已变化或来源未核实，请刷新后重试。");
        return new(link.Id,link.Jid,link.Title,id,key,row.outgoing,row.sender,row.body,stamp,row.file,row.mine);
    }
}

internal sealed partial class DeviceImport
{
    (string Operation,string Digest,long Expires) roomChangeApproval;

    // Repeating the same reaction, edit or recall cannot add a message, so an
    // unconfirmed result is reported without blocking the next attempt.
    object RoomChange(SqliteConnection db,Job job,string action,JsonElement args)
    {
        var approval=roomChangeApproval;
        roomChangeApproval=default;
        var sql=new ModuleDb(db);
        var (item,grant)=job.RoomChangeSource(sql,args);
        string kind=args.Text("change",10),text=args.Text("text",16000);
        PhonePins.State? pin=null;
        if(kind=="react")
        {
            if(!Workspace.ValidReaction(text) || text==item.Mine)
                throw new ArgumentException("请选择一个不同的表情，或移除自己的在线回应。");
        }
        else if(PhonePins.Is(kind))
        {
            if(PrivacyNotice(item.Body))throw new InvalidOperationException("这条消息不能为全群置顶，请在手机核对。");
            PhonePins.Check(kind,text);
            PhonePins.Allow(pin=PhonePins.Of(sql,true,item.Room,item.Message,item.Message),kind);
        }
        else if(kind is not ("edit" or "revoke") || kind=="revoke" && text!="")throw new ArgumentException("请重新选择编辑或撤回。");
        else if(!item.Outgoing)throw new InvalidOperationException("只能编辑或撤回本账号发出的群消息。");
        else if(!item.Within(kind=="edit"?SeatChanges.EditMinutes:SeatChanges.RevokeMinutes))
            throw new InvalidOperationException("已超出此操作的时间范围，请在手机核对。");
        else if(kind=="edit")
        {
            if(item.File || PrivacyNotice(item.Body))throw new InvalidOperationException("只能编辑文字消息。");
            if(text=="" || text==item.Body)throw new ArgumentException("请填写与原文不同的消息。");
            Workspace.CheckReply(sql,0,text);
            Assistant.CheckFilled(text);
        }
        string digest=SeatOnline.Hash(new {item,grant,kind,text,pin,job.Ticket,job.ApprovalVersion});
        if(action=="seat.changePrepare")
        {
            string token=Guid.NewGuid().ToString("N");
            roomChangeApproval=(token,digest,Environment.TickCount64+120_000);
            return new {operation=token,id=item.Room,item.Jid,item.Title,item.Body,item.Sender,item.Outgoing,text,previous=item.Mine,change=kind,phone=job.Phone,
                replaces=pin?.Replaces>0?sql.Scalar("SELECT substr(body,1,300) FROM as_room_message WHERE id=$p0",pin.Replaces) as string:null};
        }
        if(!args.Flag("confirm") || approval.Digest!=digest || approval.Operation!=args.Text("operation",32) ||
            approval.Expires<Environment.TickCount64)
            throw new InvalidOperationException("消息、群聊或授权已变化，或确认已过期。请重新核对。");
        StartTransfer(job,approval.Operation,()=>job.SubmitRoomChange(item,kind,text),
            (connection,phase,result)=>job.FinishRoomChange(connection,item,kind,text,phase,result),item.Room);
        return new {operation=approval.Operation,phase="sending",error=""};
    }

    sealed partial class Job
    {
        internal (SeatChanges.Target Item,string Grant) RoomChangeSource(ModuleDb sql,JsonElement args)
        {
            var state=rooms??throw Changed();
            if(direct?.Engine!=DirectClient.Primary)throw new InvalidOperationException("编辑、撤回或回应群消息请使用设备直连。");
            if(Sending!=null)throw new InvalidOperationException("此账号有一条消息正在发送，请等待结果。");
            if(!Ready(state) || phase is not ("waiting" or "syncing" or "online") ||
                !state.Watching.TryGetValue(args.Int("id"),out var grant) || !HasRoomText(grant))throw Changed();
            return (SeatChanges.Source(sql,SeatOnline.Read(sql,state.Seat,grant.Id),args),grant.Token);
        }

        internal Task<WahaClient.Sent> SubmitRoomChange(SeatChanges.Target item,string kind,string text)
        {
            var state=rooms!;
            return direct!.ChangeRoomMessage(state.Connection,state.Watching[item.Room].Token,item,kind,text,cancelSend.Token);
        }

        internal void FinishRoomChange(SqliteConnection db,SeatChanges.Target item,string kind,string text,string phase,WahaClient.Sent? result)
        {
            using var tx=db.BeginTransaction();
            var sql=new ModuleDb(db,tx);
            if(phase=="sent")
            {
                var link=SeatOnline.Read(sql,rooms!.Seat,item.Room);
                if(link.Jid!=item.Jid || result?.Id!=WahaClient.RoomKey(item.Jid,item.Outgoing,item.Key))throw Changed();
                if(!PhonePins.Is(kind))SeatChanges.Apply(sql,item.Room,item.Jid,new(item.Key,true,Account,kind,text,result.At));
                // A recall in the meantime has already taken the pin off.
                else if(sql.Id($"SELECT 1 FROM as_room_message m WHERE m.id=$p0 AND m.room=$p1 AND NOT {SeatChanges.IsRevoked}",item.Message,item.Room)==1)
                    PhonePins.Save(sql,true,item.Message,"me",result.At,PhonePins.Seconds(text));
            }
            sql.Log(kind switch {"edit"=>"在线编辑群消息","pin"=>"为全群置顶消息","unpin"=>"为全群取消置顶","react"=>text==""?"移除群消息回应":"在线回应群消息",_=>"在线撤回群消息"},
                Account+" · 群 #"+item.Room+" · "+phase switch {"sent"=>"平台已确认","failed"=>"未提交",_=>"结果未知，请在手机核对"});
            tx.Commit();
        }
    }
}
