using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

internal sealed partial class DeviceImport
{
    // This grant stays beside the local pairing, outside backups. Authenticate it
    // against the exact workspace, account, device identity and authorization revision.
    // Never serialize a session token, WAHA secret or permission to send.
    sealed record SavedThread(string Phone,int Thread,int Customer);
    sealed record SavedRoom(int Id,string Jid,string Title,bool Media,long Since);
    sealed record ReceivePlan(string Scope,string Peer,bool Media,bool Portraits,bool IncludeArchived,
        bool SuggestFill,bool FillWhenLinked,bool ProfileNames=false,string Engine=DirectClient.Primary,SavedRoom[]? Rooms=null,SavedThread[]? Threads=null,
        Guid Epoch=default,bool AllRooms=false,bool AllRoomMedia=false,long AllRoomsSince=0)
    {
        internal JsonElement Args(string phone,string role)=>JsonSerializer.SerializeToElement(new {
            role,engine=Engine,scope=Scope,peer=Peer,media=Media,portraits=Portraits,profileNames=ProfileNames,includeArchived=IncludeArchived,
            suggestFill=SuggestFill,fillWhenLinked=FillWhenLinked,me=phone,confirm=true,background=true,
            // Legacy plans authorize only their saved rooms. Never infer
            // permission for future groups from the size of that list.
            allRooms=AllRooms,allRoomMedia=AllRoomMedia
        });
    }

    static string PlanFile(SqliteConnection db,string account,long generation)=>
        Path.Combine(DirectClient.Folder(db,account,generation),"receive.sealed");
    static string PlanFile(SqliteConnection db,Access a)=>PlanFile(db,a.Account,a.Generation);

    // Disconnect also cancels plans whose receiver failed or has not started yet.
    // Only current device generations in this workspace, never unrelated directories.
    internal static void ForgetReceivePlans(SqliteConnection db)
    {
        var accounts=new ModuleDb(db).Rows("""
            SELECT code,generation FROM maintenance_account
            WHERE generation>0
            """,r=>(Code:r.GetString(0),Generation:r.GetInt64(1)));
        foreach(var account in accounts)
        {
            var folder=DirectClient.Folder(db,account.Code,account.Generation);
            if(!Directory.Exists(folder))continue;
            File.Delete(Path.Combine(folder,"receive.sealed"));
            File.Delete(CheckpointFile(folder));
        }
    }

    static AesGcm Cipher(SqliteConnection db,object a)
    {
        var owner=(byte[])new ModuleDb(db).Scalar("SELECT owner FROM maintenance_local WHERE id=1")!;
        try
        {
            var key=HMACSHA256.HashData(owner,JsonSerializer.SerializeToUtf8Bytes(new {purpose="auto-receive-v1",a}));
            try { return new AesGcm(key,16); }
            finally { CryptographicOperations.ZeroMemory(key); }
        }
        finally { CryptographicOperations.ZeroMemory(owner); }
    }

    // A room pass can contain 100 live texts of 16,000 escaped characters.
    static int SealedLimit<T>()=>(typeof(T)==typeof(TextBatch)?16:8)*1024*1024;

    internal static void SavePlan<T>(SqliteConnection db,object a,string path,T plan)
    {
        var plain=JsonSerializer.SerializeToUtf8Bytes(plan);
        if(plain.Length>SealedLimit<T>())throw new InvalidOperationException("自动恢复范围过大。");
        var bytes=new byte[28+plain.Length];
        RandomNumberGenerator.Fill(bytes.AsSpan(0,12));
        using var cipher=Cipher(db,a);
        cipher.Encrypt(bytes.AsSpan(0,12),plain,bytes.AsSpan(28),bytes.AsSpan(12,16));
        var temp=path+"."+Guid.NewGuid().ToString("N");
        try
        {
            using(var file=File.Open(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                file.Write(bytes);
            File.Move(temp,path,true);
        }
        finally { File.Delete(temp); }
    }

    internal static T? LoadPlan<T>(SqliteConnection db,object a,string path) where T:class
    {
        var file=new FileInfo(path);
        if(!file.Exists || file.LinkTarget!=null || file.Length<29 || file.Length>SealedLimit<T>()+28)return null;
        var bytes=File.ReadAllBytes(file.FullName);
        var plain=new byte[bytes.Length-28];
        using var cipher=Cipher(db,a);
        try { cipher.Decrypt(bytes.AsSpan(0,12),bytes.AsSpan(28),bytes.AsSpan(12,16),plain); }
        catch(CryptographicException) { return null; }
        return JsonSerializer.Deserialize<T>(plain);
    }

    object Resume(SqliteConnection db,JsonElement args)
    {
        var code=args.Text("account",30);
        var a=Read(new ModuleDb(db),code);
        if(a.Role!=args.Text("role",20,"assistant") || a.Generation!=args.Int("generation",-1) || (!a.IsSeat && a.Transport!="device") || a.Port!=0 ||
           !a.IsSeat && !a.Archive || a.Paused || a.Phone=="")return new {started=false};
        if(args.TryGetProperty("revision",out _) && a.Revision!=args.Int("revision",-1))throw Changed();
        // A click can race automatic recovery. Do not open the pairing flow for
        // an existing job or treat it as a second successful start.
        if(jobs.Values.FirstOrDefault(j=>j.Account==code) is {} existing)
            return new {started=false,active=BackgroundWork(existing)};
        var plan=LoadPlan<ReceivePlan>(db,a,PlanFile(db,a));
        if(plan==null)return new {started=false};
        if(plan.Engine!=DirectClient.Preferred(db,code,a.Generation) || args.Text("engine",24,plan.Engine)!=plan.Engine ||
           !DirectClient.HasSession(db,code,a.Generation,plan.Engine))return new {started=false};
        if(a.IsSeat ? plan.Scope!="rooms" || plan.Rooms==null || plan.AllRoomMedia && !plan.AllRooms :
           plan.AllRooms || plan.AllRoomMedia || plan.Scope is not ("all" or "customers" or "single" or "known") ||
           plan.Scope=="known" && plan.Threads is not {Length:>0})throw Changed();
        var job=new Job(db,a,plan.Args(a.Phone,a.Role),true);
        job.BeginResume(plan);
        jobs.Add(job.Ticket,job);
        errors.Remove(code);
        revision++;
        return new {started=true};
    }

    sealed partial class Job
    {
        ReceivePlan? plan;
        public bool Restoring=>plan!=null;
        public bool AutoResume {get;private set;}
        public void BeginResume(ReceivePlan saved)
        {
            AutoResume=true;
            receiveEpoch=saved.Epoch;
            replayPending=receiveEpoch!=Guid.Empty && !Native;
            plan=saved;
            direct!.KeepRunning();
        }
        public void Restore(SqliteConnection db)
        {
            // The device keeps trying during a long outage and restarts a helper that is stuck.
            Poll(db);
            if(phase=="offline")throw new InvalidOperationException("请重新扫码连接设备。");
            if(phase!="ready")return;
            // Read everything before starting. A start that is already saved cannot be repeated.
            var selected=new List<Subscription>();
            if(access.IsSeat)
            {
                CheckAccess(db);
                var sql=new ModuleDb(db);
                foreach(var saved in plan!.Rooms!)
                {
                    var link=SeatOnline.Read(sql,new(Account,Role,access.Generation),saved.Id);
                    if(link.Jid!=saved.Jid || Native && saved.Media)throw Changed();
                    // No token or prior socket grant is reused. The first directory
                    // must confirm the same full JID before watch-groups.
                    selected.Add(new(saved.Id,new(saved.Jid,link.Title),saved.Since,saved.Media));
                }
            }
            Start(db,plan!.Args(access.Phone,Role));
            // A newly discovered group can have unread messages from the
            // offline interval. Trust only the original sealed grant time.
            if(allRooms && plan.AllRoomsSince>0)allRoomsSince=plan.AllRoomsSince;
            foreach(var grant in selected)rooms!.Watching.Add(grant.Id,grant);
            plan=null;
            if(receiveEpoch==Guid.Empty)
            {
                receiveEpoch=Guid.NewGuid();
                Remember(db,true);
            }
        }
        public void ClearPlan(SqliteConnection db)
        {
            if(!Direct)return;
            File.Delete(PlanFile(db,access));
            File.Delete(BatchPath(db));
            replayPending=false;
            receiveEpoch=Guid.NewGuid();
        }
        public void Remember(SqliteConnection db,bool enabled)
        {
            if(!Direct)return;
            if(enabled && !AutoResume)File.Delete(BatchPath(db));
            if(enabled && Background && rooms!=null)
            {
                var selected=rooms.Watching.Values.Select(r=>new SavedRoom(r.Id,r.Group.group,r.Group.title,r.Media,r.Since)).ToArray();
                SavePlan(db,access,PlanFile(db,access),new ReceivePlan("rooms","",false,false,false,false,false,
                    Engine:direct!.Engine,Rooms:selected,Epoch:receiveEpoch,AllRooms:allRooms,
                    AllRoomMedia:allRooms && allRoomMedia,AllRoomsSince:allRooms?allRoomsSince:0));
                AutoResume=true;
                return;
            }
            if(enabled && Background)
            {
                var scope=followCustomers?"customers":known!=null?"known":contact==null?"all":"single";
                var frozen=scope=="known"?known!.Select(k=>new SavedThread(k.Key,k.Value.Thread,k.Value.Customer)).ToArray():null;
                SavePlan(db,access,PlanFile(db,access),new ReceivePlan(scope,contact?.Phone??"",receiveMedia,portraits,
                    includeArchived,suggestFill,FillWhenLinked,profileNames,direct!.Engine,Threads:frozen,Epoch:receiveEpoch));
                AutoResume=true;
            }
            else
            {
                ClearPlan(db);
                AutoResume=false;
            }
        }
        public void SetAutoResume(SqliteConnection db,JsonElement args)
        {
            if(!Background || !Direct ||
               args.Text("account",30)!=Account || args.Text("role",20,"assistant")!=Role || args.Int("generation",-1)!=access.Generation ||
               !args.Flag("confirm"))throw Changed();
            CheckAccess(db);
            // Use the live receiver's scope exclusively, ignoring any caller-supplied options.
            Remember(db,args.Flag("enabled"));
        }
    }
}
