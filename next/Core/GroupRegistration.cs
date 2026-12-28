using System.Text.Json;

namespace Nexus;

public static partial class Groups
{
    // A null group freezes registration. The monitor generation isolates rebindings.
    // Do not create a customer just to store a conflict discovered on first import.
    internal const string RegistrationSchema = """
        CREATE TABLE IF NOT EXISTS ws_group_filing(
            generation INTEGER NOT NULL,phone TEXT NOT NULL,customer INTEGER NOT NULL DEFAULT 0,
            group_id INTEGER REFERENCES ws_group(id),manual INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(generation,phone));
        CREATE INDEX IF NOT EXISTS ws_filing_review ON ws_group_filing(generation,group_id,customer);
        CREATE INDEX IF NOT EXISTS ws_held_phone ON ws_group_event(resolved,group_id,stamp) WHERE status='held';
        INSERT OR IGNORE INTO crm_option(field,value) VALUES ('group_status','已移除'),('group_status','已离群（原因未知）');
        INSERT OR IGNORE INTO ws_group_filing(generation,phone,customer,group_id)
            SELECT g.generation,m.phone,c.id,CASE WHEN count(*)=1 THEN min(g.id) END
            FROM ws_member m JOIN ws_group g ON g.id=m.group_id JOIN ws_customer c ON c.id=m.customer
            WHERE m.phone<>'' AND c.phone=m.phone AND c.archived=0 AND g.account=''
            GROUP BY g.generation,m.phone;
        UPDATE crm_profile AS p SET group_status=CASE m.kind
                WHEN 'remove' THEN '已移除' WHEN 'leave' THEN '已退群'
                WHEN 'unknown' THEN '已离群（原因未知）' ELSE '在群' END
            FROM ws_group_filing f JOIN ws_member m ON m.group_id=f.group_id AND m.customer=f.customer AND m.phone=f.phone
            WHERE p.customer=f.customer AND f.generation=coalesce((SELECT generation FROM maintenance_account WHERE code=''),0)
              AND p.group_status IN ('','在群','已退群','已移除','已离群（原因未知）')
              AND NOT EXISTS(SELECT 1 FROM crm_excluded WHERE phone IN (ltrim(f.phone,'+'),'+'||ltrim(f.phone,'+')))
              AND NOT EXISTS(SELECT 1 FROM ws_group_exclusion WHERE generation=f.generation AND phone IN (ltrim(f.phone,'+'),'+'||ltrim(f.phone,'+')));
        """;

    // Keep old group history intact without counting it as the customer's
    // current membership after a different group has been explicitly selected.
    internal const string CurrentMembership = """
        NOT EXISTS(SELECT 1 FROM ws_group_filing f WHERE f.generation=g.generation AND f.phone=m.phone
            AND f.customer=m.customer AND f.manual=1 AND f.group_id<>m.group_id)
        """;
    internal const string FilingAllowed = """
        NOT EXISTS(SELECT 1 FROM ws_group_filing f WHERE f.generation=g.generation AND f.phone=m.phone
            AND (f.group_id IS NOT g.id OR f.customer<>m.customer))
        """;
    static readonly string FilingScope=$"""
        FROM ws_group_filing f LEFT JOIN ws_customer c ON c.id=f.customer AND c.archived=0 AND c.phone=f.phone
        WHERE f.generation=$p0 AND (f.customer=0 OR c.id IS NOT NULL)
        AND NOT {Maintenance.FilingExcluded("f.phone","f.generation")}
        """;
    static readonly string ReviewScope=FilingScope+" AND f.group_id IS NULL";
    static readonly string CorrectionScope=FilingScope+" AND c.id IS NOT NULL AND f.manual=1 AND f.group_id IS NOT NULL";
    internal static long ConflictCount(ModuleDb sql) =>
        sql.Id("SELECT count(*) "+ReviewScope,Maintenance.Generation(sql,""));

    internal static readonly string FilingJoin=$"""
         LEFT JOIN ws_group_filing filing ON filing.customer=c.id AND filing.phone=c.phone
          AND filing.generation=coalesce((SELECT generation FROM maintenance_account WHERE code=''),0)
          AND NOT {Maintenance.FilingExcluded("filing.phone","filing.generation")}
         LEFT JOIN ws_group effective ON effective.id=filing.group_id AND effective.generation=filing.generation
        """;
    internal const string FilingColumns="""
        ,(filing.phone IS NOT NULL AND filing.group_id IS NULL) AS group_paused,
         coalesce(filing.manual,0) AS group_designated,
         coalesce(effective.id,0) AS effective_group_id,coalesce(effective.name,'') AS effective_group,
         coalesce(effective.external_id,'') AS effective_group_code
        """;

    static string Status(string kind)=>kind switch {
        "leave"=>"已退群","remove"=>"已移除","unknown"=>"已离群（原因未知）",""=> "",_=>"在群"
    };

    internal static void UpdateGroupStatus(ModuleDb sql,long customer,string kind)
    {
        sql.Exec("""
            INSERT INTO crm_profile(customer,group_status) VALUES($p0,$p1)
            ON CONFLICT(customer) DO UPDATE SET group_status=excluded.group_status
            WHERE group_status<>excluded.group_status
            """,customer,Status(kind));
    }

    internal static HashSet<string> MultipleGroups(IEnumerable<(string phone,string group)> entries) =>
        entries.Where(x=>x.phone!="" && x.group!="").GroupBy(x=>x.phone)
            .Where(g=>g.Select(x=>x.group).Distinct().Skip(1).Any()).Select(g=>g.Key).ToHashSet();

    sealed partial class Store
    {
        internal HashSet<string>? simultaneous;

        void RecordAbsences(Group group,string source,string stamp,JsonElement[] rows,Totals total)
        {
            HashSet<string> present=[];
            foreach(var row in rows)
            {
                string phone=Phone(row.Text("phone",48));
                if(phone=="")phone=KnownPhone(row.Text("identity",180));
                if(phone=="" || Registry.PhoneError(phone)!="" || !present.Add(phone))return;
            }
            var previous=sql.Rows($"""
                SELECT m.id,m.phone,m.identity FROM ws_member m JOIN ws_group g ON g.id=m.group_id
                JOIN ws_customer c ON c.id=m.customer AND c.phone=m.phone AND c.archived=0
                WHERE m.group_id=$p0 AND m.active=1 AND m.stamp<$p1 AND {MemberVisible} AND {CurrentMembership}
                UNION ALL
                SELECT -last.id,last.resolved,last.identity FROM (
                    SELECT e.id,e.resolved,e.identity,e.kind,e.stamp,
                        row_number() OVER (PARTITION BY e.resolved ORDER BY e.stamp DESC,e.id DESC) AS position
                    FROM ws_group_event e JOIN ws_group g ON g.id=e.group_id
                    WHERE e.group_id=$p0 AND e.status='held' AND {EventNumbersAllowed}
                ) last WHERE last.position=1 AND last.kind IN ('baseline','join') AND last.stamp<$p1
                    AND NOT EXISTS(SELECT 1 FROM ws_member m WHERE m.group_id=$p0 AND m.phone=last.resolved AND m.active=1)
                """,r=>(id:r.GetInt64(0),phone:r.GetString(1),identity:r.GetString(2)),group.Id,stamp);
            foreach(var m in previous)
            {
                if(present.Contains(m.phone))continue;
                var eventId=Observe(group,JsonSerializer.SerializeToElement(new {m.phone,m.identity,kind="unknown",
                    evidence="最新完整名册确认离群，未提供原因"}),source+"/缺员/"+m.id,stamp,false,total);
                if(eventId!=0)total.absent++;
            }
        }

        bool DeferRegistration(Group group,Observation e,string phone,int customer,Totals total)
        {
            var filing=sql.Rows("""
                SELECT coalesce(group_id,0),manual,customer FROM ws_group_filing WHERE generation=$p0 AND phone=$p1
                """,r=>new {group=r.GetInt32(0),manual=r.GetBoolean(1),customer=r.GetInt32(2)},generation,phone).SingleOrDefault();
            if(filing!=null && filing.customer!=customer)
            {
                sql.Exec("UPDATE ws_group_event SET reason='登记归属已有变化，请先核实号码' WHERE id=$p0",e.Id);
                total.pending++;
                return true;
            }
            bool rejected=filing?.manual==true && filing.group!=group.Id;
            if(!rejected && (filing==null || filing.group==group.Id) &&
                (filing?.manual==true || simultaneous?.Contains(phone)!=true))return false;
            if(!rejected)
            {
                sql.Exec("""
                    INSERT INTO ws_group_filing(generation,phone,customer) VALUES($p0,$p1,$p2)
                    ON CONFLICT(generation,phone) DO UPDATE SET group_id=NULL
                    """,generation,phone,customer);
                total.held++;
                total.pending++;
            }
            else {total.rejected++;total.stale++;}
            sql.Exec("UPDATE ws_group_event SET resolved=$p1,status=$p2,reason=$p3 WHERE id=$p0",
                e.Id,phone,rejected?"rejected":"held",rejected?"非指定有效群，拒绝登记":"跨群登记已暂停，请指定唯一有效群");
            return true;
        }

        sealed record Candidate(int groupId,string name,string externalId,string previous,string status,string stamp,
            bool eligible,int version,int eventId,string kind,long latest);

        Candidate[] Candidates(string phone,int customer,int currentGroup) => sql.Rows($"""
            WITH observed AS (
                SELECT e.group_id,e.id,e.kind,e.stamp,
                    max(e.id) OVER (PARTITION BY e.group_id) AS latest,
                    row_number() OVER (PARTITION BY e.group_id ORDER BY e.stamp DESC,e.kind='baseline',e.id DESC) AS pos
                FROM ws_group_event e JOIN ws_group g ON g.id=e.group_id
                WHERE e.status={(currentGroup==0?"'held'":"'rejected'")} AND e.resolved=$p1 AND g.generation=$p0 AND {EventNumbersAllowed}
            ), targets AS (
                SELECT group_id FROM observed UNION SELECT group_id FROM ws_member WHERE customer=$p2 AND phone=$p1
            )
            SELECT g.id,g.name,g.external_id,coalesce(m.kind,''),coalesce(o.kind,m.kind),
                coalesce(o.stamp,m.stamp),g.watched,g.version,coalesce(o.id,0),coalesce(o.latest,0)
            FROM targets t JOIN ws_group g ON g.id=t.group_id
            LEFT JOIN ws_member m ON m.group_id=g.id AND m.customer=$p2 AND m.phone=$p1
            LEFT JOIN observed o ON o.group_id=g.id AND o.pos=1 AND (m.id IS NULL OR o.stamp>=m.stamp)
            WHERE g.generation=$p0 AND g.account='' ORDER BY g.id
            """,r=>{
                string kind=r.GetString(4);
                return new Candidate(r.GetInt32(0),r.GetString(1),r.GetString(2),Status(r.GetString(3)),Status(kind),
                    r.GetString(5),r.GetInt32(0)!=currentGroup && r.GetBoolean(6) && r.GetString(2)!="" && (customer!=0 || kind is "join" or "baseline"),
                    r.GetInt32(7),r.GetInt32(8),kind,r.GetInt64(9));
            },generation,phone,customer).ToArray();

        public object ConflictsPage(JsonElement args)
        {
            int offset=Math.Max(0,args.Int("offset")),limit=Math.Clamp(args.Int("limit",50),1,100),id=args.Int("customerId");
            bool correct=args.Flag("reassign");
            if(correct && id<1)throw new ArgumentException("请从指定客户的有效群进入。");
            string scope=(correct?CorrectionScope:ReviewScope)+" AND ($p1=0 OR f.customer=$p1)";
            var total=sql.Id("SELECT count(*) "+scope,generation,id);
            var rows=sql.Rows("SELECT f.phone,f.customer,coalesce(c.name,''),coalesce(f.group_id,0),coalesce(c.version,0) "+scope+" ORDER BY f.phone LIMIT $p2 OFFSET $p3",
                r=>(phone:r.GetString(0),customerId:r.GetInt32(1),name:r.GetString(2),currentGroup:r.GetInt32(3),version:r.GetInt32(4)),generation,id,limit,offset).Select(x=>{
                    var groups=Candidates(x.phone,x.customerId,x.currentGroup);
                    return new {x.phone,x.name,x.customerId,x.currentGroup,groups,
                        revision=Digest(new {x.phone,x.customerId,x.currentGroup,x.version,groups})};
                }).ToArray();
            return new {generation,total,rows};
        }

        public object Designate(JsonElement args)
        {
            if(args.Int("generation",-1)!=generation)throw new InvalidOperationException("请刷新监控号。");
            var group=Monitor(args);
            var phone=Required(args,"phone","号码",48);
            bool correct=args.Flag("reassign");
            var owner=sql.Rows("SELECT f.customer,coalesce(f.group_id,0),coalesce(c.version,0) "+
                (correct?CorrectionScope:ReviewScope)+" AND f.phone=$p1",
                r=>new {customerId=r.GetInt32(0),currentGroup=r.GetInt32(1),version=r.GetInt32(2)},generation,phone).SingleOrDefault();
            if(owner==null)throw new InvalidOperationException("登记归属已变化，请刷新后重试。");
            int customerId=owner.customerId;
            var groups=Candidates(phone,customerId,owner.currentGroup);
            var selected=groups.SingleOrDefault(g=>g.groupId==group.Id && g.eligible);
            if(selected==null || Digest(new {phone,customerId,owner.currentGroup,owner.version,groups})!=args.Text("revision"))
                throw new InvalidOperationException("群成员状态已变化，请刷新后重新核对。");
            var previous=groups.SingleOrDefault(g=>g.groupId==owner.currentGroup);
            if(correct && (previous==null || args.Int("customerId")!=customerId || !args.Flag("confirm")))
                throw new InvalidOperationException("请核对原有效群并确认更改。");
            var reason=correct?Required(args,"reason","更改原因",160):"";
            if(customerId!=sql.Id("SELECT id FROM ws_customer WHERE archived=0 AND phone=$p0",phone))
                throw new InvalidOperationException("客户档案已变化，请重新核对。");
            sql.Exec("UPDATE ws_group_filing SET group_id=$p2,manual=1 WHERE generation=$p0 AND phone=$p1",generation,phone,group.Id);
            sql.Exec("""
                UPDATE ws_group_event SET status='rejected',reason='已核对跨群登记，保留原始观察'
                WHERE resolved=$p1 AND status='held' AND group_id IN (SELECT id FROM ws_group WHERE generation=$p0 AND account='')
                """,generation,phone);
            if(selected.eventId!=0)
            {
                sql.Exec("UPDATE ws_group_event SET status='pending',reason='' WHERE id=$p0",selected.eventId);
                var e=Pending(group.Id,selected.eventId);
                var total=new Totals();
                bool corrected=e.Phone!=phone && (e.Phone!="" || KnownPhone(e.Identity)!=phone);
                if(corrected && KnownPhone(e.Identity) is {Length:>0} known && known!=phone)
                    throw new InvalidOperationException("成员标识对应其他号码，请重新核对。");
                Apply(group,e,total,verified:corrected?phone:null,designated:true,preserveSource:correct);
                if(total.pending+total.excluded>0)
                    throw new InvalidOperationException("成员身份或状态已变化，无法登记，请重新核对。");
            }
            customerId=(int)sql.Id("SELECT customer FROM ws_group_filing WHERE generation=$p0 AND phone=$p1",generation,phone);
            var kind=sql.Scalar("SELECT kind FROM ws_member WHERE customer=$p0 AND group_id=$p1 AND phone=$p2",customerId,group.Id,phone) as string;
            if(kind==null || correct && Status(kind)!=selected.status)
                throw new InvalidOperationException("没有与核对结果一致的成员记录，请重新核对。");
            UpdateGroupStatus(sql,customerId,kind);
            if(correct)
            {
                var detail=$"{previous!.name} · {previous.externalId} → {group.Name} · {group.Key} · {reason}";
                sql.Exec("UPDATE ws_customer SET version=version+1 WHERE id=$p0",customerId);
                sql.Exec("INSERT INTO crm_history(customer,verb,detail) VALUES($p0,'重新指定有效群',$p1)",customerId,detail);
                sql.Log("重新指定有效群","客户 #"+customerId+" · "+detail);
            }
            else sql.Log("指定唯一有效群",group.Name+" · 客户 #"+customerId);
            return new {count=1,customerId};
        }
    }
}
