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

    sealed partial class Job
    {
        string readConnection="";
        long readAfter;
        volatile bool readIssue;
        bool AutoRead=>send && Background && direct!=null && readConnection!="" && direct.Connection==readConnection;

        internal string[] ReadKeys(ModuleDb sql,JsonElement args,bool waiting,string peer,int approval)
        {
            if(!AutoRead || !ValidPhone(peer) || peer==phone || approval!=ApprovalVersion || direct!.ArchiveWaiting ||
                !args.TryGetProperty("readIds",out var selected) || selected.ValueKind!=JsonValueKind.Array ||
                selected.GetArrayLength() is <1 or >50 || selected.EnumerateArray().Any(e=>e.ValueKind!=JsonValueKind.Number ||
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
                """,ReadKey,Account,peer,readAfter,ids,args.GetProperty("visible").GetRawText()):
                sql.Rows(select+$"""

                AND p.message IN (SELECT value FROM json_each($p3))
                AND EXISTS(SELECT 1 FROM ws_message m JOIN ws_thread t ON t.id=m.thread
                    JOIN ws_customer c ON c.id=t.customer WHERE m.id=p.message AND m.outgoing=0 AND t.account=p.account
                    AND c.phone=p.phone AND t.id=$p4 AND t.customer=$p5 AND c.archived=0 AND {Workspace.AvailableEvidence})
                """,ReadKey,Account,peer,readAfter,ids,args.Int("threadId"),args.Int("customerId"));
            return rows.OfType<string>().Where(key=>ExternalIds(sql,peer,DirectClient.Key(peer,false,key)).Count==1).ToArray();

            string? ReadKey(SqliteDataReader row)
            {
                if(row.GetBoolean(1) && !direct.ArchiveVerified)return null;
                var id=DirectClient.ReferenceKey(row.GetString(0),peer,false);
                if(id==null || !direct.AmbiguousRead(peer,id) && !direct.AwaitingReadCheck(peer,id))return id;
                readIssue=true;
                return null;
            }
        }

        public void ReportVisible(string peer,int approval,string[] keys)
        {
            if(!AutoRead || approval!=ApprovalVersion)return;
            _=Report(direct!,readConnection,cancelSend.Token);
            async Task Report(DirectClient client,string connection,CancellationToken token)
            {
                if(await client.ReportVisible(connection,peer,keys,token))
                    Interlocked.Add(ref readSubmitted,keys.Length);
                else if(!token.IsCancellationRequested)readIssue=true;
            }
        }
    }
}

internal sealed partial class DirectClient
{
    // Reading must never occupy the text/media send slot or replace LastSubmission.
    sealed record ReadRequest(string Connection,string Phone,string First,TaskCompletionSource<bool> Result);
    readonly ConcurrentDictionary<string,ReadRequest> reading=new();

    // The helper permits one privacy check per socket. Manual receipts share this
    // gate with automatic ones. Text and media never wait for this gate.
    readonly SemaphoreSlim receiptGate=new(1,1);

    bool CompleteRead(string kind,JsonElement data)
    {
        if(!reading.TryGetValue(PacketKey(data,"id"),out var request))return false;
        request.Result.TrySetResult(kind=="private-read" && request.Connection==Connection &&
            data.Text("connectionId")==request.Connection && data.Text("phone")==request.Phone &&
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

    internal async Task<bool> ReportVisible(string connection,string peer,string[] keys,CancellationToken token)
    {
        if(!PrivateSocket || reading.Count>=8 || !active || archiveWaiting || Connection!=connection ||
            !Includes(peer) || keys.Length is <1 or >50)return false;
        int approval=ApprovalVersion;
        bool acquired=false;
        var id=Guid.NewGuid().ToString("N").ToUpperInvariant();
        var response=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        if(!reading.TryAdd(id,new(connection,peer,keys[0],response)))return false;
        try
        {
            using var timeout=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
            timeout.CancelAfter(TimeSpan.FromSeconds(20));
            using var activeRead=CancellationTokenSource.CreateLinkedTokenSource(token,timeout.Token);
            using var attempt=TrackRead(peer,keys,activeRead);
            await receiptGate.WaitAsync(activeRead.Token);
            acquired=true;
            if(approval!=ApprovalVersion || !active || archiveWaiting || Connection!=connection || !Includes(peer))return false;
            await Write(new {action="desktop-read",id,connectionId=connection,phone=peer,
                originalId=keys[0],additionalIds=keys[1..]},connection,activeRead.Token,timeout.Token);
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
