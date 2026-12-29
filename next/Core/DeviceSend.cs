using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

internal sealed partial class DeviceImport
{
    sealed record Transfer(string Operation,Task<WahaClient.Sent> Task,
        Action<SqliteConnection,string,WahaClient.Sent?> Persist,int Room,bool PrivateReply);
    sealed record Receipt(string Account,string Role,string Ticket,string Phase,string Error)
    {
        // Local outbox correlation only. Never serialize the device id to the UI.
        internal Workspace.DeliveryProof? DeliveryKey {get;init;}
    }
    readonly Dictionary<string,Receipt> receipts=new();
    (string Ticket,int Version,string Sender)? approvedConnection;

    Job Online(SqliteConnection db,string account,string role,string peer,bool outgoing)
    {
        if(role is not ("assistant" or "third"))throw Changed();
        var job=jobs.Values.FirstOrDefault(j=>j.Account==account&&j.Role==role&&j.Background)
            ?? throw new InvalidOperationException(role=="third"?"请在账号管理为此三方账号开启在线连接。":"请在账号管理为此助理开启在线连接。");
        job.CheckPeer(db,peer,outgoing);
        if(outgoing && job.Sending!=null)throw new InvalidOperationException(role=="third"?"此三方账号有一条消息等待确认。":"此助理有一条消息等待确认。");
        return job;
    }

    object SendAction(SqliteConnection db,string action,JsonElement args,bool workbench=false)
    {
        var account=args.Text("account",30);
        var role=args.Text("role",20,"assistant");
        if(role is not ("assistant" or "third"))throw Changed();
        if(action=="send.poll")
        {
            var ticket=args.Text("ticket",40);
            if(!receipts.TryGetValue(ticket,out var receipt)||receipt.Role!=role||receipt.Account!=account)
                throw new InvalidOperationException("本次发送信息已失效，请先核对手机和会话记录。");
            if(receipt.Phase=="unknown" && receipt.DeliveryKey is {} key && Workspace.ConfirmedSend(new ModuleDb(db),account,role,key))
                receipts[ticket]=receipt=receipt with {Phase="sent",Error="",DeliveryKey=null};
            return receipt;
        }
        if(action=="send.available")
        {
            try
            {
                var current=Online(db,account,role,args.Text("peer",24),true);
                return new {available=true,phone=current.Phone,reason=""};
            }
            catch(InvalidOperationException e) { return new {available=false,phone="",reason=e.Message}; }
        }
        var job=Online(db,account,role,args.Text("phone",24),true);
        if(action.StartsWith("send.change",StringComparison.Ordinal))return ChangeAction(db,job,action,args);
        changeApproval=default;
        var approval=(job.Ticket,job.ApprovalVersion,job.Phone);
        bool file=workbench && args.Text("expectedFile",32)!="";
        if(file && (!job.PrivateFilesGranted || args.Text("role")!="assistant" ||
            !Assistant.CanReceiveMedia(new ModuleDb(db),account,args.Text("phone",24))))
            throw new InvalidOperationException(NeedFiles);
        if(args.TryGetProperty("expectedSender",out _) && args.Text("expectedSender",24)!=job.Phone)
        {
            approvedConnection=null;
            throw new InvalidOperationException("发件号码已变化，请重新核对当前账号。");
        }
        job.CheckPayload(args);
        if(action=="send.prepare")
        {
            var preview=Workspace.PrepareSend(db,args,workbench:workbench);
            approvedConnection=approval;
            return file?preview.FilePreview(job.Phone):preview.Preview(job.Phone);
        }
        if(action is not ("send.start" or "send.resolve") || !args.Flag("confirm") || approvedConnection!=approval)
            throw new InvalidOperationException("当前连接或发送确认已变化，请重新核对。");
        approvedConnection=null;
        if(action=="send.resolve")
        {
            Workspace.PrepareSend(db,args,true,resolve:true,workbench:workbench);
            revision++;
            return new {phase="resolved"};
        }
        var item=Workspace.PrepareSend(db,args,true,workbench:workbench,direct:job.Direct && !job.Native);
        var previous=job.Submission;
        return StartTransfer(job,item.Operation,()=>job.Send(item,serial,db,workbench),(connection,phase,result)=>{
            var key=Workspace.FinishSend(connection,item,phase,result?.Id??"",result?.At??0,result?.Ack,
                job.Submission==previous?null:job.Submission,
                (sql,external)=>job.ApplyEarlyChange(sql,item.Phone,external,result!.Id),
                job.SuggestFill?item.Generation:null,job.FillWhenLinked);
            if(key!=null)receipts[item.Operation]=receipts[item.Operation] with {DeliveryKey=key};
        },privateReply:true);
    }

    Receipt StartTransfer(Job job,string operation,Func<Task<WahaClient.Sent>> send,
        Action<SqliteConnection,string,WahaClient.Sent?> persist,int room=0,bool privateReply=false)
    {
        var pending=new Receipt(job.Account,job.Role,operation,"sending","");
        if(receipts.Count>=128)
        {
            var old=receipts.Values.FirstOrDefault(r=>r.Phase!="sending");
            if(old!=null)receipts.Remove(old.Ticket);
        }
        receipts[operation]=pending;
        try { job.Sending=new(operation,send(),persist,room,privateReply); }
        catch(Exception e) { job.Sending=new(operation,Task.FromException<WahaClient.Sent>(e),persist,room,privateReply); }
        return pending;
    }

    void Finish(SqliteConnection db,Job job,bool stopping)
    {
        if(job.Sending is not { } transfer || (!stopping&&!transfer.Task.IsCompleted))return;
        job.Sending=null;
        WahaClient.Sent? result=null;
        string phase="unknown",error="连接已中断，无法确定消息是否发出。请先到手机核对。";
        if(transfer.Task.IsCompleted)
        {
            try
            {
                result=transfer.Task.GetAwaiter().GetResult();
                job.CheckAccess(db);
                if(!result.EchoOnly){phase="sent";error="";}
            }
            catch(WahaClient.Uncertain e){error=e.Message;}
            catch(InvalidOperationException e) when(result==null){phase="failed";error=e.Message;}
            catch(Exception){ result=null; /* Loss of authority or cancellation is not proof of non-delivery. */ }
        }
        try { transfer.Persist(db,phase,result); }
        catch
        {
            phase="unknown";
            error="发送结果未能安全记入会话，请在手机核对，勿重复发送。";
            // An unfinished record also blocks duplicates after process termination.
            try { transfer.Persist(db,phase,null); } catch { }
        }
        receipts[transfer.Operation]=receipts[transfer.Operation] with {Phase=phase,Error=error};
        revision++;
    }
}
