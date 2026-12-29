using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

public static partial class Maintenance
{
    // A new local slot only. Do not reuse a historical or deleted identifier,
    // accept a supplied phone, or apply a new grant to an existing account.
    internal static object NewWhatsApp(SqliteConnection db,JsonElement args)
    {
        if(Memory(db) || !args.Flag("confirm"))throw new InvalidOperationException("请先确认本机接收范围。");
        string role=args.Text("role",20);
        var (prefix,name)=role switch {
            "assistant"=>("WA","普通助理"),"third"=>("WT","三方私聊"),
            "support"=>("WS","客服群聊"),"vip"=>("WV","VIP 群聊"),
            _=>throw new ArgumentException("请选择 WhatsApp 账号用途。")
        };
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        if(args.Flag("firstAssistant") && (role!="assistant" || sql.Id("""
            SELECT 1 FROM maintenance_account WHERE role='assistant' AND enabled=1 AND binding<>''
            AND transport<>'deleted' LIMIT 1
            """)!=0))
            throw new InvalidOperationException("已有助理账号，请从「关联设备」继续登录。");
        // Only the explicit file option on a new private account applies here.
        // Generic account preferences must not grant model, media or send access.
        bool files=role=="assistant" && args.Flag("receivePrivateFiles");
        var used=sql.Rows("SELECT code FROM ws_account UNION ALL SELECT binding FROM maintenance_account",
            r=>r.GetString(0)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        int n=1;
        string code,binding;
        do {
            code=prefix+(n++).ToString("D3",System.Globalization.CultureInfo.InvariantCulture);
            binding=name+" · "+code;
        } while(used.Contains(code) || used.Contains(binding));
        Account(sql,JsonSerializer.SerializeToElement(new {
            code,binding,role,operation="bind",scope="all",transport="device",revision=0
        }));
        if(role is "assistant" or "third")Assistant.AllowNewPrivate(sql,code,role,files);
        long revision=sql.Id("SELECT revision FROM maintenance_account WHERE code=$p0",code);
        tx.Commit();
        return new {code,role,binding,revision,generation=1,scope="all",transport="device",enabled=true};
    }
}

public static partial class Assistant
{
    internal static void AllowNewPrivate(ModuleDb sql,string code,string role,bool files)=>
        Authorize(sql,JsonSerializer.SerializeToElement(new {account=code,role,generation=1,archive=true,media=files}));

    // Update only the requested receiving grants, leaving all other preferences intact.
    internal static void AllowPrivateLogin(ModuleDb sql,string account,bool files)
    {
        Maintenance.RequireReceiver(sql,account,"assistant");
        sql.Exec("""
            INSERT INTO as_auth(account,archive,media) VALUES($p0,1,$p1)
            ON CONFLICT(account) DO UPDATE SET archive=1,media=max(media,$p1)
            """,account,files);
        sql.Exec("UPDATE maintenance_account SET revision=revision+1 WHERE code=$p0",account);
        Relink(sql,account);
        sql.Log("更新助理授权","助理 "+account);
    }
}

internal sealed partial class DeviceImport
{
    // Only a foreground, not-yet-paired assistant may use the inline login grant.
    // Never replace a saved scope or modify a running job while connecting another account.
    internal object AllowPrivateLogin(SqliteConnection db,JsonElement args)
    {
        string account=args.Text("account",30);
        bool files=args.Flag("receivePrivateFiles");
        if(!args.Flag("confirm") || !args.Flag("archive") || args.Text("role")!="assistant" ||
            args.Text("engine")!=DirectClient.Primary || jobs.Values.Any(j=>j.Account==account))throw Changed();
        using var lease=Claim(db.DataSource,"account/"+account);
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        var a=Read(sql,account);
        if(a.Role!="assistant" || a.Paused || a.Transport!="device" || a.Phone!="" ||
           a.Generation!=args.Int("generation",-1) || a.Revision!=args.Int("revision",-1) ||
           a.Archive && (a.Media || !files) || !DirectClient.Available(DirectClient.Primary) ||
           DirectClient.HasSession(db,account,a.Generation) || DirectClient.HasSession(db,account,a.Generation,DirectClient.Native))
            throw Changed();
        Assistant.AllowPrivateLogin(sql,account,files);
        tx.Commit();
        return new {revision=a.Revision+1};
    }

    // Refresh these aggregates on demand, independently from connection polling.
    // Linked private imports also have an as_pending row; count them just once.
    internal static object AdminUsage(SqliteConnection db)
    {
        var sql=new ModuleDb(db);
        var now=DateTime.Now;
        string Day(DateTime value)=>value.ToString("yyyy-MM-dd",System.Globalization.CultureInfo.InvariantCulture);
        var channels=sql.Rows("""
            WITH today AS (
                SELECT t.account,m.outgoing,m.stamp FROM ws_recency x
                JOIN ws_thread t ON t.id=x.thread JOIN ws_message m ON m.thread=t.id
                WHERE x.stamp>=$p0 AND m.stamp>=$p0 AND m.stamp<$p1
                    AND NOT EXISTS(SELECT 1 FROM maintenance_cleared c WHERE c.message=m.id)
                UNION ALL
                SELECT account,outgoing,stamp FROM as_pending INDEXED BY as_waiting
                    WHERE message IS NULL AND stamp>=$p0 AND stamp<$p1
                UNION ALL
                SELECT r.account,m.outgoing,m.stamp FROM as_room r
                    JOIN maintenance_account a ON a.code=r.account AND a.generation=r.generation
                    CROSS JOIN as_room_message m INDEXED BY seat_time ON m.room=r.id
                    WHERE m.stamp>=$p0 AND m.stamp<$p1
            )
            SELECT account,sum(outgoing=0),sum(outgoing=1),max(CASE WHEN outgoing=0 THEN today.stamp END)
            FROM today LEFT JOIN maintenance_account a ON a.code=today.account
            WHERE a.transport IS NOT 'deleted' GROUP BY account
            """,r=>new {account=r.GetString(0),received=r.GetInt64(1),sent=r.GetInt64(2),
                latest=r.IsDBNull(3)?null:r.GetString(3)},Day(now),Day(now.AddDays(1)));
        return new {channels,stamp=now.ToString("HH:mm:ss",System.Globalization.CultureInfo.InvariantCulture),
            databaseBytes=sql.Id("PRAGMA page_size")*sql.Id("PRAGMA page_count"),
            managedBytes=GC.GetTotalMemory(false)};
    }

    // Read only. Never probe a phone or return a ticket, a saved scope, an
    // identity, a file path or a credential to the settings screen.
    internal static object AdminStatus(SqliteConnection db,bool local)
    {
        var sql=new ModuleDb(db);
        var policy=sql.Rows("SELECT minutes,last,(SELECT background FROM auto_config WHERE id=1) FROM maintenance_state WHERE id=1",
            r=>new {minutes=r.GetInt32(0),last=r.GetInt64(1),automation=r.GetBoolean(2)}).Single();
        var accounts=sql.Rows("""
            SELECT a.code,coalesce(m.role,iif(a.code='','monitor','assistant')),
                coalesce(m.enabled,1),coalesce(m.scope,'all'),coalesce(m.binding,''),
                coalesce(m.generation,0),coalesce(m.transport,'device'),coalesce(m.revision,0),
                coalesce(m.nickname,''),coalesce(p.archive,0),coalesce(f.paused,0)
            FROM ws_account a LEFT JOIN maintenance_account m ON m.code=a.code
            LEFT JOIN as_auth p ON p.account=a.code
            LEFT JOIN auto_feed f ON f.account=m.code AND f.generation=m.generation AND m.role IN ('assistant','monitor')
            WHERE m.transport IS NOT 'deleted' ORDER BY a.code
            """,r=>new {code=r.GetString(0),role=r.GetString(1),enabled=r.GetBoolean(2),scope=r.GetString(3),
                binding=r.GetString(4),generation=r.GetInt64(5),transport=r.GetString(6),revision=r.GetInt64(7),
                nickname=r.GetString(8),archive=r.GetBoolean(9),paused=r.GetBoolean(10)});
        var rows=accounts.Select(a=>new {
            a.code,a.role,a.enabled,a.scope,a.binding,a.generation,a.transport,a.revision,a.nickname,a.archive,a.paused,
            receiver=local && a.generation>0 && a.enabled && a.scope=="all" && a.binding!="" ?
                SavedReceiver(db,sql,a.code,a.generation) : null
        }).ToArray();
        return new {policy,rows};
    }

    static object SavedReceiver(SqliteConnection db,ModuleDb sql,string code,long generation)
    {
        try {
            var engine=DirectClient.Preferred(db,code,generation);
            bool paired=DirectClient.HasSession(db,code,generation,engine);
            bool saved=false;
            if(paired)
            {
                if(code=="")saved=GroupSync.SavedMonitor(db,sql,generation,engine);
                else
                {
                    var a=Read(sql,code);
                    if(a.Generation==generation && (a.IsSeat || a.Transport=="device") && a.Port==0 &&
                       (a.IsSeat || a.Archive) && !a.Paused && a.Phone!="")
                    {
                        var plan=LoadPlan<ReceivePlan>(db,a,PlanFile(db,a));
                        saved=plan!=null && plan.Engine==engine;
                    }
                }
            }
            return new {engine,paired,saved};
        }
        catch(Exception e) when(e is IOException or UnauthorizedAccessException or InvalidOperationException or
            ArgumentException or JsonException or CryptographicException)
        {
            return new {unavailable=true};
        }
    }
}

internal sealed partial class GroupSync
{
    internal static bool SavedMonitor(SqliteConnection db,ModuleDb sql,long generation,string engine)
    {
        var monitor=GroupsCatalog.Current(sql);
        if(monitor is not {enabled:true,paused:false,stale:false})return false;
        var phone=sql.Scalar("SELECT phone FROM wa_identity WHERE account='' AND generation=$p0 AND port=0 AND session='device'",generation) as string;
        if(string.IsNullOrEmpty(phone))return false;
        var scope=new MonitorScope(generation,monitor.revision,monitor.feedVersion,phone,engine);
        return DeviceImport.LoadPlan<MonitorPlan>(db,scope,PlanFile(db,generation)) is {Interval:15 or 30 or 60};
    }
}
