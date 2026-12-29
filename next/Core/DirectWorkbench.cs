using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

// The first direct workspace opens only linked assistant text conversations
// for sending. The monitor and all receive jobs keep their existing scopes.
internal static class DirectWorkbench
{
    internal const string Restricted="当前工作台仅支持已关联客户的助理文字私聊。请检查账号、连接和会话。";
    internal const string Restart="已选择新的聊天方式。请完全退出后重新打开，或在工作区设置中取消切换。";
    internal const string NoChrome="当前工作台不使用 Chrome 聊天窗口。";

    internal static object? Enforce(SqliteConnection db,DeviceImport device,string action,ref JsonElement args,bool restarting)
    {
        if(action.StartsWith("web.",StringComparison.Ordinal) || action.StartsWith("cache.",StringComparison.Ordinal))
            throw new InvalidOperationException(NoChrome);
        if(action is "send.prepare" or "send.start" or "send.resolve" or "send.available" or "device.enableSend")
        {
            bool check=action=="send.available";
            bool grant=action=="device.enableSend";
            var account=args.Text("account",30);
            var peer=args.Text(grant || check?"peer":"phone",24);
            bool permitted=!restarting && args.Text("role",20,"assistant")=="assistant" && !args.Flag("waiting") &&
                args.Text("expectedFile",32)=="" && !args.Flag("sendFiles") && !args.Flag("autoRead") &&
                (grant || check || args.Int("threadId")>0 && args.Int("customerId")>0 && args.Text("expectedSender",24)!="") &&
                device.HasDirectAssistant(account,grant?args.Text("ticket",40):null) &&
                new ModuleDb(db).Id("""
                  SELECT 1 FROM ws_thread t JOIN ws_customer c ON c.id=t.customer
                  WHERE t.account=$p0 AND c.phone=$p1 AND c.archived=0 LIMIT 1
                  """,account,peer)==1;
            if(permitted)return null; // The device and transaction still verify the actual grant and draft.
            var reason=restarting?Restart:Restricted;
            if(check)return new {available=false,phone="",reason};
            throw new InvalidOperationException(reason);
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
            // Apply the strict visible-message snapshots even to a local read.
            // Ignore any stale readTicket instead of entering the network path.
            if(action=="workspace.read")
            {
                using var tx=db.BeginTransaction();
                var local=Workspace.ReadVisible(db,tx,args,false,()=>{});
                tx.Commit();
                return local;
            }
            return null;
        }
        if(action is "workspace.recovery" or "assistant.inlineTranslation")return null;
        // Keep legacy chat mutation commands closed until explicitly supported.
        args=ChromeCapture.Enforce(action,args,Restricted);
        return null;
    }
}

internal sealed partial class DeviceImport
{
    internal int ActiveTransfers=>jobs.Values.Count(j=>j.Sending!=null);
    internal void CancelWorkbenchPreview()=>approvedConnection=null;
    internal bool HasDirectAssistant(string account,string? ticket)=>jobs.Values.Any(j=>
        j.Account==account && j.Role=="assistant" && j.Primary && j.Background &&
        (ticket==null || j.Ticket==ticket));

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
                CanHistory:job.Primary,CanTranslate:translate,CanProfile:!job.Native);
        }
        catch(InvalidOperationException e)
        {
            return new("direct","",[e.Message],CanTranslate:translate);
        }
    }

    sealed partial class Job
    {
        internal bool Primary=>direct?.Engine==DirectClient.Primary;
    }
}
