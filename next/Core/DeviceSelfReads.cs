using System.Text.Json;
using System.Threading.Channels;
using Microsoft.Data.Sqlite;

namespace Nexus;

// Only the device helper can report that another device of THIS account read an
// incoming message. An outgoing delivery receipt never authorizes a local read.
internal sealed partial class DirectClient
{
    internal sealed record SelfRead(string Connection,string Peer,string Token,string Id,bool Archived);
    readonly Channel<SelfRead> selfReads=Channel.CreateBounded<SelfRead>(512);
    internal bool ReceiptsReady=>selfReads.Reader.TryPeek(out _) || acknowledgements.Reader.TryPeek(out _) || MemberReceiptsReady || VotesReady;

    // A replay with a different sender or body makes a bare incoming ID ambiguous.
    // Retain only keys for this device job. Never evict one and trust it again
    // during a reconnect or re-subscription. At capacity, suspend remote reads.
    const int ReadConflictLimit=512;
    readonly HashSet<(string Peer,string Id)> ambiguousReads=[];
    readonly HashSet<ReadAttempt> readAttempts=[];
    sealed record ReadAttempt(DirectClient Client,string Peer,string[] Keys,CancellationTokenSource Stop):IDisposable
    {
        public void Dispose(){lock(Client.ambiguousReads)Client.readAttempts.Remove(this);}
    }

    internal bool AmbiguousRead(string peer,string id)
    {
        lock(ambiguousReads)return ambiguousReads.Count>=ReadConflictLimit || ambiguousReads.Contains((peer,id));
    }

    // A manually requested page is received by the pipe before the foreground
    // poll checks its rows against storage. Only hold keys from that exact page.
    internal bool AwaitingReadCheck(string peer,string id)
    {
        var page=historyRequest;
        if(page?.Target!=peer || !page.Reply.Task.IsCompletedSuccessfully)return false;
        var data=page.Reply.Task.Result;
        return data.ValueKind==JsonValueKind.Object && data.TryGetProperty("texts",out var texts) &&
            texts.ValueKind==JsonValueKind.Array && texts.GetArrayLength()<=50 &&
            texts.EnumerateArray().Any(row=>row.ValueKind==JsonValueKind.Object &&
                TryFlag(row,"outgoing",out var outgoing) && !outgoing && PacketKey(row,"id")==id);
    }

    ReadAttempt TrackRead(string peer,string[] ids,CancellationTokenSource stopRead)
    {
        lock(ambiguousReads)
        {
            if(ids.Any(id=>AmbiguousRead(peer,id) || AwaitingReadCheck(peer,id)))
                throw new InvalidOperationException("来信编号冲突，未回传已读，请在手机核对。");
            var attempt=new ReadAttempt(this,peer,ids,stopRead);
            readAttempts.Add(attempt);
            return attempt;
        }
    }

    internal void ReadConflict(string peer,string external)
    {
        // Outgoing messages have their own namespace and never identify a read.
        if(ReferenceKey(external,peer,false,!PrivateSocket) is not {} id)return;
        lock(ambiguousReads)
        {
            if(ambiguousReads.Count>=ReadConflictLimit || !ambiguousReads.Add((peer,id)))return;
            // Cancellation also reaches helper-side privacy checks still in progress.
            foreach(var attempt in readAttempts.ToArray())
                if(ambiguousReads.Count>=ReadConflictLimit || attempt.Peer==peer && attempt.Keys.Contains(id))
                    attempt.Stop.Cancel();
        }
    }

    ValueTask QueueSelfRead(JsonElement data)
    {
        string Field(string name)=>data.TryGetProperty(name,out var value) && value.ValueKind==JsonValueKind.String
            ?value.GetString()!:"";
        var connection=Field("connectionId");
        var id=PacketKey(data,"id");
        if(!active || role=="monitor" || archiveWaiting || connection=="" || connection!=Connection ||
            !TryFlag(data,"outgoing",out var outgoing) || outgoing || id=="" ||
            data.TryGetProperty("ack",out _) || id.Length==64 && id.All(char.IsAsciiHexDigitUpper))return default;
        bool archived=false;
        var target=Field(PrivateSocket?"phone":"jid");
        var token=Field("token");
        if(PrivateSocket)
        {
            if(data.TryGetProperty("archived",out _) && !TryFlag(data,"archived",out archived))return default;
            if(data.TryGetProperty("jid",out _) || data.TryGetProperty("token",out _))return default;
        }
        else if(data.TryGetProperty("phone",out _) || token=="" || id.Length>140)return default;
        var read=new SelfRead(connection,target,token,id,archived);
        return Permits(read)?selfReads.Writer.WriteAsync(read,stop.Token):default;
    }

    internal bool Permits(SelfRead read)=>active && !archiveWaiting && Connection==read.Connection &&
        (PrivateSocket?Includes(read.Peer) && (!read.Archived || ArchiveVerified)
            :Selected(read.Connection,read.Peer,read.Token));

    internal void CollectSelfReads(HashSet<SelfRead> reads)
    {
        for(int i=0;i<128 && selfReads.Reader.TryRead(out var read);i++)
            if(Permits(read))reads.Add(read);
    }
}

internal sealed partial class DeviceImport
{
    sealed partial class Job
    {
        // Reads can precede their payload, particularly for media. Retain no message
        // text, and never carry a hint across sockets, account changes or group grants.
        readonly Dictionary<DirectClient.SelfRead,long> earlyReads=new();

        readonly HashSet<DirectClient.SelfRead> arrivedReads=new();
        HashSet<DirectClient.SelfRead>? unsavedReads;

        // Only reconsider reads whose own original appeared. A busy unrelated
        // conversation must not cause hundreds of lookups per transaction.
        void NoteArrival(string peer,string external,string token="")
        {
            if(earlyReads.Count==0 || direct==null)return;
            bool group=token!="";
            var id=DirectClient.ReferenceKey(external,peer,false,group);
            if(id==null)return;
            var read=new DirectClient.SelfRead(direct.Connection,peer,token,id,false);
            if(earlyReads.ContainsKey(read))arrivedReads.Add(read);
            if(group)return;
            var archived=read with {Archived=true};
            if(earlyReads.ContainsKey(archived))arrivedReads.Add(archived);
        }

        void DrainSelfReads(SqliteConnection db,DirectClient device)
        {
            if(earlyReads.Count==0 && arrivedReads.Count==0 && !device.ReceiptsReady)return;
            long now=Environment.TickCount64;
            HashSet<DirectClient.SelfRead> batch=[];
            device.CollectSelfReads(batch);
            foreach(var (read,expiry) in earlyReads)
            {
                if(expiry<=now || !device.Permits(read) || device.AmbiguousRead(read.Peer,read.Id))earlyReads.Remove(read);
                else if(arrivedReads.Contains(read))batch.Add(read);
            }
            arrivedReads.Clear();
            if(batch.Count==0)return;
            unsavedReads=batch;
            string connection=device.Connection;
            using var tx=db.BeginTransaction();
            var sql=new ModuleDb(db,tx);
            Validate(sql);
            int updated=0;
            using(sql.ReuseCommands())
            foreach(var read in batch)
            {
                if(!device.Permits(read) || device.AmbiguousRead(read.Peer,read.Id))continue;
                if(history is {} page && device.AwaitingReadCheck(read.Peer,read.Id))
                {
                    page.HeldReads.Add(read);
                    continue;
                }
                int? result=rooms==null?ReadPrivate(sql,read):ReadGroup(sql,rooms,read);
                if(result!=null)
                {
                    earlyReads.Remove(read);
                    updated+=result.Value;
                }
                else if(earlyReads.Count<512)earlyReads.TryAdd(read,now+120_000);
            }
            if(device.Connection!=connection || device.ArchiveWaiting)return;
            tx.Commit();
            unsavedReads=null;
            readSynced+=updated;
            Committed|=updated>0;
        }

        // null means the original may still be in flight. Zero means leave it
        // unchanged. Deleting the exact marker makes duplicate reads idempotent.
        int? ReadPrivate(ModuleDb sql,DirectClient.SelfRead read)
        {
            if(!Allowed(sql,read.Peer))return 0;
            var key=DirectClient.Key(read.Peer,false,read.Id);
            var matches=ExternalIds(sql,read.Peer,key);
            if(matches.Count==0)return null;
            if(matches.Count!=1 || matches[0]!="wa:"+key)return 0;
            sql.Exec("""
                DELETE FROM temp.wa_overlap WHERE pending IN (
                    SELECT id FROM as_pending WHERE account=$p0 AND phone=$p1 AND external=$p2 AND outgoing=0)
                """,Account,read.Peer,matches[0]);
            var row=sql.Rows("""
                SELECT p.id,coalesce(m.thread,0) FROM as_pending p
                JOIN wa_incoming i ON i.pending=p.id JOIN wa_waiting_unread u ON u.pending=p.id
                LEFT JOIN ws_message m ON m.id=p.message AND m.outgoing=0
                LEFT JOIN ws_thread t ON t.id=m.thread AND t.account=p.account
                LEFT JOIN ws_customer c ON c.id=t.customer
                WHERE p.account=$p0 AND p.phone=$p1 AND p.external=$p2 AND p.outgoing=0
                AND (p.message IS NULL OR c.phone=p.phone)
                """,r=>(pending:r.GetInt64(0),thread:r.GetInt64(1)),Account,read.Peer,matches[0]).SingleOrDefault();
            if(row.pending==0 || sql.Exec("DELETE FROM wa_waiting_unread WHERE pending=$p0",row.pending)==0)return 0;
            if(row.thread!=0)
            {
                // Non-device records can contribute to this same counter.
                sql.Exec("""
                    UPDATE as_pref SET unread_count=max(0,unread_count-1) WHERE thread=$p0;
                    UPDATE ws_thread SET unread=0 WHERE id=$p0
                      AND NOT EXISTS(SELECT 1 FROM as_pref WHERE thread=$p0 AND unread_count>0)
                      AND NOT EXISTS(SELECT 1 FROM ws_message m JOIN as_pending p ON p.message=m.id
                        JOIN wa_waiting_unread u ON u.pending=p.id WHERE m.thread=$p0)
                    """,row.thread);
            }
            return 1;
        }

        static int? ReadGroup(ModuleDb sql,RoomState state,DirectClient.SelfRead read)
        {
            if(state.Connection!=read.Connection || !state.ByGroup.TryGetValue(read.Peer,out var grant) ||
                grant.Token!=read.Token || !Current(state,grant) || SeatOnline.Read(sql,state.Seat,grant.Id).Jid!=read.Peer)return 0;
            var external=WahaClient.RoomKey(read.Peer,false,read.Id);
            if(sql.Id("SELECT message FROM seat_seen WHERE room=$p0 AND external=$p1",grant.Id,external)==0)return null;
            // Do not move last_read: another member's earlier message can still be unread.
            return sql.Exec("""
                UPDATE seat_seen SET quiet=CASE quiet WHEN 3 THEN 2 ELSE 1 END
                WHERE room=$p0 AND external=$p1 AND quiet IN (0,3)
                AND EXISTS(SELECT 1 FROM as_room_message m JOIN as_room r ON r.id=m.room
                   WHERE m.room=$p0 AND m.id=seat_seen.message AND m.outgoing=0 AND m.id>r.last_read)
                """,grant.Id,external);
        }
    }
}
