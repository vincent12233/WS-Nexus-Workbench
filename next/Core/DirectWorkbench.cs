using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

// Keep each role's interactive send grants separate from receive-only jobs.
internal static class DirectWorkbench
{
    internal const string Restricted="当前工作台不支持此操作。请检查账号、连接和会话。";
    internal const string Restart="已选择新的聊天方式。请完全退出后重新打开，或在工作区设置中取消切换。";
    internal const string NoChrome="当前工作台不使用 Chrome 聊天窗口。";

    internal static object? Enforce(SqliteConnection db,DeviceImport device,string action,ref JsonElement args,bool restarting)
    {
        if(action.StartsWith("web.",StringComparison.Ordinal) || action.StartsWith("cache.",StringComparison.Ordinal))
            throw new InvalidOperationException(NoChrome);
        if(action=="device.list")return device.ListDevices(db,!restarting);
        if(action=="workbench.groupInfo")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return device.GroupInfo(db,args);
        }
        if(action=="workbench.groupEdit")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return device.GroupEdit(db,args);
        }
        if(action=="workbench.self")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return device.OwnProfile(db,args);
        }
        if(action=="workbench.selfEdit")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return device.SelfEdit(db,args);
        }
        if(action=="workbench.card")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return device.ChatCard(db,args);
        }
        if(action=="workbench.newChat")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return device.NewChat(db,args);
        }
        if(action=="workbench.presence")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return device.PeerPresence(db,args);
        }
        if(action=="workbench.preferences")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return device.Preferences(db,args);
        }
        if(action=="assistant.room" && args.Text("op")=="read" ||
            action=="assistant.waitingRead" && args.Text("role")=="assistant")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return ReadInboxPage(db,device,action,args);
        }
        if(action is "seat.enableText" or "seat.prepare" or "seat.send" or "seat.resolve" or "seat.changePrepare" or "seat.changeStart" ||
            action=="assistant.room" && args.Text("op")=="draft" && args.Text("role") is "support" or "vip")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return device.WorkbenchRoom(db,action,args);
        }
        if(action=="assistant.room" && args.Text("op") is "star" or "pin")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            // Local marks only. Assistant validates the binding, the room and the message in its transaction.
            return null;
        }
        if(action=="workbench.mark")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return PrivateMarks.Set(db,args);
        }
        if(action=="workbench.forward")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return args.Text("role",20) is "support" or "vip"?device.ForwardRoom(db,args):Workspace.Forward(db,args);
        }
        if(action=="workbench.fileContact")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return device.FileContact(db,args);
        }
        if(action is "send.prepare" or "send.start" or "send.resolve" or "send.available" or "device.enableSend"
            or "workspace.draft" or "workspace.read" or "assistant.waitingDraft" or "assistant.waitingRead"
            && args.Text("role",20)=="third")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return device.WorkbenchThird(db,action,args);
        }
        if((action=="assistant.waitingDraft" ||
            action is "device.enableSend" or "send.prepare" or "send.start" or "send.resolve" or "send.available"
            && args.Flag("waiting")) && args.Text("role",20)=="assistant")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return device.WorkbenchWaiting(db,action,args);
        }
        if(action=="assistant.file" && args.Flag("draft"))
        {
            if(args.Flag("remove") && restarting)throw new InvalidOperationException(Restart);
            return Workspace.DirectDraftFile(db,args,attach:false);
        }
        if(action=="assistant.file" && args.Flag("remove"))throw new InvalidOperationException(Restricted);
        if(action=="workspace.attachDraft" || action=="device.enableSend" && args.Flag("sendFiles"))
        {
            if(restarting)throw new InvalidOperationException(Restart);
            return device.WorkbenchFiles(db,args,grant:action=="device.enableSend");
        }
        if(action is "send.prepare" or "send.start" or "send.resolve" or "send.available" or "device.enableSend")
        {
            bool check=action=="send.available";
            bool grant=action=="device.enableSend";
            var account=args.Text("account",30);
            var peer=args.Text(grant || check?"peer":"phone",24);
            bool permitted=!restarting && args.Text("role",20,"assistant")=="assistant" && !args.Flag("waiting") &&
                (!(check || grant) || args.Text("expectedFile",32)=="") && !args.Flag("sendFiles") && !args.Flag("autoRead") &&
                !args.TryGetProperty("data",out _) && !args.TryGetProperty("filename",out _) &&
                (grant || check || args.Int("threadId")>0 && args.Int("customerId")>0 && args.Text("expectedSender",24)!="") &&
                device.HasDirectAssistant(account,grant?args.Text("ticket",40):null) &&
                new ModuleDb(db).Id("""
                  SELECT 1 FROM ws_thread t JOIN ws_customer c ON c.id=t.customer
                  WHERE t.account=$p0 AND c.phone=$p1 AND c.archived=0 LIMIT 1
                  """,account,peer)==1;
            if(permitted)return grant || check?null:device.WorkbenchSend(db,action,args);
            var reason=restarting?Restart:Restricted;
            if(check)return new {available=false,phone="",reason};
            throw new InvalidOperationException(reason);
        }
        if(action is "send.changeStatus" or "send.changePrepare" or "send.changeStart" or "send.changeResolve")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            if(args.Text("role",20)=="third")return device.WorkbenchThirdChange(db,action,args);
            // Phone reads follow the single switch in settings, never a message menu.
            if(args.Text("role",20,"assistant")!="assistant" || args.Flag("waiting") || args.Text("change",20)=="read" ||
                !device.HasDirectAssistant(args.Text("account",30),null))
                throw new InvalidOperationException(Restricted);
            return null;
        }
        if(action is "workspace.draft" or "workspace.read")
        {
            if(args.Text("role",20,"assistant")!="assistant" || new ModuleDb(db).Id("""
                SELECT 1 FROM ws_thread t JOIN maintenance_account a ON t.account=a.code
                WHERE t.id=$p0 AND a.role='assistant' AND a.enabled=1 AND a.binding<>''
                  AND ($p1='' OR a.code=$p1) AND ($p2 IS NULL OR a.generation=$p2)
                """,args.Int("threadId"),args.Text("account",30),
                args.TryGetProperty("generation",out _)?args.Int("generation",-1):null)!=1)
                throw new InvalidOperationException(Restricted);
            if(action=="workspace.read")
            {
                using var tx=db.BeginTransaction();
                var page=args;
                Action? submit=null;
                var local=Workspace.ReadVisible(db,tx,page,false,()=>{
                    if(!restarting)submit=device.CaptureRead(new ModuleDb(db,tx),page);
                });
                tx.Commit();
                submit?.Invoke();
                return local;
            }
            if(args.Text("expectedFile",32) is {Length:>0} token)
                Workspace.RequireMutableFile(new ModuleDb(db),args.Int("threadId"),token);
            return null;
        }
        if(action=="workspace.manageChat")
        {
            if(restarting)throw new InvalidOperationException(Restart);
            // Local flags only. Workspace validates the binding and conversation in its transaction.
            return null;
        }
        if(action is "workspace.recovery" or "assistant.inlineTranslation")return null;
        // Keep legacy chat mutation commands closed until explicitly supported.
        args=ChromeCapture.Enforce(action,args,Restricted);
        return null;
    }

    static object ReadInboxPage(SqliteConnection db,DeviceImport device,string action,JsonElement args)
    {
        if(args.TryGetProperty("readTicket",out _) && args.Int("readRevision")<=0 || !args.TryGetProperty("visible",out var visible) ||
            visible.ValueKind!=JsonValueKind.Array || visible.GetArrayLength() is <1 or >50 ||
            visible.EnumerateArray().Any(n=>n.ValueKind!=JsonValueKind.Number || !n.TryGetInt32(out int i) || i<=0))
            throw new InvalidOperationException(Restricted);
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        string account=args.Text("account",30),role=args.Text("role");
        int generation=args.Int("generation",-1);
        if(sql.Id("""
            SELECT 1 FROM maintenance_account WHERE code=$p0 AND role=$p1 AND generation=$p2
              AND enabled=1 AND binding<>'' AND transport<>'deleted'
            """,account,role,generation)!=1)throw new InvalidOperationException(Restricted);
        Action? submit=null;
        if(action=="assistant.waitingRead")
        {
            var result=Workspace.WaitingRead(sql,args,()=>submit=device.CaptureRead(sql,args,waiting:true));
            tx.Commit();
            submit?.Invoke();
            return result;
        }
        // A room has a single arrival-order cursor. A partial or stale page must
        // never advance it past a message absent from the displayed page.
        var ids=visible.EnumerateArray().Select(v=>v.GetInt32()).Order().ToArray();
        int room=args.Int("id"),last=args.Int("last");
        var pending=sql.Rows("""
            SELECT m.id FROM as_room r JOIN as_room_message m ON m.room=r.id
            LEFT JOIN seat_seen s ON s.message=m.id
            WHERE r.id=$p0 AND r.account=$p1 AND r.generation=$p2 AND m.id>r.last_read AND m.id<=$p3
              AND m.outgoing=0 AND coalesce(s.quiet,0) IN (0,3) ORDER BY m.id LIMIT 51
            """,r=>r.GetInt32(0),room,account,generation,last);
        if(last!=ids[^1] || !ids.SequenceEqual(pending))throw new InvalidOperationException(Restricted);
        var marked=Assistant.Room(sql,args,()=>submit=device.CaptureRead(sql,args,room:true));
        tx.Commit();
        submit?.Invoke();
        return marked;
    }
}

public static partial class Workspace
{
    // A restore disables the receiver, but the still-bound owner may read the
    // local draft. Never relax the owner or generation checks for a preview.
    internal static bool DirectFileOwner(ModuleDb sql,JsonElement args,string peer,bool preview=false)=>sql.Id("""
        SELECT 1 FROM ws_thread t JOIN ws_customer c ON t.customer=c.id
        JOIN maintenance_account a ON a.code=t.account
        WHERE t.id=$p0 AND t.customer=$p1 AND t.account=$p2 AND a.generation=$p3 AND c.phone=$p4
          AND a.role=$p6 AND a.role IN ('assistant','third') AND (a.enabled=1 OR $p5) AND a.binding<>'' AND c.archived=0
        """,args.Int("threadId"),args.Int("customerId"),args.Text("account",30),args.Int("generation",-1),peer,preview,args.Text("role",20))==1;

    internal static void CheckDirectFile(string name,byte[]? bytes)
    {
        if(bytes is not {Length:>0 and <=8388608} || !WahaClient.ValidMedia(bytes,name.ToLowerInvariant()))
            throw new ArgumentException("请检查附件格式和内容，单个文件最大 8 MiB。");
        WahaClient.Mime(name);
    }

    internal static void RequireMutableFile(ModuleDb sql,int thread,string token)
    {
        // A caption edit would change the duplicate digest. Keep the exact
        // file and caption available until the original operation is resolved.
        var pending=sql.Rows("""
            SELECT operation,digest FROM wa_delivery WHERE thread=$p0 AND phase IN ('sending','unknown')
                AND digest NOT GLOB 'change:*'
            """,r=>(operation:r.GetString(0),digest:r.GetString(1)),thread);
        if(pending.Count==0)return;
        // Interrupted submissions may still have their original GUID instead
        // of a device operation containing the file token.
        var digest=sql.Rows("""
            SELECT draft,attachment FROM ws_thread t JOIN as_draft_file f ON f.thread=t.id
            WHERE t.id=$p0 AND f.token=$p1
            """,r=>Digest(r.GetString(0).Trim(),(byte[])r[1]),thread,token).SingleOrDefault();
        if(pending.Any(p=>p.operation.EndsWith(":"+token,StringComparison.Ordinal) || p.digest==digest))
            throw new InvalidOperationException("附件发送结果未确认，请先到手机核对。");
    }

    internal static object DirectDraftFile(SqliteConnection db,JsonElement args,bool attach)
    {
        bool remove=args.Flag("remove");
        using var tx=db.BeginTransaction(deferred:!attach && !remove);
        var sql=new ModuleDb(db,tx);
        string peer=args.Text("phone",24),token=args.Text("expectedFile",32);
        int thread=args.Int("threadId");
        if(!DirectFileOwner(sql,args,peer,preview:!attach&&!remove) || args.Int("id")!=0 ||
            args.Flag("waiting") || (attach?remove || !Assistant.CanReceiveMedia(sql,args.Text("account",30),peer):
            !Guid.TryParseExact(token,"N",out _)))throw Changed();
        if((attach || remove) && args.Text("role",20)=="third")RequireThirdRecipient(sql,args,peer);
        object result;
        if(attach)result=new Session(db,tx).AttachDraft(args,workbench:true);
        else if(remove)
        {
            RequireWritable(sql,thread);
            RequireMutableFile(sql,thread,token);
            if(sql.Exec("""
                DELETE FROM as_draft_file WHERE thread=$p0 AND token=$p1 AND EXISTS(
                  SELECT 1 FROM ws_thread t JOIN ws_customer c ON t.customer=c.id WHERE t.id=$p0
                    AND c.version=$p2 AND coalesce(t.last_message,0)=$p3 AND t.draft=$p4)
                """,thread,token,args.Int("version",-1),args.Int("lastId",-1),Text(args,"expectedDraft",16000,multiline:true))!=1)
                throw new InvalidOperationException("草稿已改变或发送结果未确认，请重新核对。");
            result=new {removed=true};
        }
        else result=sql.Rows("SELECT filename,attachment FROM as_draft_file WHERE thread=$p0 AND token=$p1",
            r=>new {filename=r.GetString(0),data=(byte[])r[1]},thread,token).SingleOrDefault()??throw Changed();
        tx.Commit();
        return result;
    }
}

internal sealed partial class DeviceImport
{
    internal int ActiveTransfers=>jobs.Values.Count(j=>j.Sending!=null);
    internal void CancelWorkbenchPreview()=>approvedConnection=null;
    internal bool HasDirectAssistant(string account,string? ticket)=>jobs.Values.Any(j=>
        j.Account==account && j.Role=="assistant" && j.Primary && j.Background &&
        (ticket==null || j.Ticket==ticket));

    // An inbound device conversation, or a chat started by number, is sufficient. The CRM shortcut
    // remains separate: never create a customer to satisfy a send precondition.
    internal object WorkbenchWaiting(SqliteConnection db,string action,JsonElement args)
    {
        bool grant=action=="device.enableSend",check=action=="send.available",draft=action=="assistant.waitingDraft";
        bool attach=args.TryGetProperty("file",out _);
        if(args.Flag("autoRead") || args.Flag("sendFiles") && !grant || (attach || args.Flag("remove")) && !draft ||
            args.EnumerateObject().Any(p=>p.Name is "outgoingText" or "filename" or "data" or "readTicket" or "change" or "jid"))
            throw new InvalidOperationException(DirectWorkbench.Restricted);
        if(draft && !attach)return Workspace.PrivateLocal(db,action,args);
        string account=args.Text("account",30),peer=args.Text(grant||check?"peer":"phone",24);
        try
        {
            var job=Online(db,account,"assistant",peer,!grant);
            if(!job.PrivateOnline)throw Changed();
            if(check)
            {
                var sql=new ModuleDb(db);
                if(!Assistant.UnmatchedNumber(sql,peer) ||
                    !Workspace.WaitingOpen(sql,account,peer,Maintenance.Generation(sql,account),"assistant"))throw Changed();
                return new {available=true,phone=job.Phone,reason=""};
            }
            if(grant)
            {
                var sql=new ModuleDb(db);
                Workspace.RequireWaitingRecipient(sql,args,peer);
                if(args.Text("ticket",40)!=job.Ticket || args.Int("quoteId")!=0 || args.Text("expectedFile",32)!="")throw Changed();
                if(args.Flag("sendFiles"))
                {
                    if(!Assistant.CanReceiveMedia(sql,account,peer))throw Changed();
                    job.EnablePrivateFiles(db,args);
                }
                else job.EnableSend(db,args);
                approvedConnection=null;
                revision++;
                return job.Progress();
            }
            if(args.Text("connection",40)!=job.Ticket || args.Int("approval",-1)!=job.ApprovalVersion ||
                args.Text("expectedSender",24)!=job.Phone)throw Changed();
            if(attach)
            {
                if(!job.PrivateFilesGranted || args.Int("quoteId")!=0 ||
                    !Assistant.CanReceiveMedia(new ModuleDb(db),account,peer))throw new InvalidOperationException(NeedFiles);
                return Workspace.PrivateLocal(db,action,args);
            }
            return WorkbenchSend(db,action,args);
        }
        catch(InvalidOperationException e) when(check){return new {available=false,phone="",reason=e.Message};}
    }

    internal object WorkbenchFiles(SqliteConnection db,JsonElement args,bool grant)
    {
        var account=args.Text("account",30);
        var peer=args.Text(grant?"peer":"phone",24);
        var sql=new ModuleDb(db);
        string role=args.Text("role",20);
        if(role is not ("assistant" or "third") || role=="third" && grant || args.Flag("waiting") || args.Flag("autoRead") ||
            args.Text("expectedFile",32)!="" || args.Int("quoteId")!=0 || args.TryGetProperty("outgoingText",out _) ||
            !Workspace.DirectFileOwner(sql,args,peer) || !Assistant.CanReceiveMedia(sql,account,peer))throw Changed();
        var job=Online(db,account,role,peer,!grant);
        if(grant)
        {
            job.EnablePrivateFiles(db,args);
            approvedConnection=null;
            revision++;
            return job.Progress();
        }
        if(args.Flag("sendFiles") || !job.PrivateFilesGranted || args.Text("expectedSender",24,job.Phone)!=job.Phone)
            throw new InvalidOperationException(NeedFiles);
        return Workspace.DirectDraftFile(db,args,attach:true);
    }

    const string NeedFiles="请核对本人号码和媒体接收权限，并为本次连接单独开启附件发送。";
    internal object WorkbenchSend(SqliteConnection db,string action,JsonElement args)=>SendAction(db,action,args,workbench:true);

    internal WorkbenchCapabilities WorkbenchStatus(SqliteConnection db,string account,string peer,bool translate,bool restarting)
    {
        try
        {
            var job=Online(db,account,"assistant",peer,false);
            string engine=job.Primary?DirectClient.Primary:job.Native?DirectClient.Native:"waha";
            string reason=restarting?DirectWorkbench.Restart:job.Primary?"":DirectWorkbench.Restricted;
            if(reason=="")
            {
                try { Online(db,account,"assistant",peer,true); }
                catch(InvalidOperationException e) { reason=e.Message; }
            }
            return new("direct",engine,reason==""?[]:[reason],CanReceive:true,CanSend:reason=="",
                CanHistory:job.Primary,CanTranslate:translate,CanProfile:!job.Native,CanQuote:reason=="",
                CanSendFiles:reason=="" && job.PrivateFilesGranted && Assistant.CanReceiveMedia(new ModuleDb(db),account,peer));
        }
        catch(InvalidOperationException e)
        {
            return new("direct","",[e.Message],CanTranslate:translate);
        }
    }

    sealed partial class Job
    {
        internal bool Primary=>direct?.Engine==DirectClient.Primary;
        // Independent of the seat file grant. It is never persisted in a resume plan.
        (string Ticket,int Approval,string Connection,string Owner)? privateFiles;
        bool CanGrantFiles=>Primary && (Role=="assistant" || ThirdOnline) && Background && !Restoring && phase=="online" &&
            receiveMedia && access.Media && access.Archive && !access.Paused && access.Phone==Phone &&
            direct is {Status:"WORKING",ArchiveWaiting:false,Connection.Length:>0} && direct.Me==Phone;
        internal bool PrivateFilesGranted=>privateFiles!=null && send && CanGrantFiles && (Role!="third" || ThirdGranted) &&
            privateFiles==(Ticket,ApprovalVersion,direct!.Connection,Phone);

        internal void EnablePrivateFiles(SqliteConnection db,JsonElement args)
        {
            int approval=args.Int("approval",-1);
            if(!args.Flag("confirm") || args.Text("ticket",40)!=Ticket || args.Text("phone",24)!=Phone ||
                args.Int("generation",-1)!=access.Generation || !CanGrantFiles || approval!=ApprovalVersion ||
                PrivateFilesGranted || Sending!=null)throw new InvalidOperationException(NeedFiles);
            string connection=direct!.Connection;
            new ModuleDb(db).Log("授权逐条发送文字和附件","助理 "+Account+" · 当前在线连接");
            AllowSending();
            privateFiles=(Ticket,approval,connection,Phone);
        }
    }
}
