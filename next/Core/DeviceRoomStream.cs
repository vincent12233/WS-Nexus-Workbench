using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

internal sealed partial class DeviceImport
{
    sealed partial class Job
    {
        // Device pushes must never move the WAHA history cursor.
        static void ClearDeviceCatalog(RoomState state)
        {
            if(state.Connection!="")
                foreach(var grant in state.Watching.Values.ToArray())
                    state.Watching[grant.Id]=new(grant.Id,grant.Group,grant.Since,grant.Media){QueueId=grant.QueueId};
            state.Ready=false;
            state.DiscoveryAt=state.NextDiscovery=0;
            state.Connection=state.Request=state.Approval="";
            state.ByGroup.Clear();
            state.Catalog.Clear();
        }

        void RequestDeviceCatalog(RoomState state,string connection,bool background=false)
        {
            if(connection=="")return;
            if(connection!=state.Connection)ClearDeviceCatalog(state);
            state.Connection=connection;
            state.RetryAt=0;
            state.DiscoveryAt=0;
            state.Request=Guid.NewGuid().ToString("N");
            state.Deadline=Environment.TickCount64+45_000;
            // The still-verified socket and existing grants can serve sends while
            // an automatic refresh is in flight. Explicit refreshes fail closed.
            if(!background || !allRooms || !state.Ready)
            {
                state.Ready=false;
                state.Approval="";
            }
            direct!.RefreshGroups(connection,state.Request);
        }

        // One unanswered or incomplete directory must not end the connection. Watched
        // groups keep arriving. Sending waits until a complete directory confirms them.
        static void RetryDeviceCatalog(RoomState state)
        {
            state.Ready=false;
            state.Approval="";
            state.Request="";
            state.RetryAt=Environment.TickCount64+state.RetrySeconds*1000;
            state.RetrySeconds=Math.Min(120,state.RetrySeconds*2);
        }

        void SetDeviceWatches(RoomState state)
        {
            state.ByGroup.Clear();
            // An unwatch during a disconnect must not erase the other rooms'
            // still valid grants while their remaining packets are draining.
            foreach(var grant in state.Watching.Values)state.ByGroup.Add(grant.Group.group,grant);
            if(state.Connection=="" || state.Connection!=direct!.Connection)return;
            direct.WatchGroups(state.Connection,state.ByGroup.Select(p=>(p.Key,p.Value.Token)),sendFiles:sendFiles,
                receiveFiles:jid=>state.ByGroup[jid].Media,queueId:jid=>state.ByGroup[jid].QueueId,allRooms:allRooms,
                roomFiles:jid=>state.ByGroup[jid] is {FileGrant:true} grant &&
                    grant.TextGrant==(Ticket,ApprovalVersion,state.Connection));
        }

        void PollDeviceRooms(SqliteConnection db,RoomState state)
        {
            var device=direct!;
            // The reader can publish a new socket between two reads of Connection.
            // Rotate only the socket for which we have run the drain check.
            var connection=device.Connection;
            if(connection!=state.Connection && !FinishRoomQueue(db,state))return;
            if(connection=="")return;
            var now=Environment.TickCount64;
            if(connection!=state.Connection || state.RetryAt!=0 && now>=state.RetryAt)
                RequestDeviceCatalog(state,connection);
            else if(state.Ready && state.Request=="" &&
                (now>=state.RefreshAt || allRooms && state.DiscoveryAt!=0 && now>=state.DiscoveryAt))
            {
                state.NextDiscovery=now+5_000;
                RequestDeviceCatalog(state,connection,background:true);
            }
            if(state.Request!="" && device.Connection==connection && Environment.TickCount64>=state.Deadline)
                RetryDeviceCatalog(state);

            RecoverText(db);
            DrainRoomQueue(db,state);
        }

        // The old watch is no longer usable for sending or fetching files.
        // Keep its tokens only until the bounded inbox has drained, at most
        // one downloaded file per transaction, then request a new catalog.
        bool FinishRoomQueue(SqliteConnection db,RoomState state)
        {
            if(state.Connection=="")return true;
            DrainRoomQueue(db,state);
            var device=direct!;
            // The ACK queue is independent of the text queue. An echo and its
            // receipt can both precede the disconnect in the same reader turn.
            if(device.CanSaveSeat)
            {
                DrainReceipts(db,device);
                DrainMemberReceipts(db,device);
                DrainVotes(db,device);
            }
            bool pendingSend=Sending!=null && receipts.Any(r=>r.Connection==state.Connection &&
                r.Expires==0 && r.Id==device.LastSubmission);
            if(!device.PacketsReady && !device.AcknowledgementsReady && !pendingSend)return true;
            nextCheck=0;
            return false;
        }

        // A verified directory can rename a group in place. Keep the subscription
        // and any queued messages only for the exact bound JID, never a similar name.
        bool RefreshTitles(SqliteConnection db,RoomState state)
        {
            var renamed=state.Watching.Values.Where(g=>state.Catalog.TryGetValue(g.Group.group,out var next)
                && g.Group!=next).ToArray();
            if(renamed.Length==0)return false;
            using var tx=db.BeginTransaction();
            var sql=new ModuleDb(db,tx);
            Validate(sql);
            foreach(var grant in renamed)
            {
                var link=SeatOnline.Read(sql,state.Seat,grant.Id);
                if(link.Jid!=grant.Group.group || SeatOnline.Bind(sql,state.Seat,state.Catalog[link.Jid])!=grant.Id)throw Changed();
            }
            tx.Commit();
            foreach(var grant in renamed)grant.Group=state.Catalog[grant.Group.group];
            state.Approval="";
            Committed=true;
            return true;
        }

        // Only a complete catalog for this seat can add JIDs. Bind by remote id,
        // never by title, and do not request members or create customer records.
        bool IncludeJoinedRooms(SqliteConnection db,RoomState state,bool explicitGrant=false)
        {
            if(!allRooms)return false;
            var watching=state.Watching.Values.Select(g=>g.Group.group).ToHashSet();
            var additions=state.Catalog.Values.Where(g=>!watching.Contains(g.group)).ToArray();
            if(!explicitGrant && additions.Length==0)return false;
            using var tx=db.BeginTransaction();
            var sql=new ModuleDb(db,tx);
            using var commands=sql.ReuseCommands();
            Validate(sql);
            var grants=additions.Select(group=>new Subscription(SeatOnline.Bind(sql,state.Seat,group),
                group,allRoomsSince,allRoomMedia)).ToArray();
            if(explicitGrant)sql.Log("授权接收全部当前和新加入的群聊",Role+" · "+Account+
                (allRoomMedia?" · 含接收附件":" · 新群仅文字")+(sendFiles?" · 可发送附件":""));
            tx.Commit();
            foreach(var grant in grants)state.Watching.Add(grant.Id,grant);
            return grants.Length>0;
        }

        void DrainRoomQueue(SqliteConnection db,RoomState state)
        {
            var device=direct!;
            if(!device.PacketsReady)return;
            var received=new List<(Subscription Grant,string Id)>();
            var batch=new List<(Subscription Grant,WahaClient.RoomMessage Message,bool Live)>();
            var changes=new List<(Subscription Grant,SeatChanges.Change Change)>();
            var notices=new List<(Subscription Grant,SeatNotices.Notice Notice)>();
            for(int i=0;i<Limit && device.TrySeatPacket(state.Connection,out var packet);i++)
            {
                if(packet.Text("state")=="group-discovery")
                {
                    // A hint never grants access to a JID. Coalesce it with this
                    // socket's pending refresh and retain the directory retry backoff.
                    if(allRooms && state.Connection==device.Connection && state.DiscoveryAt==0)
                        state.DiscoveryAt=Math.Max(state.NextDiscovery,Environment.TickCount64+200);
                    continue;
                }
                if(packet.Text("state")=="directory")
                {
                    if(state.Connection!=device.Connection || state.Request=="" || packet.Text("request")!=state.Request)continue;
                    if(packet.Text("result") is "query-error" or "invalid"){RetryDeviceCatalog(state);continue;}
                    var headers=DirectClient.Headers(packet);
                    state.Catalog.Clear();
                    foreach(var group in headers)state.Catalog.Add(group.group,group);
                    int previous=state.Watching.Count;
                    bool renamed=RefreshTitles(db,state);
                    AcceptCatalog(new ModuleDb(db),state);
                    bool included=IncludeJoinedRooms(db,state);
                    if(renamed)state.CatalogNotice+="已按原群编号更新群名，请核对发件对象。";
                    state.PlanChanged|=renamed || included || previous!=state.Watching.Count;
                    Committed|=included;
                    if(AutoResume && state.PlanChanged)
                    {
                        // The journal rechecks every room against the fresh selection.
                        Remember(db,true);
                    }
                    state.PlanChanged=false;
                    // Until here a pass that could not be saved can read this answer again.
                    state.Request="";
                    SetDeviceWatches(state);
                    RecoverText(db);
                    lastComplete=Now;
                    rounds++;
                    continue;
                }
                if(!state.ByGroup.TryGetValue(packet.Text("jid"),out var grant)
                    || packet.Text("token")!=grant.Token)continue;
                var kind=packet.Text("state");
                if(kind=="group-picture")
                {
                    if(state.Connection==device.Connection && GroupPictures.Decode(packet) is {} photo)
                    {
                        using var save=db.BeginTransaction();
                        var store=new ModuleDb(db,save);
                        Validate(store);
                        if(Current(state,grant) && state.Connection==device.Connection)
                            Committed|=GroupPictures.Save(store,Account,access.Generation,grant.Group.group,photo);
                        save.Commit();
                    }
                    continue;
                }
                if(kind=="group-change")
                {
                    if(SeatChanges.Parse(packet,phone,Account) is {} change)changes.Add((grant,change));
                    else invalid++;
                    continue;
                }
                if(kind=="group-notice")
                {
                    if(SeatNotices.Parse(packet,phone) is {} notice)notices.Add((grant,notice));
                    else invalid++;
                    continue;
                }
                bool file=kind!="group-text";
                if(file && !grant.Media)continue;
                if(kind=="group-media-error"){device.NoteMediaIssue();continue;}
                if(!DirectClient.OptionalFlag(packet,"notify",out var notify)){invalid++;continue;}
                var row=DeviceRoomMessage(packet,grant.Group.group,file);
                // Only a live notification from this watch may tolerate a clock offset.
                // Append, history and restored legacy packets retain the original cutoff.
                if(row is {FromMe:false} && notify && !Native &&
                    packet.TryGetProperty("fresh",out var fresh) && fresh.ValueKind==JsonValueKind.True)
                    row=row with {Fresh=true};
                if(file)
                {
                    // Authorize before downloading. Recheck membership and exclusions on arrival.
                    bool allow=row is {FromMe:false,Filename.Length:>0} &&
                        SeatOnline.CanReceiveFile(new ModuleDb(db),grant.Id,row.Id,row.Sender);
                    if(kind=="group-media-offer"){device.FetchGroupFile(packet,allow);continue;}
                    if(!allow || device.GroupFile(packet,row!.Filename) is not {} bytes)continue;
                    batch.Add((grant,row with {Bytes=bytes},notify));
                    break; // Keep at most one decoded attachment in a transaction.
                }
                if(row==null){invalid++;continue;}
                if(Guid.TryParseExact(packet.Text("receipt"),"D",out var receipt))
                    received.Add((grant,receipt.ToString("D")));
                batch.Add((grant,row,notify));
            }
            if(batch.Count==0 && changes.Count==0 && notices.Count==0 || !device.CanSaveSeat)return;

            var beforeCommit=new ModuleDb(db);
            var checkpoint=AutoResume && !Native && !replayPending ? StageText(db,new([],batch
                .Where(x=>x.Live && x.Message.Bytes==null && Current(state,x.Grant) &&
                    (!x.Message.Sender.StartsWith('+') || !Maintenance.IsExcluded(beforeCommit,x.Message.Sender)))
                .Select(x=>new PendingRoom(x.Grant.Id,x.Grant.Group.group,x.Message)).ToArray())):null;
            using var tx=db.BeginTransaction();
            var sql=new ModuleDb(db,tx);
            Validate(sql);
            long before=sql.Id("SELECT total_changes()");
            int inserted=0,conflicts=0,realtime=0;
            var deferred=receipts.Count==0?null:new HashSet<DirectClient.Acknowledgement>();
            foreach(var chunk in batch.GroupBy(p=>(p.Grant,p.Live)))
            {
                var grant=chunk.Key.Grant;
                if(!Current(state,grant))continue;
                var link=new SeatOnline.Link(grant.Id,grant.Group.group,grant.Group.title,"",0);
                var rows=chunk.Select(p=>WithEarlyRoomReceipts(p.Message,state.Connection,link.Jid,grant.Token,deferred));
                var count=SeatOnline.Save(sql,state.Seat,link,rows,chunk.Key.Live?grant.Since:0,onConflict:id=>{
                    device.ReadConflict(link.Jid,id);
                    conflicts++;
                });
                inserted+=count.added;
                if(chunk.Key.Live)realtime+=count.added;
                skipped+=count.skipped;
                duplicate+=count.duplicate;
            }
            // A change follows its original, which can be in this same batch.
            foreach(var (grant,change) in changes)
                if(Current(state,grant))SeatChanges.Apply(sql,grant.Id,grant.Group.group,change);
            foreach(var (grant,notice) in notices)
                if(Current(state,grant))SeatNotices.Save(sql,grant.Id,notice);
            if(!device.CanSaveSeat)return;
            bool changed=sql.Id("SELECT total_changes()")!=before;
            tx.Commit();
            if(checkpoint!=null)File.Delete(checkpoint);
            if(gapEnabled && state.Connection==direct!.Connection)
                foreach(var (grant,row,live) in batch)
                    if(live && !row.FromMe && row.Bytes==null && Current(state,grant))
                        TrackGap(grant.Group.group,row.Id,row.At,grant,row.Sender);
            if(received.Count>0)
                device.CommitGroup(state.Connection,received.Where(x=>Current(state,x.Grant)).Select(x=>x.Id).ToArray());
            if(earlyReads.Count>0)
                foreach(var (grant,message,_) in batch)
                    if(!message.FromMe)NoteArrival(grant.Group.group,message.Id,grant.Token);
            if(deferred!=null)receipts.RemoveAll(deferred.Contains);
            NoteRoomConflicts(state,conflicts);
            Committed|=changed;
            if(inserted==0)return;
            linked+=inserted;
            historyReceived+=inserted-realtime;
            added=linked;
            lastComplete=Now;
            if(realtime!=0){lastLive=lastComplete;liveReceived+=realtime;}
        }

        // History and live messages must agree on the ID and sender of a group message.
        WahaClient.RoomMessage? DeviceRoomMessage(JsonElement packet,string group,bool file=false)
        {
            if(DeviceText(packet,file) is not {} text)return null;
            string author=DirectClient.WireText(packet,"author",128);
            string sender=text.FromMe && author=="我"?phone:WahaClient.RoomAuthor(author);
            if(sender=="" || (sender==phone)!=text.FromMe)return null;
            var name=file?WahaClient.MediaName(DirectClient.WireText(packet,"name"),DirectClient.WireText(packet,"mime")):"";
            var body=file?SeatOnline.FileBody(name,text.Body):text.Body;
            bool mentionsMe=false;
            string quotedOwnId="";
            if(!text.FromMe && direct?.Engine==DirectClient.Primary)
            {
                mentionsMe=packet.TryGetProperty("mentionsMe",out var mention) && mention.ValueKind==JsonValueKind.True;
                // Use the verified subscription's JID, never a quoted address.
                // A malformed optional field cannot discard a valid message.
                string key;
                try { key=DirectClient.WireText(packet,"quotedOwnId",160); }
                catch(InvalidOperationException) { key=""; }
                if(key!="" && key!=text.Id && !key.Any(c=>c=='@' || char.IsControl(c) || char.IsWhiteSpace(c)) &&
                    !(key.Length==64 && key.All(char.IsAsciiHexDigitUpper)))
                    quotedOwnId=WahaClient.RoomKey(group,true,key);
            }
            return body.Length>16000?null:new(WahaClient.RoomKey(group,text.FromMe,text.Id),body,text.FromMe,text.At,sender,
                text.Ack is int ack?SeatOnline.DirectAck(ack):null,Filename:name,MentionsMe:mentionsMe,QuotedOwnId:quotedOwnId,ReplyTo:text.ReplyTo,
                Mentions:file?"":SeatMentions.Parse(packet,phone),Poll:text.Poll);
        }

        static WahaClient.Message? DeviceText(JsonElement packet)=>DeviceText(packet,false) is { } row
            ?row with {Reactions=DirectClient.Reactions(packet)}:null;

        static WahaClient.Message? DeviceText(JsonElement packet,bool file)
        {
            string id=DirectClient.WireText(packet,"id",2048);
            if(id.Length==0 || id.Any(c=>c=='@' || char.IsWhiteSpace(c) || char.IsControl(c)) ||
                !packet.TryGetProperty("outgoing",out var direction) || direction.ValueKind is not (JsonValueKind.True or JsonValueKind.False) ||
                !packet.TryGetProperty("at",out var time) || time.ValueKind!=JsonValueKind.Number || !time.TryGetInt64(out var at) ||
                at<1_230_768_000 || at>DateTimeOffset.UtcNow.ToUnixTimeSeconds()+86400)return null;
            string body=packet.TryGetProperty(file?"caption":"body",out var value) && value.ValueKind==JsonValueKind.String?value.GetString()!:"";
            if(!file && string.IsNullOrWhiteSpace(body) || body.Length>16000 || body.Contains('\0'))return null;
            bool outgoing=direction.GetBoolean();
            return new(id,body,outgoing,at,outgoing?DirectClient.Ack(packet):null,ReplyTo:MessageReplies.Key(packet,id),
                Poll:file?"":MessagePolls.Parse(packet));
        }
    }
}
