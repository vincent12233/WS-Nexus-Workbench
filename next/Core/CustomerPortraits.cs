using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

internal sealed partial class DeviceImport
{
    // Listing options is local. A matching phone alone, a group membership or a
    // connection that allows only text must never initiate a device request.
    static (string Source,string UpdatedAt,bool CanSave,bool CanResume) PortraitPolicy(ModuleDb sql,int customer,int version)
    {
        var row=sql.Rows($"""
            SELECT c.avatar IS NOT NULL OR coalesce(p.locked,0),
                {Customers.ManualPortrait},
                CASE WHEN h.verb='更换头像' AND h.detail='已移除' THEN '已移除'
                    WHEN h.verb='更换头像' THEN '本机导入'
                    WHEN h.verb='群组同步' THEN '群成员同步'
                    WHEN h.detail='保存设备头像大图' THEN '设备大图'
                    WHEN h.detail='自动更新设备头像' THEN '设备自动同步'
                    WHEN h.verb='私聊同步' THEN '会话同步' ELSE '本地头像' END, coalesce(h.stamp,'')
            FROM ws_customer c LEFT JOIN crm_profile p ON p.customer=c.id
            LEFT JOIN crm_history h ON h.id=(
                SELECT x.id FROM crm_history x WHERE x.customer=c.id AND (x.verb='更换头像'
                    OR (x.verb='私聊同步' AND x.detail LIKE '%头像%')
                    OR (x.verb='群组同步' AND x.detail LIKE '% · 补齐头像'))
                ORDER BY x.id DESC LIMIT 1)
            WHERE c.id=$p0 AND c.version=$p1 AND c.archived=0 AND p.merged_into IS NULL
            """,r=>(Protected:r.GetBoolean(0),Manual:r.GetBoolean(1),Source:r.GetString(2),UpdatedAt:r.GetString(3)),
            customer,version).SingleOrDefault();
        if(row.Source==null)throw Changed();
        return (row.Source,row.UpdatedAt,!row.Protected && !row.Manual,!row.Protected && row.Manual);
    }

    static void CheckPortrait(ModuleDb sql,string account,int customer,int thread,int version,string peer)
    {
        if(sql.Id($"""
            SELECT 1 FROM ws_customer c JOIN ws_thread t ON t.customer=c.id
            LEFT JOIN crm_profile p ON p.customer=c.id
            WHERE c.id=$p0 AND c.version=$p1 AND c.phone=$p2 AND t.account=$p3 AND t.id=$p4
            AND p.merged_into IS NULL AND {Assistant.EligiblePhone} AND {Assistant.UniqueProfile}
            """, customer,version,peer,account,thread)!=1)throw Changed();
    }

    object ContactSources(SqliteConnection db,ModuleDb sql,JsonElement args)
    {
        int customerId=args.Int("id"),version=args.Int("version");
        var (source,updatedAt,canSave,canResume)=PortraitPolicy(sql,customerId,version);
        List<object> sources=[];
        if(jobs.Count>0)
        {
            foreach(var t in sql.Rows($"""
                SELECT t.id,t.account,c.phone FROM ws_thread t JOIN ws_customer c ON t.customer=c.id
                WHERE c.id=$p0 AND c.version=$p1 AND {Assistant.EligiblePhone} AND {Assistant.UniqueProfile}
                ORDER BY t.account,t.id
                """,r=>(Id:r.GetInt32(0),Account:r.GetString(1),Peer:r.GetString(2)),customerId,version))
            {
                if(!ValidPhone(t.Peer) || !Assistant.CanReceiveMedia(sql,t.Account,t.Peer))continue;
                var job=jobs.Values.FirstOrDefault(j=>j.Account==t.Account && j.Background &&
                    !j.Native && j.Role is "assistant" or "third");
                if(job==null)continue;
                try
                {
                    job.CheckPeer(db,t.Peer,false);
                    if(job.ContactToken(true).IsCancellationRequested)continue;
                }
                catch(InvalidOperationException){continue;}
                sources.Add(new {account=t.Account,role=job.Role,peer=t.Peer,threadId=t.Id,customerId,version,
                    portraitStatus=job.PortraitStatus(t.Peer,customerId),
                    connection=job.Ticket,approval=job.ApprovalVersion});
            }
        }
        return new {source,updatedAt,canSave,canResume,sources};
    }

    sealed partial class Job
    {
        public void CheckPortraitGrant(ModuleDb sql,string peer,int approval)
        {
            Validate(sql);
            if(!Allowed(sql,peer) || !Assistant.CanReceiveMedia(sql,Account,peer) ||
                approval!=ApprovalVersion || ContactToken(true).IsCancellationRequested)throw Changed();
        }
    }

    // Store only the authenticated response retained in this session. Never
    // trust bytes, identity or a replacement permission supplied by the UI.
    object SavePortrait(SqliteConnection db,Lookup lookup)
    {
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        var (id,version)=(lookup.Customer,lookup.Version);
        lookup.Owner.CheckPortraitGrant(sql,lookup.Peer,lookup.Approval);
        CheckPortrait(sql,lookup.Account,id,lookup.Thread,version,lookup.Peer);
        if(!PortraitPolicy(sql,id,version).CanSave)
            throw new InvalidOperationException("档案已锁定或头像已由人工维护，未覆盖原记录。");
        string photo=lookup.Preview!;
        var pixels=PortraitImage.Pixels(photo,4*1024*1024);
        if(sql.Scalar("SELECT avatar_data FROM crm_profile WHERE customer=$p0",id) is string {Length:>0} previous)
        {
            if(previous==photo) return new {changed=false};
            if(PortraitImage.TryPixels(previous)>pixels)
                throw new InvalidOperationException("设备图片的像素少于本地头像，已保留原图。");
        }
        if(lookup.Cancel.IsCancellationRequested || sql.Exec("""
            UPDATE ws_customer SET version=version+1 WHERE id=$p0 AND version=$p1 AND archived=0
            """,id,version)!=1)throw Changed();
        sql.Exec("""
            INSERT INTO crm_profile(customer,raw_phone,avatar_data) VALUES($p0,$p1,$p2)
            ON CONFLICT(customer) DO UPDATE SET avatar_data=excluded.avatar_data
            """,id,lookup.Peer,photo);
        sql.Exec("INSERT INTO crm_history(customer,verb,detail) VALUES($p0,'私聊同步','保存设备头像大图')",id);
        tx.Commit();
        revision++;
        return new {changed=true};
    }
}
