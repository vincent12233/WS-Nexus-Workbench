using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

internal sealed record SelfProfile(string Phone,string Name,string? About,string Photo,Dictionary<string,string> Privacy)
{
    internal string? Read(string field)=>field switch
    {
        "name"=>Name.Length>0?Name:null,
        "about"=>About,
        "profile" or "status" when Privacy.TryGetValue(field,out var value) && value is "all" or "contacts" or "none"=>value,
        _=>null
    };
}
internal sealed record SelfEditAck(string Result,string Reason,string Field,string Before,string After);

internal sealed partial class DeviceImport
{
    sealed record PreviewSelfResult(int Generation,int Approval,string Connection,string Field,string Before,
        string After,string Phone,string Name,string? About);
    sealed record SelfEditResult(string Result,string Reason,string Field,string Before,string After,
        string? Name,string? About,string Phone,string? Audience=null);
    sealed record SelfPreview(string Id,Job Owner,int Generation,int Approval,string Connection,string Phone,
        string Field,string Before,string After,long Expires);
    sealed record SelfLookup(string Id,Job Owner,int Approval,CancellationTokenSource Cancel,Task<SelfProfile> Result);
    sealed record SelfEditOperation(string Id,Job Owner,int Generation,int Approval,string Connection,string Kind,
        CancellationTokenSource Cancel,Task<object> Result);
    SelfLookup? ownProfile;
    readonly Dictionary<Job,SelfEditOperation> selfEdits=new();
    readonly Dictionary<Job,SelfPreview> selfPreviews=new();

    void StopOwnProfile()
    {
        if(ownProfile is not {} item)return;
        ownProfile=null;
        item.Cancel.Cancel();
        item.Cancel.Dispose();
    }

    // Editing has two different cancellation rules. A preview is read-only and
    // may be discarded. A commit might already be at the server, so once it is
    // started we only stop tracking it; we never resend or cancel the SDK call.
    void StopSelfEdit(Job? owner=null)
    {
        foreach(var pair in selfEdits.ToArray())
        {
            if(owner!=null && pair.Key!=owner)continue;
            selfEdits.Remove(pair.Key);
            try {pair.Value.Cancel.Cancel();}
            catch(ObjectDisposedException){}
        }
        if(owner==null)selfPreviews.Clear();
        else selfPreviews.Remove(owner);
    }

    static string SelfValue(string field,string value)
    {
        if(field is "profile" or "status")
            return value is "all" or "contacts" or "none"?value:throw new ArgumentException("请选择有效的可见范围。");
        if(field is not ("name" or "about"))throw new ArgumentException("不支持修改这项账号资料。");
        if(value.Length>1024)throw new ArgumentException("名称或简介过长。");
        for(int i=0;i<value.Length;i++)
        {
            char c=value[i];
            if(char.IsControl(c) || c is '\u2028' or '\u2029' or '\ufeff')
                throw new ArgumentException("名称或简介不能包含控制字符或换行。");
            if(char.IsHighSurrogate(c))
            {
                if(i+1>=value.Length || !char.IsLowSurrogate(value[i+1]))
                    throw new ArgumentException("名称或简介包含无效字符。");
                i++;
            }
            else if(char.IsLowSurrogate(c))throw new ArgumentException("名称或简介包含无效字符。");
        }
        string text=value.Trim();
        int count=0;
        for(int i=0;i<text.Length;i++)
        {
            if(char.IsHighSurrogate(text[i]) && i+1<text.Length && char.IsLowSurrogate(text[i+1]))i++;
            count++;
        }
        int limit=field=="name"?25:139;
        if(count>limit)throw new ArgumentException(field=="name"?"名称最多 25 个字符。":"简介最多 139 个字符。");
        if(field=="name" && text.Length==0)throw new ArgumentException("名称不能为空。");
        return text;
    }

    static SelfEditResult EditResult(SelfPreview preview,string result,string reason="",SelfProfile? current=null)=>
        new(result,reason,preview.Field,preview.Before,preview.After,current?.Name,current?.About,preview.Phone);

    async Task<object> PreviewSelf(Job job,int generation,int approval,string connection,string field,string after,
        CancellationToken token)
    {
        var profile=await job.ViewSelf(token,field).ConfigureAwait(false);
        if(!job.SelfAvailable(generation,approval) || job.SelfConnection!=connection || profile.Phone!=job.Phone)
            throw new InvalidOperationException("账号或连接已变化，请重新核对后再预览。");
        string before=profile.Read(field)??throw new InvalidOperationException("未能读取原资料，请刷新后再预览。");
        if(before==after)throw new InvalidOperationException("新值与当前资料相同，无需修改。");
        return new PreviewSelfResult(generation,approval,connection,field,before,after,profile.Phone,profile.Name,profile.About);
    }

    async Task<object> CommitSelf(SelfPreview preview,CancellationToken token)
    {
        var job=preview.Owner;
        SelfProfile fresh;
        try {fresh=await job.ViewSelf(token,preview.Field).ConfigureAwait(false);}
        catch(OperationCanceledException){return EditResult(preview,"unavailable","timeout");}
        catch(Exception){return EditResult(preview,"unavailable","error");}
        if(!job.SelfAvailable(preview.Generation,preview.Approval) || job.SelfConnection!=preview.Connection ||
           fresh.Phone!=preview.Phone)
            return EditResult(preview,"unavailable","changed");
        string? before=fresh.Read(preview.Field);
        if(before==null)return EditResult(preview,"unavailable");
        if(before!=preview.Before)
            return new SelfEditResult("stale","changed",preview.Field,before,preview.After,fresh.Name,fresh.About,fresh.Phone);

        SelfEditAck ack;
        try {ack=await job.EditSelf(preview.Field,preview.Before,preview.After,preview.Connection,preview.Approval,token).ConfigureAwait(false);}
        catch(OperationCanceledException){return EditResult(preview,"uncertain","timeout");}
        catch(Exception){return EditResult(preview,"uncertain","error");}
        if(ack.Result!="accepted")
            return EditResult(preview,ack.Result,ack.Reason);

        // The update resolved, but only a new read can establish the stored
        // value. A timeout or connection change here stays unknown for the user
        // to verify later, never a reason to submit the edit again.
        SelfProfile after;
        try {after=await job.ViewSelf(token,preview.Field).ConfigureAwait(false);}
        catch(OperationCanceledException){return EditResult(preview,"uncertain","timeout");}
        catch(Exception){return EditResult(preview,"uncertain","error");}
        if(!job.SelfAvailable(preview.Generation,preview.Approval) || job.SelfConnection!=preview.Connection ||
           after.Phone!=preview.Phone)
            return EditResult(preview,"uncertain","changed");
        string? current=after.Read(preview.Field);
        return new SelfEditResult(current==preview.After?"verified":"unconfirmed","",preview.Field,preview.Before,
            preview.After,after.Name,after.About,after.Phone,preview.Field is "profile" or "status"?current:null);
    }

    void StartSelfEdit(Job job,SelfEditOperation operation)
    {
        selfEdits[job]=operation;
        _ = operation.Result.ContinueWith(_ =>
        {
            try {operation.Cancel.Dispose();}
            catch(ObjectDisposedException){}
        },CancellationToken.None,TaskContinuationOptions.ExecuteSynchronously,TaskScheduler.Default);
    }

    // The open account panel previews against a fresh read, then confirms with
    // a one-use token. Both the broker token and every later helper command are
    // bound to this job, generation, approval, connection and phone.
    internal object SelfEdit(SqliteConnection db,JsonElement args)
    {
        string request=args.Text("request",32);
        string op=args.Text("op",20);
        if(args.Flag("cancel"))
        {
            var discard=args.Text("token",32);
            if(discard.Length==32 && selfPreviews.Values.FirstOrDefault(p=>p.Id==discard) is {} match)
                return new {cancelled=selfPreviews.Remove(match.Owner)};
            var pending=request.Length==32 ? selfEdits.Values.FirstOrDefault(item=>item.Id==request) : null;
            if(pending is {Kind:"preview"})
            {
                StopSelfEdit(pending.Owner);
                return new {cancelled=true};
            }
            return new {cancelled=false};
        }
        if(args.TryGetProperty("phone",out _) || args.TryGetProperty("jid",out _) || args.TryGetProperty("id",out _) ||
           !jobs.TryGetValue(args.Text("connection",32),out var job) ||
           job.Account!=args.Text("account",30) || job.Role!=args.Text("role",20) ||
           !job.SelfAvailable(args.Int("generation",-1),args.Int("approval",-1)))throw Changed();
        job.CheckAccess(db);
        if(request!="")
        {
            if(request.Length!=32 || !request.All(Uri.IsHexDigit) ||
               !selfEdits.TryGetValue(job,out var pending) || pending.Id!=request)
                throw new InvalidOperationException("预览或提交已变化，请重新核对。");
            if(op!=pending.Kind || pending.Generation!=args.Int("generation",-1) ||
               pending.Approval!=job.ApprovalVersion || pending.Connection!=job.SelfConnection)throw Changed();
            if(!pending.Result.IsCompleted)return new {request=pending.Id,done=false};
            selfEdits.Remove(job);
            if(pending.Kind=="preview")
            {
                try
                {
                    if(pending.Result.GetAwaiter().GetResult() is not PreviewSelfResult draft)throw Changed();
                    if(!job.SelfAvailable(draft.Generation,pending.Approval) || job.SelfConnection!=pending.Connection ||
                       draft.Connection!=pending.Connection || draft.Phone!=job.Phone)throw Changed();
                    var preview=new SelfPreview(Guid.NewGuid().ToString("N"),job,draft.Generation,pending.Approval,
                        draft.Connection,draft.Phone,draft.Field,draft.Before,draft.After,Environment.TickCount64+120000);
                    selfPreviews[job]=preview;
                    return new {request=pending.Id,done=true,token=preview.Id,field=preview.Field,before=preview.Before,
                        value=preview.After,phone=preview.Phone,name=draft.Name,about=draft.About};
                }
                finally {pending.Cancel.Dispose();}
            }
            try
            {
                if(pending.Result.GetAwaiter().GetResult() is not SelfEditResult result)throw Changed();
                if(result.Result=="verified" &&
                   (!job.SelfAvailable(pending.Generation,pending.Approval) || job.SelfConnection!=pending.Connection))
                    result=new SelfEditResult("uncertain","changed",result.Field,result.Before,result.After,
                        result.Name,result.About,result.Phone);
                return new {request=pending.Id,done=true,result=result.Result,reason=result.Reason,field=result.Field,
                    before=result.Before,after=result.After,name=result.Name,about=result.About,phone=result.Phone,
                    audience=result.Audience};
            }
            finally {pending.Cancel.Dispose();}
        }
        if(op is not ("preview" or "commit"))throw new ArgumentException("请选择预览或确认修改。");
        if(selfEdits.TryGetValue(job,out var current))
        {
            if(op=="commit")throw new InvalidOperationException("请等待本次操作结束后重新预览。");
            if(!current.Result.IsCompleted && current.Kind=="commit")
                throw new InvalidOperationException("正在提交资料修改并核对结果，请等待完成后再操作。");
            selfEdits.Remove(job);
            if(!current.Result.IsCompleted)
                try {current.Cancel.Cancel();}
                catch(ObjectDisposedException){}
        }
        if(op=="preview")
        {
            string field=args.Text("field",10);
            if(!args.TryGetProperty("value",out var input) || input.ValueKind!=JsonValueKind.String)
                throw new ArgumentException("请输入要修改的资料。");
            string after=SelfValue(field,input.GetString()!);
            selfPreviews.Remove(job);
            int generation=args.Int("generation",-1),approval=job.ApprovalVersion;
            string connection=job.SelfConnection;
            var cancel=new CancellationTokenSource(TimeSpan.FromSeconds(20));
            var task=PreviewSelf(job,generation,approval,connection,field,after,cancel.Token);
            var operation=new SelfEditOperation(Guid.NewGuid().ToString("N"),job,generation,approval,connection,"preview",
                cancel,task);
            StartSelfEdit(job,operation);
            return new {request=operation.Id};
        }
        if(!args.Flag("confirm"))throw new InvalidOperationException("请先预览当前账号和改动，再确认提交。");
        string token=args.Text("token",32);
        if(token.Length!=32 || !token.All(Uri.IsHexDigit) || !selfPreviews.TryGetValue(job,out var ready) ||
           ready.Id!=token || ready.Generation!=args.Int("generation",-1) ||
           ready.Approval!=job.ApprovalVersion || ready.Connection!=job.SelfConnection ||
           ready.Phone!=job.Phone || ready.Expires<Environment.TickCount64)
        {
            throw new InvalidOperationException("预览已过期或账号已变化，请重新预览并确认修改。");
        }
        // Consume before starting. A duplicate click or late confirmation can
        // never issue a second update, even if the first result is unknown.
        selfPreviews.Remove(job);
        var cts=new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var commit=CommitSelf(ready,cts.Token);
        var running=new SelfEditOperation(Guid.NewGuid().ToString("N"),job,ready.Generation,ready.Approval,
            ready.Connection,"commit",cts,commit);
        StartSelfEdit(job,running);
        return new {request=running.Id};
    }

    // Only the open panel can poll its result. Never reuse a profile across
    // connection changes, even if both sessions have the same phone number.
    internal object OwnProfile(SqliteConnection db,JsonElement args)
    {
        string request=args.Text("request",32);
        if(args.Flag("cancel"))
        {
            if(ownProfile?.Id==request)StopOwnProfile();
            return new {cancelled=true};
        }
        if(args.TryGetProperty("phone",out _) || args.TryGetProperty("jid",out _) ||
           !jobs.TryGetValue(args.Text("connection",32),out var job) ||
           job.Account!=args.Text("account",30) || job.Role!=args.Text("role",20) ||
           !job.SelfAvailable(args.Int("generation",-1),args.Int("approval",-1)))throw Changed();
        job.CheckAccess(db);
        if(request=="")
        {
            var nickname=new ModuleDb(db).Scalar("SELECT nickname FROM maintenance_account WHERE code=$p0",job.Account) as string;
            StopOwnProfile();
            var cancel=new CancellationTokenSource(TimeSpan.FromSeconds(18));
            ownProfile=new(Guid.NewGuid().ToString("N"),job,job.ApprovalVersion,cancel,job.ViewSelf(cancel.Token));
            return new {request=ownProfile.Id,nickname};
        }
        if(ownProfile is not {} pending || pending.Id!=request || pending.Owner!=job ||
           pending.Approval!=job.ApprovalVersion)throw Changed();
        if(pending.Cancel.IsCancellationRequested){StopOwnProfile();throw Changed();}
        if(!pending.Result.IsCompleted)return new {request};
        try {return pending.Result.GetAwaiter().GetResult();}
        finally {StopOwnProfile();}
    }

    sealed partial class Job
    {
        internal bool SelfAvailable(int generation,int approval)=>Primary && Background && !Restoring &&
            phase=="online" && generation==access.Generation && approval==ApprovalVersion &&
            ValidPhone(Phone) && access.Phone==Phone && direct is {Status:"WORKING",Connection.Length:>0} &&
            direct.Me==Phone;
        internal string SelfConnection=>direct is {Status:"WORKING"} ? direct.Connection : "";
        internal Task<SelfProfile> ViewSelf(CancellationToken token,string? field=null)=>direct!.ViewSelf(token,field);
        internal Task<SelfEditAck> EditSelf(string field,string before,string value,string connection,int approval,CancellationToken token)=>
            direct!.EditSelf(field,before,value,connection,approval,token);
    }
}

internal sealed partial class DirectClient
{
    ContactRequest? selfRequest,selfEditRequest;
    readonly SemaphoreSlim profileReadGate=new(1,1);

    void ReceiveSelf(JsonElement data)
    {
        var item=Volatile.Read(ref selfRequest);
        if(item!=null && item.Id==data.Text("request") && data.Text("connectionId")==Connection)
            item.Result.TrySetResult(data.Clone());
    }

    void ReceiveSelfEdit(JsonElement data)
    {
        var item=Volatile.Read(ref selfEditRequest);
        if(item!=null && item.Id==data.Text("request") && data.Text("connectionId")==Connection)
            item.Result.TrySetResult(data.Clone());
    }

    internal async Task<SelfProfile> ViewSelf(CancellationToken token,string? field)
    {
        // Reopening the panel during verification must not replace the pending
        // read and leave the commit waiting for an answer it can never receive.
        await profileReadGate.WaitAsync(token).ConfigureAwait(false);
        try {return await ReadSelf(token,field).ConfigureAwait(false);}
        finally {profileReadGate.Release();}
    }

    async Task<SelfProfile> ReadSelf(CancellationToken token,string? field)
    {
        var connectionId=Connection;
        var approval=ApprovalVersion;
        var phone=Me;
        var item=new ContactRequest();
        var request=item.Id;
        Interlocked.Exchange(ref selfRequest,item);
        try
        {
            if(field==null)await Write(new {action="desktop-self",connectionId,request},connectionId,token);
            else await Write(new {action="desktop-self",connectionId,request,field},connectionId,token);
            var data=await item.Result.Task.WaitAsync(token).ConfigureAwait(false);
            token.ThrowIfCancellationRequested();
            if(!active || connectionId!=Connection || data.Text("connectionId")!=connectionId ||
               approval!=ApprovalVersion || Me!=phone || data.Text("phone",24)!=phone)
                throw new InvalidOperationException("账号连接已变化，请重新查看个人资料。");
            string photo="";
            if(data.TryGetProperty("data",out var img) && img.ValueKind==JsonValueKind.String &&
               img.GetString() is {Length:>0 and <=699052} raw)
                try {photo=WahaClient.ContactImage(raw,maxBytes:512*1024);}
                catch(Exception ex) when(ex is FormatException or InvalidOperationException) { }
            var privacy=new Dictionary<string,string>();
            if(data.TryGetProperty("privacy",out var prefs) && prefs.ValueKind==JsonValueKind.Object)
                foreach(string key in new[]{"last","online","profile","status","groupadd","readreceipts"})
                    if(prefs.Text(key,32) is "all" or "contacts" or "none" or "match_last_seen" or "contact_blacklist")
                        privacy[key]=prefs.Text(key,32);
            var about=data.TryGetProperty("about",out var value) && value.ValueKind==JsonValueKind.String
                ? data.Text("about",512) : null;
            return new SelfProfile(phone,data.Text("name",256),about,photo,privacy);
        }
        catch(OperationCanceledException) when(token.IsCancellationRequested)
        {
            if(Connection==connectionId && !stop.IsCancellationRequested)
                try {await Write(new {action="desktop-self",connectionId,request,cancel=true},connectionId,stop.Token);}
                catch(Exception ex) when(ex is IOException or OperationCanceledException or InvalidOperationException) { }
            throw;
        }
        finally {Interlocked.CompareExchange(ref selfRequest,null,item);}
    }

    internal async Task<SelfEditAck> EditSelf(string field,string before,string value,string connectionId,int approval,CancellationToken token)
    {
        var phone=Me;
        var item=new ContactRequest();
        var request=item.Id;
        Interlocked.Exchange(ref selfEditRequest,item);
        try
        {
            await Write(new {action="desktop-self-edit",connectionId,request,field,before,value},connectionId,token,
                requiredApproval:approval);
            var data=await item.Result.Task.WaitAsync(token).ConfigureAwait(false);
            token.ThrowIfCancellationRequested();
            if(!active || connectionId!=Connection || data.Text("connectionId")!=connectionId ||
               approval!=ApprovalVersion || Me!=phone || data.Text("phone",24)!=phone ||
               data.Text("field",10)!=field || !data.TryGetProperty("before",out var original) ||
               original.ValueKind!=JsonValueKind.String || original.GetString()!=before ||
               !data.TryGetProperty("value",out var applied) || applied.ValueKind!=JsonValueKind.String || applied.GetString()!=value)
                throw new InvalidOperationException("账号连接已变化，无法确认资料修改结果。");
            string result=data.Text("result",20);
            if(result is not ("accepted" or "stale" or "invalid" or "busy" or "unavailable" or "uncertain"))
                throw new InvalidOperationException("无法确认资料修改结果，请刷新核对。");
            string reason=data.Text("reason",20);
            if(reason is not ("timeout" or "disconnected" or "error" or "nochange"))reason="";
            return new SelfEditAck(result,reason,field,before,value);
        }
        catch(OperationCanceledException) when(token.IsCancellationRequested)
        {
            // Withdraw an in-flight check only. A submitted update cannot be recalled.
            if(Connection==connectionId && !stop.IsCancellationRequested)
                try {await Write(new {action="desktop-self-edit",connectionId,request,cancel=true},connectionId,stop.Token);}
                catch(Exception ex) when(ex is IOException or OperationCanceledException or InvalidOperationException) { }
            throw;
        }
        finally {Interlocked.CompareExchange(ref selfEditRequest,null,item);}
    }
}
