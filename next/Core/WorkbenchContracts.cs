using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

internal enum ChatMode { Chrome, Direct }

// Snapshot only. A positive flag is never a ticket or an outbound grant.
internal sealed record WorkbenchCapabilities(string Mode,string Engine,string[] Reasons,
    bool CanReceive=false,bool CanSend=false,bool CanSendFiles=false,bool CanMarkRead=false,
    bool CanHistory=false,bool CanTranslate=false,bool CanProfile=false,bool CanQuote=false);

// Only the Windows host creates this object. The current mode is immutable for
// the lifetime of the process, including across lock/unlock and view reloads.
internal sealed class WorkbenchSettings(ChatMode mode,Action<ChatMode>? save,bool invalidPreference=false)
{
    internal ChatMode Current { get; }=mode;
    ChatMode next=mode;
    internal bool RestartRequired=>Current!=next;
    internal static string Name(ChatMode value)=>value==ChatMode.Direct?"direct":"chrome";

    internal WorkbenchCapabilities Capabilities(SqliteConnection db,DeviceImport device,Assistant.LocalModel model,JsonElement args)
    {
        if(Current==ChatMode.Chrome)return new("chrome","",[ChromeCapture.ReadOnly]);
        var chat=args.TryGetProperty("conversation",out var value)?value:args;
        if(chat.ValueKind==JsonValueKind.Object && chat.Text("kind")=="room" && chat.Text("role") is "support" or "vip")
            return device.RoomTextStatus(db,chat,RestartRequired);
        if(chat.ValueKind==JsonValueKind.Object && chat.Text("kind")=="thread" && chat.Text("role")=="third")
            return device.ThirdStatus(db,chat,RestartRequired);
        if(chat.ValueKind==JsonValueKind.Object && chat.Text("kind")=="waiting" && chat.Text("role")=="assistant")
        {
            var store=new ModuleDb(db);
            string owner=chat.Text("account",30),peer=chat.Text("target",24);
            if(!Assistant.UnmatchedNumber(store,peer) ||
                !Workspace.WaitingIncoming(store,owner,peer,chat.Int("generation",-1),"assistant"))
                return new("direct","",[DirectWorkbench.Restricted]);
            return device.WorkbenchStatus(db,owner,peer,false,RestartRequired) with {CanHistory=false,CanProfile=false};
        }
        if(chat.ValueKind!=JsonValueKind.Object || chat.Text("kind")!="thread" || chat.Text("role")!="assistant")
            return new("direct","",[DirectWorkbench.Restricted]);
        var account=chat.Text("account",30);
        int generation=chat.Int("generation",-1),thread=chat.Int("target");
        var sql=new ModuleDb(db);
        var row=sql.Rows("""
            SELECT c.id,c.phone FROM ws_thread t JOIN ws_customer c ON t.customer=c.id
            JOIN maintenance_account a ON t.account=a.code
            WHERE t.id=$p0 AND t.account=$p1 AND c.archived=0 AND a.role='assistant'
            AND a.generation=$p2 AND a.enabled=1 AND a.binding<>''
            """,r=>(customer:r.GetInt32(0),phone:r.GetString(1)),thread,account,generation).SingleOrDefault();
        if(row.customer==0)return new("direct","",[DirectWorkbench.Restricted]);
        bool translate=model.CanTranslate(sql,thread,row.customer,account,row.phone,generation);
        return device.WorkbenchStatus(db,account,row.phone,translate,RestartRequired);
    }

    internal object Status(SqliteConnection db,DeviceImport device,JsonElement args,bool change,string? gesture)
    {
        if(change && save==null)throw new InvalidOperationException("此版本只使用内置消息工作台，无法切换聊天方式。");
        var sql=new ModuleDb(db);
        int sending=device.ActiveTransfers;
        // Interrupted submissions can remain in 'sending' until their account
        // reconnects. Count these as unresolved, never replay or discard them.
        var counts=sql.Rows("""
            SELECT (SELECT count(*) FROM ws_thread WHERE draft<>'' OR EXISTS
                       (SELECT 1 FROM as_draft_file WHERE thread=ws_thread.id))
                  +(SELECT count(*) FROM as_room WHERE draft<>'')
                  +(SELECT count(*) FROM wa_waiting_draft WHERE body<>'' OR token<>''),
                   (SELECT count(*) FROM wa_delivery WHERE phase IN ('sending','unknown'))
                  +(SELECT count(*) FROM seat_delivery WHERE phase IN ('sending','unknown'))
                  +(SELECT count(*) FROM wa_waiting_delivery WHERE phase IN ('sending','unknown'))
            """,r=>(drafts:r.GetInt64(0),pending:r.GetInt64(1))).Single();
        if(change && save!=null)
        {
            var requested=args.Text("mode",12);
            if(!args.Flag("confirm") || requested is not ("direct" or "chrome") || gesture!=requested)
                throw new InvalidOperationException("请在工作区设置中确认下次启动的聊天方式。");
            if(sending!=0)throw new InvalidOperationException("仍有消息正在发送，请等待发送结果再切换。");
            var target=requested=="direct"?ChatMode.Direct:ChatMode.Chrome;
            if(target!=next)
            {
                save(target);
                invalidPreference=false;
                next=target;
                device.CancelWorkbenchPreview();
            }
        }
        return new {mode=Name(Current),nextMode=Name(next),restartRequired=RestartRequired,invalidPreference,canSwitch=save!=null,
            counts.drafts,sending,unknown=Math.Max(0,counts.pending-sending)};
    }
}

public static partial class Assistant
{
    internal sealed partial class LocalModel
    {
        internal bool CanTranslate(ModuleDb sql,int thread,int customer,string account,string phone,int generation)=>
            translations.TryGetValue(thread,out var grant) && grant.Remaining>0 &&
            grant.Chat==new ChatRef(thread,customer,account,phone,generation) &&
            Valid(sql,account,generation,grant.Revision,grant.Activity);
    }
}
