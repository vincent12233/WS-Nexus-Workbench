using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

// A chat the operator starts by typing a number. WhatsApp confirms the number once. Opening the
// chat files no customer and sends nothing: every message keeps the usual grant and review.
public static partial class Workspace
{
    internal const string StartedSchema = """
        CREATE TABLE IF NOT EXISTS wa_started(
            account TEXT NOT NULL REFERENCES ws_account(code), phone TEXT NOT NULL,
            generation INTEGER NOT NULL, stamp TEXT NOT NULL, PRIMARY KEY(account,phone));
        """;

    // A chat without any message or directory entry. Its draft outlives a withdrawn start.
    internal const string NewChatRows = """
        FROM (SELECT account,phone,generation FROM wa_started
              UNION SELECT account,peer,generation FROM wa_waiting_draft) n
        JOIN maintenance_account m ON m.code=n.account AND m.generation=n.generation
        WHERE NOT EXISTS(SELECT 1 FROM as_pending INDEXED BY as_waiting
                WHERE account=n.account AND phone=n.phone AND message IS NULL)
          AND NOT EXISTS(SELECT 1 FROM wa_sync WHERE account=n.account AND generation=n.generation
                AND phone='directory:'||n.phone AND edge='device:directory' AND full_at=0)
        """;
    internal const string NewChatDraft = "EXISTS(SELECT 1 FROM wa_waiting_draft d WHERE d.account=n.account AND d.peer=n.phone AND d.generation=n.generation)";

    internal static bool HasNewChat(ModuleDb sql,string account,string phone)=>
        sql.Id($"SELECT 1 {NewChatRows} AND n.account=$p0 AND n.phone=$p1",account,phone)==1;

    static bool HasStarted(ModuleDb sql,string account,string phone,long generation)=>
        sql.Id("SELECT 1 FROM wa_started WHERE account=$p0 AND phone=$p1 AND generation=$p2",account,phone,generation)==1;

    internal static void StartChat(ModuleDb sql,string account,string phone,long generation)
    {
        // An abandoned start must not keep a number that was never written to.
        sql.Exec("""
            DELETE FROM wa_started WHERE account=$p0 AND phone<>$p1
              AND NOT EXISTS(SELECT 1 FROM as_pending WHERE account=$p0 AND phone=wa_started.phone)
              AND NOT EXISTS(SELECT 1 FROM wa_waiting_draft WHERE account=$p0 AND peer=wa_started.phone)
              AND NOT EXISTS(SELECT 1 FROM wa_waiting_delivery WHERE account=$p0 AND peer=wa_started.phone)
            """,account,phone);
        sql.Exec("""
            INSERT INTO wa_started(account,phone,generation,stamp) VALUES($p0,$p1,$p2,datetime('now','localtime'))
            ON CONFLICT(account,phone) DO UPDATE SET generation=excluded.generation,stamp=excluded.stamp
            """,account,phone,generation);
    }

    // Filing the number elsewhere hands an open new chat to the same account's thread.
    internal static long NewChatThread(ModuleDb sql,string account,string phone,long generation)=>sql.Id($"""
        SELECT t.id FROM maintenance_account m JOIN ws_customer c ON c.phone=$p1
        JOIN ws_thread t ON t.customer=c.id AND t.account=m.code
        WHERE m.code=$p0 AND m.generation=$p2 AND {Assistant.EligiblePhone}
        """,account,phone,generation);
}

internal sealed partial class DeviceImport
{
    sealed record NumberLookup(string Ticket,string Account,string Role,string Phone,int Generation,Job Owner,int Approval,
        CancellationTokenSource Cancel,Task<DirectClient.NumberReply> Task);
    NumberLookup? numberLookup;

    void StopNumber()
    {
        if(numberLookup is not {} item)return;
        numberLookup=null;
        item.Cancel.Cancel();
        item.Cancel.Dispose();
    }

    internal object NewChat(SqliteConnection db,JsonElement args)
    {
        string request=args.Text("request",32);
        if(args.Flag("cancel"))
        {
            if(numberLookup?.Ticket==request)StopNumber();
            return new {cancelled=true};
        }
        string account=args.Text("account",30),role=args.Text("role",20),phone=args.Text("phone",24);
        int generation=args.Int("generation",-1);
        if(!ValidPhone(phone) || phone[1]=='0')throw new ArgumentException("请输入 + 和国家区号，再输入完整号码。");
        var sql=new ModuleDb(db);
        int customer=Recipient(sql,phone);
        var job=Online(db,account,role,phone,false);
        if(!job.PrivateOnline || generation!=Maintenance.Generation(sql,account) ||
            job.Ticket!=args.Text("connection",32) || job.ApprovalVersion!=args.Int("approval",-1))throw Changed();

        // A known chat opens as it is. Nobody needs to ask WhatsApp about it again.
        long thread=customer==0?0:sql.Id("SELECT id FROM ws_thread WHERE customer=$p0 AND account=$p1",customer,account);
        if(thread>0)return new {threadId=thread};
        if(customer==0 && Workspace.WaitingOpen(sql,account,phone,generation,role))return new {waiting=true,phone,generation};
        if(request=="")
        {
            var cancel=CancellationTokenSource.CreateLinkedTokenSource(job.ContactToken(false));
            cancel.CancelAfter(TimeSpan.FromSeconds(25));
            StopNumber();
            numberLookup=new(Guid.NewGuid().ToString("N"),account,role,phone,generation,job,job.ApprovalVersion,
                cancel,job.CheckNumber(phone,cancel.Token));
            return new {request=numberLookup.Ticket};
        }
        if(numberLookup is not {} item || item.Ticket!=request || item.Owner!=job || item.Approval!=job.ApprovalVersion ||
            item.Account!=account || item.Role!=role || item.Phone!=phone || item.Generation!=generation)throw Changed();
        if(!item.Task.IsCompleted)return new {request};
        DirectClient.NumberReply reply;
        try{reply=item.Task.GetAwaiter().GetResult();}
        catch(Exception e) when(e is OperationCanceledException or InvalidOperationException or IOException)
        {
            throw new InvalidOperationException("暂时无法核实此号码是否使用 WhatsApp，请稍后再试。");
        }
        finally{StopNumber();}
        if(!reply.Registered)return new {missing=true};
        // The operator confirms the other spelling before anything is opened.
        if(reply.Number!=phone)return new {number=reply.Number};
        using var tx=db.BeginTransaction();
        sql=new ModuleDb(db,tx);
        job.CheckStart(sql);
        if(generation!=Maintenance.Generation(sql,account) || customer!=Recipient(sql,phone))throw Changed();
        if(customer==0)Workspace.StartChat(sql,account,phone,generation);
        else
        {
            sql.Exec("INSERT OR IGNORE INTO ws_thread(customer,account) VALUES($p0,$p1)",customer,account);
            thread=sql.Id("SELECT id FROM ws_thread WHERE customer=$p0 AND account=$p1",customer,account);
        }
        sql.Log("按号码发起聊天",(role=="third"?"三方 ":"助理 ")+account);
        tx.Commit();
        return thread>0?new {threadId=thread}:new {waiting=true,phone,generation};
    }

    // The customer filed under this number, or 0 for a number nobody has filed.
    static int Recipient(ModuleDb sql,string phone)
    {
        if(Maintenance.IsExcluded(sql,phone))throw new InvalidOperationException("此号码已在排除名单内，不能发起聊天。");
        if(sql.Id("SELECT 1 FROM wa_identity WHERE phone=$p0",phone)==1)
            throw new InvalidOperationException("这是工作区内已登录账号的号码，请输入对方的号码。");
        int customer=Assistant.Customer(sql,phone);
        if(customer==0 && !Assistant.UnmatchedNumber(sql,phone))
            throw new InvalidOperationException("此号码的客户资料已归档或有重复，请先在客户中心核对。");
        return customer;
    }

    sealed partial class Job
    {
        internal void CheckStart(ModuleDb sql)=>Validate(sql);
        internal Task<DirectClient.NumberReply> CheckNumber(string peer,CancellationToken token)=>direct!.CheckNumber(peer,token);
    }
}

internal sealed partial class DirectClient
{
    internal sealed record NumberReply(bool Registered,string Number);
    ContactRequest? numberRequest;

    void ReceiveNumber(JsonElement data)
    {
        if(Volatile.Read(ref numberRequest) is {} pending && pending.Id==data.Text("request"))pending.Result.TrySetResult(data.Clone());
    }

    internal async Task<NumberReply> CheckNumber(string phone,CancellationToken token)
    {
        var connectionId=Connection;
        int approval=ApprovalVersion;
        bool Allowed()=>PrivateSocket && active && connectionId!="" && Connection==connectionId && ApprovalVersion==approval &&
            !ContactsPaused && Includes(phone);
        if(!Allowed())throw new InvalidOperationException("请重新核对设备连接和接收范围。");
        var pending=new ContactRequest();
        Interlocked.Exchange(ref numberRequest,pending);
        try
        {
            await Write(new {action="desktop-number",connectionId,request=pending.Id,phone},connectionId,token).ConfigureAwait(false);
            var reply=await pending.Result.Task.WaitAsync(token).ConfigureAwait(false);
            token.ThrowIfCancellationRequested();
            if(!Allowed() || reply.Text("connectionId")!=connectionId || reply.Text("phone")!=phone || reply.Text("result")!="ok" ||
                !reply.TryGetProperty("registered",out var known) || known.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                throw new InvalidOperationException("未能核实该号码。");
            string number=reply.Text("number",24);
            if(known.GetBoolean() && !Phone(number))throw new InvalidOperationException("未能核实该号码。");
            return new(known.GetBoolean(),number);
        }
        finally{Interlocked.CompareExchange(ref numberRequest,null,pending);}
    }
}
