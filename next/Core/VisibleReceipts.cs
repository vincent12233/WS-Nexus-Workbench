using System.Collections.Concurrent;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

public static partial class Workspace
{
    // Use the very same local stale-page guards as clients that never send receipts.
    internal static object ReadVisible(SqliteConnection db,SqliteTransaction tx,JsonElement args,bool waiting,Action capture)
    {
        var sql=new ModuleDb(db,tx);
        if(waiting)return WaitingRead(sql,args,capture);
        RequireIdentity(sql,args);
        return new Session(db,tx).Read(args,capture);
    }
}

internal sealed partial class DeviceImport
{
    internal object ReadVisible(SqliteConnection db,JsonElement args,bool waiting)
    {
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        var job=jobs.GetValueOrDefault(args.Text("readTicket",32));
        string peer=args.Text("phone",24);
        int approval=args.Int("readApproval",-1);
        string[] keys=[];
        var local=Workspace.ReadVisible(db,tx,args,waiting,()=>{
            if(job!=null && job.Account==args.Text("account",30) && job.Role==args.Text("role",20))
                keys=job.ReadKeys(sql,args,waiting,peer,approval);
        });
        tx.Commit();
        // No network activity before commit. A missing or expired grant never prevents a local read.
        if(keys.Length>0)job!.ReportVisible(peer,approval,keys);
        return local;
    }

    internal object ReadRoomVisible(SqliteConnection db,JsonElement args)
    {
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        var job=jobs.GetValueOrDefault(args.Text("readTicket",32));
        Action? afterCommit=null;
        var local=Assistant.Room(sql,args,()=>{
            if(job!=null && job.Account==args.Text("account",30) && job.Role==args.Text("role",20))
                afterCommit=job.CaptureRoomRead(sql,args);
        });
        tx.Commit();
        afterCommit?.Invoke();
        return local;
    }

    sealed partial class Job
    {
        string readConnection="";
        long readAfter;
        int readPending;
        long readUnconfirmed;
        volatile string readFailure="";
        bool readLocked;
        bool AutoRead=>send && Background && direct!=null && readConnection!="" && direct.Connection==readConnection;
        string ReadPause=>AutoRead || direct==null || !Background || Native ? "" :
            readConnection!="" ? "reconnect" : readLocked ? "locked" : "local";

        void UnconfirmedRead(int count,string reason)
        {
            Interlocked.Add(ref readUnconfirmed,count);
            readFailure=reason;
        }

        CancellationTokenSource? phoneReads;
        internal void CancelPhoneReads()
        {
            phoneReads?.Cancel();
            phoneReads?.Dispose();
            phoneReads=null;
        }

        bool CanReport(bool workbench)=>workbench
            ? Primary && Background && !Restoring && phase=="online" && access.Phone==Phone &&
                direct is {Status:"WORKING",ArchiveWaiting:false,Connection.Length:>0} && direct.Me==Phone
            : AutoRead;

        internal Action? CaptureRoomRead(ModuleDb sql,JsonElement args,bool workbench=false)
        {
            int room=args.Int("id"),last=args.Int("last"),approval=args.Int("readApproval",-1);
            if(!CanReport(workbench) || rooms==null || Native || direct==null || approval!=ApprovalVersion ||
                !rooms.Watching.TryGetValue(room,out var grant) || !Current(rooms,grant) ||
                !args.TryGetProperty("readIds",out var selected) || selected.ValueKind!=JsonValueKind.Array ||
                selected.GetArrayLength() is <1 or >512 || selected.EnumerateArray().Any(e=>e.ValueKind!=JsonValueKind.Number ||
                    !e.TryGetInt64(out var n) || n<=0))return null;
            try {Validate(sql);}
            catch(InvalidOperationException){return null;}
            string jid=grant.Group.group;
            if(SeatOnline.Read(sql,rooms.Seat,room).Jid!=jid)return null;
            var candidates=sql.Rows("""
                SELECT s.external FROM seat_seen s JOIN as_room_message m ON m.id=s.message AND m.room=s.room
                JOIN as_room r ON r.id=m.room WHERE s.room=$p0 AND m.id>$p1 AND m.id>r.last_read
                AND m.id<=$p2 AND m.outgoing=0 AND s.quiet IN (0,3) AND m.id IN (SELECT value FROM json_each($p3))
                AND EXISTS(SELECT 1 FROM as_room_message WHERE room=$p0 AND id=$p2)
                AND NOT EXISTS(SELECT 1 FROM crm_excluded e WHERE e.phone=m.sender OR '+'||e.phone=m.sender)
                ORDER BY m.id
                """,r=>r.GetString(0),room,readAfter,last,selected.GetRawText())
                .Select(x=>DirectClient.ReferenceKey(x,jid,false,group:true)).OfType<string>().ToArray();
            var keys=candidates.Where(x=>x.Length<=140 && !direct.AmbiguousRead(jid,x) && !direct.AwaitingReadCheck(jid,x)).ToArray();
            return ()=>{
                if(candidates.Length!=keys.Length)readFailure="identity";
                if(keys.Length>0)ReportVisible(jid,approval,keys,grant.Token,workbench);
            };
        }

        internal string[] ReadKeys(ModuleDb sql,JsonElement args,bool waiting,string peer,int approval,bool workbench=false)
        {
            if(!CanReport(workbench) || !ValidPhone(peer) || peer==phone || approval!=ApprovalVersion || direct!.ArchiveWaiting ||
                !args.TryGetProperty("readIds",out var selected) || selected.ValueKind!=JsonValueKind.Array ||
                selected.GetArrayLength() is <1 or >512 || selected.EnumerateArray().Any(e=>e.ValueKind!=JsonValueKind.Number ||
                    !e.TryGetInt64(out long n) || n<=0) || !Allowed(sql,peer))return [];
            try {Validate(sql);}
            catch(InvalidOperationException){return [];} // Another window revoked the grant.
            // The helper checks the original JID and its live key cache again.
            // The UI supplies only local IDs, never a device key or an address to send to.
            const string select="""
                SELECT p.external,p.archived FROM as_pending p
                JOIN wa_incoming i ON i.pending=p.id JOIN wa_waiting_unread u ON u.pending=p.id
                WHERE p.account=$p0 AND p.phone=$p1 AND p.outgoing=0 AND p.id>$p2
                """;
            string ids=selected.GetRawText();
            var rows=waiting?sql.Rows(select+"""

                AND NOT EXISTS(SELECT 1 FROM wa_change ch WHERE ch.pending=p.id AND (ch.kind='revoke' OR ch.preserved=1))
                AND p.message IS NULL AND p.id IN (SELECT value FROM json_each($p3))
                AND p.id IN (SELECT value FROM json_each($p4))
                AND p.id IN (SELECT id FROM as_pending INDEXED BY as_waiting
                    WHERE account=$p0 AND phone=$p1 AND message IS NULL ORDER BY stamp DESC,id DESC LIMIT 50)
                ORDER BY p.stamp,p.id
                """,ReadKey,Account,peer,readAfter,ids,args.GetProperty("visible").GetRawText()):
                sql.Rows(select+$"""

                AND p.message IN (SELECT value FROM json_each($p3))
                AND EXISTS(SELECT 1 FROM ws_message m JOIN ws_thread t ON t.id=m.thread
                    JOIN ws_customer c ON c.id=t.customer WHERE m.id=p.message AND m.outgoing=0 AND t.account=p.account
                    AND c.phone=p.phone AND t.id=$p4 AND t.customer=$p5 AND c.archived=0 AND {Workspace.AvailableEvidence})
                ORDER BY p.stamp,p.id
                """,ReadKey,Account,peer,readAfter,ids,args.Int("threadId"),args.Int("customerId"));
            var keys=rows.OfType<string>().Where(key=>ExternalIds(sql,peer,DirectClient.Key(peer,false,key)).Count==1).ToArray();
            if(keys.Length!=rows.Count)readFailure="identity";
            return keys;

            string? ReadKey(SqliteDataReader row)
            {
                if(row.GetBoolean(1) && !direct.ArchiveVerified)return null;
                var id=DirectClient.ReferenceKey(row.GetString(0),peer,false);
                if(id==null || !direct.AmbiguousRead(peer,id) && !direct.AwaitingReadCheck(peer,id))return id;
                return null;
            }
        }

        public void ReportVisible(string peer,int approval,string[] keys,string? roomToken=null,bool workbench=false)
        {
            if(!CanReport(workbench) || approval!=ApprovalVersion){UnconfirmedRead(keys.Length,"changed");return;}
            // Bound outstanding work by message count rather than number of UI
            // updates. A slow privacy check must not discard the ninth arrival.
            // Only keys captured before the local commit can enter this queue.
            if(Interlocked.Add(ref readPending,keys.Length)>512)
            {
                Interlocked.Add(ref readPending,-keys.Length);
                UnconfirmedRead(keys.Length,"queue");
                return;
            }
            _=workbench?Report(direct!,direct!.Connection,(phoneReads??=new()).Token)
                :Report(direct!,readConnection,cancelSend.Token);
            async Task Report(DirectClient client,string connection,CancellationToken token)
            {
                int submitted=0;
                try
                {
                    // Capture before the same local read transaction clears unread IDs.
                    // The phone accepts at most 50 keys per request. Never retry an
                    // uncertain receipt or continue a batch under a new grant.
                    foreach(var part in keys.Chunk(50))
                    {
                        if(token.IsCancellationRequested)return;
                        if(!await client.ReportVisible(connection,approval,peer,part,token,roomToken))return;
                        submitted+=part.Length;
                        Interlocked.Add(ref readSubmitted,part.Length);
                    }
                }
                finally
                {
                    // A lock or socket change can interrupt a multi-part read
                    // after local commit. Never lose or replay the remainder.
                    if(submitted<keys.Length)UnconfirmedRead(keys.Length-submitted,
                        token.IsCancellationRequested?"cancelled":
                        client.Connection!=connection || client.ApprovalVersion!=approval?"changed":"unconfirmed");
                    Interlocked.Add(ref readPending,-keys.Length);
                }
            }
        }
    }
}

internal sealed partial class DirectClient
{
    // Reading must never occupy the text/media send slot or replace LastSubmission.
    sealed record ReadRequest(string Connection,string Phone,string First,TaskCompletionSource<bool> Result,string? RoomToken);
    readonly ConcurrentDictionary<string,ReadRequest> reading=new();

    // The helper permits one privacy check per socket. Manual receipts share this
    // gate with automatic ones. Text and media never wait for this gate.
    readonly SemaphoreSlim receiptGate=new(1,1);

    bool CompleteRead(string kind,JsonElement data)
    {
        if(!reading.TryGetValue(PacketKey(data,"id"),out var request))return false;
        bool match=request.RoomToken==null ? kind=="private-read" && data.Text("phone")==request.Phone :
            kind=="group-read" && data.Text("jid")==request.Phone && data.Text("token")==request.RoomToken &&
            Selected(request.Connection,request.Phone,request.RoomToken);
        request.Result.TrySetResult(match && request.Connection==Connection &&
            data.Text("connectionId")==request.Connection &&
            PacketKey(data,"originalId")==request.First);
        return true;
    }

    // A workspace lock keeps the device online for reception. Cancel any
    // helper-side privacy or identity checks still pending on this socket.
    async Task<T> AwaitRead<T>(Task<T> reply,string connection,string id,CancellationToken token)
    {
        try {return await reply.WaitAsync(token);}
        catch(OperationCanceledException) when(token.IsCancellationRequested)
        {
            // WaitAsync can resume inline during Cancel(). Disposing a separate
            // cancellation registration here could skip its callback entirely.
            try {await Write(new {action="desktop-cancel-read",id,connectionId=connection},connection,stop.Token);}
            catch { /* The socket may already be closed. Never retry a read. */ }
            throw;
        }
    }

    internal async Task<bool> ReportVisible(string connection,int approval,string peer,string[] keys,CancellationToken token,string? roomToken=null)
    {
        bool Allowed()=>roomToken==null ? PrivateSocket && Includes(peer) :
            role is "support" or "vip" && Engine==Primary && Selected(connection,peer,roomToken);
        if(approval!=ApprovalVersion || !active || archiveWaiting || Connection!=connection ||
            !Allowed() || keys.Length is <1 or >50)return false;
        bool acquired=false;
        var id=Guid.NewGuid().ToString("N").ToUpperInvariant();
        var response=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        if(!reading.TryAdd(id,new(connection,peer,keys[0],response,roomToken)))return false;
        try
        {
            using var timeout=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
            // Use independent queue and SDK budgets. Never drain an old queue
            // through a new connection, account grant or group subscription.
            timeout.CancelAfter(TimeSpan.FromSeconds(45));
            using var activeRead=CancellationTokenSource.CreateLinkedTokenSource(token,timeout.Token);
            using var attempt=TrackRead(peer,keys,activeRead);
            await receiptGate.WaitAsync(activeRead.Token);
            acquired=true;
            timeout.CancelAfter(TimeSpan.FromSeconds(20));
            if(approval!=ApprovalVersion || !active || archiveWaiting || Connection!=connection || !Allowed() ||
                keys.Any(key=>AmbiguousRead(peer,key) || AwaitingReadCheck(peer,key)))return false;
            object command=roomToken==null
                ? new {action="desktop-read",id,connectionId=connection,phone=peer,syncChat=Engine==Primary,
                    originalId=keys[0],additionalIds=keys[1..]}
                : new {action="group-read",id,connectionId=connection,jid=peer,token=roomToken,
                    originalId=keys[0],additionalIds=keys[1..]};
            await Write(command,connection,activeRead.Token,timeout.Token);
            return await AwaitRead(response.Task,connection,id,activeRead.Token);
        }
        catch {return false;} // Never resubmit a read whose outcome is unknown.
        finally
        {
            reading.TryRemove(id,out _);
            if(acquired)receiptGate.Release();
        }
    }
}
