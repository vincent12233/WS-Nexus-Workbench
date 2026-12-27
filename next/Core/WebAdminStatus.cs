using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Data.Sqlite;
using Nexus.WebProtocol;

namespace Nexus;

internal sealed partial class GroupSync
{
    internal bool Reporting(long generation)=>current?.Reporting(generation)==true;
    sealed partial class Job
    {
        public bool Reporting(long expected)=>generation==expected && stamp!="" && !Finished && State!="reconnecting";
    }
}

internal sealed partial class DeviceImport
{
    sealed partial class Job
    {
        public bool Reporting(long generation)=>generation==access.Generation && !Restoring &&
            State is "waiting" or "online" or "syncing";
        public bool SelectedRooms=>rooms!=null && Ready(rooms) && rooms.Watching.Count>0;
    }

    internal Snapshot WebSnapshot(SqliteConnection db,GroupSync groups)
    {
        // Project local rows to counts here. Do not pass the original rows, usage
        // object, or connection progress to HTTP serialization.
        var status=JsonSerializer.SerializeToElement(AdminStatus(db,true));
        var usage=JsonSerializer.SerializeToElement(AdminUsage(db));
        var counts=status.GetProperty("rows").EnumerateArray().Select(a=>{
            var role=a.Text("role");
            long generation=a.GetProperty("generation").GetInt64();
            bool enabled=a.Flag("enabled") && a.Text("scope")=="all" && generation>0 &&
                a.GetProperty("binding").GetString()!="";
            var job=enabled ? jobs.Values.FirstOrDefault(j=>j.Account==a.GetProperty("code").GetString() &&
                j.Role==role && j.Reporting(generation)) : null;
            bool online=enabled && (role=="monitor" ? groups.Reporting(generation) : job!=null);
            bool paired=a.GetProperty("receiver") is {ValueKind:JsonValueKind.Object} receiver && receiver.Flag("paired");
            bool authorized=online && !a.Flag("paused") && role switch {
                "monitor"=>true, "support" or "vip"=>job?.SelectedRooms==true, _=>a.Flag("archive")
            };
            return new {role,paired,online,authorized};
        }).GroupBy(r=>r.role).Select(g=>new RoleStats(g.Key,g.Count(),g.Count(r=>r.online),
            g.Count(r=>r.paired),g.Count(r=>r.authorized))).ToArray();
        var channels=usage.GetProperty("channels").EnumerateArray().ToArray();
        var policy=status.GetProperty("policy");
        return new Snapshot(typeof(DesktopSession).Assembly.GetName().Version!.ToString(3),
            OperatingSystem.IsWindows()?"windows":OperatingSystem.IsMacOS()?"mac":"linux",
            channels.Sum(c=>c.GetProperty("received").GetInt64()),channels.Sum(c=>c.GetProperty("sent").GetInt64()),
            usage.GetProperty("managedBytes").GetInt64(),usage.GetProperty("databaseBytes").GetInt64(),
            counts,policy.Int("minutes"),policy.Flag("automation"));
    }
}

internal static class ManagedOptions
{
    static string Tray=>OperatingSystem.IsWindows()?"windowsCloseToTray":"tray";
    static string Current(ModuleDb sql)=>(string)sql.Scalar("SELECT options FROM desk_options WHERE id=1")!;
    public static Preferences Read(ModuleDb sql)
    {
        using var doc=JsonDocument.Parse(Current(sql));
        var options=doc.RootElement;
        var dark=sql.Scalar("SELECT dark FROM appearance WHERE id=1");
        var theme=options.Flag("followSystem",dark==null)?"system":Convert.ToBoolean(dark)?"dark":"light";
        return new(options.Int("idle"),options.Flag("notifications"),options.Flag(Tray,OperatingSystem.IsWindows()),
            theme,options.Text("density")=="compact");
    }

    public static object? Apply(SqliteConnection db,Policy policy)
    {
        var value=policy.Settings;
        if(!value.Valid() || policy.Revision<1)throw new InvalidDataException("远程设置无效。");
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        if(value==Read(sql))return null;
        // Merge against the latest local row, even if a personal edit committed
        // during the network round trip. Only these five keys are managed.
        var patch=JsonNode.Parse(Current(sql))!.AsObject();
        patch["idle"]=value.Idle;
        patch["notifications"]=value.Notifications;
        patch[Tray]=value.CloseToTray;
        patch["followSystem"]=value.Theme=="system";
        patch["density"]=value.Compact?"compact":"comfortable";
        string updated=patch.ToJsonString();
        if(updated.Length>360000)throw new InvalidOperationException("工作区配置过大，请先精简本机设置。");
        if(value.Theme!="system")sql.Exec("""
            INSERT INTO appearance(id,dark,berry) VALUES(1,$p0,0)
            ON CONFLICT(id) DO UPDATE SET dark=excluded.dark
            """,value.Theme=="dark");
        sql.Exec("UPDATE desk_options SET options=$p0,revision=revision+1 WHERE id=1",updated);
        long revision=sql.Id("SELECT revision FROM desk_options WHERE id=1");
        sql.Log("工作区设置","Web 管理 · 设置版本 "+policy.Revision);
        tx.Commit();
        return new {options=patch,revision};
    }
}
