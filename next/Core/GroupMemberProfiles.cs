using System.Text.Json;

namespace Nexus;

public static partial class Groups
{
    // Internal only. A caller cannot submit an arbitrary phone number through the desktop bridge.
    internal sealed record Peer(int GroupId,string Group,string Identity,string Phone,int GroupVersion);
    internal sealed record ProfileTarget(Peer Peer,int Member,int Customer,int Version,string Stamp,bool Name,bool Photo);

    internal static int SetChannel(ModuleDb sql,int groupId,string channel)=>new Store(sql).SetChannel(groupId,channel);
    internal static int ReconcileRoster(ModuleDb sql,int groupId,string group,WahaClient.GroupMember[] rows,string stamp) =>
        new Store(sql).ReconcileRoster(groupId,group,rows,stamp);
    internal static ProfileTarget? MissingProfile(ModuleDb sql,Peer row,bool refresh=false)=>new Store(sql).MissingProfile(row,refresh);
    internal static (bool Name,bool Photo) CompleteProfile(ModuleDb sql,ProfileTarget expected,string name,string photo)=>
        new Store(sql).CompleteProfile(expected,name,photo);

    internal static List<ProfileTarget> RetryTargets(ModuleDb sql,int groupId,string key,JsonElement args)=>
        new Store(sql).RetryTargets(groupId,key,args);

    sealed partial class Store
    {
        public int SetChannel(int groupId,string channel)
        {
            if(channel=="" || sql.Exec("""
                UPDATE ws_group SET channel=$p2,updated=$p3,version=version+1
                WHERE id=$p0 AND generation=$p1 AND account='' AND watched=1 AND external_id<>'' AND channel=''
                """,groupId,generation,channel,Now())!=1)return 0;
            SyncProfiles(groupId);
            return 1;
        }

        static readonly string DirectoryIssue=$"""
            (g.external_id='' OR EXISTS(SELECT 1 FROM ws_group_event e WHERE e.group_id=g.id AND e.status='pending' AND {EventVisible}))
            """;
        const string HasName="c.name NOT IN ('',c.phone)";
        // Coverage and profile filters already require ProfileReadable.
        static string HasPhoto=>$"(c.avatar IS NOT NULL OR (coalesce(p.avatar_data,'')<>'' AND {PortraitGrant}))";
        // Scope by generation and group, including historical recipients after
        // departure. Drive each lookup from groups into ws_event_pending rather
        // than scanning the event history once per portrait or profile probe.
        // A single non-null key permits indexed NOT IN even with many disputes.
        static string ProfileReadable=>Allowed+$"""
             AND {Assistant.UniqueProfile}
             AND g.id||':'||m.phone NOT IN (
                SELECT d.id||':'||e.phone FROM ws_group d CROSS JOIN ws_group_event e
                WHERE d.account='' AND e.group_id=d.id AND e.status='pending' AND e.phone<>''
                UNION ALL
                SELECT d.id||':'||i.phone FROM ws_group d CROSS JOIN ws_group_event e
                CROSS JOIN ws_group_identity i ON i.generation=d.generation AND i.identity=e.identity
                WHERE d.account='' AND e.group_id=d.id AND e.status='pending' AND e.identity<>'')
             AND g.generation||':'||m.phone NOT IN (
                SELECT d.generation||':'||i.phone FROM ws_group d CROSS JOIN ws_group_event e
                CROSS JOIN ws_group_identity i ON i.generation=d.generation AND i.identity=e.identity
                WHERE d.account='' AND e.group_id=d.id AND e.status='pending' AND e.phone NOT IN ('',i.phone))
            """;

        static string ProfileRows=>$"""
            SELECT m.id,c.id,c.version,m.stamp,
                {Workspace.MissingName},
                c.avatar IS NULL AND NOT EXISTS(
                    SELECT 1 FROM crm_history h WHERE h.customer=c.id AND h.verb='更换头像'),
                m.identity,m.phone,coalesce(p.avatar_data,'')=''
            FROM ws_member m JOIN ws_group g ON g.id=m.group_id JOIN ws_customer c ON c.id=m.customer
            JOIN ws_group_identity i ON i.generation=g.generation AND i.identity=m.identity AND i.phone=m.phone
            LEFT JOIN crm_profile p ON p.customer=c.id
            WHERE g.generation=$p0 AND g.account='' AND g.id=$p1 AND g.external_id=$p2 AND g.watched=1
              AND m.active=1 AND coalesce(p.locked,0)=0 AND p.merged_into IS NULL
              AND {FilingAllowed} AND {ProfileReadable} AND {PortraitGrant}
            """;

        // A repeated roster may have arrived while a customer was locked. Reapply
        // only the fields from the same verified member, without replaying events.
        public int ReconcileRoster(int groupId,string group,WahaClient.GroupMember[] rows,string stamp)
        {
            var current=sql.Rows(ProfileRows+"""
                 AND m.stamp<=$p4 AND ((c.name IN ('',c.phone) AND m.name NOT IN ('',m.phone))
                    OR (g.channel<>'' AND coalesce(p.channel,'')='')
                    OR ($p3 AND c.avatar IS NULL AND coalesce(p.avatar_data,'')=''))
                """,r=>(Id:r.GetInt64(0),Identity:r.GetString(6),Phone:r.GetString(7)),generation,groupId,group,rows.Any(r=>r.photo!=null),stamp)
                .ToDictionary(m=>(m.Identity,m.Phone),m=>m.Id);
            int changed=0;
            using var batch=sql.ReuseCommands();
            foreach(var row in rows)
                if(current.TryGetValue((row.identity,row.phone),out var member))
                    changed+=SyncProfiles(groupId,memberId:member,photo:row.photo??"");
            return changed;
        }

        // Use the same current member, owner and permissions before each remote read
        // and again before saving its response. Never treat a LID as a phone number.
        public ProfileTarget? MissingProfile(Peer row,bool refresh=false) =>
            sql.Rows(ProfileRows+" AND m.identity=$p3 AND m.phone=$p4 AND g.version=$p5",
                r=>new ProfileTarget(row,r.GetInt32(0),r.GetInt32(1),r.GetInt32(2),r.GetString(3),
                    r.GetBoolean(4),r.GetBoolean(5) && (refresh || r.GetBoolean(8))),
                    generation,row.GroupId,row.Group,row.Identity,row.Phone,row.GroupVersion)
                .SingleOrDefault(t=>t.Name || t.Photo);

        public (bool Name,bool Photo) CompleteProfile(ProfileTarget expected,string name,string photo)
        {
            if(MissingProfile(expected.Peer,expected.Photo)!=expected)return (false,false);
            name=expected.Name?WahaClient.GroupLabel(expected.Peer.Phone,name):"";
            photo=expected.Photo?InlinePhoto(photo):"";
            if(photo!="" && Workspace.KeepLocalPortrait(sql,expected.Customer,photo)!="")photo="";
            if(name=="" && photo=="")return (false,false);
            if(name!="")sql.Exec("""
                UPDATE ws_member SET name=$p1 WHERE id=$p0 AND name IN ('',phone)
                """,expected.Member,name);
            if(SyncProfiles(expected.Peer.GroupId,memberId:expected.Member,photo:photo,refreshPhoto:photo!="")==0)return (false,false);
            return (name!="",photo!="");
        }

        // Bulk and single retries are both derived from validated, active members.
        // Never accept a caller-supplied phone or a stale member/customer pairing.
        public List<ProfileTarget> RetryTargets(int groupId,string key,JsonElement args)
        {
            bool all=args.Flag("all");
            if(all==args.TryGetProperty("id",out _))throw new ArgumentException("请指定补查范围。");
            return sql.Rows(ProfileRows+"""
                 AND ($p3 OR (m.id=$p4 AND m.customer=$p5 AND c.version=$p6 AND m.stamp=$p7))
                 ORDER BY m.id
                """,r=>new ProfileTarget(new Peer(groupId,key,r.GetString(6),r.GetString(7),args.Int("version")),r.GetInt32(0),
                    r.GetInt32(1),r.GetInt32(2),r.GetString(3),r.GetBoolean(4),r.GetBoolean(5) && r.GetBoolean(8)),
                generation,groupId,key,all,args.Int("id"),args.Int("customer"),args.Int("customerVersion"),args.Text("stamp"))
                .Where(t=>t.Name||t.Photo).ToList();
        }

        public object Member(JsonElement args)
        {
            if(args.Int("generation",-1)!=generation)return new {available=false};
            int groupId=args.Int("groupId"),customer=args.Int("customer");
            var detail=sql.Rows($"""
                SELECT coalesce(p.assistant,'') AS assistant,c.group_name,coalesce(p.group_code,'') AS group_code {FilingColumns},
                  (SELECT max(stamp) FROM ws_group_speech s WHERE s.customer=c.id AND s.phone=m.phone AND s.group_id=g.id) AS lastSpeech,
                  (SELECT verb FROM crm_history h WHERE h.customer=c.id AND
                     (CASE WHEN json_valid(detail) THEN detail->>'$.name[1]' END=c.name OR
                       (verb='私聊同步' AND detail LIKE '%显示名%') OR
                       (verb='群组同步' AND detail LIKE '% · 补齐姓名%')) ORDER BY h.id DESC LIMIT 1) AS nameSource,
                  (SELECT verb FROM crm_history h WHERE h.customer=c.id AND
                     (verb='更换头像' OR (verb='私聊同步' AND detail LIKE '%头像%') OR
                       (verb='群组同步' AND detail LIKE '% · 补齐头像')) ORDER BY h.id DESC LIMIT 1) AS photoSource
                FROM ws_member m JOIN ws_group g ON g.id=m.group_id JOIN ws_customer c ON c.id=m.customer
                LEFT JOIN crm_profile p ON p.customer=m.customer {FilingJoin}
                WHERE g.account='' AND g.generation=$p0 AND g.id=$p1 AND m.id=$p2 AND c.id=$p3 AND c.version=$p4
                  AND m.stamp=$p5 AND {PortraitAllowed}
                """,Row,generation,groupId,args.Int("id"),customer,args.Int("version"),args.Text("stamp")).SingleOrDefault();
            if(detail==null)return new {available=false};
            var memberships=sql.Rows($"""
                SELECT g.id,g.name,g.alias,g.external_id AS externalId,m.kind,m.active,{GroupPictures.MonitorKey} AS picture
                FROM ws_member m JOIN ws_group g ON g.id=m.group_id JOIN ws_customer c ON c.id=m.customer
                WHERE g.account='' AND g.generation=$p0 AND m.customer=$p1 AND {PortraitAllowed}
                ORDER BY g.id=$p2 DESC,g.name,g.id
                """,Row,generation,customer,groupId);
            var accounts=sql.Rows("""
                SELECT a.code,t.id AS threadId FROM ws_account a
                LEFT JOIN maintenance_account b ON a.code=b.code
                LEFT JOIN ws_thread t ON t.account=a.code AND t.customer=$p0
                WHERE a.code<>'' AND (b.code IS NULL OR (b.role='assistant' AND b.enabled=1 AND b.binding<>'' AND b.transport<>'deleted'))
                ORDER BY a.code
                """,Row,customer);
            return new {available=true,detail,memberships,accounts};
        }

        static string PortraitAllowed=>ProfileReadable+" AND "+PortraitGrant;
        const string PortraitGrant="""
             g.watched=1 AND NOT EXISTS(SELECT 1 FROM maintenance_account a
                LEFT JOIN auto_feed f ON f.account=a.code WHERE a.code='' AND
                (a.role<>'monitor' OR a.enabled=0 OR a.binding='' OR a.scope<>'all' OR a.transport='deleted'
                OR f.paused=1 OR f.generation<>g.generation))
            """;

        // Keep potentially large images out of paged member lists. Re-check the
        // ownership and row version when a visible thumbnail is actually needed.
        public object Portrait(JsonElement args)
        {
            if(args.Int("generation",-1)!=generation)return new {photo=""};
            var photo=sql.Scalar($"""
                SELECT p.avatar_data FROM ws_member m JOIN ws_group g ON g.id=m.group_id
                JOIN ws_customer c ON c.id=m.customer JOIN crm_profile p ON p.customer=c.id
                WHERE g.account='' AND g.generation=$p0 AND g.id=$p1 AND m.id=$p2
                  AND c.id=$p3 AND c.version=$p4 AND {PortraitAllowed}
                """,generation,args.Int("groupId"),args.Int("id"),args.Int("customer"),args.Int("version")) as string;
            return new {photo=photo??""};
        }
    }
}
