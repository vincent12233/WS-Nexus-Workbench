using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

public static partial class Workspace
{
    // Copy one message into another conversation's empty draft. Nothing leaves this
    // computer here: the target keeps its own grant, preview and recipient checks.
    internal static object Forward(SqliteConnection db,JsonElement args)
    {
        string role=Text(args,"role",20),account=Text(args,"account",30);
        if(role is not ("assistant" or "third") || !args.TryGetProperty("target",out var to) || to.ValueKind!=JsonValueKind.Object ||
            args.EnumerateObject().Any(p=>p.Name is not ("role" or "account" or "generation" or "threadId" or "customerId" or
                "phone" or "messageId" or "expectedText" or "expectedName" or "waiting" or "target")))
            throw new ArgumentException("请重新选择要转发的消息和会话。");
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        bool waiting=Flag(args,"waiting");
        int thread=Number(args,"threadId"),target=Number(to,"threadId"),id=Number(args,"messageId");
        string peer=Text(to,"phone",24);
        // The account, role and generation come from the source alone, so a target can never belong to another sender.
        var recipient=JsonSerializer.SerializeToElement(new {role,account,generation=Number(args,"generation",-1),
            threadId=target,customerId=Number(to,"customerId")});
        string phone=Text(args,"phone",24);
        // An unfiled chat has no thread yet. Its number must still be unmatched and within this account's approved scope.
        bool owned=waiting?thread==0 && Number(args,"customerId")==0 && WaitingRecipient(sql,account,phone,Number(args,"generation",-1),media:false):
            target!=thread && DirectFileOwner(sql,args,phone);
        if(!owned || !DirectFileOwner(sql,recipient,peer))throw Changed();
        if(!waiting)
        {
            RequireIdentity(sql,args);
            RequireWritable(sql,thread);
        }
        RequireWritable(sql,target);
        if(role=="third")RequireThirdRecipient(sql,recipient,peer);

        // Recalled, cleared and limited messages have no text or file of their own to pass on.
        var source=sql.Rows(waiting?"""
            SELECT p.body,coalesce(f.filename,''),f.attachment FROM as_pending p LEFT JOIN wa_waiting_media f ON f.pending=p.id
            WHERE p.id=$p0 AND p.account=$p1 AND p.phone=$p2 AND p.message IS NULL
              AND NOT EXISTS(SELECT 1 FROM wa_change WHERE pending=p.id AND (kind='revoke' OR preserved=1))
            """:"""
            SELECT m.body,coalesce(a.filename,''),a.attachment FROM ws_message m LEFT JOIN as_meta a ON a.message=m.id
            WHERE m.id=$p0 AND m.thread=$p1 AND NOT EXISTS(SELECT 1 FROM maintenance_cleared WHERE message=m.id)
              AND NOT EXISTS(SELECT 1 FROM as_pending p JOIN wa_change v ON v.pending=p.id
                  WHERE p.message=m.id AND (v.kind='revoke' OR v.preserved=1))
            """,r=>(body:r.GetString(0),name:r.GetString(1),bytes:r.IsDBNull(2)?null:(byte[])r[2]),[id,..waiting?new object[]{account,phone}:[thread]]).SingleOrDefault();
        if(source.body==null || source.body!=Text(args,"expectedText",16000,multiline:true) || source.name!=Text(args,"expectedName",160) ||
            DeviceImport.PrivacyNotice(source.body))
            throw new InvalidOperationException("原消息已变化或不能转发，请重新选择。");
        string text=ForwardText(source.body,source.name);
        bool file=source.name!="";
        if(file)
        {
            CheckDirectFile(source.name,source.bytes);
            if(!Assistant.CanReceiveMedia(sql,account,peer))throw new InvalidOperationException("请先在账号管理为此账号开启媒体附件。");
        }

        if(sql.Exec($"""
            UPDATE ws_thread SET draft=$p1 WHERE id=$p0 AND draft=''
              AND NOT EXISTS(SELECT 1 FROM as_draft_file WHERE thread=$p0)
              AND NOT EXISTS(SELECT 1 FROM wa_delivery WHERE thread=$p0 AND phase IN ('sending','unknown') AND digest NOT GLOB 'change:*')
              AND customer IN (SELECT c.id FROM ws_customer c WHERE c.version=$p2 AND {Assistant.EligiblePhone})
            """,target,text,Number(to,"version"))!=1)
            throw new InvalidOperationException("该会话已有草稿、有待确认的发送，或客户资料已变化。请先处理后再转发。");
        if(file)sql.Exec("""
            INSERT INTO as_draft_file(thread,filename,attachment,token) VALUES($p0,$p1,$p2,lower(hex(randomblob(16))))
            """,target,source.name,source.bytes!);
        sql.Log("转发到草稿",(role=="third"?"三方 ":"助理 ")+account+" · "+(file?"附件":"文字")+"，未发送",target);
        tx.Commit();
        return new {threadId=target};
    }

    // The caller has checked both groups against the live connection. A group draft holds text only,
    // so the workbench adds the file itself once the target group allows attachments.
    internal static object ForwardRoom(SqliteConnection db,JsonElement args,int target)
    {
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        var source=sql.Rows($"""
            SELECT m.body,coalesce(f.filename,''),f.attachment FROM seat_seen s JOIN as_room_message m ON m.id=s.message
            LEFT JOIN seat_media f ON f.message=m.id
            WHERE m.id=$p0 AND m.room=$p1 AND s.room=m.room AND {SeatOnline.VisibleSender} AND NOT {SeatChanges.IsRevoked}
            """,r=>(body:r.GetString(0),name:r.GetString(1),bytes:r.IsDBNull(2)?null:(byte[])r[2]),
            Number(args,"messageId"),Number(args,"id")).SingleOrDefault();
        if(source.body==null || source.body!=Text(args,"expectedText",17000,multiline:true) || source.name!=Text(args,"expectedName",160) ||
            DeviceImport.PrivacyNotice(source.body))
            throw new InvalidOperationException("原消息已变化或不能转发，请重新选择。");
        string text=ForwardText(source.body,source.name);
        bool file=source.name!="";
        if(file)
        {
            CheckDirectFile(source.name,source.bytes);
            Assistant.CheckAttachment(source.name,source.bytes!);
        }
        if(sql.Exec("""
            UPDATE as_room SET draft=$p1 WHERE id=$p0 AND draft=''
              AND NOT EXISTS(SELECT 1 FROM seat_delivery WHERE room=$p0 AND phase IN ('sending','unknown'))
            """,target,text)!=1)
            throw new InvalidOperationException("该群已有草稿或有待确认的发送。请先处理后再转发。");
        sql.Log("转发到草稿",(Text(args,"role",20)=="vip"?"VIP ":"客服 ")+Text(args,"account",30)+" · 群 #"+target+" · "+(file?"附件":"文字")+"，未发送");
        tx.Commit();
        return new {id=target,filename=source.name};
    }

    // A stored file keeps its name in the body. Only the caption belongs in the next draft.
    static string ForwardText(string body,string file)
    {
        string text=body.Trim(),marker="[附件] "+file;
        if(file!="")
        {
            text=text==marker || text=="[附件]"?"":text.StartsWith(marker+"\n",StringComparison.Ordinal)?text[(marker.Length+1)..].Trim():text;
            if(text.Length>1024)throw new InvalidOperationException("附件说明最多 1024 个字符，无法转发。");
        }
        else if(text=="")throw new InvalidOperationException("这条消息没有可转发的内容。");
        else if(text.Length>16000)throw new InvalidOperationException("消息超过 16,000 字，无法转发。");
        return text;
    }
}
