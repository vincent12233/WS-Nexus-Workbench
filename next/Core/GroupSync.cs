using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

// The desktop pipe and timer serialize access to the same workspace connection.
// Only an explicitly delegated periodic job may advance outside its dialog.
internal sealed partial class GroupSync
{
    Job? current;
    long revision,nextPoll;
    string error="";
    public bool HasWork=>current?.Background==true;
    internal string Phase=>current?.State??(error!=""?"error":"");
    public void Changed()=>current?.ChangeScope();

    public void Stop()
    {
        current?.Dispose();
        current=null;
        error="";
    }

    internal void Lock()
    {
        if(current is {Background:true} job)job.Lock();
        else if(current!=null)Stop();
    }

    public bool Holding=>current is {Holding:true};

    void Failed(string workspace,Exception ex)
    {
        bool delegated=HasWork;
        if(delegated)RunLog.Write(workspace,"receiver.end","role=monitor id="+current!.Ticket[..6],ex);
        Stop();
        if(!delegated)return;
        error=ex is InvalidOperationException or ArgumentException ? ex.Message : "群组保存未完成，请核对接收批次后重新连接。";
        revision++;
    }

    public void Pump(SqliteConnection db,StorageWait storage)
    {
        if(current is not {Background:true} job || Environment.TickCount64<nextPoll && !job.EventsReady)return;
        nextPoll=Environment.TickCount64+1000;
        try
        {
            job.Validate(new ModuleDb(db));
            job.Poll(db);
            if(job.Committed){revision++;job.Committed=false;}
        }
        catch(Exception ex) when(StorageWait.Is(ex))
        {
            job.Hold();
            nextPoll=0;
            RunLog.Write(db.DataSource,"storage.wait",$"role=monitor id={job.Ticket[..6]} retry={storage.Hold(ex)}s",ex);
        }
        catch(Exception ex){Failed(db.DataSource,ex);}
    }

    public object Run(SqliteConnection db,string action,JsonElement args)
    {
        if(action=="groupSync.resume")return Resume(db,args);
        if(action=="groupSync.list")return new {
            revision,rows=HasWork ? new[]{current!.Progress()} : [],
            errors=error=="" ? [] : new[]{new {account="",error}}
        };
        if(action=="groupSync.dismiss"){error="";return new {};}
        if(action is "groupSync.info" or "groupSync.probe" or "groupSync.forget")
        {
            var sql=new ModuleDb(db);
            var generation=Maintenance.Generation(sql,"");
            GroupsCatalog.RequireCurrent(sql,args,generation);
            if(action=="groupSync.info")
            {
                var prior=sql.Rows("""
                    SELECT coalesce(w.phone,''),coalesce(w.session,'default'),coalesce(w.port,0),m.transport
                    FROM maintenance_account m LEFT JOIN wa_identity w ON w.account=m.code AND w.generation=$p0
                    WHERE m.code=''
                    """,r=>new {phone=r.GetString(0),source=r.GetString(1),port=r.GetInt32(2),mode=r.GetString(3)},generation).Single();
                var engine=DirectClient.Choose(db,"",generation,args);
                bool installed=DirectClient.Available(engine);
                bool device=prior.phone==""?prior.mode=="device":prior.port==0;
                return new {prior.phone,source=prior.port>0?prior.source:"default",prior.port,installed,
                    engine,transport=device?"device":"waha",remembered=DirectClient.HasSession(db,"",generation,engine)};
            }
            if(current!=null)throw new InvalidOperationException("请先停止正在进行的群组同步。");
            if(action=="groupSync.forget")
            {
                if(!args.Flag("confirm"))throw new InvalidOperationException("请确认清除专用号的本机配对。");
                using var lease=DeviceImport.Claim(db.DataSource,"account/");
                GroupsCatalog.RequireCurrent(sql,args,Maintenance.Generation(sql,""));
                DirectClient.Forget(db,"",generation,DirectClient.Choose(db,"",generation,args));
                return new {cleared=true};
            }
            if(!args.Flag("consent"))throw new InvalidOperationException("需先同意核对专用号身份。");
            var grant=JsonSerializer.SerializeToElement(new {generation,monitorRevision=args.Int("monitorRevision"),feedVersion=args.Int("feedVersion")});
            current=new Job(db,grant,args);
            error="";
            return current.Progress();
        }
        var job=current;
        if(job==null && error!="" && action=="groupSync.poll")throw new InvalidOperationException(error);
        if(job==null || job.Ticket!=args.Text("ticket",40))throw new InvalidOperationException("本次同步已结束。");
        try
        {
            if(action=="groupSync.stop"){job.ClearPlan(db);Stop();return new {phase="stopped"};}
            job.Validate(new ModuleDb(db));
            if(action=="groupSync.autoResume")
            {
                job.SetResume(db,args);
                revision++;
                return job.Progress();
            }
            if(action is "groupSync.actionTargets" or "groupSync.action" or "groupSync.actionPoll")
                return job.Manage(db,action,args);
            var result=job.Step(db,action,args);
            if(job.Finished)Stop();
            return result;
        }
        // A stale click on one group must not stop the monitor for all the others.
        catch(ArgumentException) when(action is "groupSync.autoResume" or "groupSync.refreshRoster" or "groupSync.retryProfiles" or "groupSync.actionTargets" or "groupSync.action" or "groupSync.actionPoll"){throw;}
        // A running monitor outlives a click that could not be saved. Its next pass waits for the file.
        catch(Exception ex) when(job.Background && action is not ("groupSync.start" or "groupSync.stop") && StorageWait.Is(ex)){throw;}
        catch(Exception ex){Failed(db.DataSource,ex);throw;}
    }

    sealed partial class Job : IDisposable
    {
        static string Now=>DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss",CultureInfo.InvariantCulture);
        readonly int generation,port;
        readonly string source;
        readonly JsonElement grant;
        readonly FileStream accountLease;
        readonly FileStream? sessionLease;
        readonly WahaClient? client;
        readonly DirectClient? direct;
        readonly CancellationTokenSource cancel=new();
        readonly Dictionary<string,string> directory=new(StringComparer.Ordinal);
        readonly record struct Target(int Id,string Key,int Version);
        readonly Queue<Target> queue=new();
        readonly Queue<Target> rosterRetries=new();
        sealed record RosterIssue(int groupId,string externalId,string name,bool failed);
        readonly Dictionary<string,RosterIssue> rosterIssues=new();
        int issueRevision,failedRosters;
        Target? single;
        CancellationTokenSource? singleCancel;
        sealed record Recheck(int groupId,string externalId,string at,string state,string error="",
            int observed=0,int received=0,int pending=0,int created=0,int skipped=0,bool partial=false,bool unchanged=false);
        Recheck? recheck;
        long scheduled;
        bool reconnectingCheck;
        int reconnectChecks,recoveredInterruptions;
        string lastRecheck="";
        WahaClient.State? inspected;
        WahaClient.ParticipantStream? stream;
        Dictionary<string,(int Version,int Scope)> eventScopes=new();
        readonly List<WahaClient.GroupChange> changes=new();
        Task? request,sessionCheck;
        long deadline,nextCheck,externalVersion;
        int eventCount,eventPending,eventCreated,eventSkipped,eventDuplicates,eventConflicts,retrySeconds=5;
        string eventLast="";
        string phase="checking",phone="",status="",lastComplete="",stamp="";
        int interval,rounds,offset,changed,received,created,pending,skipped,unchanged,checkedGroups;
        bool members,events;
        public bool Background {get;private set;}
        bool ScopeChanged;
        public void ChangeScope()
        {
            ScopeChanged=true;
            stream?.ScopeChanged();
        }
        public bool EventsReady=>lookup?.Response.IsCompleted==true || direct is {Status:"WORKING"} && (ScopeChanged || direct.PacketsReady) ||
            stream!=null && phase=="waiting" && (sessionCheck?.IsCompleted??stream.Reader.TryPeek(out _));
        public bool Committed {get;set;}
        public string Ticket {get;private set;}=Guid.NewGuid().ToString("N");
        public bool Finished=>phase is "done" or "offline";
        public string State=>restoring!=null?"reconnecting":phase;
        int[] absentGroups=[];
        public object Progress(string? image=null,bool details=false)=>new {phase=restoring!=null?"reconnecting":phase,autoResume,absentGroups,ticket=Ticket,status,phone,engine=direct?.Engine??inspected?.Engine,image,rounds,lastComplete,changed,
            account="",generation,members,interval,monitorActions,background=Background,started=stamp!="",transport=direct==null?"waha":"device",
            profiles,defaultChannel,profilePending=ProfilePending,profileChecked,profileSkipped,profileNames,profilePhotos,profileRetries,
            discovered=directory.Count,received,created,pending,skipped,unchanged,checkedGroups,
            events,eventStatus=stream?.Status??deviceEvents,eventInterruptions=stream?.Interruptions??deviceInterruptions,
            partialRosters=rosterIssues.Count-failedRosters,failedRosters,monitoredGroups=watches.Count,issueRevision,
            rosterIssues=details || phase=="done" ? rosterIssues.Values.OrderByDescending(row=>row.failed) : null,
            recheck,reconnectChecks,reconnectingCheck,lastRecheck,
            eventCount,eventCreated,eventPending,eventDuplicates,eventConflicts,eventSkipped=eventSkipped+(stream?.Skipped??0),eventLast,
            waitSeconds=phase is "waiting" or "reconnecting"?Math.Max(0,(deadline-Environment.TickCount64+999)/1000):0};

        public Job(SqliteConnection db,JsonElement grant,JsonElement args)
        {
            this.grant=grant;
            monitorActions=args.Flag("monitorActions");
            generation=grant.Int("generation");
            bool device=args.Text("transport",16,"waha") switch {
                "device"=>true,"waha"=>false,_=>throw new ArgumentException("请核对专用号接入方式。")
            };
            port=args.Int("port");
            source=args.Text("source",64);
            string secret=args.Text("secret",256);
            if(device)
            {
                if(port!=0 || source!="" || secret!="")throw new ArgumentException("设备直连无需填写 WAHA 会话资料。");
                source="device";
                phone=Registry.PhoneKey(args.Text("me",48));
            }
            else WahaClient.Validate(port,source,secret);
            accountLease=DeviceImport.Claim(db.DataSource,"account/");
            try
            {
                if(!device)sessionLease=DeviceImport.Claim(db.DataSource,$"session/{port}/{source}");
                Validate(new ModuleDb(db));
                if(device)direct=new DirectClient(db,"",generation,phone,false,role:"monitor",monitorActions:monitorActions,engine:DirectClient.Choose(db,"",generation,args),
                    verifyUnconfirmed:args.Flag("verifyUnconfirmed") && args.Flag("consent"));
                else
                {
                    client=new WahaClient(port,source,secret);
                    request=client.Inspect(cancel.Token);
                }
            }
            catch
            {
                client?.Dispose();
                sessionLease?.Dispose();
                accountLease.Dispose();
                cancel.Dispose();
                throw;
            }
        }

        public void Validate(ModuleDb sql)
        {
            GroupsCatalog.RequireCurrent(sql,grant,Maintenance.Generation(sql,""));
            // Another window can pause and resume a group between two ticks.
            // Keep the tokens of unchanged groups when reconciling the scope.
            if(Background && (events || members && direct!=null))
            {
                var version=sql.Id("PRAGMA data_version");
                if(externalVersion!=version)ChangeScope();
                externalVersion=version;
            }
            if(phase=="code" && Environment.TickCount64>=deadline && direct?.Status!="WORKING")
                throw new InvalidOperationException("配对码已隐藏，请重新核对。");
            if(sql.Id("SELECT 1 FROM wa_identity WHERE account<>'' AND (($p0>0 AND port=$p0 AND session=$p1) OR phone=$p2)",port,source,phone)>0)
                throw new InvalidOperationException("该会话或号码属于其他账号，请使用独立的监控号。");
            if(phone!="" && sql.Id("SELECT 1 FROM wa_identity WHERE account='' AND (generation<>$p0 OR phone<>$p1)",generation,phone)>0)
                throw new InvalidOperationException("登录身份与专用号不符。更换监控号须先撤销原绑定。");
        }

        public object Step(SqliteConnection db,string action,JsonElement args)
        {
            switch(action)
            {
                case "groupSync.control" when phase=="session" && client!=null && inspected!=null:
                    if(!args.Flag("confirm"))throw new ArgumentException("请先确认本次 WAHA 会话操作。");
                    var operation=args.Text("operation",16);
                    if((operation,inspected.Status) is not (("create","MISSING") or ("start","STOPPED")))
                        throw new ArgumentException("当前 WAHA 会话状态不允许此操作，请重新核对。");
                    // Control rechecks the full probed state before a single POST.
                    // Neither creating nor starting a session approves a QR or sync.
                    phase="checking";
                    request=client.Control(operation,inspected,true,cancel.Token);
                    break;
                case "groupSync.code" when phase=="pair" && args.Flag("confirm"):
                    phase="loadingCode";
                    request=client?.PairingCode(cancel.Token);
                    break;
                case "groupSync.check" when phase=="code" || phase=="session" && client!=null:
                    phase="checking";
                    // The SDK can still be rotating the QR while it commits a
                    // successful scan. Hide the image and await the identity.
                    if(direct!=null)confirmingUntil=Environment.TickCount64+30000;
                    request=client?.Inspect(cancel.Token);
                    break;
                case "groupSync.check" when direct!=null && stamp=="" && phase is "checking" or "ready":
                    // The periodic poll may have completed ahead of this click.
                    // Neither path starts ingestion or requests another code.
                    return Poll(db);
                case "groupSync.start" when phase=="ready" && args.Flag("confirm") && args.Text("phone")==phone:
                    interval=args.Int("interval");
                    members=args.Flag("members");
                    if(interval is not (0 or 15 or 30 or 60) || members&&!args.Flag("confirmMembers"))
                        throw new ArgumentException("请确认名册建档授权及同步频率。");
                    bool background=args.Flag("background");
                    if(background && (interval==0 || !args.Flag("confirmBackground")))
                        throw new ArgumentException("请确认解锁后开启定时同步，锁定工作区后仍在后台接收。");
                    events=args.Flag("events");
                    profiles=args.Flag("profiles");
                    defaultChannel=args.Text("defaultChannel",120);
                    if(defaultChannel.Any(char.IsControl) || (profiles || defaultChannel!="") && !members && !events)
                        throw new ArgumentException("请核对建档渠道并先授权群名册或进群事件。");
                    if(events && (!background || !args.Flag("confirmEvents")))
                        throw new ArgumentException("请单独确认实时监测进退群事件，锁定工作区后仍会接收。");
                    if(direct!=null && (connection=="" || direct.Connection!=connection || direct.Me!=phone))
                        throw new InvalidOperationException("设备登录已变化，请重新核对身份。");
                    using(var tx=db.BeginTransaction())
                    {
                        var sql=new ModuleDb(db,tx);
                        Validate(sql);
                        externalVersion=sql.Id("PRAGMA data_version");
                        sql.Exec("""
                            INSERT INTO wa_identity(account,generation,phone,session,port,stamp) VALUES('',$p0,$p1,$p2,$p3,$p4)
                            ON CONFLICT(account) DO UPDATE SET session=$p2,port=$p3,stamp=$p4
                            """,generation,phone,source,port,Now);
                        sql.Log("专用号核对身份", (members?"群目录与在群名册":"仅群目录")+
                            (interval==0?" · 单次":$" · 每 {interval} 分钟")+(background?" · 后台接收（含锁定期间）":"")+
                            (events?" · 实时进退群":"")+(profiles?" · 按成员补查姓名与头像":"")+
                            (defaultChannel==""?"":" · 空白群渠道使用 "+defaultChannel));
                        tx.Commit();
                    }
                    Background=background;
                    if(direct!=null)
                    {
                        direct.Activate(false);
                        if(background)direct.KeepRunning();
                        if(events)deviceEvents="connecting";
                    }
                    else if(events)stream=new(client!,phone,cancel.Token);
                    Remember(db,args.Flag("resume"));
                    Begin(db);
                    break;
                case "groupSync.now" when Background:
                    if(phase is "waiting" or "reconnecting" && (direct==null || connection!="" && direct.Connection==connection))Begin(db);
                    break;
                case "groupSync.retryProfiles":
                    return RetryProfiles(new ModuleDb(db),args);
                case "groupSync.refreshRoster":
                    RefreshRoster(new ModuleDb(db),args);
                    break;
                case "groupSync.poll":
                    var next=Background?null:Poll(db);
                    // Only the open dialog needs names, once per changed result.
                    if(phase is "waiting" or "reconnecting" && args.Int("issueRevision")!=issueRevision)
                        return Progress(details:true);
                    return next??Progress();
                default: throw new InvalidOperationException("请重新核对监控号及同步范围。");
            }
            return Progress();
        }

        // The workspace file could not take the last pass. The connection and its approval stay.
        public bool Holding {get;private set;}
        public void Hold()
        {
            Holding=true;
            if(direct!=null)
            {
                if(unsavedName is {} name)missingNames[name.Hint]=name.Target;
                // These changes come back with their packets.
                changes.Clear();
                direct.Replay();
            }
            else if(phase is "directory" or "roster" && (request is null or {IsCompleted:true}))
            {
                // The answer was already taken apart. Read this round again.
                if(single!=null)EndSingle("cancelled","本机存储暂时不可用，恢复后将重新核对目录和名册。");
                phase="reconnecting";
                deadline=0;
            }
            // Queued member changes are saved after the identity is checked again.
            if(direct==null)sessionCheck=null;
        }

        public object Poll(SqliteConnection db)
        {
            var state=Advance(db);
            Holding=false;
            return state;
        }

        object Advance(SqliteConnection db)
        {
            if(restoring!=null)return Restore(db,restoring);
            var result=PollGroups(db);
            if(!profiles || phase is not ("waiting" or "roster" or "profiles"))return result;
            PollProfiles(db);
            if(phase=="profiles" && ProfilePending==0)phase="done";
            return Progress();
        }

        object PollGroups(SqliteConnection db)
        {
            if(roundDuplicates!=null)
            {
                // One transaction per pump. A busy database leaves the head queued for retry.
                if(direct!=null && direct.Connection!=connection)ResetRound();
                else
                {
                    var next=roundRosters.Peek();
                    stamp=next.time;
                    SaveRoster(db,next.item,next.roster,next.complete);
                    roundRosters.Dequeue();
                    if(roundRosters.Count==0){ResetRound();EndRound();}
                    return Progress();
                }
            }
            if(direct!=null)
            {
                unsavedName=null;
                var state=PollDevice(db,direct);
                direct.Settle();
                return state;
            }
            if(stream?.Error is {} error)throw error;
            if(phase=="reconnecting" && Environment.TickCount64<deadline)return Progress();
            if(phase=="reconnecting" || phase=="waiting" && (Environment.TickCount64>=deadline || NeedsRecovery))Begin(db);
            try
            {
                if(stream!=null && phase!="directory")PollEvents(db,stream);
                return request?.IsCompleted==true ? CompleteRequest(db) : Progress();
            }
            catch(WahaClient.Transient) when(Background)
            {
                if(single!=null)EndSingle("cancelled","专用号连接中断，恢复后将重新核对目录和名册。");
                sessionCheck=null;
                phase="reconnecting";
                deadline=Environment.TickCount64+retrySeconds*1000;
                retrySeconds=Math.Min(120,retrySeconds*2);
                return Progress();
            }
        }

        bool NeedsRecovery=>stream is {Status:"live"} && stream.Interruptions>recoveredInterruptions;

        Dictionary<string,Target> pictureTargets=new();
        void Begin(SqliteConnection db)
        {
            // An events-only watch has no replacement roster. Preserve in-flight
            // joins on an ordinary refresh, never across a connection change.
            if(!profiles || members || !events || phase!="waiting" || NeedsRecovery)ResetProfiles();
            actionGrant="";
            // Reconcile after the participant stream returns, even when the
            // regular directory timer is still many minutes away.
            reconnectingCheck=phase=="reconnecting" || NeedsRecovery;
            if(stream is {Status:"live"})recoveredInterruptions=stream.Interruptions;
            offset=changed=received=created=pending=skipped=unchanged=checkedGroups=0;
            if(rosterIssues.Count>0){rosterIssues.Clear();failedRosters=0;issueRevision++;}
            ResetRound();
            queue.Clear();
            rosterRetries.Clear();
            stamp=Now;
            phase="directory";
            if(direct!=null)
            {
                awaiting.Clear();
                directoryRequest=Guid.NewGuid().ToString("N");
                deadline=Environment.TickCount64+60000;
                direct.RefreshGroups(connection,directoryRequest);
            }
            else
            {
                directory.Clear();
                pictureTargets=new ModuleDb(db).Rows("""
                    SELECT id,external_id,version FROM ws_group WHERE account='' AND generation=$p0
                        AND watched=1 AND external_id<>''
                    """,r=>new Target(r.GetInt32(0),r.GetString(1),r.GetInt32(2)),generation).ToDictionary(t=>t.Key);
                request=client!.GroupHeaders(phone,0,cancel.Token,pictureTargets.Keys.ToHashSet());
            }
        }

        object CompleteRequest(SqliteConnection db)
        {
            var active=request;
            request=null;
            switch(active)
            {
                case Task<string> code:
                    var image=code.GetAwaiter().GetResult();
                    phase="code";deadline=Environment.TickCount64+30000;
                    return Progress(image);
                case Task<WahaClient.State> identity:
                    var state=identity.GetAwaiter().GetResult();
                    inspected=state;
                    status=state.Status;
                    phase=status switch {
                        "WORKING"=>"ready","SCAN_QR_CODE"=>"pair",
                        "MISSING" or "STOPPED" or "STARTING"=>"session",_=>"offline"
                    };
                    // A stopped session can still identify an earlier owner.
                    phone=state.Me;
                    Validate(new ModuleDb(db));
                    return Progress();
                case Task<WahaClient.Headers> page:
                    var headers=page.GetAwaiter().GetResult();
                    if(headers.Count!=0)
                    {
                        offset+=headers.Count;
                        if(offset>5000)throw new InvalidOperationException("群目录超过 5,000 行，未写入本轮目录。");
                        skipped+=headers.Count-headers.Rows.Length;
                        foreach(var row in headers.Rows)
                            if(!directory.TryAdd(row.group,row.title))
                                throw new InvalidOperationException("群编号重复，分页可能已变化，未写入本轮目录。");
                        if(headers.Pictures!=null)
                        {
                            using var save=db.BeginTransaction();
                            var store=new ModuleDb(db,save);
                            Validate(store);
                            foreach(var (jid,photo) in headers.Pictures)
                                if(pictureTargets.TryGetValue(jid,out var pictureTarget) && Watched(store,pictureTarget))
                                    Committed|=GroupPictures.Save(store,"",generation,jid,photo);
                            save.Commit();
                        }
                        request=client!.GroupHeaders(phone,offset,cancel.Token,pictureTargets.Keys.ToHashSet());
                        return Progress();
                    }
                    SaveDirectory(db);
                    break;
                case Task<WahaClient.Roster> response:
                    WahaClient.Roster roster;
                    try { roster=response.GetAwaiter().GetResult(); }
                    catch(WahaClient.Failure ex) when(single!=null && ex is not WahaClient.IdentityMismatch)
                    {
                        EndSingle("failed",ex.Message);
                        return Progress();
                    }
                    catch(WahaClient.RosterUnavailable ex) when(Background)
                    {
                        // Read healthy groups first. Retry a temporary endpoint
                        // error once per round, under the same group version.
                        var item=queue.Dequeue();
                        if(ex.Retry && !rosterIssues.ContainsKey(item.Key))rosterRetries.Enqueue(item);
                        else skipped++;
                        NoteRoster(item,"failed");
                        break;
                    }
                    catch(WahaClient.Transient) when(Background)
                    {
                        NoteRoster(queue.Peek(),"failed");
                        throw;
                    }
                    if(single is {} target)
                    {
                        SaveRoster(db,target,roster);
                        return Progress();
                    }
                    StageRoster(queue.Dequeue(),roster,false);
                    break;
            }
            var sql=new ModuleDb(db);
            Validate(sql);
            while(queue.TryPeek(out var item))
            {
                if(Watched(sql,item))
                {
                    phase="roster";
                    stamp=Now;
                    request=client!.GroupRoster(phone,item.Key,cancel.Token);
                    return Progress();
                }
                queue.Dequeue();skipped++;
            }
            if(rosterRetries.Count!=0)
            {
                while(rosterRetries.TryDequeue(out var retry))queue.Enqueue(retry);
                // Return to the pump so events and authorization checks continue
                // during backoff. Each retry passes Watched again before dispatch.
                request=Task.Delay(TimeSpan.FromSeconds(5),cancel.Token);
                return Progress();
            }
            EndRound();
            return Progress();
        }

        // Delay filing until the round has seen all groups. Keep this in memory only,
        // bound the image payload independently and never commit a truncated group.
        readonly Queue<(Target item,WahaClient.Roster roster,bool complete,string time)> roundRosters=new();
        HashSet<string>? roundDuplicates;
        int roundRows,roundImages;
        void ResetRound()
        {
            roundRosters.Clear();
            roundRows=roundImages=0;
            roundDuplicates=null;
        }
        void StageRoster(Target item,WahaClient.Roster roster,bool complete)
        {
            if((roundRows+=roster.Rows.Length)>250000)
            {
                ResetRound();
                throw new InvalidOperationException("本轮名册超过 25 万行，请缩小监测范围后重试。");
            }
            for(int i=0;i<roster.Rows.Length;i++)
            {
                var row=roster.Rows[i];
                if(row.photo is not {Length:>0} image)continue;
                if(roundImages+image.Length<=16*1024*1024)roundImages+=image.Length;
                else roster.Rows[i]=row with {photo=null};
            }
            roundRosters.Enqueue((item,roster,complete,stamp));
        }

        void EndRound()
        {
            if(roundRosters.Count!=0)
            {
                roundDuplicates=Groups.MultipleGroups(roundRosters.SelectMany(x=>x.roster.Rows.Select(m=>(m.phone,x.item.Key))));
                phase="roster";
                return;
            }
            retrySeconds=5;
            nextCheck=Environment.TickCount64+30000;
            lastComplete=Now;rounds++;
            if(reconnectingCheck)
            {
                reconnectChecks++;
                lastRecheck=lastComplete;
                reconnectingCheck=false;
            }
            phase=interval!=0?"waiting":ProfilePending>0?"profiles":"done";
            deadline=Environment.TickCount64+interval*60000;
        }

        // WAHA checks the login asynchronously after reading a batch. Reject
        // pre-pause frames for the changed group, including those still queued,
        // without discarding any other group's events.
        void EventScopes(IEnumerable<Target> enabled)
        {
            int current=stream!.Scope;
            eventScopes=enabled.ToDictionary(t=>t.Key,t=>(t.Version,
                eventScopes.TryGetValue(t.Key,out var prior) && t.Version==prior.Version?prior.Scope:current));
            ScopeChanged=false;
        }

        void PollEvents(SqliteConnection db,WahaClient.ParticipantStream feed)
        {
            if(ScopeChanged)EventScopes(Enabled(new ModuleDb(db)));
            if(sessionCheck?.IsCompleted==true)
            {
                var check=sessionCheck;
                sessionCheck=null;
                check.GetAwaiter().GetResult();
                if(changes.Count>0)SaveEvents(db);
                nextCheck=Environment.TickCount64+30000;
            }
            if(sessionCheck!=null)return;
            while(changes.Count<48 && feed.Reader.TryRead(out var row))changes.Add(row);
            if(changes.Count>0 || feed.Status=="live" && Environment.TickCount64>=nextCheck)
                sessionCheck=client!.VerifyMonitor(phone,cancel.Token);
        }

        string SourcePrefix=>direct==null?"WAHA-":"Device-";

        bool EventWatched(Target target,WahaClient.GroupChange change)
        {
            if(target.Id==0)return false;
            if(stream!=null)
            {
                if(!eventScopes.TryGetValue(change.Group,out var watch) || change.Scope<watch.Scope)return false;
                if(watch.Version==target.Version)return true;
            }
            else if(watchVersions.GetValueOrDefault(change.Group)==target.Version)return true;
            // The scope can change after the pump check and before this write.
            if(!ScopeChanged)ChangeScope();
            return false;
        }

        void SaveEvents(SqliteConnection db)
        {
            using var tx=db.BeginTransaction();
            var sql=new ModuleDb(db,tx);
            Validate(sql);
            int applied=0,review=0,createdNow=0,ignored=0,duplicates=0,conflicts=0;
            var joined=new List<(Target Target,WahaClient.GroupMember Member)>();
            Target EventTarget(WahaClient.GroupChange change)=>directory.ContainsKey(change.Group)?sql.Rows("""
                    SELECT id,version FROM ws_group WHERE account='' AND generation=$p0 AND external_id=$p1 AND watched=1
                    """,r=>new Target(r.GetInt32(0),change.Group,r.GetInt32(1)),generation,change.Group).SingleOrDefault():default;
            var ready=changes.Select(change=>(change,target:EventTarget(change))).Where(x=>EventWatched(x.target,x.change)).ToArray();
            ignored+=changes.Count-ready.Length;
            var simultaneous=Groups.MultipleGroups(ready.Select(x=>(x.change.Member.phone,x.change.Group)));
            foreach(var (change,target) in ready)
            {
                var member=change.Member;
                // A replay can list several participants in a different order.
                var key=SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new {change.Id,member.identity}));
                object result;
                try
                {
                    result=Groups.InTransaction(db,tx,"groups.event",JsonSerializer.SerializeToElement(new {
                        generation,groupId=target.Id,stamp=change.Stamp,kind=change.Kind,source=SourcePrefix+Convert.ToHexString(key),
                        member.identity,member.phone,member.role,member.name,member.photo,
                        evidence=(direct==null?"WAHA · group.v2.participants · ":"设备直连 · 群成员变动 · ")+change.Kind
                    }),simultaneous);
                }
                // Only a rejected duplicate has made no writes. Never suppress
                // storage, identity or permission failures for the rest of the batch.
                catch(Groups.SourceConflict){ignored++;conflicts++;continue;}
                var totals=JsonSerializer.SerializeToElement(result);
                if(profiles && change.Kind=="join" && totals.Int("count")>0)joined.Add((target,member));
                applied+=totals.Int("count");review+=totals.Int("pending");
                createdNow+=totals.Int("created");duplicates+=totals.Int("duplicates");
            }
            if(stream?.Error is {} error)throw error;
            int saved=changes.Count-ignored-duplicates;
            if(saved>0)LogBatch(sql,"进退群事件",saved,applied,review,Now);
            if(direct!=null && direct.Connection!=connection){changes.Clear();return;}
            tx.Commit();
            // A new membership can follow an earlier canceled or empty lookup
            // for this number. Only an applied join can schedule a fresh check.
            foreach(var (target,member) in joined)EnqueueProfile(target,member,recheck:true);
            eventConflicts+=conflicts;
            Committed|=saved>0;
            eventCount+=applied;eventPending+=review;eventCreated+=createdNow;
            eventDuplicates+=duplicates;eventSkipped+=changes.Count-duplicates-applied-review;
            if(saved>0)eventLast=Now;
            changes.Clear();
        }

        void LogBatch(ModuleDb sql,string name,int count,int applied,int review,string? started=null)
        {
            sql.Exec("""
                INSERT INTO auto_batch(account,generation,digest,file,folder,stamp,received,applied,pending,skipped,started,ended)
                VALUES('',$p0,$p1,$p2,'',$p3,$p4,$p5,$p6,$p7,$p8,$p3)
                """,generation,"wa:group:"+Guid.NewGuid().ToString("N"),(direct==null?"WAHA · ":"设备直连 · ")+name,
                Now,count,applied,review,count-applied-review,started??stamp);
        }

        void SaveDirectory(SqliteConnection db)
        {
            using var tx=db.BeginTransaction();
            var sql=new ModuleDb(db,tx);
            Validate(sql);
            var known=sql.Rows("SELECT external_id,name,watched,id FROM ws_group WHERE account='' AND generation=$p0",
                r=>(key:r.GetString(0),title:r.GetString(1),watched:r.GetBoolean(2),id:r.GetInt32(3)),generation);
            var blocked=known.Where(r=>r.key=="").Select(r=>GroupsCatalog.Title(r.title)).ToHashSet();
            var existing=known.Where(r=>r.key!="").ToDictionary(r=>r.key);
            var rows=new List<WahaClient.GroupHeader>();
            foreach(var (key,title) in directory)
            {
                if(existing.TryGetValue(key,out var old))
                {
                    if(!old.watched){skipped++;continue;}
                    if(old.title==title)continue;
                }
                else if(blocked.Contains(title)){skipped++;continue;}
                rows.Add(new(key,title));
            }
            if(rows.Count!=0)
            {
                var saved=Groups.InTransaction(db,tx,"groups.receiveDirectory",JsonSerializer.SerializeToElement(new {generation,stamp,rows}));
                changed=JsonSerializer.SerializeToElement(saved).Int("count");
                LogBatch(sql,"群目录",offset,changed,0);
            }
            int channels=0;
            if(defaultChannel!="")
            {
                using var batch=sql.ReuseCommands();
                foreach(var item in Enabled(sql))channels+=Groups.SetChannel(sql,item.Id,defaultChannel);
                if(channels>0)sql.Log("设置群建档渠道",defaultChannel+" · "+channels+" 个群组");
            }
            if(members || events)
            {
                var enabled=Enabled(sql);
                if(stream!=null)EventScopes(enabled);
                if(members || direct!=null)foreach(var item in enabled)queue.Enqueue(item);
            }
            if(direct!=null && direct.Connection!=connection)return;
            foreach(var jid in sql.Rows("SELECT jid FROM as_group_picture WHERE account='' AND generation=$p0",
                r=>r.GetString(0),generation))
                if(!directory.ContainsKey(jid))Committed|=GroupPictures.Save(sql,"",generation,jid,"");
            tx.Commit();
            absentGroups=known.Where(r=>r.key!=""&&!directory.ContainsKey(r.key)).Select(r=>r.id).ToArray();
            Committed|=changed>0 || channels>0;
        }

        IEnumerable<Target> Enabled(ModuleDb sql)=>sql.Rows("""
            SELECT id,external_id,version FROM ws_group WHERE account='' AND generation=$p0 AND watched=1
            """,r=>new Target(r.GetInt32(0),r.GetString(1),r.GetInt32(2)),generation).Where(item=>directory.ContainsKey(item.Key));

        bool Watched(ModuleDb sql,Target item)=>sql.Id("""
            SELECT 1 FROM ws_group WHERE account='' AND generation=$p0 AND id=$p1 AND external_id=$p2 AND watched=1
            AND version=$p3
            """,generation,item.Id,item.Key,item.Version)==1;

        void RefreshRoster(ModuleDb sql,JsonElement args)
        {
            if(!Background || !members)throw new ArgumentException("请先授权后台同步群名册。");
            if(phase!="waiting" || NeedsRecovery || direct!=null && (connection=="" || direct.Connection!=connection))
                throw new ArgumentException("请等待本轮群组同步或连接恢复后再试。");
            var item=new Target(args.Int("groupId"),args.Text("externalId",180),args.Int("version"));
            if(generation!=args.Int("generation") || !directory.ContainsKey(item.Key) || !Watched(sql,item))
                throw new ArgumentException("请重新核对群组编号、版本与监测范围。");
            single=item;
            scheduled=deadline;
            phase="roster";
            stamp=Now;
            recheck=new(item.Id,item.Key,stamp,"running");
            if(direct==null)
            {
                singleCancel=CancellationTokenSource.CreateLinkedTokenSource(cancel.Token);
                request=client!.GroupRoster(phone,item.Key,singleCancel.Token);
            }
            else
            {
                // The device only reads newly issued watch tokens. Other groups
                // retain their live subscriptions, including queued events.
                awaiting.Add(item.Key,item);
                watches[item.Key]=Guid.NewGuid().ToString("N");
                watchVersions[item.Key]=item.Version;
                direct.WatchGroups(connection,watches.Select(row=>(row.Key,row.Value)),members,events,profiles:profiles);
                deadline=Environment.TickCount64+60000;
            }
        }

        public void Lock()
        {
            Ticket=Guid.NewGuid().ToString("N");
            RevokeActions();
            if(single==null)return;
            singleCancel?.Cancel();
            request=null;
            EndSingle("cancelled","锁定工作区时已取消本次单群补核。");
        }

        void EndSingle(string state,string error="",int observed=0,int received=0,int pending=0,
            int created=0,int skipped=0,bool partial=false,bool unchanged=false)
        {
            if(single is not {} item)return;
            if(state=="failed")NoteRoster(item,state);
            recheck=new(item.Id,item.Key,Now,state,error,observed,received,pending,created,skipped,partial,unchanged);
            awaiting.Remove(item.Key);
            singleCancel?.Dispose();
            singleCancel=null;
            single=null;
            deadline=scheduled;
            phase="waiting";
        }

        void NoteRoster(Target item,string state)
        {
            if(rosterIssues.Remove(item.Key,out var previous))
            {
                if(previous.failed)failedRosters--;
            }
            else if(state=="done")return;
            if(state!="done")
            {
                rosterIssues.Add(item.Key,new(item.Id,item.Key,directory[item.Key],state=="failed"));
                if(state=="failed")failedRosters++;
            }
            issueRevision++;
        }

        void SaveRoster(SqliteConnection db,Target item,WahaClient.Roster roster,bool complete=false)
        {
            using var tx=db.BeginTransaction();
            var sql=new ModuleDb(db,tx);
            Validate(sql);
            if(!Watched(sql,item))
            {
                if(single!=null)EndSingle("cancelled","群组设置或监测范围已变化，未写入本次名册。");
                else skipped++;
                return;
            }
            var rows=roster.Rows;
            void Recorded(int count=0,int issues=0,int added=0,bool same=false)
            {
                // A previous import can have the same roster but no profile data.
                if(profiles)
                {
                    if(single!=null)approvedPeers.RemoveWhere(x=>x.Peer.GroupId==item.Id);
                    foreach(var row in rows)EnqueueProfile(item,row,single!=null);
                }
                int ignored=roster.Skipped+(same?0:Math.Max(0,rows.Length-count-issues));
                NoteRoster(item,complete?"done":"partial");
                if(single!=null)
                {
                    EndSingle("done","",rows.Length,count,issues,added,ignored,!complete,same);
                    return;
                }
                checkedGroups++;
                if(same)unchanged++;
                received+=count;pending+=issues;created+=added;skipped+=ignored;
            }
            if(rows.Length==0 && !complete){Recorded();return;}
            // Repeated content still proves presence at the new observation time.
            // Advance only members actually applied by that exact batch; an absent
            // or unresolved member is never evidence of a departure or a return.
            var hash=Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(rows)));
            var previous=sql.Rows("""
                SELECT id,source,stamp FROM ws_group_event WHERE group_id=$p0 ORDER BY id DESC LIMIT 1
                """,r=>(id:r.GetInt64(0),source:r.GetString(1),at:r.GetString(2)),item.Id).SingleOrDefault();
            var prefix=SourcePrefix+(complete?"Full-":"")+hash+"-";
            var parts=previous.source?.Split('/');
            if(parts is ["名单",var prior,var last] && prior.StartsWith(prefix,StringComparison.Ordinal) &&
                long.TryParse(prior.AsSpan(prefix.Length),NumberStyles.None,CultureInfo.InvariantCulture,out _) &&
                last==rows.Length.ToString(CultureInfo.InvariantCulture))
            {
                var pattern="名单/"+prior+"/*";
                // A newer observation can establish a rejoin or confirm presence
                // after an exclusion ends. Never replay the rejected observation.
                bool retry=string.CompareOrdinal(stamp,previous.at)>0 && sql.Id($"""
                    SELECT 1 FROM ws_group_event e JOIN ws_group g ON g.id=e.group_id
                    WHERE e.group_id=$p0 AND e.source GLOB $p1 AND e.status IN ('stale','excluded')
                      AND {Groups.EventNumbersAllowed} LIMIT 1
                    """,item.Id,pattern)!=0;
                if(!retry)
                {
                    int advanced=sql.Exec($"""
                        UPDATE ws_member SET stamp=$p2 WHERE group_id=$p0 AND active=1 AND stamp<$p2
                          AND NOT EXISTS(SELECT 1 FROM ws_group_filing f WHERE f.generation=$p3 AND f.phone=ws_member.phone
                            AND f.group_id IS NOT ws_member.group_id)
                          AND id IN (SELECT e.member FROM ws_group_event e JOIN ws_group g ON g.id=e.group_id
                            WHERE e.group_id=$p0 AND e.source GLOB $p1 AND e.kind='baseline'
                              AND e.status='applied' AND {Groups.EventNumbersAllowed})
                        """,item.Id,pattern,stamp,generation);
                    if(Groups.ReconcileRoster(sql,item.Id,item.Key,rows,stamp)>0 || advanced>0)
                    {
                        if(direct!=null && direct.Connection!=connection)return;
                        tx.Commit();
                        Committed=true;
                    }
                    Recorded(same:true);
                    return;
                }
            }
            var batch=prefix+previous.id;
            var result=Groups.InTransaction(db,tx,"groups.roster",
                JsonSerializer.SerializeToElement(new {generation,groupId=item.Id,stamp,batch,rows,complete,expected=rows.Length}),roundDuplicates);
            var totals=JsonSerializer.SerializeToElement(result);
            int count=totals.Int("count"),issues=totals.Int("pending");
            LogBatch(sql,"群名册 · "+item.Key,rows.Length+roster.Skipped+totals.Int("absent"),count,issues);
            if(direct!=null && direct.Connection!=connection)return;
            tx.Commit();
            Committed=true;
            Recorded(count,issues,totals.Int("created"));
        }

        public void Dispose()
        {
            RevokeActions();
            CancelProfile();
            cancel.Cancel();
            singleCancel?.Dispose();
            direct?.Dispose();
            client?.Dispose();
            cancel.Dispose();
            sessionLease?.Dispose();
            accountLease.Dispose();
        }
    }
}
