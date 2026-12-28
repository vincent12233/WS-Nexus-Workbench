using System.Globalization;
using Microsoft.AspNetCore.Identity;
using Nexus.WebProtocol;

namespace Nexus.WebAdmin;

// The platform sets the contract for this deployment. A browser administrator
// can assign seats, but cannot extend the subscription or raise the quota.
internal sealed record Contract(Entitlement License,long RecoveryEpoch)
{
    public static Contract Read(Func<string,string?> env)
    {
        static long Number(string? value,long fallback)=>value is null ? fallback :
            long.TryParse(value,NumberStyles.None,CultureInfo.InvariantCulture,out var n) ? n :
            throw new InvalidOperationException("设备额度、宽限期和恢复序号须为非负整数。");
        DateTimeOffset? expires=null;
        if(env("EXPIRES_UTC") is {} date)
        {
            if(!DateTimeOffset.TryParseExact(date,"yyyy-MM-dd'T'HH:mm:ss'Z'",CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal|DateTimeStyles.AdjustToUniversal,out var until) || until.Year>9998)
                throw new InvalidOperationException("请设置 UTC 到期时间，例如 2030-01-01T00:00:00Z。");
            expires=until;
        }
        int? seats=env("DEVICE_LIMIT") is {} limit ? checked((int)Number(limit,0)) : null;
        var contract=new Entitlement(env("COMPANY")?.Trim()??"本企业",env("PLAN")?.Trim()??"独立部署",
            seats,expires,checked((int)Number(env("GRACE_HOURS"),72)));
        if(!contract.Valid())throw new InvalidOperationException("请检查企业名称、套餐、设备额度和宽限期。");
        return new(contract,Number(env("RECOVERY_EPOCH"),0));
    }
    public bool Expired=>License.ExpiresAt<=DateTimeOffset.UtcNow;
    public void RequireActive()
    {
        if(Expired)throw new ApiError(403,"企业授权已到期，请联系服务商续期。本机资料仍可使用。","subscription_expired");
    }
}

internal sealed record Actor(string Name,string Role,string Revision)
{
    public static Actor Owner { get; }=new("owner","owner","");
    public void RequireOwner()
    {
        if(Role!="owner")throw new ApiError(403,"仅企业管理员可执行此操作。");
    }
}

internal sealed record StaffEdit(string Name,string Role,string Password,string Revision);
internal sealed record StaffRemoval(string Name,string Revision);

internal sealed partial class Store
{
    readonly PasswordHasher<string> passwords=new();
    static ApiError Unauthorized()=>new(401,"登录信息已失效，请重新登录。");
    static string StaffName(string value)
    {
        string name=value.Trim().ToLowerInvariant();
        if(name.Length is <3 or >40 || name is "owner" or "device" or "system" ||
            !char.IsAsciiLetter(name[0]) || !name.All(c=>char.IsAsciiLetterOrDigit(c)||c is '_' or '-' or '.'))
            throw new ApiError(400,"员工登录名以英文字母开头，可含数字、点、短横线和下划线，长度 3 至 40。");
        return name;
    }

    void PrepareEnterprise()
    {
        Run(q=>{
            q.Exec("""
                CREATE TABLE IF NOT EXISTS staff(name TEXT PRIMARY KEY,role TEXT NOT NULL,
                    password TEXT NOT NULL,revision TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS restore_epoch(id INTEGER PRIMARY KEY CHECK(id=1),epoch INTEGER NOT NULL);
                INSERT OR IGNORE INTO restore_epoch(id,epoch) VALUES(1,0);
                """);
            if(!q.Rows("PRAGMA table_info(audit)",r=>r.GetString(1)).Contains("actor"))
                q.Exec("ALTER TABLE audit ADD COLUMN actor TEXT NOT NULL DEFAULT ''");
            // Keep this high-water mark outside backups as a deployment variable.
            // A restore rotates all device and employee access before HTTP starts.
            long previous=q.Rows("SELECT epoch FROM restore_epoch WHERE id=1",r=>r.GetInt64(0)).Single();
            if(contract.RecoveryEpoch<previous)
                throw new InvalidOperationException("恢复序号已回退，请核对部署变量和备份。");
            if(contract.RecoveryEpoch>previous)
            {
                q.Exec("DELETE FROM invitation; DELETE FROM device; DELETE FROM staff;");
                q.Exec("UPDATE restore_epoch SET epoch=$0 WHERE id=1",contract.RecoveryEpoch);
                q.Audit("recovery","已重置设备与员工授权","system");
            }
            return Ok;
        });
    }

    public Actor Authenticate(string value,string password)
    {
        string name=value.Trim().ToLowerInvariant();
        var error=new ApiError(401,"登录名或密码不正确。");
        if(password.Length is <16 or >512 || name.Length>40)throw error;
        // Slow password verification outside the SQLite transaction. Require the
        // same revision again on every request, including download and refresh.
        var row=Run(q=>q.Rows("SELECT role,password,revision FROM staff WHERE name=$0",r=>
            new StaffEdit(name,r.GetString(0),r.GetString(1),r.GetString(2)),name).SingleOrDefault());
        if(row==null || passwords.VerifyHashedPassword(name,row.Password,password)==PasswordVerificationResult.Failed)
            throw error;
        return new Actor(name,row.Role,row.Revision);
    }

    static void CheckStaff(Query q,Actor actor)
    {
        if(actor==Actor.Owner)return;
        if(actor.Role is not ("operator" or "viewer") ||
            !q.Rows("SELECT 1 FROM staff WHERE name=$0 AND role=$1 AND revision=$2",
                r=>true,actor.Name,actor.Role,actor.Revision).Any())throw Unauthorized();
    }
    public void CheckSession(Actor actor)=>Run(q=>{CheckStaff(q,actor);return Ok;});
    public void RequireDownload(Actor actor)=>Run(q=>{CheckStaff(q,actor);contract.RequireActive();return Ok;});
    public void RequireDevice(string digest)=>Run(q=>{
        if(!q.Rows("SELECT 1 FROM device WHERE digest=$0",r=>true,digest).Any())throw Denied();
        contract.RequireActive();
        return Ok;
    });

    public object SaveStaff(Actor actor,StaffEdit edit)
    {
        actor.RequireOwner();
        var name=StaffName(edit.Name);
        if(edit.Role is not ("operator" or "viewer") ||
            ((edit.Revision=="" || edit.Password!="") &&
                (string.IsNullOrWhiteSpace(edit.Password) || edit.Password.Length is <16 or >512)))
            throw new ApiError(400,"请选择角色并设置 16 至 512 个字符的独立密码。");
        string hash=edit.Password=="" ? "" : passwords.HashPassword(name,edit.Password);
        return Run(q=>{
            string revision=Secrets.New(16);
            if(edit.Revision=="")
            {
                if(q.Exec("INSERT OR IGNORE INTO staff VALUES($0,$1,$2,$3)",name,edit.Role,hash,revision)!=1)
                    throw new ApiError(409,"该员工登录名已存在。");
            }
            else if(q.Exec("""
                UPDATE staff SET role=$0,password=coalesce(nullif($1,''),password),revision=$2
                WHERE name=$3 AND revision=$4
                """,edit.Role,hash,revision,name,edit.Revision)!=1)throw Conflict();
            q.Audit(edit.Revision==""?"staff-add":"staff-change",name+" · "+edit.Role,actor.Name);
            return Ok;
        });
    }

    public object RemoveStaff(Actor actor,StaffRemoval input)=>Run(q=>{
        actor.RequireOwner();
        string name=StaffName(input.Name);
        if(q.Exec("DELETE FROM staff WHERE name=$0 AND revision=$1",name,input.Revision)!=1)throw Conflict();
        q.Audit("staff-remove",name,actor.Name);
        return Ok;
    });
}
