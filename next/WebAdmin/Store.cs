using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Data.Sqlite;
using Nexus.WebProtocol;

namespace Nexus.WebAdmin;

internal sealed class ApiError(int status,string message,string? reason=null) : Exception(message)
{
    public int Status=>status;
    public string? Reason=>reason;
}

internal sealed record Edit(string Id,int Revision,Preferences Settings);
internal sealed record Invitation(string Name);
internal sealed record Revoke(string Id);
internal sealed record Login(string Password,string Name="");
internal sealed record EmptyRequest();

internal static class Secrets
{
    internal static string New(int length=32)=>WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(length));
    internal static string Hash(string value)=>Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
}

// A single server owns this small database. All mutations (including consumption
// of an invitation, revision checks and the audit event) commit together.
internal sealed partial class Store : IDisposable
{
    readonly SqliteConnection db;
    readonly object gate=new();
    public void Dispose()=>db.Dispose();

    readonly Contract contract;
    public Store(string folder,string key,Contract contract)
    {
        this.contract=contract;
        SQLitePCL.Batteries_V2.Init();
        Directory.CreateDirectory(folder);
        db=new SqliteConnection(new SqliteConnectionStringBuilder {
            DataSource=Path.Combine(folder,"admin.db"), Password=key, Pooling=false
        }.ToString());
        db.Open();
        using var cmd=db.CreateCommand();
        cmd.CommandText="""
            PRAGMA journal_mode=WAL;
            PRAGMA secure_delete=ON;
            CREATE TABLE IF NOT EXISTS invitation(id TEXT PRIMARY KEY,name TEXT NOT NULL,
                digest TEXT NOT NULL UNIQUE,expires INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS device(id TEXT PRIMARY KEY,name TEXT NOT NULL,digest TEXT NOT NULL UNIQUE,
                paired INTEGER NOT NULL,seen INTEGER NOT NULL,revision INTEGER NOT NULL,reported INTEGER NOT NULL,
                settings TEXT NOT NULL,status TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,stamp INTEGER NOT NULL,action TEXT NOT NULL,name TEXT NOT NULL);
            """;
        cmd.ExecuteNonQuery();
        PrepareEnterprise();
    }

    static long Now=>DateTimeOffset.UtcNow.ToUnixTimeSeconds();
    static DateTimeOffset Date(long value)=>DateTimeOffset.FromUnixTimeSeconds(value);

    sealed class Query(SqliteConnection db,SqliteTransaction tx)
    {
        SqliteCommand Command(string sql,object[] values)
        {
            var cmd=db.CreateCommand();
            cmd.Transaction=tx;
            cmd.CommandText=sql;
            for(int i=0;i<values.Length;i++)cmd.Parameters.AddWithValue("$"+i,values[i]);
            return cmd;
        }
        public int Exec(string sql,params object[] values)
        {
            using var cmd=Command(sql,values);
            return cmd.ExecuteNonQuery();
        }
        public List<T> Rows<T>(string sql,Func<SqliteDataReader,T> map,params object[] values)
        {
            using var cmd=Command(sql,values);
            using var reader=cmd.ExecuteReader();
            List<T> rows=[];
            while(reader.Read())rows.Add(map(reader));
            return rows;
        }
        public void Audit(string action,string name,string actor="device")
        {
            Exec("INSERT INTO audit(stamp,action,name,actor) VALUES($0,$1,$2,$3)",Now,action,name,actor);
            Exec("DELETE FROM audit WHERE id <= (SELECT max(id) FROM audit)-1000");
        }
    }

    T Run<T>(Func<Query,T> execute)
    {
        lock(gate)
        {
            using var tx=db.BeginTransaction();
            var value=execute(new Query(db,tx));
            tx.Commit();
            return value;
        }
    }

    static readonly object Ok=new {ok=true};
    static ApiError Denied()=>new(401,"设备授权已失效，请重新配对。","device_revoked");
    static ApiError Invalid()=>new(400,"请检查请求格式和设置范围。");
    static ApiError Conflict()=>new(409,"设备或设置已经变化，请刷新后重试。");
    public object AccountEvent(string action,Actor actor)=>Run(q=>{q.Audit(action,"",actor.Name);return Ok;});

    public object Dashboard(Actor actor)=>Run(q=>{
        CheckStaff(q,actor);
        return new {
        user=new {actor.Name,actor.Role},license=contract.License,expired=contract.Expired,
        staff=actor==Actor.Owner ? q.Rows("SELECT name,role,revision FROM staff ORDER BY name",r=>
            new {name=r.GetString(0),role=r.GetString(1),revision=r.GetString(2)}) : null,
        devices=q.Rows("SELECT id,name,paired,seen,revision,reported,settings,status FROM device ORDER BY paired DESC,id",r=>new {
            id=r.GetString(0),name=r.GetString(1),pairedAt=Date(r.GetInt64(2)),lastSeen=Date(r.GetInt64(3)),
            revision=r.GetInt32(4),reportedRevision=r.GetInt32(5),
            settings=JsonSerializer.Deserialize<Preferences>(r.GetString(6),Wire.Json),
            status=JsonSerializer.Deserialize<Snapshot>(r.GetString(7),Wire.Json)
        }),
        invites=q.Rows("SELECT id,name,expires FROM invitation WHERE expires>$0 ORDER BY expires DESC",
            r=>new {id=r.GetString(0),name=r.GetString(1),expiresAt=Date(r.GetInt64(2))},Now),
        audit=actor==Actor.Owner ? q.Rows("SELECT stamp,action,name,actor FROM audit ORDER BY id DESC LIMIT 100",
            r=>new {at=Date(r.GetInt64(0)),action=r.GetString(1),name=r.GetString(2),actor=r.GetString(3)}) : null
        };
    });

    void CheckCapacity(Query q,bool includeInvitations)
    {
        contract.RequireActive();
        if(contract.License.MaxDevices is not {} limit)return;
        long used=q.Rows("SELECT count(*) FROM device",r=>r.GetInt64(0)).Single();
        if(includeInvitations)used+=q.Rows("SELECT count(*) FROM invitation WHERE expires>$0",r=>r.GetInt64(0),Now).Single();
        if(used>=limit)throw new ApiError(409,"企业设备名额已满，请取消闲置配对码或撤销旧设备。","device_limit");
    }

    public object Invite(Actor actor,Invitation input)=>Run(q=>{
        actor.RequireOwner();
        CheckCapacity(q,true);
        var name=input.Name.Trim().Normalize();
        if(name.Length is <1 or >48 || name.Any(c=>char.IsControl(c) ||
            char.GetUnicodeCategory(c)==System.Globalization.UnicodeCategory.Format))
            throw new ApiError(400,"请使用 1 至 48 个字符的设备别名。");
        q.Exec("DELETE FROM invitation WHERE expires<=$0",Now);
        if(q.Rows("SELECT name FROM device UNION ALL SELECT name FROM invitation",r=>r.GetString(0))
            .Contains(name,StringComparer.OrdinalIgnoreCase))throw new ApiError(409,"设备别名已被使用，请更换名称。");
        var code=Secrets.New(24);
        var expiry=Now+600;
        q.Exec("INSERT INTO invitation VALUES($0,$1,$2,$3)",Secrets.New(16),name,Secrets.Hash(code),expiry);
        q.Audit("invite",name,actor.Name);
        return new {code,expiresAt=Date(expiry)};
    });

    public object Revoke(Actor actor,Revoke input)=>Run(q=>{
        actor.RequireOwner();
        var name=q.Rows("DELETE FROM invitation WHERE id=$0 RETURNING name",r=>r.GetString(0),input.Id).SingleOrDefault();
        if(name!=null)q.Audit("cancel",name,actor.Name);
        else
        {
            name=q.Rows("DELETE FROM device WHERE id=$0 RETURNING name",r=>r.GetString(0),input.Id).SingleOrDefault();
            q.Audit("revoke",name??throw Conflict(),actor.Name);
        }
        return Ok;
    });

    public object Change(Actor actor,Edit input)=>Run(q=>{
        CheckStaff(q,actor);
        contract.RequireActive();
        if(actor.Role=="viewer")throw new ApiError(403,"只读人员不能调整设备设置。");
        if(actor.Role=="operator")
        {
            string existing=q.Rows("SELECT settings FROM device WHERE id=$0 AND revision=$1",
                r=>r.GetString(0),input.Id,input.Revision).SingleOrDefault()??throw Conflict();
            if(JsonSerializer.Deserialize<Preferences>(existing,Wire.Json)!.Idle!=input.Settings.Idle)
                throw new ApiError(403,"只有企业管理员可更改自动锁定时间。");
        }
        if(!input.Settings.Valid() || input.Revision is <1 or int.MaxValue)throw Invalid();
        var name=q.Rows("""
            UPDATE device SET settings=$0,revision=revision+1 WHERE id=$1 AND revision=$2 RETURNING name
            """,r=>r.GetString(0),JsonSerializer.Serialize(input.Settings,Wire.Json),input.Id,input.Revision).SingleOrDefault();
        q.Audit("settings",name??throw Conflict(),actor.Name);
        return Ok;
    });

    public object Pair(Enrollment input,bool extended)=>Run(q=>{
        if(!input.Settings.Valid() || !input.Status.Valid() || !Wire.Secret(input.Code,32))throw Invalid();
        var name=q.Rows("DELETE FROM invitation WHERE digest=$0 AND expires>$1 RETURNING name",
            r=>r.GetString(0),Secrets.Hash(input.Code),Now).SingleOrDefault()
            ??throw new ApiError(401,"配对码无效或已过期，请重新生成。");
        CheckCapacity(q,false);
        var token=Secrets.New();
        q.Exec("INSERT INTO device VALUES($0,$1,$2,$3,$3,1,1,$4,$5)",
            Secrets.New(16),name,Secrets.Hash(token),Now,JsonSerializer.Serialize(input.Settings,Wire.Json),
            JsonSerializer.Serialize(input.Status,Wire.Json));
        q.Audit("pair",name);
        return new Paired(token,1,input.Settings,extended?contract.License:null);
    });

    public object Sync(string digest,Report input,bool extended)=>Run(q=>{
        if(!input.Status.Valid() || input.ReportedRevision<0)throw Invalid();
        var row=q.Rows("SELECT revision,reported,settings,name FROM device WHERE digest=$0",r=>
            new {Revision=r.GetInt32(0),Reported=r.GetInt32(1),Settings=r.GetString(2),Name=r.GetString(3)},digest)
            .SingleOrDefault()??throw Denied();
        contract.RequireActive();
        if(input.ReportedRevision>row.Revision)throw Conflict();
        q.Exec("UPDATE device SET seen=$0,reported=$1,status=$2 WHERE digest=$3",
            Now,input.ReportedRevision,JsonSerializer.Serialize(input.Status,Wire.Json),digest);
        if(input.ReportedRevision==row.Revision && row.Reported!=row.Revision)q.Audit("applied",row.Name);
        return new Policy(row.Revision,JsonSerializer.Deserialize<Preferences>(row.Settings,Wire.Json)!,extended?contract.License:null);
    });

    public object Disconnect(string digest)=>Run(q=>{
        var name=q.Rows("DELETE FROM device WHERE digest=$0 RETURNING name",r=>r.GetString(0),digest).SingleOrDefault();
        q.Audit("disconnect",name??throw Denied());
        return Ok;
    });
}
