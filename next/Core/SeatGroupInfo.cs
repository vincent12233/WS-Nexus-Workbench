using Microsoft.Data.Sqlite;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Nexus;

// A read-only group snapshot for a support/VIP seat. It is filled only from
// the seat's own paired account through DirectGroups. The monitor's roster,
// events and profiles live in a separate pipeline and are never read here.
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
    internal static object View(JsonElement packet,string jid,string phone)
    {
        if(!GroupsCatalog.GroupId(jid) || Parse(packet,jid) is not {} info ||
           info.Self>=0 && info.Members[info.Self].Phone is {Length:>0} pn && pn!=phone)
            throw new InvalidOperationException("暂时无法核实群资料，请稍后刷新。");
        var owner=info.Members.FirstOrDefault(m=>m.Identity==info.Owner || info.OwnerPhone!="" && m.Phone==info.OwnerPhone);
        return new {
            info.Title,info.Description,info.MemberCount,info.Complete,
            owner=new {name=owner.Name??"",phone=owner.Phone??info.OwnerPhone,username=owner.Username??""},
            myRole=info.Self<0?"":info.Members[info.Self].Role,
            settings=new {info.Announce,info.Restrict,info.MemberAdd,info.JoinApproval,info.Ephemeral,
                community=info.Community!="",info.Created},
            members=info.Members.Select((m,i)=>new {m.Phone,m.Name,m.Username,m.Role,self=i==info.Self}).ToArray()
        };
    }
}

internal sealed partial class DeviceImport
{
    sealed record GroupLookup(string Id,Job Owner,string Grant,int Approval,CancellationTokenSource Cancel,Task<object> Result);
    GroupLookup? groupLookup;
    void StopGroupLookup()
    {
        if(groupLookup is not {} item)return;
        groupLookup=null;
        item.Cancel.Cancel();
        item.Cancel.Dispose();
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
        try {return pending.Result.GetAwaiter().GetResult();}
        finally {StopGroupLookup();}
    }

    sealed partial class Job
    {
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
    ContactRequest? groupInfoRequest;

    void ReceiveGroupInfo(JsonElement data)
    {
        var item=Volatile.Read(ref groupInfoRequest);
        if(item!=null && item.Id==data.Text("request") && data.Text("connectionId")==Connection &&
            Selected(Connection,WireText(data,"jid"),WireText(data,"token")))
            item.Result.TrySetResult(data.Clone());
    }

    internal async Task<object> ViewGroup(string connectionId,string jid,string token,CancellationToken cancel)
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
}
