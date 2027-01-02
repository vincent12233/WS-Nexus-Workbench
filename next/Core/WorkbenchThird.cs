using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

public static partial class Workspace
{
    // The directory and text imports are not evidence that a private device
    // message arrived. Check the entire conversation, not only its current page.
    // The one other way in is a number the operator typed and WhatsApp confirmed.
    internal static bool WaitingOpen(ModuleDb sql,string account,string peer,long generation,string role) => sql.Id("""
        SELECT 1 FROM maintenance_account a JOIN as_auth h ON h.account=a.code
        LEFT JOIN auto_feed f ON f.account=a.code AND f.generation=a.generation
        WHERE a.code=$p0 AND a.generation=$p1 AND a.transport='device' AND a.role=$p3 AND a.role IN ('assistant','third')
          AND a.enabled=1 AND a.binding<>'' AND a.scope='all' AND h.archive=1 AND coalesce(f.paused,0)=0
          AND NOT EXISTS(SELECT 1 FROM wa_identity WHERE phone=$p2)
          AND (EXISTS(SELECT 1 FROM wa_started WHERE account=$p0 AND phone=$p2 AND generation=$p1)
            OR EXISTS(SELECT 1 FROM as_pending p INDEXED BY as_waiting JOIN wa_incoming i ON i.pending=p.id
              WHERE p.account=$p0 AND p.phone=$p2 AND p.message IS NULL AND p.outgoing=0
                AND NOT EXISTS(SELECT 1 FROM wa_change WHERE pending=p.id AND (kind='revoke' OR preserved=1))))
        """,account,generation,peer,role)==1;

    internal static void RequireWaitingRecipient(ModuleDb sql,JsonElement args,string peer)
    {
        string account=args.Text("account",30);
        if(!args.Flag("waiting") || args.Int("threadId")!=0 || args.Int("customerId")!=0 ||
            !Assistant.UnmatchedNumber(sql,peer) ||
            !WaitingOpen(sql,account,peer,args.Int("generation",-1),args.Text("role",20)) ||
            args.Int("latestPendingId")!=WaitingLast(sql,account,peer) ||
            args.Int("replyHead")!=WaitingHead(sql,account,peer))throw Changed();
    }

    internal static string ThirdPeer(ModuleDb sql,string account,int generation,int thread,int customer=0) =>
        sql.Scalar($"""
            SELECT c.phone FROM ws_thread t JOIN ws_customer c ON c.id=t.customer
            JOIN maintenance_account a ON a.code=t.account JOIN as_auth h ON h.account=a.code
            LEFT JOIN auto_feed f ON f.account=a.code AND f.generation=a.generation
            WHERE t.id=$p0 AND t.account=$p1 AND a.generation=$p2 AND ($p3=0 OR t.customer=$p3)
              AND a.role='third' AND a.transport='device' AND a.enabled=1 AND a.scope='all' AND a.binding<>''
              AND h.archive=1 AND coalesce(f.paused,0)=0 AND {Assistant.EligiblePhone} AND {Assistant.UniqueProfile}
              AND NOT EXISTS(SELECT 1 FROM wa_identity WHERE phone=c.phone)
            """,thread,account,generation,customer) as string ?? "";

    // Called on grant, preparation AND final submission. The latter check shares
    // the transaction with the original outbox and the one-use preview fingerprint.
    internal static void RequireThirdRecipient(ModuleDb sql,JsonElement args,string peer)
    {
        int generation=args.Int("generation",-1),thread=args.Int("threadId"),customer=args.Int("customerId");
        string account=args.Text("account",30);
        if(thread<=0 || customer<=0 || peer=="" || ThirdPeer(sql,account,generation,thread,customer)!=peer)
            throw Changed();
    }

    internal static object PrivateLocal(SqliteConnection db,string action,JsonElement args,DeviceImport? device=null)
    {
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        string account=args.Text("account",30),peer=args.Text("phone",24);
        int generation=args.Int("generation",-1),thread=args.Int("threadId");
        bool waiting=action is "assistant.waitingDraft" or "assistant.waitingRead";
        bool read=action is "workspace.read" or "assistant.waitingRead";
        if(waiting)
        {
            int source=args.Int("latestPendingId",args.Int("lastPendingId"));
            if(thread!=0 || args.Int("customerId")!=0 || !Assistant.UnmatchedNumber(sql,peer) ||
                !WaitingOpen(sql,account,peer,generation,args.Text("role",20)) ||
                !(source==0 && !read && HasStarted(sql,account,peer,generation)) &&
                sql.Id("SELECT 1 FROM as_pending WHERE id=$p0 AND account=$p1 AND phone=$p2 AND message IS NULL",
                    source,account,peer)!=1)throw Changed();
            if(read && (!args.TryGetProperty("visible",out var ids) || ids.ValueKind!=JsonValueKind.Array || ids.GetArrayLength()==0))
                throw Changed();
            if(!read && sql.Id("""
                SELECT 1 FROM wa_waiting_delivery WHERE account=$p0 AND peer=$p1 AND generation=$p2
                  AND phase IN ('sending','unknown') LIMIT 1
                """,account,peer,generation)==1)throw Changed();
        }
        else
        {
            var current=ThirdPeer(sql,account,generation,thread,args.Int("customerId"));
            if(thread<=0 || current=="" || peer!="" && peer!=current || args.Flag("waiting"))throw Changed();
            RequireIdentity(sql,args);
            RequireWritable(sql,thread);
            if(!read && sql.Id("""
                SELECT 1 FROM wa_delivery WHERE thread=$p0 AND phase IN ('sending','unknown')
                  AND digest NOT GLOB 'change:*' LIMIT 1
                """,thread)==1)throw Changed();
        }
        Action? submit=null;
        object result=read?ReadVisible(db,tx,args,waiting,()=>submit=device?.CaptureRead(sql,args,waiting)):
            waiting?WaitingDraft(sql,args,workbench:true):new Session(db,tx).Draft(args);
        tx.Commit();
        submit?.Invoke();
        return result;
    }
}

internal sealed partial class DeviceImport
{
    const string NeedThird="请在三方私聊中核对账号和号码，开启本次连接的文字回复。";

    internal WorkbenchCapabilities ThirdStatus(SqliteConnection db,JsonElement chat,bool restart)
    {
        try
        {
            string account=chat.Text("account",30);
            var peer=Workspace.ThirdPeer(new ModuleDb(db),account,chat.Int("generation",-1),chat.Int("target"));
            var job=Online(db,account,"third",peer,false);
            if(!job.ThirdOnline)throw Changed();
            bool canSend=!restart && job.ThirdGranted && job.Sending==null;
            return new("direct",DirectClient.Primary,canSend?[]:[restart?DirectWorkbench.Restart:NeedThird],
                CanReceive:true,CanSend:canSend,CanQuote:canSend,
                CanSendFiles:canSend && job.PrivateFilesGranted && Assistant.CanReceiveMedia(new ModuleDb(db),account,peer));
        }
        catch(InvalidOperationException e){return new("direct","",[e.Message]);}
    }

    internal object WorkbenchThird(SqliteConnection db,string action,JsonElement args)
    {
        bool grant=action=="device.enableSend",check=action=="send.available",files=args.Flag("sendFiles");
        bool submit=action is "send.prepare" or "send.start" or "send.resolve";
        bool attach=args.TryGetProperty("file",out _);
        if(files && !grant || args.Flag("autoRead") || (attach || args.Flag("remove")) && action!="assistant.waitingDraft" ||
            args.Int("quoteId")!=0 && !submit ||
            args.Text("expectedFile",32)!="" && !submit && action is not ("workspace.draft" or "assistant.waitingDraft") ||
            args.EnumerateObject().Any(p=>p.Name is "outgoingText" or "filename" or "data" or "change" or "quote" or "jid") ||
            args.TryGetProperty("readTicket",out _) && (action is not ("workspace.read" or "assistant.waitingRead") || args.Int("readRevision")<=0))
            throw new InvalidOperationException("三方私聊仅支持手动回复文字、引用和已授权的附件。");
        if(action is "workspace.draft" or "workspace.read" or "assistant.waitingRead" || action=="assistant.waitingDraft" && !attach)
            return Workspace.PrivateLocal(db,action,args,this);
        string account=args.Text("account",30),peer=args.Text(grant||check?"peer":"phone",24);
        try
        {
            var job=Online(db,account,"third",peer,!grant);
            if(!job.ThirdOnline)throw Changed();
            if(grant)
            {
                var sql=new ModuleDb(db);
                if(args.Flag("waiting"))Workspace.RequireWaitingRecipient(sql,args,peer);
                else Workspace.RequireThirdRecipient(sql,args,peer);
                if(files && !Assistant.CanReceiveMedia(sql,account,peer))throw new InvalidOperationException(NeedFiles);
                job.GrantThird(sql,args,files);
                approvedConnection=null;
                revision++;
                return job.Progress();
            }
            if(!job.ThirdGranted)throw new InvalidOperationException(NeedThird);
            if(check)
            {
                var sql=new ModuleDb(db);
                int customer=Assistant.Customer(sql,peer);
                if(customer==0 ? !Assistant.UnmatchedNumber(sql,peer) ||
                    !Workspace.WaitingOpen(sql,account,peer,Maintenance.Generation(sql,account),"third") :
                    sql.Id("SELECT 1 FROM ws_thread WHERE customer=$p0 AND account=$p1",customer,account)!=1)
                    throw Changed();
                return new {available=true,phone=job.Phone,reason=""};
            }
            if(args.Text("connection",40)!=job.Ticket || args.Int("approval",-1)!=job.ApprovalVersion ||
                args.Text("expectedSender",24)!=job.Phone)throw Changed();
            if(attach)
            {
                if(!job.PrivateFilesGranted || !Assistant.CanReceiveMedia(new ModuleDb(db),account,peer))
                    throw new InvalidOperationException(NeedFiles);
                return Workspace.PrivateLocal(db,action,args);
            }
            return WorkbenchSend(db,action,args);
        }
        catch(InvalidOperationException e) when(check){return new {available=false,phone="",reason=e.Message};}
    }

    // A reaction, edit or recall needs the same live grant and recipient proof as a
    // reply. An unmatched number has no conversation to prove, so it stays read-only.
    internal object WorkbenchThirdChange(SqliteConnection db,string action,JsonElement args)
    {
        if(args.Flag("waiting") || args.Text("change",20)=="read")throw new InvalidOperationException(DirectWorkbench.Restricted);
        string peer=args.Text("phone",24);
        var job=Online(db,args.Text("account",30),"third",peer,true);
        if(!job.ThirdGranted)throw new InvalidOperationException(NeedThird);
        Workspace.RequireThirdRecipient(new ModuleDb(db),args,peer);
        return WorkbenchSend(db,action,args);
    }

    sealed partial class Job
    {
        (string Ticket,int Approval,string Connection,string Owner)? thirdGrant;
        internal bool PrivateOnline=>Primary && Background && !Restoring && phase=="online" &&
            access.Archive && !access.Paused && access.Phone==Phone && !AutoRead &&
            direct is {Status:"WORKING",ArchiveWaiting:false,Connection.Length:>0} && direct.Me==Phone;
        internal bool ThirdOnline=>Role=="third" && PrivateOnline;
        internal bool ThirdGranted=>send && ThirdOnline && thirdGrant==(Ticket,ApprovalVersion,direct!.Connection,Phone);

        // Files are a separate choice of the same grant. It can also be added later.
        internal void GrantThird(ModuleDb sql,JsonElement args,bool files)
        {
            Validate(sql);
            if(files && !CanGrantFiles)throw new InvalidOperationException(NeedFiles);
            if(!ThirdOnline || (files?PrivateFilesGranted:ThirdGranted) || Sending!=null || !args.Flag("confirm") || args.Text("ticket",40)!=Ticket ||
                args.Text("phone",24)!=Phone || args.Int("generation",-1)!=access.Generation ||
                args.Int("approval",-1)!=ApprovalVersion)throw Changed();
            var grant=(Ticket,ApprovalVersion,direct!.Connection,Phone);
            sql.Log(files?"授权逐条发送文字和附件":"授权逐条发送文字","三方 "+Account+" · 当前在线连接");
            AllowSending();
            thirdGrant=grant;
            if(files)privateFiles=grant;
        }
    }
}
