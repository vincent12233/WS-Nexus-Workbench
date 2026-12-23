using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

internal sealed partial class GroupSync
{
    // The paired device and the explicit background grant are separate. A QR
    // scan alone never authorizes reading a roster or enabling group actions.
    sealed record MonitorScope(long Generation,long Revision,long Feed,string Phone,string Engine);
    sealed record MonitorPlan(int Interval,bool Members,bool Events,bool Profiles,string DefaultChannel);

    static string PlanFile(SqliteConnection db,long generation)=>
        Path.Combine(DirectClient.Folder(db,"",generation),"receive.sealed");

    object Resume(SqliteConnection db,JsonElement args)
    {
        var sql=new ModuleDb(db);
        long generation=Maintenance.Generation(sql,"");
        var monitor=GroupsCatalog.Current(sql);
        if(current!=null || generation<1 || generation!=args.Int("generation",-1) ||
            args.Text("account")!="" || args.Text("role")!="monitor" ||
            monitor is not {enabled:true,paused:false,stale:false})return new {started=false};
        var phone=sql.Scalar("SELECT phone FROM wa_identity WHERE account='' AND generation=$p0 AND port=0 AND session='device'",generation) as string;
        string engine=DirectClient.Preferred(db,"",generation);
        if(args.Text("engine",24,engine)!=engine || string.IsNullOrEmpty(phone) || !DirectClient.HasSession(db,"",generation,engine))return new {started=false};
        var scope=new MonitorScope(generation,monitor.revision,monitor.feedVersion,phone,engine);
        var plan=DeviceImport.LoadPlan<MonitorPlan>(db,scope,PlanFile(db,generation));
        if(plan==null || plan.Interval is not (15 or 30 or 60))return new {started=false};
        var grant=JsonSerializer.SerializeToElement(new {generation,monitorRevision=scope.Revision,feedVersion=scope.Feed});
        var login=JsonSerializer.SerializeToElement(new {me=phone,engine,transport="device"});
        current=new Job(db,grant,login);
        current.BeginResume(plan);
        error="";
        nextPoll=0;
        revision++;
        return new {started=true};
    }

    sealed partial class Job
    {
        MonitorPlan? restoring;
        long restoreDeadline;
        bool autoResume;

        public void BeginResume(MonitorPlan plan)
        {
            restoring=plan;
            autoResume=Background=true;
            restoreDeadline=Environment.TickCount64+60_000;
        }

        public void SetResume(SqliteConnection db,JsonElement args)
        {
            if(!Background || direct==null || restoring!=null || args.Text("account")!="" ||
                args.Int("generation",-1)!=generation || !args.Flag("confirm"))
                throw new ArgumentException("请核对当前监控号和后台授权。");
            Remember(db,args.Flag("enabled"));
        }

        public void ClearPlan(SqliteConnection db)
        {
            if(autoResume)File.Delete(PlanFile(db,generation));
            autoResume=false;
        }

        void Remember(SqliteConnection db,bool enabled)
        {
            var path=PlanFile(db,generation);
            if(direct==null || !Background || !enabled)
            {
                if(File.Exists(path))File.Delete(path);
                autoResume=false;
                return;
            }
            var scope=new MonitorScope(generation,grant.Int("monitorRevision"),grant.Int("feedVersion"),phone,direct.Engine);
            DeviceImport.SavePlan(db,scope,path,new MonitorPlan(interval,members,events,profiles,defaultChannel));
            autoResume=true;
        }

        object Restore(SqliteConnection db,MonitorPlan plan)
        {
            if(direct!.Status=="RECONNECTING")restoreDeadline=Environment.TickCount64+60_000;
            else if(Environment.TickCount64>=restoreDeadline)throw new InvalidOperationException("监控号重连超时，请检查电脑网络后重试。");
            PollDevice(db,direct!);
            if(phase=="pair")throw new InvalidOperationException("监控号配对已失效，请重新扫码。");
            if(phase!="ready")return Progress();
            restoring=null;
            // Reuse all ordinary identity, grant and subscription checks. Never
            // inherit permission to send messages or change group settings.
            var result=Step(db,"groupSync.start",JsonSerializer.SerializeToElement(new {
                phone,interval=plan.Interval,members=plan.Members,events=plan.Events,profiles=plan.Profiles,
                defaultChannel=plan.DefaultChannel,background=true,confirm=true,confirmBackground=true,
                confirmMembers=plan.Members,confirmEvents=plan.Events,resume=true
            }));
            Committed=true;
            return result;
        }
    }
}
