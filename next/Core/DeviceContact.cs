using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

internal sealed record ContactResult(string name,string pushname,string photo,string note,string transport);

internal sealed partial class DeviceImport
{
    sealed record Lookup(string Ticket,string Account,string Peer,int Customer,int Thread,int Version,bool Photo,
        Job Owner,int Approval,CancellationTokenSource Cancel,Task<object> Task,bool Portrait)
    {
        public string? Preview { get; private set; }
        string readAt="";
        long expiresAt;

        // The original two-minute deadline never moves when the viewer reopens.
        public object ReadPreview(string photo)
        {
            if(Preview==null)
            {
                Cancel.CancelAfter(TimeSpan.FromMinutes(2));
                readAt=Now;
                expiresAt=DateTimeOffset.UtcNow.AddMinutes(2).ToUnixTimeMilliseconds();
                Preview=photo;
            }
            return new {photo=Preview,preview=Ticket,readAt,expiresAt};
        }
    }
    // Visible thumbnails use their own slot so scrolling cannot cancel an explicit check.
    Lookup? manualLookup,thumbnailLookup,chatCard;

    // A preview belongs to an open private chat, not to a CRM entry. Recheck
    // both the receiver and the incoming message evidence when polling.
    internal object ChatCard(SqliteConnection db,JsonElement args)
    {
        string request=args.Text("request",32);
        if(args.Flag("cancel"))
        {
            if(chatCard?.Ticket==request)StopContact(ref chatCard);
            return new {cancelled=true};
        }
        string account=args.Text("account",30),phone=args.Text("phone",24);
        int thread=args.Int("threadId"),customer=args.Int("customerId"),generation=args.Int("generation",-1);
        var job=ChatPeer(db,args);
        if(request=="")
        {
            var cancel=CancellationTokenSource.CreateLinkedTokenSource(job.ContactToken(false));
            cancel.CancelAfter(TimeSpan.FromSeconds(25));
            StopContact(ref chatCard);
            chatCard=new(Guid.NewGuid().ToString("N"),account,phone,customer,thread,generation,true,job,job.ApprovalVersion,
                cancel,job.ViewCard(phone,cancel.Token),false);
            return new {request=chatCard.Ticket};
        }
        if(chatCard is not {} item || item.Ticket!=request || item.Owner!=job || item.Peer!=phone ||
            item.Approval!=job.ApprovalVersion || item.Customer!=customer || item.Thread!=thread ||
            item.Version!=generation || item.Cancel.IsCancellationRequested)throw Changed();
        if(!item.Task.IsCompleted)return new {request};
        try {return item.Task.GetAwaiter().GetResult();}
        finally {StopContact(ref chatCard);}
    }

    // The exact receiver and the incoming message that opened this private chat.
    Job ChatPeer(SqliteConnection db,JsonElement args)
    {
        string account=args.Text("account",30),role=args.Text("role",20),phone=args.Text("phone",24);
        var sql=new ModuleDb(db);
        int thread=args.Int("threadId"),customer=args.Int("customerId"),generation=args.Int("generation",-1);
        var job=Online(db,account,role,phone,false);
        if(!job.Primary || role is not ("assistant" or "third") || generation!=Maintenance.Generation(sql,account) ||
            job.Ticket!=args.Text("connection",32) || job.ApprovalVersion!=args.Int("approval",-1) ||
            Maintenance.IsExcluded(sql,phone) || !ValidPhone(phone))throw Changed();
        if(thread==0)
        {
            if(customer!=0 || !Assistant.UnmatchedNumber(sql,phone) ||
                !Workspace.WaitingIncoming(sql,account,phone,generation,role))throw Changed();
        }
        else if(sql.Id("""
            SELECT 1 FROM ws_thread t JOIN ws_customer c ON c.id=t.customer
            WHERE t.id=$p0 AND t.account=$p1 AND c.id=$p2 AND c.phone=$p3 AND c.archived=0
            AND EXISTS(SELECT 1 FROM as_pending p JOIN wa_incoming i ON i.pending=p.id
                JOIN ws_message m ON m.id=p.message WHERE m.thread=t.id AND p.phone=c.phone
                AND p.account=t.account AND p.outgoing=0
                AND NOT EXISTS(SELECT 1 FROM wa_change ch WHERE ch.pending=p.id AND (ch.kind='revoke' OR ch.preserved=1)))
            """,thread,account,customer,phone)!=1)throw Changed();
        return job;
    }

    sealed partial class Job
    {
        internal Task<object> ViewCard(string peer,CancellationToken token)=>direct!.ViewCard(peer,token);
    }

    static void StopContact(ref Lookup? lookup)
    {
        if(lookup==null) return;
        lookup.Cancel.Cancel();
        lookup.Cancel.Dispose();
        lookup=null;
    }

    object ContactAction(SqliteConnection db,string action,JsonElement args)
    {
        var sql=new ModuleDb(db);
        if(action=="device.contactSources")return ContactSources(db,sql,args);
        bool thumbnail=action=="device.contact"?args.Flag("thumbnail"):thumbnailLookup?.Ticket==args.Text("ticket",32);
        ref var lookup=ref (thumbnail?ref thumbnailLookup:ref manualLookup);
        void Check(string account,string peer,int customer,int thread,int version,bool photo)
        {
            if(!ValidPhone(peer) || Maintenance.IsExcluded(sql,peer) ||
                sql.Id("""
                    SELECT 1 FROM ws_thread t JOIN ws_customer c ON c.id=t.customer
                    WHERE t.account=$p0 AND t.id=$p1 AND c.id=$p2 AND c.phone=$p3 AND c.version=$p4 AND c.archived=0
                    """,account,thread,customer,peer,version)!=1)
                throw new InvalidOperationException("请核对账号、客户及带国家区号的完整号码。");
            if(photo && !Assistant.CanReceiveMedia(sql,account,peer))
                throw new InvalidOperationException("请先核对媒体接收权限，或取消查询头像。");
        }
        if(action=="device.contact")
        {
            if(!args.Flag("confirm"))throw new InvalidOperationException("请确认本次查询。");
            var account=args.Text("account",30);
            var peer=args.Text("peer",24);
            int customer=args.Int("customerId"),thread=args.Int("threadId"),version=args.Int("version");
            bool photo=args.Flag("photo");
            bool portrait=args.Flag("portrait");
            if(portrait && (!photo || thumbnail || !args.TryGetProperty("connection",out _)))throw Changed();
            Check(account,peer,customer,thread,version,photo);
            if(portrait)CheckPortrait(sql,account,customer,thread,version,peer);
            var owner=Online(db,account,args.Text("role",20,"assistant"),peer,false);
            if(thumbnail && !photo ||
                (thumbnail || args.TryGetProperty("connection",out _)) &&
                (owner.Ticket!=args.Text("connection",32) || owner.ApprovalVersion!=args.Int("approval",-1)))throw Changed();
            var token=owner.ContactToken(photo);
            StopContact(ref lookup);
            var cancel=CancellationTokenSource.CreateLinkedTokenSource(token);
            cancel.CancelAfter(TimeSpan.FromMinutes(1));
            lookup=new(Guid.NewGuid().ToString("N"),account,peer,customer,thread,version,photo,owner,owner.ApprovalVersion,
                cancel,owner.LookupContact(peer,photo,thumbnail,cancel.Token),portrait);
            return new {ticket=lookup.Ticket};
        }
        var job=lookup;
        if(job==null || job.Ticket!=args.Text("ticket",32) || job.Cancel.IsCancellationRequested)
            throw new InvalidOperationException("联系人查询已结束。");
        if(action=="device.contactCancel"){ StopContact(ref lookup);return new {cancelled=true}; }
        if(action=="device.contactSave")
        {
            if(!job.Portrait || job.Preview==null || !args.Flag("confirm") ||
                args.Int("id")!=job.Customer || args.Int("version")!=job.Version)
                throw new InvalidOperationException("请确认当前客户及本次查询的头像。");
        }
        else if(action!="device.contactPoll" && !(action=="device.contactValidate" && job.Preview!=null))
            throw new ArgumentException("未知联系人操作。");
        try
        {
            var owner=Online(db,job.Account,job.Owner.Role,job.Peer,false);
            if(owner!=job.Owner || owner.ApprovalVersion!=job.Approval)throw Changed();
            Check(job.Account,job.Peer,job.Customer,job.Thread,job.Version,job.Photo);
            if(job.Portrait)
            {
                if(owner.ContactToken(true).IsCancellationRequested)throw Changed();
                CheckPortrait(sql,job.Account,job.Customer,job.Thread,job.Version,job.Peer);
            }
        }
        catch { StopContact(ref lookup);throw; }
        if(action=="device.contactValidate")
        {
            if(!args.Flag("reopen"))return new {valid=true};
            if(args.Int("id")!=job.Customer || args.Int("version")!=job.Version || args.Text("account",30)!=job.Account)
            {
                StopContact(ref lookup);
                throw Changed();
            }
            return job.ReadPreview(job.Preview!);
        }
        if(!job.Task.IsCompleted)return new {ticket=job.Ticket};
        bool hold=false;
        try
        {
            if(action=="device.contactSave")return SavePortrait(db,job);
            var result=job.Task.GetAwaiter().GetResult();
            if(!job.Portrait || result is not ContactResult card || card.photo=="")return result;
            var preview=job.ReadPreview(card.photo);
            hold=true;
            return preview;
        }
        finally { if(!hold)StopContact(ref lookup); }
    }
}

internal sealed partial class WahaClient
{
    internal Task<object> LookupContact(string me,string peer,bool photo,CancellationToken token) =>
        Read<object>(async ct=>{
            await RequireSameSession(me,ct).ConfigureAwait(false);
            string query="?contactId="+Uri.EscapeDataString(peer[1..]+"@c.us")+"&session="+session;
            using var response=await Get("contacts"+query,128*1024,ct).ConfigureAwait(false);
            var card=response.RootElement;
            if(Address(Field(card,"id")).Phone!=peer || NonPrivate(card) ||
                Text(card,"number") is {Length:>0} number && "+"+number.TrimStart('+')!=peer ||
                Field(card,"isMe").ValueKind==JsonValueKind.True) throw InvalidResponse();
            string name=Text(card,"name"),pushname=Text(card,"pushname");
            if(name.Length>256 || pushname.Length>256)throw InvalidResponse();
            string image="",note="";
            if(photo)
            {
                // No request is made to a remote profile URL, even when WAHA supplies one.
                using var avatar=await Get("contacts/profile-picture"+query,512*1024,ct).ConfigureAwait(false);
                var src=Text(avatar.RootElement,"profilePictureURL");
                int pos=src.IndexOf(";base64,",StringComparison.Ordinal);
                if(src.StartsWith("data:image/",StringComparison.OrdinalIgnoreCase) && pos is >11 and <24)
                    image=ContactImage(src[(pos+8)..],src[5..pos]);
                else note=src==""?"设备未提供头像。":"设备仅提供外部链接，未加载头像。";
            }
            await RequireSameSession(me,ct).ConfigureAwait(false);
            return new ContactResult(name,pushname,image,note,"waha");
        }, token);
}
