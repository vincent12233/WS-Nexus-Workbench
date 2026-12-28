using System.Text.Json;
using System.Threading.Channels;
using Microsoft.Data.Sqlite;

namespace Nexus;

internal sealed partial class DirectClient
{
    internal sealed record Acknowledgement(string Connection,string Target,string Grant,string Id,int Status,long Expires=0);
    readonly Channel<Acknowledgement> acknowledgements=Channel.CreateBounded<Acknowledgement>(256);
    internal bool AcknowledgementsReady=>acknowledgements.Reader.TryPeek(out _);
    internal string LastSubmission {get;private set;}="";

    ValueTask QueueReceipt(JsonElement data)
    {
        string Field(string name)=>data.TryGetProperty(name,out var value) && value.ValueKind==JsonValueKind.String
            ?value.GetString()!:"";
        string id=Field("id"),connection=Field("connectionId");
        if(role=="monitor" || archiveWaiting || connection=="" || connection!=Connection ||
            !data.TryGetProperty("outgoing",out var sent) || sent.ValueKind!=JsonValueKind.True ||
            Ack(data) is not int ack ||
            id.Length is 0 or >160 || id.Any(c=>c=='@' || char.IsControl(c) || char.IsWhiteSpace(c)))return default;
        string token=Field("token"),target=Field(PrivateSocket?"phone":"jid");
        if(PrivateSocket)
        {
            if(!Includes(target) || data.TryGetProperty("jid",out _) || token!="" || data.Flag("archived") && !ArchiveVerified)return default;
        }
        else
        {
            if(data.TryGetProperty("phone",out _) || token=="" || !Selected(connection,target,token))return default;
            // A direct group receipt only tells us that at least one member received or read it.
            ack=SeatOnline.DirectAck(ack);
        }
        sending?.ObserveReceipt(connection,target,token,id,ack);
        return acknowledgements.Writer.WriteAsync(new(connection,target,token,id,ack),stop.Token);
    }

    internal void CollectReceipts(List<Acknowledgement> batch)
    {
        // Give live originals a chance to commit first. History can span many polls,
        // so don't hold live receipts behind it. Early receipts are reconciled below.
        int count=Math.Min(100,acknowledgements.Reader.Count);
        if(PrivateSocket && live.Ready)return;
        for(int i=0;i<count && acknowledgements.Reader.TryRead(out var row);i++)batch.Add(row);
    }
}

internal sealed partial class DeviceImport
{
    sealed partial class Job
    {
        readonly List<DirectClient.Acknowledgement> receipts=new();
        public string? Submission=>direct?.LastSubmission;

        WahaClient.Message WithEarlyReceipts(WahaClient.Message message,
            HashSet<DirectClient.Acknowledgement>? deferred=null)
        {
            if(!message.FromMe || receipts.Count==0)return message;
            for(int i=receipts.Count-1;i>=0;i--)
            {
                var row=receipts[i];
                if(row.Id!=message.Id || row.Expires<=Environment.TickCount64)continue;
                message=message with {Ack=Workspace.MergeAck(message.Ack,row.Status)};
                if(deferred==null)receipts.RemoveAt(i);
                else deferred.Add(row);
            }
            return message;
        }

        WahaClient.RoomMessage WithEarlyRoomReceipts(WahaClient.RoomMessage message,string connection,
            string target,string token,HashSet<DirectClient.Acknowledgement>? deferred)
        {
            if(!message.FromMe || deferred==null)return message;
            foreach(var row in receipts)
            {
                if(row.Connection!=connection || row.Target!=target || row.Grant!=token ||
                    row.Id!=message.Id || row.Expires<=Environment.TickCount64)continue;
                deferred.Add(row);
                return message with {Ack=Workspace.MergeAck(message.Ack,row.Status)};
            }
            return message;
        }

        void HoldRoomReceipt(DirectClient.Acknowledgement row,string external,ref int keep)
        {
            // One bounded entry per outgoing message. Never reuse a grant across
            // unwatch/reselect or a new connection, including manual history pages.
            for(int i=0;i<keep;i++)
            {
                var held=receipts[i];
                if(held.Connection!=row.Connection || held.Target!=row.Target || held.Grant!=row.Grant ||
                    held.Id!=external || held.Expires==0)continue;
                receipts[i]=held with {Status=Workspace.MergeAck(held.Status,row.Status)??held.Status};
                return;
            }
            if(keep<100)receipts[keep++]=row with {Id=external,Expires=Environment.TickCount64+30_000};
        }

        // Matching removes a status from this list before its transaction commits.
        DirectClient.Acknowledgement[]? unsavedReceipts;
        void KeepReceipts()=>unsavedReceipts=receipts.Count==0?null:receipts.ToArray();

        void DrainReceipts(SqliteConnection db,DirectClient device)
        {
            device.CollectReceipts(receipts);
            KeepReceipts();
            if(receipts.Count==0)return;
            // QueueReceipt authenticated the socket before enqueuing. Drain
            // against that exact catalog until FinishRoomQueue retires it,
            // even when the network has already published a new socket.
            string connection=rooms?.Connection??"";
            if(rooms is {} catalog)
            {
                if(connection=="" || !device.CanSaveSeat){receipts.Clear();return;}
                receipts.RemoveAll(row=>row.Connection!=connection ||
                    !catalog.ByGroup.TryGetValue(row.Target,out var grant) || grant.Token!=row.Grant);
            }
            if(receipts.TrueForAll(row=>row.Expires>Environment.TickCount64))return;
            using var tx=db.BeginTransaction();
            var sql=new ModuleDb(db,tx);
            Validate(sql);
            int changed=0,keep=0;
            for(int i=0;i<receipts.Count;i++)
            {
                var row=receipts[i];
                if(row.Expires!=0)
                {
                    if(row.Expires>Environment.TickCount64)receipts[keep++]=row;
                    continue;
                }
                // The reader can report delivery before the outgoing message transaction commits.
                // Hold just the distinct statuses for this one in-flight operation.
                if(Sending!=null && row.Id==device.LastSubmission)
                {
                    if(receipts.IndexOf(row,0,keep)<0)receipts[keep++]=row;
                    continue;
                }
                if(rooms!=null)
                {
                    if(!rooms.ByGroup.TryGetValue(row.Target,out var grant) || grant.Token!=row.Grant ||
                        SeatOnline.Read(sql,rooms.Seat,grant.Id).Jid!=row.Target)continue;
                    var external=WahaClient.RoomKey(row.Target,true,row.Id);
                    int updated=SeatOnline.UpdateAck(sql,grant.Id,external,row.Status);
                    changed+=updated;
                    if(updated==0 && sql.Id("SELECT 1 FROM seat_seen WHERE room=$p0 AND external=$p1",grant.Id,external)==0)
                        HoldRoomReceipt(row,external,ref keep);
                }
                else if(Allowed(sql,row.Target))
                {
                    // A receipt has no body to disambiguate conflicting legacy IDs.
                    var id=DirectClient.Key(row.Target,true,row.Id);
                    var matches=ExternalIds(sql,row.Target,id);
                    if(matches is [var external])
                        changed+=Workspace.UpdateAck(sql,Account,row.Target,external,row.Status);
                    // Another linked device can report delivery before its text or media arrives.
                    // Keep at most one batch, keyed by the full outgoing address, without re-querying.
                    else if(matches.Count==0 && keep<100)
                        receipts[keep++]=row with {Id=id,Expires=Environment.TickCount64+30_000};
                }
            }
            receipts.RemoveRange(keep,receipts.Count-keep);
            if(rooms!=null && (!device.CanSaveSeat || rooms.Connection!=connection))return;
            tx.Commit();
            unsavedReceipts=null;
            Committed|=changed>0;
        }
    }
}
