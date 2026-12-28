using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

internal sealed partial class DeviceImport
{
    // Append-only reminders in the encrypted activity log. Only the owning
    // account generation and time survive a restart, never keys or a grant.
    static string GapOwner(Access a)=>$"{a.Account} · {a.Role} · {a.Generation}";
    const string OpenGaps="""
        SELECT id,stamp,detail FROM ws_activity WHERE category='sync-gap'
        AND cast(id AS TEXT) NOT IN (SELECT detail FROM ws_activity WHERE category='sync-gap-done')
        """;
    static void CloseGap(ModuleDb sql,long marker,bool manual)=>sql.Exec("""
        INSERT INTO ws_activity(stamp,verb,detail,category) VALUES($p0,$p1,cast($p2 AS TEXT),'sync-gap-done')
        """,Now,manual?"人工确认断线窗口":"完成断线文字边界核对",marker);

    object GapReviewed(SqliteConnection db,JsonElement args)
    {
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        var a=Read(sql,args.Text("account",30));
        long marker=args.Int("gapId",-1);
        if(!args.Flag("confirm") || a.Generation!=args.Int("generation",-1) || a.Role!=args.Text("role",20) ||
            !a.IsSeat && !a.Archive || jobs.Values.Any(j=>j.CheckingGap(marker)) ||
            sql.Id($"SELECT 1 FROM ({OpenGaps}) WHERE id=$p0 AND detail=$p1",marker,GapOwner(a))!=1)throw Changed();
        CloseGap(sql,marker,true);
        tx.Commit();
        foreach(var job in jobs.Values)job.NoteGapReviewed(marker);
        revision++;
        return new {reviewed=true};
    }

    sealed partial class Job
    {
        // Keep only live, incoming text identities, never bodies. A receiver can
        // span several sockets, but locking or stopping ends this extra grant.
        const int GapPeers=32,GapPages=4;
        sealed record GapEdge(string Peer,string External,DirectClient.HistoryPoint Point,int Room,string Queue);
        sealed class GapCheck(GapEdge start)
        {
            internal readonly string Id=Guid.NewGuid().ToString("N");
            internal readonly GapEdge Start=start;
            internal GapEdge? End;
            internal DirectClient.HistoryPoint? Cursor;
            internal HistoryScope? Scope;
            internal readonly HashSet<(string Key,bool Outgoing)> Visited=[];
            internal string State="waiting",Reason="";
            internal int Inserted,Requests;
            internal bool Partial;
        }
        readonly Dictionary<string,GapEdge> gapEdges=[];
        readonly Dictionary<string,GapCheck> gapChecks=[];
        bool gapEnabled,gapOverflow,gapLimited,gapReviewed;
        string gapConnection="",gapStart="",gapEnd="";
        long gapDeadline,gapMarker;
        bool GapCapable=>Background && direct?.Engine==DirectClient.Primary;
        internal bool CheckingGap(long marker)=>marker!=0 && marker==gapMarker && gapEnabled && !gapReviewed &&
            (gapEnd=="" || gapChecks.Values.Any(c=>c.State is "checking" or "queued" or "waiting"));
        internal void NoteGapReviewed(long marker)
        {
            if(gapMarker==marker)gapReviewed=true;
        }

        object GapStatus()=>new {
            supported=GapCapable,enabled=gapEnabled,started=gapStart,ended=gapEnd,limited=gapLimited,marker=gapMarker,reviewed=gapReviewed,
            waiting=gapChecks.Values.Count(x=>x.State=="waiting"),
            checking=gapChecks.Values.Count(x=>x.State is "checking" or "queued"),
            review=gapChecks.Values.Count(x=>x.State=="review"),
            @checked=gapChecks.Values.Count(x=>x.State=="checked"),
            added=gapChecks.Values.Sum(x=>x.Inserted)
        };

        // Details are fetched on demand, never in the global device poll.
        // An opaque, per-window handle cannot be used to specify another peer,
        // a history cursor or a group not covered by the original grant.
        internal object GapDetails(SqliteConnection db,JsonElement args,bool retry)
        {
            if(!GapCapable || !gapEnabled || gapReviewed || gapStart=="" ||
                args.Text("account",30)!=Account || args.Text("role",20)!=Role ||
                args.Int("generation",-1)!=access.Generation || args.Int("approval",-1)!=ApprovalVersion ||
                args.Int("gapId",-1)!=gapMarker)throw Changed();
            var sql=new ModuleDb(db);
            Validate(sql);
            bool CurrentWindow()=>gapMarker!=0 && gapEnd!="" && phase=="online" &&
                direct!.Connection==gapConnection && gapConnection!="" && Environment.TickCount64<gapDeadline;
            bool Retryable(GapCheck c)=>CurrentWindow() && c.State=="review" && c.Requests<GapPages &&
                c.Reason is "timeout" or "unavailable" or "interrupted" or "identity";
            if(retry)
            {
                var key=args.Text("key",32);
                var c=gapChecks.Values.SingleOrDefault(c=>c.Id==key);
                if(!args.Flag("confirm") || c==null || !Retryable(c) || c.Cursor is not {} point ||
                    c.Scope==null || GapTarget(sql,c)!=c.Scope)throw Changed();
                VerifyCursor(sql,c.Scope,point);
                if(!c.Visited.Remove((point.key,point.outgoing)))throw Changed();
                c.State="queued";
                c.Reason="";
                return new {queued=true};
            }
            string Label(GapEdge edge)
            {
                if(rooms!=null)return rooms.Watching.GetValueOrDefault(edge.Room) is {} grant &&
                    grant.QueueId==edge.Queue && grant.Group.group==edge.Peer ? grant.Group.title : "已停收的群聊";
                return ValidPhone(edge.Peer) && Allowed(sql,edge.Peer) ? "私聊 · 尾号 "+edge.Peer[^4..] : "不在接收范围";
            }
            return new {rows=gapChecks.Values.Select(c=>new {
                key=c.Id,label=Label(c.Start),state=c.State,reason=c.Reason,
                requests=c.Requests,added=c.Inserted,retryable=Retryable(c)
            }).ToArray()};
        }

        internal void GapControl(SqliteConnection db,JsonElement args)
        {
            if(!GapCapable || !args.Flag("confirm") || args.Text("account",30)!=Account ||
                args.Text("role",20)!=Role || args.Int("generation",-1)!=access.Generation ||
                !args.TryGetProperty("enabled",out var value) || value.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                throw Changed();
            var sql=new ModuleDb(db);
            Validate(sql);
            if(value.GetBoolean())
            {
                if(phase!="online" || direct!.Connection=="" || args.Int("approval",-1)!=ApprovalVersion ||
                    rooms!=null && (!Ready(rooms) || rooms.Watching.Count==0))throw Changed();
                if(!gapEnabled)gapConnection=direct.Connection;
                gapEnabled=true;
            }
            else StopGap();
            sql.Log("断线文字核对",Account+(gapEnabled?" · 开启本次接收任务的断线文字核对":" · 停止断线文字核对"));
        }

        void StopGap()
        {
            if(history?.Recovery!=null)CancelHistory();
            gapEnabled=false;
            gapEdges.Clear();
            gapChecks.Clear();
            gapLimited=gapOverflow=false;
            // Existing authorized reminders remain in the encrypted activity
            // log. An inactive job must not present a new, unverified window.
            gapStart=gapEnd="";
            gapDeadline=gapMarker=0;
            gapReviewed=false;
        }

        void ObserveConnection(ModuleDb sql)
        {
            var current=direct!.Connection;
            if(current==gapConnection)return;
            if(!gapEnabled){gapConnection=current;return;}
            if(gapConnection!="")
            {
                // A brief reconnection with no new text has not supplied a
                // replacement boundary. Keep waiting on the original window,
                // without extending its deadline or reusing a page request.
                bool stillWaiting=gapMarker!=0 && !gapReviewed &&
                    gapChecks.Count>0 && gapChecks.Values.All(c=>c.State=="waiting") &&
                    !gapEdges.Keys.Any(gapChecks.ContainsKey) &&
                    Environment.TickCount64<gapDeadline;
                if(stillWaiting)
                {
                    // A message in another chat does not replace a missing
                    // boundary. Preserve the first deadline and per-peer grant.
                    gapLimited|=gapOverflow;
                    foreach(var (peer,edge) in gapEdges.OrderByDescending(p=>p.Value.Point.at))
                    {
                        if(gapChecks.Count>=GapPeers){gapLimited=true;break;}
                        gapChecks[peer]=new(edge);
                    }
                    gapEdges.Clear();
                    gapOverflow=false;
                }
                else
                {
                    if(history?.Recovery!=null)CancelHistory();
                    gapStart=Now;
                    gapReviewed=false;
                    gapMarker=sql.Id("""
                        INSERT INTO ws_activity(stamp,verb,detail,category)
                        VALUES($p0,'断线文字待核对',$p1,'sync-gap') RETURNING id
                        """,gapStart,GapOwner(access));
                    gapDeadline=0;
                    gapLimited=gapOverflow;
                    gapChecks.Clear();
                    foreach(var (peer,edge) in gapEdges)gapChecks[peer]=new(edge);
                    gapEdges.Clear();
                    gapOverflow=false;
                }
                gapEnd="";
            }
            gapConnection=current;
            if(current!="" && gapStart!="")
            {
                gapEnd=Now;
                if(gapDeadline==0)gapDeadline=Environment.TickCount64+30*60_000;
            }
        }

        void TrackGap(string peer,string external,long at,Subscription? room=null,string sender="")
        {
            if(gapConnection=="" || gapConnection!=direct!.Connection || at<=0)return;
            string? key=DirectClient.ReferenceKey(external,peer,false,room!=null);
            if(key==null || direct.AmbiguousRead(peer,key))return;
            if(sender.StartsWith('+'))sender=sender[1..]+"@s.whatsapp.net";
            var edge=new GapEdge(peer,external,new(key,at,false,sender),room?.Id??0,room?.QueueId??"");
            var check=gapChecks.GetValueOrDefault(peer);
            if(check?.State=="waiting" && check.Start.Queue==edge.Queue &&
                (check.Start==edge || at<check.Start.Point.at))return; // A replay cannot replace the original boundary.
            if(check!=null &&
                (check.State=="waiting" || check.State=="queued" && check.Visited.Count==0 && at>=check.End!.Point.at) &&
                check.Start.Queue==edge.Queue && check.Start.External!=external && at>=check.Start.Point.at)
            {
                check.End=edge;
                check.Cursor=edge.Point;
                check.State="queued";
            }
            if(gapEdges.TryGetValue(peer,out var prior) && prior.Point.at>at)return;
            if(gapEdges.Count>=GapPeers && !gapEdges.ContainsKey(peer))
            {
                gapEdges.Remove(gapEdges.MinBy(p=>p.Value.Point.at).Key);
                gapOverflow=true;
            }
            gapEdges[peer]=edge;
        }

        // Resolve the original keys from committed storage. A lookup cannot
        // authorize a new contact, a different group with the same title or a
        // watch that was revoked and recreated while the phone was offline.
        JsonElement GapArgs(ModuleDb sql,GapCheck check)
        {
            var a=check.Start;
            var b=check.End??throw Changed();
            if(!gapEnabled || direct!.Connection!=gapConnection || gapConnection=="" ||
                direct.AmbiguousRead(a.Peer,a.Point.key) || direct.AmbiguousRead(b.Peer,b.Point.key))throw Changed();
            if(rooms is {} state)
            {
                if(state.Watching.GetValueOrDefault(a.Room)?.QueueId!=a.Queue || b.Queue!=a.Queue ||
                    sql.Id("""
                        SELECT count(*) FROM seat_seen s JOIN as_room_message m ON m.id=s.message AND m.room=s.room
                        WHERE s.room=$p0 AND m.outgoing=0 AND s.quiet<>2 AND
                          ((s.external=$p1 AND m.stamp=$p2 AND m.sender=$p3) OR (s.external=$p4 AND m.stamp=$p5 AND m.sender=$p6))
                          AND NOT EXISTS(SELECT 1 FROM crm_excluded e WHERE e.phone=m.sender OR '+'||e.phone=m.sender)
                        """,a.Room,a.External,LocalStamp(a.Point.at),Sender(a),b.External,LocalStamp(b.Point.at),Sender(b))!=2)
                    throw Changed();
                return JsonSerializer.SerializeToElement(new {id=a.Room,jid=a.Peer});
            }
            var row=sql.Rows($"""
                SELECT t.id,c.id,c.version FROM as_pending p JOIN ws_message m ON m.id=p.message
                JOIN ws_thread t ON t.id=m.thread AND t.account=p.account
                JOIN ws_customer c ON c.id=t.customer AND c.phone=p.phone AND c.archived=0
                WHERE p.account=$p0 AND p.phone=$p1 AND p.outgoing=0 AND (p.archived=0 OR $p2)
                  AND ((p.external=$p3 AND p.stamp=$p4) OR (p.external=$p5 AND p.stamp=$p6))
                  AND {Workspace.AvailableEvidence}
                GROUP BY t.id,c.id,c.version HAVING count(*)=2
                """,r=>new {threadId=r.GetInt32(0),customerId=r.GetInt32(1),version=r.GetInt32(2),phone=a.Peer},
                Account,a.Peer,includeArchived && direct.ArchiveVerified,a.External,LocalStamp(a.Point.at),b.External,LocalStamp(b.Point.at))
                .SingleOrDefault()??throw Changed();
            return JsonSerializer.SerializeToElement(row);

            static string Sender(GapEdge edge)=>WahaClient.RoomAuthor(edge.Point.author);
        }

        HistoryScope GapTarget(ModuleDb sql,GapCheck check)=>HistoryTarget(sql,GapArgs(sql,check));

        void VerifyCursor(ModuleDb sql,HistoryScope scope,DirectClient.HistoryPoint point)
        {
            // A continuation may refer to a different participant from both
            // live boundaries. Exclusion can change while a page is in flight.
            if(direct!.AmbiguousRead(scope.Target,point.key))throw Changed();
            if(rooms==null || point.outgoing)return;
            var sender=WahaClient.RoomAuthor(point.author);
            if(sender=="" || sender.StartsWith('+') && Maintenance.IsExcluded(sql,sender))throw Changed();
        }

        void CheckGap(SqliteConnection db)
        {
            if(!gapEnabled || gapChecks.Count==0 || phase!="online" || direct!.Connection!=gapConnection)return;
            if(Environment.TickCount64>=gapDeadline)
            {
                if(history?.Recovery!=null)CancelHistory();
                foreach(var c in gapChecks.Values)if(c.State!="checked" && c.Reason!="expired")
                {
                    c.State="review";
                    c.Reason="expired";
                }
                return;
            }
            if(history!=null && history.Recovery==null || (rooms==null ? direct.ArchiveWaiting : !Ready(rooms)))return;
            var check=history?.Recovery??gapChecks.Values.FirstOrDefault(c=>c.State=="queued");
            if(check==null)return;
            try
            {
                var sql=new ModuleDb(db);
                if(history is {} page)
                {
                    if(!page.Request.Reply.Task.IsCompleted)return;
                    VerifyCursor(sql,page.Scope,page.Point);
                    var data=page.Request.Reply.Task.GetAwaiter().GetResult();
                    if(data.ValueKind==JsonValueKind.Object && data.Text("result") is "timeout" or "unavailable")
                    {
                        check.Reason=data.Text("result");
                        check.State="review";
                        CancelHistory();
                        return;
                    }
                    if(data.ValueKind!=JsonValueKind.Object || data.Text("result")!="returned" ||
                        !DirectClient.OptionalFlag(data,"partial",out bool partial) ||
                        !data.TryGetProperty("texts",out var texts) || texts.ValueKind!=JsonValueKind.Array ||
                        texts.GetArrayLength()>50)throw Changed();
                    var rows=new List<JsonElement>();
                    DirectClient.HistoryPoint? next=null;
                    bool reached=false;
                    foreach(var row in texts.EnumerateArray())
                    {
                        if(row.ValueKind!=JsonValueKind.Object || DeviceText(row) is not {} m || m.Id.Length>160 ||
                            m.At>page.Point.at)throw Changed();
                        if(m.At<check.Start.Point.at)continue;
                        string author=rooms==null || m.FromMe?"":DirectClient.WireText(row,"author",128);
                        if(rooms!=null)
                        {
                            var parsed=DeviceRoomMessage(row,check.Start.Peer)??throw Changed();
                            if(!m.FromMe && parsed.Sender.StartsWith('+') && Maintenance.IsExcluded(sql,parsed.Sender))
                            {
                                check.Partial=true;
                                continue;
                            }
                        }
                        if(!m.FromMe && m.Id==check.Start.Point.key)
                        {
                            if(m.At!=check.Start.Point.at || author!=check.Start.Point.author)throw Changed();
                            reached=true;
                        }
                        rows.Add(row);
                        if((next==null || m.At<=next.at) && !check.Visited.Contains((m.Id,m.FromMe)) &&
                            !(m.Id.Length==64 && m.Id.All(char.IsAsciiHexDigitUpper)) &&
                            !direct.AmbiguousRead(check.Start.Peer,m.Id))
                            next=new(m.Id,m.At,m.FromMe,author);
                    }
                    if(rows.Count>0)
                    {
                        var filtered=JsonSerializer.SerializeToElement(new {texts=rows,archived=data.Flag("archived"),partial});
                        SaveHistory(db,GapArgs(sql,check),page,filtered,reached);
                    }
                    else if(!partial)throw Changed();
                    if(partial)
                    {
                        // Keep the verified rows but retry from this exact anchor.
                        // Advancing to the next page could strand a withheld text.
                        check.State="review";
                        check.Reason="identity";
                        CancelHistory();
                        return;
                    }
                    check.State=reached ? check.Partial?"review":"checked" :
                        next!=null && check.Requests<GapPages?"queued":"review";
                    if(check.State=="review")check.Reason=reached?"partial":check.Requests>=GapPages?"limit":"boundary";
                    check.Cursor=next;
                    CancelHistory();
                    return;
                }
                if(check.Requests>=GapPages || check.Cursor is not {} point || !check.Visited.Add((point.key,point.outgoing)))throw Changed();
                var scope=GapTarget(sql,check);
                if(check.Scope!=null && check.Scope!=scope)throw Changed();
                VerifyCursor(sql,scope,point);
                check.Scope=scope;
                var request=direct.RequestHistory(scope.Connection,scope.Target,scope.Grant,point);
                check.Requests++;
                history=new(scope,point,request,Environment.TickCount64+55_000){Recovery=check};
                check.State="checking";
            }
            catch(Exception e) when(e is InvalidOperationException or ArgumentException or JsonException or OperationCanceledException)
            {
                // A stale or unsupported history request must not stop live messages.
                check.State="review";
                check.Reason="unverified";
                CancelHistory();
            }
        }
    }
}
