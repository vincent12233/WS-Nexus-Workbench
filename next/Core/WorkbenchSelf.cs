using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

internal sealed partial class DeviceImport
{
    sealed record SelfLookup(string Id,Job Owner,int Approval,CancellationTokenSource Cancel,Task<object> Result);
    SelfLookup? ownProfile;

    void StopOwnProfile()
    {
        if(ownProfile is not {} item)return;
        ownProfile=null;
        item.Cancel.Cancel();
        item.Cancel.Dispose();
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
        internal Task<object> ViewSelf(CancellationToken token)=>direct!.ViewSelf(token);
    }
}

internal sealed partial class DirectClient
{
    ContactRequest? selfRequest;

    void ReceiveSelf(JsonElement data)
    {
        var item=Volatile.Read(ref selfRequest);
        if(item!=null && item.Id==data.Text("request") && data.Text("connectionId")==Connection)
            item.Result.TrySetResult(data.Clone());
    }

    internal async Task<object> ViewSelf(CancellationToken token)
    {
        var connectionId=Connection;
        var approval=ApprovalVersion;
        var phone=Me;
        var item=new ContactRequest();
        var request=item.Id;
        Interlocked.Exchange(ref selfRequest,item);
        try
        {
            await Write(new {action="desktop-self",connectionId,request},connectionId,token);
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
            return new {name=data.Text("name",256),about=data.Text("about",256),photo,privacy};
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
}
