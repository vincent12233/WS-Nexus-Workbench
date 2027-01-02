using Microsoft.Data.Sqlite;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Nexus;

internal sealed record GroupOwnerProfile(string Name,string Phone,string Username);
internal sealed record GroupSettingsProfile(bool? Announce,bool? Restrict,bool? MemberAdd,bool? JoinApproval,
    long? Ephemeral,bool Community,long? Created);
internal sealed record GroupMemberProfile(string Phone,string Name,string Username,string Role,bool Self);
internal sealed record GroupProfile(string Title,string Description,int MemberCount,bool Complete,
    GroupOwnerProfile Owner,string MyRole,GroupSettingsProfile Settings,GroupMemberProfile[] Members);
internal sealed record GroupEditAck(string Result,string Reason);

// A group snapshot and narrowly scoped permission editor for a support/VIP
// seat. Both are filled only from the seat's own paired account through
// DirectGroups; the monitor's roster, events and profiles are never read here.
internal static class SeatGroupInfo
{
    const int MaxMembers=4096;
    static readonly Regex PersonJid=new(@"\A(?:[1-9][0-9]{6,14}@s\.whatsapp\.net|[0-9]{1,22}@lid)\z",RegexOptions.Compiled);
    static readonly Regex Phone=new(@"\A\+[1-9][0-9]{6,14}\z",RegexOptions.Compiled);
    static readonly Regex Role=new(@"\A(?:owner|admin|member)\z",RegexOptions.Compiled);

    sealed record Parsed(string Title,string Description,string Owner,string OwnerPhone,int MemberCount,bool Complete,
        int Self,bool? Announce,bool? Restrict,bool? MemberAdd,bool? JoinApproval,long? Ephemeral,
        string Community,long? Created,(string Identity,string Phone,string Name,string Username,string Role)[] Members);

    static string? Required(JsonElement row,string field,int max,bool multiline=false)
    {
        if(!row.TryGetProperty(field,out var node) || node.ValueKind!=JsonValueKind.String)return null;
        return Clean(node.GetString()!,max,multiline);
    }

    static string? Optional(JsonElement row,string field,int max,bool multiline=false)
    {
        if(!row.TryGetProperty(field,out var node))return "";
        if(node.ValueKind==JsonValueKind.Null)return "";
        if(node.ValueKind!=JsonValueKind.String)return null;
        return Clean(node.GetString()!,max,multiline);
    }

    static string? Clean(string value,int max,bool multiline=false)
    {
        if(value.Length>max)return null;
        foreach(var ch in value)
            if(ch=='\u007f' || ch<32 && !(multiline && ch is '\n' or '\r' or '\t'))return null;
        return value.Trim();
    }

    static bool OptionalFlag(JsonElement row,string field,out bool? value)
    {
        value=null;
        if(!row.TryGetProperty(field,out var node) || node.ValueKind==JsonValueKind.Null)return true;
        if(node.ValueKind is not (JsonValueKind.True or JsonValueKind.False))return false;
        value=node.GetBoolean();
        return true;
    }

    static bool OptionalNumber(JsonElement row,string field,long min,long max,out long? value)
    {
        value=null;
        if(!row.TryGetProperty(field,out var node) || node.ValueKind==JsonValueKind.Null)return true;
        if(node.ValueKind!=JsonValueKind.Number || !node.TryGetInt64(out long number) || number<min || number>max)return false;
        value=number;
        return true;
    }

    static Parsed? Parse(JsonElement packet,string jid)
    {
        if(!packet.TryGetProperty("state",out var state) || state.ValueKind!=JsonValueKind.String || state.GetString()!="group-info")return null;
        if(!packet.TryGetProperty("jid",out var packetJid) || packetJid.ValueKind!=JsonValueKind.String || packetJid.GetString()!=jid)return null;
        if(!packet.TryGetProperty("ok",out var ok) || ok.ValueKind!=JsonValueKind.True)return null;
        if(!packet.TryGetProperty("data",out var data) || data.ValueKind!=JsonValueKind.Object)return null;
        if(!data.TryGetProperty("id",out var id) || id.ValueKind!=JsonValueKind.String || id.GetString()!=jid)return null;

        var rawTitle=Required(data,"title",120);
        var description=Required(data,"description",2048,true);
        if(rawTitle==null || description==null)return null;
        string title=GroupsCatalog.Title(rawTitle);
        if(title.Length>120)return null;

        var owner=Optional(data,"owner",128);
        var ownerPhone=Optional(data,"ownerPhone",16);
        if(owner==null || ownerPhone==null || owner!="" && !PersonJid.IsMatch(owner) ||
            ownerPhone!="" && !Phone.IsMatch(ownerPhone))return null;
        var myRole=Optional(data,"myRole",16);
        if(myRole==null || myRole!="" && !Role.IsMatch(myRole))return null;

        if(!OptionalNumber(data,"size",0,1_000_000,out var declared) ||
            !OptionalFlag(data,"announce",out var announce) ||
            !OptionalFlag(data,"restrict",out var restrict) ||
            !OptionalFlag(data,"memberAdd",out var memberAdd) ||
            !OptionalFlag(data,"joinApproval",out var joinApproval) ||
            !OptionalNumber(data,"ephemeral",0,1_000_000_000,out var ephemeral) ||
            !OptionalNumber(data,"created",1,DateTimeOffset.UtcNow.ToUnixTimeSeconds()+86400,out var created))return null;
        var community=Optional(data,"community",64);
        if(community==null || community!="" && !GroupsCatalog.GroupId(community))return null;

        if(!data.TryGetProperty("members",out var members) || members.ValueKind!=JsonValueKind.Array ||
            members.GetArrayLength()>MaxMembers)return null;
        var rows=new List<(string Identity,string Phone,string Name,string Username,string Role)>();
        var identities=new HashSet<string>(StringComparer.Ordinal);
        var phones=new HashSet<string>(StringComparer.Ordinal);
        foreach(var node in members.EnumerateArray())
        {
            if(node.ValueKind!=JsonValueKind.Object)return null;
            var identity=Required(node,"identity",128);
            var phone=Optional(node,"phone",16);
            var name=Optional(node,"name",120);
            var username=Optional(node,"username",64);
            var role=Required(node,"role",16);
            if(identity==null || phone==null || name==null || username==null || role==null ||
                !PersonJid.IsMatch(identity) || phone!="" && !Phone.IsMatch(phone) || !Role.IsMatch(role))
                return null;
            if(identity.EndsWith("@s.whatsapp.net",StringComparison.Ordinal) && identity!=phone.TrimStart('+')+"@s.whatsapp.net")return null;
            if(!identities.Add(identity) || phone!="" && !phones.Add(phone))return null;
            rows.Add((identity,phone,name,username,role));
        }
        int self=data.Int("self",-1);
        if(self< -1 || self>=rows.Count || self>=0 && myRole!=rows[self].Role)return null;
        if(declared<rows.Count)return null;
        bool complete=declared.HasValue && declared.Value==rows.Count;
        int memberCount=declared is long count?checked((int)Math.Min(count,int.MaxValue)):rows.Count;
        return new Parsed(title,description,owner,ownerPhone,memberCount,complete,self,
            announce,restrict,memberAdd,joinApproval,ephemeral,community,created,rows.ToArray());
    }

    // Only the open panel gets the validated projection. Never persist the
    // membership list, expose LIDs, or use these presentation roles as a grant.
    internal static GroupProfile View(JsonElement packet,string jid,string phone)
    {
        if(!GroupsCatalog.GroupId(jid) || Parse(packet,jid) is not {} info ||
           info.Self>=0 && info.Members[info.Self].Phone is {Length:>0} pn && pn!=phone)
            throw new InvalidOperationException("暂时无法核实群资料，请稍后刷新。");
        var owner=info.Members.FirstOrDefault(m=>m.Identity==info.Owner || info.OwnerPhone!="" && m.Phone==info.OwnerPhone);
        return new GroupProfile(info.Title,info.Description,info.MemberCount,info.Complete,
            new GroupOwnerProfile(owner.Name??"",owner.Phone??info.OwnerPhone,owner.Username??""),
            info.Self<0?"":info.Members[info.Self].Role,
            new GroupSettingsProfile(info.Announce,info.Restrict,info.MemberAdd,info.JoinApproval,info.Ephemeral,
                info.Community!="",info.Created),
            info.Members.Select((m,i)=>new GroupMemberProfile(m.Phone,m.Name,m.Username,m.Role,i==info.Self)).ToArray());
    }
}

internal sealed partial class DeviceImport
{
    sealed record GroupEditDraft(int GrantId,int Generation,int Approval,string Connection,string Grant,
        string Jid,string Field,bool Before,bool After,string Role,string Title,string Phone);
    sealed record GroupEditPreview(string Id,Job Owner,int GrantId,int Generation,int Approval,string Connection,
        string Grant,string Jid,string Field,bool Before,bool After,string Role,string Title,string Phone,long Expires);
    sealed record GroupEditOperation(string Id,Job Owner,int GrantId,int Generation,int Approval,string Connection,
        string Grant,string Jid,string Kind,CancellationTokenSource Cancel,Task<object> Result);
    sealed record GroupEditResult(string Result,string Reason,string Field,bool Before,bool After,string Role,
        string Title,string Phone,bool? Announce,bool? Restrict);
    sealed record GroupLookup(string Id,Job Owner,string Grant,int Approval,CancellationTokenSource Cancel,Task<GroupProfile> Result);
    GroupLookup? groupLookup;
    readonly Dictionary<Job,GroupEditOperation> groupEdits=new();
    readonly Dictionary<Job,GroupEditPreview> groupPreviews=new();
    void StopGroupLookup()
    {
        if(groupLookup is not {} item)return;
        groupLookup=null;
        item.Cancel.Cancel();
        item.Cancel.Dispose();
    }

    void StopGroupEdit(Job? owner=null)
    {
        foreach(var pair in groupEdits.ToArray())
        {
            if(owner!=null && pair.Key!=owner)continue;
            groupEdits.Remove(pair.Key);
            try {pair.Value.Cancel.Cancel();}
            catch(ObjectDisposedException){}
        }
        if(owner==null)groupPreviews.Clear();
        else groupPreviews.Remove(owner);
    }

    static bool RequiredFlag(JsonElement row,string field,out bool value)
    {
        value=false;
        if(!row.TryGetProperty(field,out var flag) || flag.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
            return false;
        value=flag.GetBoolean();
        return true;
    }

    static GroupEditResult GroupResult(GroupEditPreview preview,string result,string reason,GroupProfile? current=null)=>
        new(result,reason,preview.Field,preview.Before,preview.After,current?.MyRole??preview.Role,
            current?.Title??preview.Title,preview.Phone,current?.Settings.Announce,current?.Settings.Restrict);

    // Watching and the room directory change inside the desktop dispatcher.
    // Never walk those dictionaries from a device continuation without its lock.
    bool StillWatching(Job job,int id,string jid,string grant,string connection,int generation,int approval)
    {
        lock(serial)return job.GroupTargetSame(id,jid,grant,connection,generation,approval);
    }

    async Task<object> PreviewGroupEdit(Job job,DirectClient client,int grantId,int generation,int approval,
        string connection,string grant,string jid,string field,bool after,CancellationToken token)
    {
        var profile=await client.ViewGroup(connection,jid,grant,token).ConfigureAwait(false);
        if(!StillWatching(job,grantId,jid,grant,connection,generation,approval) ||
           profile.MyRole is not ("owner" or "admin"))
            throw new InvalidOperationException("只有当前群管理员或群主可以修改群权限。");
        bool? current=field=="announce"?profile.Settings.Announce:profile.Settings.Restrict;
        if(current is not bool before)throw new InvalidOperationException("设备未提供当前群设置，暂时无法修改。");
        if(before==after)throw new InvalidOperationException("新值与当前群设置相同，无需修改。");
        return new GroupEditDraft(grantId,generation,approval,connection,grant,jid,field,before,after,profile.MyRole,
            profile.Title,job.Phone);
    }

    async Task<object> CommitGroupEdit(Job job,DirectClient client,GroupEditPreview preview,CancellationToken token)
    {
        GroupProfile profile;
        try {profile=await client.ViewGroup(preview.Connection,preview.Jid,preview.Grant,token).ConfigureAwait(false);}
        catch(OperationCanceledException){return GroupResult(preview,"unavailable","timeout");}
        catch(Exception){return GroupResult(preview,"unavailable","error");}
        if(!StillWatching(job,preview.GrantId,preview.Jid,preview.Grant,preview.Connection,preview.Generation,
            preview.Approval))
            return GroupResult(preview,"stale","changed");
        if(profile.Title!=preview.Title)return GroupResult(preview,"stale","changed",profile);
        if(preview.Role is not ("owner" or "admin") || profile.MyRole!=preview.Role)
            return GroupResult(preview,"stale","role",profile);
        bool? current=preview.Field=="announce"?profile.Settings.Announce:profile.Settings.Restrict;
        if(current is not bool before)return GroupResult(preview,"unavailable","missing",profile);
        if(before!=preview.Before)
            return new GroupEditResult("stale","changed",preview.Field,before,preview.After,profile.MyRole,
                profile.Title,preview.Phone,profile.Settings.Announce,profile.Settings.Restrict);
        GroupEditAck ack;
        try
        {
            ack=await client.EditGroup(preview.Connection,preview.Jid,preview.Grant,preview.Field,preview.Before,
                preview.After,preview.Role,preview.Approval,token).ConfigureAwait(false);
        }
        catch(OperationCanceledException){return GroupResult(preview,"uncertain","timeout",profile);}
        catch(Exception){return GroupResult(preview,"uncertain","error",profile);}
        if(ack.Result!="accepted")return GroupResult(preview,ack.Result,ack.Reason,profile);
        GroupProfile after;
        try {after=await client.ViewGroup(preview.Connection,preview.Jid,preview.Grant,token).ConfigureAwait(false);}
        catch(OperationCanceledException){return GroupResult(preview,"uncertain","timeout",profile);}
        catch(Exception){return GroupResult(preview,"uncertain","error",profile);}
        if(!StillWatching(job,preview.GrantId,preview.Jid,preview.Grant,preview.Connection,preview.Generation,
            preview.Approval))
            return GroupResult(preview,"uncertain","changed",after);
        if(preview.Role is not ("owner" or "admin") || after.MyRole!=preview.Role)
            return GroupResult(preview,"unconfirmed","role",after);
        bool? now=preview.Field=="announce"?after.Settings.Announce:after.Settings.Restrict;
        if(now is not bool updated)return GroupResult(preview,"unconfirmed","missing",after);
        return new GroupEditResult(updated==preview.After?"verified":"unconfirmed","",preview.Field,preview.Before,
            preview.After,after.MyRole,after.Title,preview.Phone,after.Settings.Announce,after.Settings.Restrict);
    }

    void StartGroupEdit(Job job,GroupEditOperation operation)
    {
        groupEdits[job]=operation;
        _ = operation.Result.ContinueWith(_ =>
        {
            try {operation.Cancel.Dispose();}
            catch(ObjectDisposedException){}
        },CancellationToken.None,TaskContinuationOptions.ExecuteSynchronously,TaskScheduler.Default);
    }

    internal object GroupEdit(SqliteConnection db,JsonElement args)
    {
        string request=args.Text("request",32),op=args.Text("op",20);
        if(args.Flag("cancel"))
        {
            string discard=args.Text("token",32);
            if(discard.Length==32 && groupPreviews.Values.FirstOrDefault(p=>p.Id==discard) is {} draft)
                return new {cancelled=groupPreviews.Remove(draft.Owner)};
            var pending=request.Length==32 ? groupEdits.Values.FirstOrDefault(item=>item.Id==request) : null;
            if(pending is {Kind:"preview"})
            {
                StopGroupEdit(pending.Owner);
                return new {cancelled=true};
            }
            return new {cancelled=false};
        }
        if(args.TryGetProperty("phone",out _) ||
           !jobs.TryGetValue(args.Text("ticket",32),out var job) || job.Role is not ("support" or "vip") ||
           job.Account!=args.Text("account",30) || job.Role!=args.Text("role",20))throw Changed();
        job.CheckAccess(db);
        if(request!="")
        {
            if(request.Length!=32 || !request.All(Uri.IsHexDigit) ||
               !groupEdits.TryGetValue(job,out var pending) || pending.Id!=request)
                throw new InvalidOperationException("群权限预览或提交已变化，请重新核对。");
            if(op!=pending.Kind || args.Int("id",-1)!=pending.GrantId || args.Text("jid",64)!=pending.Jid ||
               args.Int("generation",-1)!=pending.Generation || args.Int("approval",-1)!=pending.Approval)throw Changed();
            if(!pending.Result.IsCompleted)return new {request=pending.Id,done=false};
            groupEdits.Remove(job);
            if(pending.Kind=="preview")
            {
                try
                {
                    if(pending.Result.GetAwaiter().GetResult() is not GroupEditDraft draft)throw Changed();
                    if(!StillWatching(job,pending.GrantId,draft.Jid,pending.Grant,pending.Connection,
                        pending.Generation,pending.Approval))throw Changed();
                    var preview=new GroupEditPreview(Guid.NewGuid().ToString("N"),job,pending.GrantId,
                        pending.Generation,pending.Approval,pending.Connection,pending.Grant,draft.Jid,draft.Field,
                        draft.Before,draft.After,draft.Role,draft.Title,draft.Phone,Environment.TickCount64+120000);
                    groupPreviews[job]=preview;
                    return new {request=pending.Id,done=true,token=preview.Id,field=preview.Field,before=preview.Before,
                        value=preview.After,role=preview.Role,jid=preview.Jid,title=preview.Title,phone=preview.Phone};
                }
                finally {pending.Cancel.Dispose();}
            }
            try
            {
                if(pending.Result.GetAwaiter().GetResult() is not GroupEditResult result)throw Changed();
                if(!job.GroupTargetSame(pending.GrantId,pending.Jid,pending.Grant,pending.Connection,
                       pending.Generation,pending.Approval))
                    return new {request=pending.Id,done=true,result="uncertain",reason="changed"};
                return new {request=pending.Id,done=true,result=result.Result,reason=result.Reason,field=result.Field,
                    before=result.Before,after=result.After,role=result.Role,title=result.Title,phone=result.Phone,
                    announce=result.Announce,restrict=result.Restrict};
            }
            finally {pending.Cancel.Dispose();}
        }
        if(op is not ("preview" or "commit"))throw new ArgumentException("请选择预览或确认修改。");
        var (client,connection,jid,grant)=job.GroupTarget(db,args);
        int grantId=args.Int("id",-1),generation=args.Int("generation",-1),approval=args.Int("approval",-1);
        if(grantId<0 || generation<0 || approval<0)throw Changed();
        if(groupEdits.TryGetValue(job,out var current))
        {
            if(op=="commit")throw new InvalidOperationException("请等待本次操作结束后重新预览。");
            if(!current.Result.IsCompleted && current.Kind=="commit")
                throw new InvalidOperationException("正在提交群权限修改并读取核对，请等待完成后再操作。");
            groupEdits.Remove(job);
            if(!current.Result.IsCompleted)
                try {current.Cancel.Cancel();}
                catch(ObjectDisposedException){}
        }
        if(op=="preview")
        {
            string field=args.Text("field",20);
            if(field is not ("announce" or "restrict"))
                throw new ArgumentException("只能修改群发言或群资料编辑权限。");
            if(!RequiredFlag(args,"value",out bool after))throw new ArgumentException("请检查群权限的新值。");
            groupPreviews.Remove(job);
            var cancel=new CancellationTokenSource(TimeSpan.FromSeconds(20));
            var task=PreviewGroupEdit(job,client,grantId,generation,approval,connection,grant,jid,field,after,cancel.Token);
            var operation=new GroupEditOperation(Guid.NewGuid().ToString("N"),job,grantId,generation,approval,
                connection,grant,jid,"preview",cancel,task);
            StartGroupEdit(job,operation);
            return new {request=operation.Id};
        }
        if(!args.Flag("confirm"))throw new InvalidOperationException("请先预览当前账号、群、角色和旧值，再确认提交。");
        string token=args.Text("token",32);
        if(token.Length!=32 || !token.All(Uri.IsHexDigit) ||
           !groupPreviews.TryGetValue(job,out var ready) || ready.Id!=token ||
           ready.GrantId!=grantId || ready.Generation!=generation || ready.Approval!=job.ApprovalVersion ||
           ready.Connection!=connection || ready.Grant!=grant || ready.Jid!=jid ||
           ready.Expires<Environment.TickCount64)
        {
            groupPreviews.Remove(job);
            throw new InvalidOperationException("预览已过期或账号、群、角色已变化，请重新预览并确认修改。");
        }
        groupPreviews.Remove(job);
        var cts=new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var commit=CommitGroupEdit(job,client,ready,cts.Token);
        var running=new GroupEditOperation(Guid.NewGuid().ToString("N"),job,ready.GrantId,ready.Generation,
            ready.Approval,ready.Connection,ready.Grant,ready.Jid,"commit",cts,commit);
        StartGroupEdit(job,running);
        return new {request=running.Id};
    }

    internal object GroupInfo(SqliteConnection db,JsonElement args)
    {
        string request=args.Text("request",32);
        if(args.Flag("cancel"))
        {
            if(groupLookup?.Id==request)StopGroupLookup();
            return new {cancelled=true};
        }
        if(!jobs.TryGetValue(args.Text("ticket",32),out var job) || job.Role is not ("support" or "vip") ||
            job.Account!=args.Text("account",30) || job.Role!=args.Text("role",20))throw Changed();
        job.CheckAccess(db);
        var (client,connection,jid,grant)=job.GroupTarget(db,args);
        if(request=="")
        {
            StopGroupLookup();
            var cancel=new CancellationTokenSource(TimeSpan.FromSeconds(16));
            groupLookup=new(Guid.NewGuid().ToString("N"),job,grant,job.ApprovalVersion,cancel,
                client.ViewGroup(connection,jid,grant,cancel.Token));
            return new {request=groupLookup.Id};
        }
        if(groupLookup is not {} pending || pending.Id!=request || pending.Owner!=job ||
            pending.Approval!=job.ApprovalVersion || pending.Grant!=grant)throw Changed();
        if(pending.Cancel.IsCancellationRequested){StopGroupLookup();throw Changed();}
        if(!pending.Result.IsCompleted)return new {request};
        try
        {
            var profile=pending.Result.GetAwaiter().GetResult();
            job.NoteMembers(args.Int("id"),grant,profile);
            return profile;
        }
        finally {StopGroupLookup();}
    }

    sealed partial class Job
    {
        internal bool GroupTargetSame(int id,string jid,string grant,string connection,int generation,int approval)=>
            rooms is {} state && state.Watching.TryGetValue(id,out var current) && current.Token==grant &&
            current.Group.group==jid && state.Connection==connection && RoomOnline(current) &&
            access.Generation==generation && ApprovalVersion==approval;

        // Lets a draft mention someone who has not written in this group yet.
        internal void NoteMembers(int id,string grant,GroupProfile profile)
        {
            if(rooms?.Watching.GetValueOrDefault(id) is {} current && current.Token==grant)
                current.Members=profile.Members.Where(m=>!m.Self && m.Phone!="").Select(m=>m.Phone).ToHashSet();
        }

        internal (DirectClient Client,string Connection,string Jid,string Grant) GroupTarget(SqliteConnection db,JsonElement args)
        {
            if(rooms is not {} state || !state.Watching.TryGetValue(args.Int("id"),out var grant) ||
                !RoomOnline(grant) || args.Int("generation",-1)!=access.Generation ||
                args.Int("approval",-1)!=ApprovalVersion || args.Text("jid",64)!=grant.Group.group)
                throw Changed();
            var link=SeatOnline.Read(new ModuleDb(db),state.Seat,grant.Id);
            if(link.Jid!=grant.Group.group)throw Changed();
            return (direct!,state.Connection,link.Jid,grant.Token);
        }
    }
}

internal sealed partial class DirectClient
{
    readonly SemaphoreSlim groupReadGate=new(1,1);
    ContactRequest? groupInfoRequest;
    ContactRequest? groupEditRequest;

    void ReceiveGroupInfo(JsonElement data)
    {
        var item=Volatile.Read(ref groupInfoRequest);
        if(item!=null && item.Id==data.Text("request") && data.Text("connectionId")==Connection &&
            Selected(Connection,WireText(data,"jid"),WireText(data,"token")))
            item.Result.TrySetResult(data.Clone());
    }

    void ReceiveGroupEdit(JsonElement data)
    {
        var item=Volatile.Read(ref groupEditRequest);
        if(item!=null && item.Id==data.Text("request") && data.Text("connectionId")==Connection &&
            Selected(Connection,WireText(data,"jid"),WireText(data,"token")))
            item.Result.TrySetResult(data.Clone());
    }

    internal async Task<GroupProfile> ViewGroup(string connectionId,string jid,string token,CancellationToken cancel)
    {
        // Keep a panel refresh from replacing a commit's read-back on the wire.
        await groupReadGate.WaitAsync(cancel).ConfigureAwait(false);
        try {return await ReadGroup(connectionId,jid,token,cancel).ConfigureAwait(false);}
        finally {groupReadGate.Release();}
    }

    async Task<GroupProfile> ReadGroup(string connectionId,string jid,string token,CancellationToken cancel)
    {
        bool Current()=>role is "support" or "vip" && GroupConnection(connectionId) && Selected(connectionId,jid,token);
        if(!Current())throw new InvalidOperationException("当前群聊接收范围已变化。");
        var item=new ContactRequest();
        var request=item.Id;
        Interlocked.Exchange(ref groupInfoRequest,item);
        try
        {
            await Write(new {action="group-info",connectionId,jid,token,request},connectionId,cancel);
            var data=await item.Result.Task.WaitAsync(cancel).ConfigureAwait(false);
            cancel.ThrowIfCancellationRequested();
            if(!Current() || data.Text("token")!=token || data.Text("jid")!=jid)
                throw new InvalidOperationException("当前群聊接收范围已变化。");
            return SeatGroupInfo.View(data,jid,Me);
        }
        catch(OperationCanceledException) when(cancel.IsCancellationRequested)
        {
            if(Current() && !stop.IsCancellationRequested)
                try {await Write(new {action="group-info",connectionId,request,cancel=true},connectionId,stop.Token);}
                catch(Exception ex) when(ex is IOException or OperationCanceledException or InvalidOperationException) { }
            throw;
        }
        finally {Interlocked.CompareExchange(ref groupInfoRequest,null,item);}
    }

    internal async Task<GroupEditAck> EditGroup(string connectionId,string jid,string token,string field,
        bool before,bool after,string expectedRole,int approval,CancellationToken cancel)
    {
        bool Current()=>role is "support" or "vip" && GroupConnection(connectionId) && Selected(connectionId,jid,token);
        if(!Current())throw new InvalidOperationException("当前群聊接收范围已变化。");
        var item=new ContactRequest();
        var request=item.Id;
        Interlocked.Exchange(ref groupEditRequest,item);
        try
        {
            await Write(new {action="group-info-edit",connectionId,jid,token,request,field,before,value=after,
                role=expectedRole},connectionId,cancel,requiredApproval:approval);
            var data=await item.Result.Task.WaitAsync(cancel).ConfigureAwait(false);
            cancel.ThrowIfCancellationRequested();
            if(!Current() || data.Text("jid")!=jid || data.Text("token")!=token || data.Text("request")!=request ||
               data.Text("field",20)!=field || !TryFlag(data,"before",out var cameBefore) || cameBefore!=before ||
               !TryFlag(data,"value",out var cameAfter) || cameAfter!=after || data.Text("role",10)!=expectedRole)
                throw new InvalidOperationException("当前群聊或群权限已变化，请重新核对。");
            string result=data.Text("result",20);
            if(result is not ("accepted" or "stale" or "invalid" or "busy" or "unavailable" or "uncertain"))
                throw new InvalidOperationException("无法确认群权限修改结果，请刷新核对。");
            string reason=data.Text("reason",20);
            if(reason is not ("timeout" or "disconnected" or "error" or "nochange" or "role" or "metadata" or "missing"))
                reason="";
            return new GroupEditAck(result,reason);
        }
        catch(OperationCanceledException) when(cancel.IsCancellationRequested)
        {
            // The helper can still abandon an update while rechecking metadata.
            if(Current() && !stop.IsCancellationRequested)
                try {await Write(new {action="group-info-edit",connectionId,request,cancel=true},connectionId,stop.Token);}
                catch(Exception ex) when(ex is IOException or OperationCanceledException or InvalidOperationException) { }
            throw;
        }
        finally {Interlocked.CompareExchange(ref groupEditRequest,null,item);}
    }
}
