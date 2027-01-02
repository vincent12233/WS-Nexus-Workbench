using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

// Row 1 is the freely replaceable desktop layout. Keep these choices outside
// that document so a stale window saving its layout cannot grant receipts.
internal sealed record WorkbenchPreferences(bool block,bool sync,bool presence,int revision)
{
    internal static WorkbenchPreferences Read(ModuleDb sql)=>sql.Rows("""
        SELECT json_extract(options,'$.block'),json_extract(options,'$.sync'),
            coalesce(json_extract(options,'$.presence'),0),revision
        FROM desk_options WHERE id=2
        """,r=>new WorkbenchPreferences(r.GetBoolean(0),r.GetBoolean(1),r.GetBoolean(2),r.GetInt32(3))).SingleOrDefault()
        ??new(sql.Id("SELECT EXISTS(SELECT 1 FROM as_auth WHERE block=1)")==1,false,false,0);

    internal static WorkbenchPreferences Update(SqliteConnection db,JsonElement args)
    {
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        var old=Read(sql);
        if(!args.Flag("confirm") || args.Int("revision",-1)!=old.revision)
            throw new InvalidOperationException("消息设置已变化，请重新打开核对。");
        bool enabled=args.GetProperty("enabled").GetBoolean();
        var value=args.Text("field") switch {
            "block"=>old with {block=enabled},
            "sync"=>old with {sync=enabled},
            "presence"=>old with {presence=enabled},
            _=>throw new ArgumentException("未知消息设置。")
        };
        value=value with {revision=checked(old.revision+1)};
        sql.Exec("""
            INSERT INTO desk_options VALUES(2,$p0,$p1)
            ON CONFLICT(id) DO UPDATE SET options=excluded.options,revision=excluded.revision
            """,JsonSerializer.Serialize(new {value.block,value.sync,value.presence}),value.revision);
        sql.Log("消息设置", args.Text("field") switch {"block"=>"拦截中文回复","sync"=>"同步已读到手机",_=>"显示对方在线状态"}+(enabled?" · 开启":" · 关闭"));
        tx.Commit();
        return value;
    }
}

internal sealed partial class DeviceImport
{
    internal object Preferences(SqliteConnection db,JsonElement args)
    {
        if(!args.TryGetProperty("field",out _))return WorkbenchPreferences.Read(new ModuleDb(db));
        var value=WorkbenchPreferences.Update(db,args);
        if(!value.sync)foreach(var job in jobs.Values)job.CancelPhoneReads();
        if(!value.presence)StopPeerView();
        revision++;
        return value;
    }

    internal object ListDevices(SqliteConnection db,bool workbench=false)
    {
        var prefs=workbench?WorkbenchPreferences.Read(new ModuleDb(db)):null;
        var sync=prefs is {sync:true}?prefs.revision:0;
        return new {
            revision,rows=jobs.Values.Where(BackgroundWork).Select(j=>j.Progress(phoneRead:j.Primary?sync:0,peerStatus:j.Primary && prefs?.presence==true)).ToArray(),
            errors=errors.Select(p=>new {account=p.Key,role=p.Value.Role,error=p.Value.Error}).ToArray()
        };
    }

    // Capture only the IDs validated by the local cursor transaction. The
    // returned callback is always run after commit, never on a stale page.
    internal Action? CaptureRead(ModuleDb sql,JsonElement args,bool waiting=false,bool room=false)
    {
        int approval=args.Int("readApproval",-1);
        if(args.Int("readRevision")<=0 ||
            !jobs.TryGetValue(args.Text("readTicket",32),out var job) || !job.Primary ||
            job.Account!=args.Text("account",30) || job.Role!=args.Text("role",20) ||
            args.Int("generation",-1)!=Maintenance.Generation(sql,job.Account) ||
            WorkbenchPreferences.Read(sql) is not {sync:true} prefs || prefs.revision!=args.Int("readRevision"))return null;
        if(room)return job.CaptureRoomRead(sql,args,true);
        string peer=args.Text("phone",24);
        var keys=job.ReadKeys(sql,args,waiting,peer,approval,true);
        return keys.Length==0?null:()=>job.ReportVisible(peer,approval,keys,workbench:true);
    }
}
