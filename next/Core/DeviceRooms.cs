using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

internal sealed partial class DeviceImport
{
    internal WorkbenchCapabilities RoomTextStatus(SqliteConnection db,JsonElement chat,bool restarting)
    {
        string account=chat.Text("account",30),role=chat.Text("role",20);
        var job=jobs.Values.FirstOrDefault(j=>j.Account==account && j.Role==role && j.Background);
        try
        {
            if(job==null)throw Changed();
            job.CheckAccess(db);
            return job.RoomTextStatus(db,chat,restarting);
        }
        catch(InvalidOperationException)
        {
            return new("direct","",["请使用设备直连，确认当前账号正在接收此群。"]);
        }
    }

    internal object WorkbenchRoom(SqliteConnection db,string action,JsonElement args)
    {
        if(!jobs.TryGetValue(args.Text("ticket",40),out var job) || job.Role is not ("support" or "vip") ||
           job.Account!=args.Text("account",30) || job.Role!=args.Text("role",20) ||
           args.Flag("sendFiles") && action!="seat.enableText" || args.Flag("autoRead") ||
           action is "seat.enableText" or "assistant.room" or "seat.changePrepare" or "seat.changeStart" && (args.Int("quoteId")!=0 || args.TryGetProperty("file",out _)) ||
           args.TryGetProperty("data",out _) || args.TryGetProperty("filename",out _))throw Changed();
        job.CheckAccess(db);
        job.RequireRoomText(db,args,action=="seat.enableText");
        if(action=="seat.enableText")
        {
            revision++;
            return job.Progress();
        }
        if(action=="assistant.room")return Assistant.Run(db,action,args);
        if(action is "seat.changePrepare" or "seat.changeStart")return RoomChange(db,job,action,args);
        return SeatAction(db,action,args,workbenchText:true);
    }

    // Receiving both groups on the current connection is enough to copy between their drafts.
    // Sending still needs the target group's own grant, preview and confirmation.
    internal object ForwardRoom(SqliteConnection db,JsonElement args)
    {
        if(!args.TryGetProperty("target",out var to) || to.ValueKind!=JsonValueKind.Object ||
            args.EnumerateObject().Any(p=>p.Name is not ("role" or "account" or "ticket" or "generation" or "approval" or "expectedSender" or
                "id" or "jid" or "title" or "messageId" or "expectedText" or "expectedName" or "target")))
            throw new ArgumentException("请重新选择要转发的消息和群聊。");
        if(!jobs.TryGetValue(args.Text("ticket",40),out var job) || job.Role is not ("support" or "vip") ||
            job.Account!=args.Text("account",30) || job.Role!=args.Text("role",20) || to.Int("id")==args.Int("id"))throw Changed();
        job.CheckAccess(db);
        job.RequireRooms(db,args,to);
        return Workspace.ForwardRoom(db,args,to.Int("id"));
    }

    object SeatAction(SqliteConnection db,string action,JsonElement args,bool workbenchText=false)
    {
        string role=args.Text("role",20),account=args.Text("account",30);
        if(role is not ("support" or "vip"))throw Changed();
        if(action=="seat.poll")
        {
            string operation=args.Text("operation",32);
            if(!receipts.TryGetValue(operation,out var r)||r.Role!=role||r.Account!=account)
                throw new InvalidOperationException("本次发送结果已失效，请核对手机与群聊记录。");
            // A verified echo may have settled the operation since the original
            // connection was lost, including before the UI's first poll.
            if(r.Phase=="unknown" && new ModuleDb(db).Id("""
                SELECT 1 FROM seat_delivery d JOIN seat_link l ON l.room=d.room
                JOIN maintenance_account a ON a.code=l.account AND a.generation=l.generation
                WHERE d.operation=$p0 AND d.phase='sent' AND l.account=$p1 AND a.role=$p2
                """,operation,account,role)==1)
                receipts[operation]=r=r with {Phase="sent",Error=""};
            return new {operation,r.Phase,r.Error};
        }
        if(!jobs.TryGetValue(args.Text("ticket",40),out var job) || !job.Background ||
            job.Role!=role || job.Account!=account)throw Changed();
        job.CheckAccess(db);
        switch(action)
        {
            case "seat.directory": return job.Directory(new ModuleDb(db),args);
            case "seat.refresh": return job.RefreshRooms();
            case "seat.watchAll":
                job.WatchAll(db,args);
                revision++;
                return job.Progress();
            case "seat.watch":
            case "seat.unwatch":
                var result=job.Subscribe(db,args,action=="seat.watch",serial);
                revision++;
                return result;
            case "seat.prepare": return job.Review(db,args,action,workbenchText).Preview();
            case "seat.resolve":
                var resolved=job.Review(db,args,action,workbenchText);
                revision++;
                return new {operation=resolved.Operation,phase="checked_"+args.Text("verified"),error=""};
            case "seat.send":
                var item=job.Review(db,args,action,workbenchText);
                StartTransfer(job,item.Operation,()=>job.Send(item,serial,db),(connection,phase,sent)=>
                    SeatOnline.Finish(connection,item,phase,sent),item.Id);
                return new {operation=item.Operation,phase="sending",error=""};
            default: throw new ArgumentException("没有此群聊操作。");
        }
    }

    sealed partial class Job
    {
        // A new subscription is a new grant, including when the same room is
        // immediately reselected. Never commit a late page under a later grant.
        sealed record Subscription(int Id,WahaClient.GroupHeader Group,long Since,bool Media)
        {
            public WahaClient.GroupHeader Group {get;set;}=Group;
            public bool Media {get;set;}=Media;
            public Func<WahaClient.RoomMessage,bool>? AllowMedia;
            // Stable across socket rotation only. A new authorization gets a new queue.
            public string QueueId {get;init;}=Guid.NewGuid().ToString("N");
            public readonly string Token=Guid.NewGuid().ToString("N");
            // This subscription is replaced on reconnect or a new watch. Its grant
            // never enters a saved receive plan or the account-wide send switch.
            public (string Ticket,int Approval,string Connection)? TextGrant;
            // An explicit extension of TextGrant. It has no meaning once that lapses.
            public bool FileGrant;
            // Numbers of the member list last opened under this grant. Kept in memory only.
            public HashSet<string> Members=[];
            public SeatOnline.Link? Link;
            public readonly PageScan Pages=new();
            public int Position;
            public long Previous,Newest,Boundary;
            public string Head="",Edge="";
            public bool Scanned,Chronological;

            public void Reset()
            {
                Link=null;
                Position=0;
            }
        }

        sealed class RoomState(SeatOnline.Seat seat)
        {
            public readonly SeatOnline.Seat Seat=seat;
            public readonly Dictionary<string,WahaClient.GroupHeader> Catalog=new();
            public readonly Dictionary<int,Subscription> Watching=new();
            public readonly Queue<Subscription> Queue=new();
            public readonly Dictionary<string,Subscription> ByGroup=new();
            public Dictionary<string,Subscription> PictureGrants=new();
            public string Connection="",Request="";
            public long Deadline;
            public long RefreshAt,DiscoveryAt,NextDiscovery;
            public long RetryAt;
            public int RetrySeconds=10;
            public bool Ready,PlanChanged;
            public string Approval="",CatalogNotice="";
            public bool ConflictingReplay;
            public string Notice=>CatalogNotice+(ConflictingReplay?"群消息编号冲突，已保留原记录并跳过冲突内容，请在手机核对。":"");
            public int ApprovedVersion;
        }
        RoomState? rooms;

        void NoteRoomConflicts(RoomState state,int count)
        {
            if(count==0)return;
            invalid+=count;
            state.ConflictingReplay=true;
            Committed=true;
        }

        bool Ready(RoomState state)=>state.Ready && (direct==null || state.Connection!="" && state.Connection==direct.Connection &&
            (state.Request=="" || Environment.TickCount64<state.Deadline));

        public object Directory(ModuleDb sql,JsonElement args)
        {
            var state=rooms??throw Changed();
            if(!Ready(state))return new {ready=false,rows=Array.Empty<object>(),total=0};
            var query=args.Text("query",120);
            var items=state.Catalog.Values.Where(g=>g.title.Contains(query,StringComparison.OrdinalIgnoreCase) ||
                g.group.Contains(query,StringComparison.OrdinalIgnoreCase)).ToList();
            var links=sql.Rows("SELECT jid,room FROM seat_link WHERE account=$p0 AND generation=$p1",
                r=>(jid:r.GetString(0),id:r.GetInt32(1)),Account,access.Generation).ToDictionary(x=>x.jid,x=>x.id);
            var rows=items.Skip(Math.Max(0,args.Int("offset"))).Take(50).Select(g=>{
                int id=links.GetValueOrDefault(g.group);
                var grant=state.Watching.GetValueOrDefault(id);
                return new {jid=g.group,g.title,id,watching=grant!=null,media=grant?.Media==true};
            }).ToArray();
            return new {ready=true,rows,total=items.Count};
        }

        public object RefreshRooms()
        {
            var state=rooms??throw Changed();
            if(phase=="reconnecting")throw new InvalidOperationException("请等待本机连接恢复。");
            if(direct!=null)
            {
                if(Ready(state))RequestDeviceCatalog(state,state.Connection);
            }
            else if(state.Ready)
            {
                state.Ready=false;
                state.Catalog.Clear();
                state.Approval="";
                offset=0;
                if(phase=="waiting")resumeAt=nextCheck=0;
            }
            return new {ready=false};
        }

        // An existing receiver needs a new, explicit grant to cover future joins.
        // Do not replace live tokens when expanding the scope or enabling attachments.
        public void WatchAll(SqliteConnection db,JsonElement args)
        {
            var state=rooms??throw Changed();
            bool media=args.Flag("allRoomMedia"),files=args.Flag("sendFiles");
            if(direct==null || phase!="online" || !Ready(state) || direct.Status!="WORKING" || direct.Me!=phone ||
                !args.Flag("confirm") || !args.Flag("allRooms") || args.Int("generation",-1)!=access.Generation ||
                args.Int("approval",-1)!=ApprovalVersion || media && Native || files && (!send || !media))throw Changed();
            var previous=(allRooms,allRoomMedia,allRoomsSince,sendFiles);
            var existing=state.Watching.Keys.ToHashSet();
            var upgrades=media?state.Watching.Values.Where(g=>!g.Media).ToArray():[];
            if(!allRooms)allRoomsSince=DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            allRooms=true;
            allRoomMedia=media;
            sendFiles|=files;
            try
            {
                foreach(var grant in upgrades)grant.Media=true;
                IncludeJoinedRooms(db,state,true);
                if(AutoResume)Remember(db,true);
            }
            catch
            {
                (allRooms,allRoomMedia,allRoomsSince,sendFiles)=previous;
                foreach(var grant in upgrades)grant.Media=false;
                foreach(var id in state.Watching.Keys.Where(k=>!existing.Contains(k)).ToArray())state.Watching.Remove(id);
                throw;
            }
            state.RefreshAt=Math.Min(state.RefreshAt,Environment.TickCount64+60_000);
            SetDeviceWatches(state);
        }

        public object Subscribe(SqliteConnection db,JsonElement args,bool watch,object serial)
        {
            var state=rooms??throw Changed();
            int id=args.Int("id",-1);
            if(!watch)
            {
                if(Sending?.Room==id)throw new InvalidOperationException("此群正在发送消息，请等结果返回后再停止接收。");
                if(!state.Watching.ContainsKey(id))throw Changed();
                // Fail closed if saving the reduced allowlist fails.
                if(AutoResume)ClearPlan(db);
                GroupPictures.Save(new ModuleDb(db),Account,access.Generation,state.Watching[id].Group.group,"");
                state.Watching.Remove(id);
                // A stop is durable. A later refresh or restart must not silently re-add it.
                allRooms=allRoomMedia=false;
                state.DiscoveryAt=0;
                if(history?.Scope.Id==id)CancelHistory();
                state.Approval="";
                if(direct!=null)SetDeviceWatches(state);
                if(AutoResume)Remember(db,true);
                return new {id};
            }
            string jid=args.Text("jid",64);
            bool media=args.Flag("media");
            if(media && Native)throw new InvalidOperationException("接收群附件请使用设备直连。");
            if(!args.Flag("confirm") || id<0 || !Ready(state) || phase is not ("waiting" or "syncing" or "online") ||
               !state.Catalog.TryGetValue(jid,out var group) || group.title!=args.Text("title",120))throw Changed();
            using(var tx=db.BeginTransaction())
            {
                var sql=new ModuleDb(db,tx);
                Validate(sql);
                int known=(int)sql.Id("SELECT room FROM seat_link WHERE account=$p0 AND generation=$p1 AND jid=$p2",
                    Account,access.Generation,jid);
                if(known!=0 && (known!=id || state.Watching.ContainsKey(id)))throw Changed();
                id=SeatOnline.Bind(sql,state.Seat,group,known==0?id:0,args.Text("expectedName",120));
                sql.Log(media?"授权接收群聊文字和附件":"授权接收群聊文字",(Role=="vip"?"VIP ":"客服 ")+Account+" · 会话 #"+id);
                tx.Commit();
            }
            var grant=new Subscription(id,group,DateTimeOffset.UtcNow.ToUnixTimeSeconds(),media);
            if(media && direct==null)grant.AllowMedia=row=>{
                lock(serial)
                {
                    if(!Current(state,grant)||cancel.IsCancellationRequested)return false;
                    CheckAccess(db);
                    return SeatOnline.CanReceiveFile(new ModuleDb(db),id,row.Id,row.Sender);
                }
            };
            state.Watching.Add(id,grant);
            if(AutoResume)
            {
                try { Remember(db,true); }
                catch { state.Watching.Remove(id); throw; }
            }
            if(direct!=null)SetDeviceWatches(state);
            else if(phase=="waiting")resumeAt=nextCheck=0;
            else state.Queue.Enqueue(grant);
            return new {id};
        }

        bool RoomOnline(Subscription grant)=>Primary && Background && !Restoring && phase=="online" &&
            direct is {Status:"WORKING"} && direct.Me==Phone && access.Phone==Phone &&
            rooms is {} state && Ready(state) && ReferenceEquals(state.ByGroup.GetValueOrDefault(grant.Group.group),grant) &&
            state.Catalog.ContainsKey(grant.Group.group);

        bool HasRoomText(Subscription grant)=>grant.TextGrant!=null && RoomOnline(grant) &&
            grant.TextGrant==(Ticket,ApprovalVersion,rooms!.Connection);

        bool HasRoomFiles(Subscription grant)=>grant.FileGrant && HasRoomText(grant);

        int[] GrantedRooms(Func<Subscription,bool> allowed)=>rooms?.Watching.Values.Where(allowed).Select(g=>g.Id).ToArray()??[];

        internal WorkbenchCapabilities RoomTextStatus(SqliteConnection db,JsonElement chat,bool restarting)
        {
            if(rooms is not {} state || chat.Int("generation",-1)!=access.Generation ||
                !state.Watching.TryGetValue(chat.Int("target"),out var grant) || !RoomOnline(grant))throw Changed();
            var link=SeatOnline.Read(new ModuleDb(db),state.Seat,grant.Id);
            if(link.Jid!=grant.Group.group || link.Title!=grant.Group.title ||
                chat.Text("jid",64,link.Jid)!=link.Jid)throw Changed();
            string reason=restarting?DirectWorkbench.Restart:!HasRoomText(grant)?"请先为本群开启文字回复。":
                Sending!=null?"此账号正在发送，请稍候。":"";
            return new("direct",DirectClient.Primary,reason==""?[]:[reason],CanReceive:true,CanSend:reason=="",
                CanSendFiles:reason=="" && HasRoomFiles(grant),CanQuote:reason=="");
        }

        // The connection comes from the request, the group from either side of a forward.
        internal void RequireRooms(SqliteConnection db,JsonElement source,JsonElement target)
        {
            RequireRoom(db,source,source);
            RequireRoom(db,source,target);
        }

        (RoomState State,Subscription Grant) RequireRoom(SqliteConnection db,JsonElement args,JsonElement group)
        {
            if(rooms is not {} state || !state.Watching.TryGetValue(group.Int("id"),out var grant) || !RoomOnline(grant) ||
                args.Int("generation",-1)!=access.Generation || args.Text("expectedSender",24)!=Phone ||
                args.Int("approval",-1)!=ApprovalVersion || group.Text("jid",64)!=grant.Group.group ||
                group.Text("title",120)!=grant.Group.title)throw Changed();
            var link=SeatOnline.Read(new ModuleDb(db),state.Seat,grant.Id);
            if(link.Jid!=grant.Group.group || link.Title!=grant.Group.title)throw Changed();
            return (state,grant);
        }

        public void RequireRoomText(SqliteConnection db,JsonElement args,bool enable)
        {
            var (state,grant)=RequireRoom(db,args,args);
            int approval=ApprovalVersion;
            if(enable)
            {
                var sql=new ModuleDb(db);
                bool files=args.Flag("sendFiles");
                if(!args.Flag("confirm") || Sending!=null || (files?HasRoomFiles(grant):HasRoomText(grant)))throw Changed();
                sql.Log(files?"授权逐条发送群文字和附件":"授权逐条发送群文字",Account+" · 群 #"+grant.Id+" · 当前在线连接");
                // Lock cancelled the old sender. Renew only the cancellation
                // source here, never the account-wide text or file grant.
                if(cancelSend.IsCancellationRequested){cancelSend.Dispose();cancelSend=new();}
                grant.TextGrant=(Ticket,approval,state.Connection);
                bool changed=files || grant.FileGrant;
                grant.FileGrant=files;
                if(changed)
                {
                    // A prepared text approval must not survive a wider grant.
                    state.Approval="";
                    SetDeviceWatches(state);
                }
                return;
            }
            if(!HasRoomText(grant))throw new InvalidOperationException("请先为当前连接的这个群开启文字回复。");
        }

        public SeatOnline.Outbound Review(SqliteConnection db,JsonElement args,string action,bool workbenchText)
        {
            var state=rooms??throw Changed();
            int version=ApprovalVersion;
            if(!workbenchText && !send)throw new InvalidOperationException("本次连接只允许接收，请重新连接并勾选允许逐条发送。");
            if(Sending!=null)throw new InvalidOperationException("此账号有一条消息正在发送，请等待结果。");
            bool begin=action!="seat.prepare";
            if(!Ready(state) || phase is not ("waiting" or "syncing" or "online") ||
                !state.Watching.TryGetValue(args.Int("id"),out var grant) || grant.Group.group!=args.Text("jid",64) ||
                workbenchText && (version!=args.Int("approval",-1) || !HasRoomText(grant)) ||
                begin && (state.ApprovedVersion!=version || state.Approval=="" || state.Approval!=args.Text("operation",32)))throw Changed();
            state.Approval="";
            var item=SeatOnline.Prepare(db,state.Seat,args,begin,action=="seat.resolve",
                workbenchText?HasRoomFiles(grant):sendFiles,direct!=null,
                workbenchText && direct?.Engine==DirectClient.Primary,phone,grant.Members);
            if(!begin){state.Approval=item.Operation;state.ApprovedVersion=version;}
            return item;
        }

        public Task<WahaClient.Sent> Send(SeatOnline.Outbound item,object serial,SqliteConnection db)
        {
            var token=cancelSend.Token;
            if(direct!=null)
            {
                var state=rooms!;
                return direct.SendRoom(state.Connection,state.Watching[item.Id].Token,item,token);
            }
            // The identity GET can outlive a pause or revocation in another window.
            // Recheck the grant under the desktop lock without holding it over I/O.
            return client!.SendRoom(phone,item.Jid,item.Text,true,token,()=>{
                lock(serial)
                {
                    token.ThrowIfCancellationRequested();
                    CheckAccess(db);
                }
            },item.Filename,item.Bytes,item.ReplyTo);
        }

        void QueueRooms(RoomState state)
        {
            if(!state.Ready)state.Catalog.Clear();
            else if(recovering || Environment.TickCount64>=state.RefreshAt)RefreshRooms();
            state.Queue.Clear();
            foreach(var grant in state.Watching.Values)
            {
                grant.Reset();
                grant.Pages.Clear();
                state.Queue.Enqueue(grant);
            }
        }

        static bool Current(RoomState state,Subscription grant)=>
            ReferenceEquals(state.Watching.GetValueOrDefault(grant.Id),grant);

        void RestartRooms(RoomState state)
        {
            // Interleaved groups may all have an unfinished page when the connection drops.
            foreach(var grant in state.Queue)
                if(grant.Position>0 && grant.Pages.Restart())grant.Reset();
            if(!state.Ready && offset>0 && directories.Restart())
            {
                offset=0;
                state.Catalog.Clear();
            }
        }

        void FetchRooms(ModuleDb sql,RoomState state)
        {
            if(!state.Ready)
            {
                if(offset==0)state.PictureGrants=state.Watching.Values.ToDictionary(g=>g.Group.group);
                request=client!.GroupHeaders(phone,offset,cancel.Token,state.PictureGrants.Keys.ToHashSet());
                return;
            }
            while(state.Queue.TryPeek(out var grant))
            {
                if(!Current(state,grant)){ state.Queue.Dequeue(); continue; }
                if(grant.Link==null)
                {
                    var link=SeatOnline.Read(sql,state.Seat,grant.Id);
                    if(link.Jid!=grant.Group.group)throw Changed();
                    grant.Link=link;
                    // A stopped subscription may have missed changes behind its old edge.
                    grant.Edge=!recovering && grant.Scanned && link.FullAt>DateTimeOffset.UtcNow.ToUnixTimeSeconds()-86400?link.Edge:"";
                    grant.Head="";
                    grant.Previous=long.MaxValue;
                    grant.Chronological=true;
                    grant.Newest=grant.Boundary=0;
                }
                request=client!.RoomMessages(phone,grant.Group.group,grant.Position,Limit,cancel.Token,grant.AllowMedia);
                return;
            }
            Complete();
        }

        void AcceptCatalog(ModuleDb sql,RoomState state)
        {
            state.Ready=true;
            state.RetryAt=0;
            state.RetrySeconds=10;
            state.RefreshAt=Environment.TickCount64+(allRooms?60_000:300_000);
            state.CatalogNotice="";
            foreach(var grant in state.Watching.Values.ToArray())
            {
                if(state.Catalog.GetValueOrDefault(grant.Group.group)==grant.Group)continue;
                GroupPictures.Save(sql,Account,access.Generation,grant.Group.group,"");
                state.Watching.Remove(grant.Id);
                state.CatalogNotice="部分群已改名或不在最新目录中，已暂停这些群，请重新核对。";
                Committed=true;
            }
        }

        void AdvanceRooms(SqliteConnection db,ModuleDb sql,RoomState state)
        {
            if(request is Task<WahaClient.Headers> catalog)
            {
                var page=catalog.GetAwaiter().GetResult();
                if(page.Count>0)
                {
                    int before=state.Catalog.Count;
                    foreach(var group in page.Rows)
                        if(!state.Catalog.TryAdd(group.group,group) && state.Catalog[group.group]!=group)
                            throw new InvalidOperationException("同一群编号返回了不同群名，请重新核对。");
                    offset+=page.Count;
                    invalid+=page.Count-page.Rows.Length;
                    if(before==state.Catalog.Count || offset>10000)
                        throw new InvalidOperationException("群目录重复或超过一万条，已停止接收，请核对本机服务。");
                    if(page.Pictures!=null)
                    {
                        using var tx=db.BeginTransaction();
                        var store=new ModuleDb(db,tx);
                        Validate(store);
                        foreach(var (jid,photo) in page.Pictures)
                            if(state.PictureGrants.TryGetValue(jid,out var owner) && Current(state,owner) &&
                                state.Catalog.GetValueOrDefault(jid)==owner.Group)
                                Committed|=GroupPictures.Save(store,Account,access.Generation,jid,photo);
                        tx.Commit();
                    }
                }
                else AcceptCatalog(sql,state);
            }
            else if(request is Task<WahaClient.Page<WahaClient.RoomMessage>> messages)
            {
                var grant=state.Queue.Peek();
                if(!Current(state,grant))
                {
                    _=messages.Exception;
                    state.Queue.Dequeue();
                }
                else SaveRoom(db,state,grant,messages.GetAwaiter().GetResult());
            }
            FetchRooms(sql,state);
        }

        void SaveRoom(SqliteConnection db,RoomState state,Subscription grant,WahaClient.Page<WahaClient.RoomMessage> page)
        {
            if(page.RawCount>0 && grant.Pages.Rewind(page))
            {
                grant.Reset();
                state.Queue.Enqueue(state.Queue.Dequeue());
                return;
            }
            if(page.RawCount>0)grant.Position=Advance(grant.Pages.Seen,grant.Position,page);
            foreach(var item in page.Rows)
            {
                if(item.At==0)continue;
                if(item.At>grant.Previous)grant.Chronological=false;
                grant.Previous=item.At;
                if(item.Id==grant.Edge)grant.Boundary=item.At;
                else if(item.ReceiptOnly)continue;
                if(item.At>grant.Newest){ grant.Head=item.Id; grant.Newest=item.At; }
            }
            var link=grant.Link!;
            // WAHA can place another message from this same second on the next page.
            bool boundary=grant.Chronological && grant.Previous<grant.Boundary;
            bool done=page.RawCount==0 || boundary;
            long stamp=boundary?link.FullAt:DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            // Interrupted history scans must replay from the last complete boundary.
            string head=grant.Chronological?grant.Head:"";
            bool move=done && (grant.Chronological ? head!="" && (head!=link.Edge || link.FullAt!=stamp) : link.Edge!="");
            if(move || page.Rows.Length!=0)
            {
                using var tx=db.BeginTransaction();
                var sql=new ModuleDb(db,tx);
                Validate(sql);
                long before=sql.Id("SELECT total_changes()");
                using var commands=page.Rows.Length>1?sql.ReuseCommands():null;
                int conflicts=0;
                var count=SeatOnline.Save(sql,state.Seat,link,page.Rows,grant.Since,move?head:null,stamp,onConflict:_=>conflicts++);
                bool changed=sql.Id("SELECT total_changes()")!=before;
                tx.Commit();
                NoteRoomConflicts(state,conflicts);
                Committed|=changed;
                linked+=count.added;
                duplicate+=count.duplicate;
                skipped+=count.skipped;
            }
            // Let other groups receive their latest page during a long backfill.
            state.Queue.Dequeue();
            if(!done)state.Queue.Enqueue(grant);
            else
            {
                completed++;
                grant.Scanned=true;
                grant.Pages.Clear();
                grant.Reset();
            }
        }
    }
}
