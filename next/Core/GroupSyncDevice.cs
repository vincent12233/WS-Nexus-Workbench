using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;

namespace Nexus;

internal sealed partial class GroupSync
{
    sealed partial class Job
    {
        readonly Dictionary<string,Target> awaiting=new();
        Dictionary<string,string> watches=new();
        Dictionary<string,int> watchVersions=new();
        string connection="",directoryRequest="";
        string? deviceEvents;
        int deviceInterruptions;
        long confirmingUntil;

        object PollDevice(SqliteConnection db,DirectClient device)
        {
            device.Revive(db);
            status=device.Status;
            if(status is "FAILED" or "REVOKED")throw new InvalidOperationException(device.Error);
            if(stamp=="")
            {
                if(status=="WORKING" && device.Me==phone)
                {
                    confirmingUntil=0;
                    connection=device.Connection;
                    phase="ready";
                }
                else if(status=="SCAN_QR_CODE")
                {
                    if(phase=="checking" && Environment.TickCount64<confirmingUntil)return Progress();
                    if(phase=="loadingCode")
                    {
                        phase="code";
                        deadline=Environment.TickCount64+30000;
                    }
                    else if(phase!="code")phase="pair";
                    if(phase=="code")return Progress(device.Image);
                }
                else phase="checking";
                return Progress();
            }

            // A reconnect invalidates the directory as well as every pending roster.
            if(connection!=device.Connection || connection=="")
            {
                if(connection!="")
                {
                    EndSingle("cancelled","连接中断，恢复后将重新核对目录和名册。");
                    if(events){deviceInterruptions++;deviceEvents="retrying";}
                    ResetProfiles();
                    awaiting.Clear();
                    watches.Clear();
                    watchVersions.Clear();
                    directory.Clear();
                    connection="";
                    phase="reconnecting";
                    deadline=0;
                }
                if(status!="WORKING" || device.Connection=="" || device.Me!=phone)return Progress();
                connection=device.Connection;
                Begin(db);
            }
            else if(phase is "waiting" or "reconnecting" && Environment.TickCount64>=deadline)Begin(db);

            if(ScopeChanged)
            {
                bool update=(members || events) && directory.Count!=0 && phase!="reconnecting";
                var enabled=update?Enabled(new ModuleDb(db)).ToArray():[];
                ScopeChanged=false;
                if(update)UpdateWatch(device,enabled,false);
            }

            for(int i=0;i<48 && device.Connection==connection && device.TryPacket(out var packet);i++)
            {
                if(packet.Text("connectionId")!=connection)break;
                string kind=packet.Text("state");
                if(kind=="member-event")
                {
                    if(events)ReadEvent(packet);
                    continue;
                }
                if(kind=="member-error" && packet.Flag("event"))
                {
                    if(events)eventSkipped++;
                    continue;
                }
                if(changes.Count!=0)SaveEvents(db);
                if(kind=="group-picture")
                {
                    var jid=packet.Text("jid");
                    if(watches.GetValueOrDefault(jid)==packet.Text("token") && watchVersions.TryGetValue(jid,out var version)
                        && GroupPictures.Decode(packet) is {} photo)
                    {
                        using var tx=db.BeginTransaction();
                        var sql=new ModuleDb(db,tx);
                        Validate(sql);
                        if(device.Connection==connection && sql.Id("""
                            SELECT 1 FROM ws_group WHERE account='' AND generation=$p0 AND external_id=$p1
                            AND watched=1 AND version=$p2
                            """,generation,jid,version)==1)
                            Committed|=GroupPictures.Save(sql,"",generation,jid,photo);
                        tx.Commit();
                    }
                    continue;
                }
                if(kind=="group-profile-name")
                {
                    if(profiles)ReceiveName(db,packet);
                    continue;
                }
                if(kind=="directory")
                {
                    if(phase!="directory" || packet.Text("request")!=directoryRequest)continue;
                    // A reconnect can return an incomplete participating list
                    // before the phone finishes synchronizing. Revoke watches
                    // and retry; never commit a partial directory as authoritative.
                    if(Background && packet.Text("result") is "query-error" or "invalid")RetryDirectory(device);
                    else DeviceDirectory(db,device,packet);
                    break;
                }
                if(phase=="roster" && awaiting.Remove(packet.Text("jid"),out var target))
                {
                    bool individual=single!=null,saved;
                    try { saved=kind=="roster" && DeviceRoster(db,target,packet); }
                    catch(Exception e) when(StorageWait.Is(e)){awaiting[target.Key]=target;throw;}
                    if(!saved)
                    {
                        if(individual)EndSingle("failed","设备未能提供可核对的名册，请稍后重试。");
                        else {NoteRoster(target,"failed");skipped++;}
                    }
                    if(individual || device.Connection!=connection)break;
                    if(awaiting.Count==0)EndRound();
                    else deadline=Environment.TickCount64+60000;
                    // Each roster has its own transaction. Yield to the desktop between groups.
                    break;
                }
                if(kind is "member-error" or "member-unavailable" && events)eventSkipped++;
            }
            if(changes.Count!=0)SaveEvents(db);
            if(phase is "directory" or "roster" && Environment.TickCount64>=deadline)
            {
                if(!Background)throw new InvalidOperationException("设备未能按时返回群目录或名册，请重新核对连接。");
                if(single!=null)EndSingle("failed","设备未能按时返回本群名册，请稍后重试。");
                else
                {
                    foreach(var target in awaiting.Values)NoteRoster(target,"failed");
                    RetryDirectory(device);
                }
            }
            return Progress();
        }

        void RetryDirectory(DirectClient device)
        {
            ResetRound();
            if(watches.Count>0)device.WatchGroups(connection,[]);
            ResetProfiles();
            awaiting.Clear();
            watches.Clear();
            watchVersions.Clear();
            if(deviceEvents=="live")deviceInterruptions++;
            if(events)deviceEvents="retrying";
            phase="reconnecting";
            deadline=Environment.TickCount64+retrySeconds*1000;
            retrySeconds=Math.Min(120,retrySeconds*2);
        }

        void DeviceDirectory(SqliteConnection db,DirectClient device,JsonElement packet)
        {
            var headers=DirectClient.Headers(packet);
            directory.Clear();
            foreach(var row in headers)directory.Add(row.group,row.title);
            offset=directory.Count;
            SaveDirectory(db);
            if(device.Connection!=connection)return;
            if(!members && !events){EndRound();return;}
            UpdateWatch(device,queue,true);
            queue.Clear();
        }

        // A local pause revokes only that group's token. Unaffected groups keep
        // their queued events and don't trigger another roster request.
        void UpdateWatch(DirectClient device,IEnumerable<Target> enabled,bool refresh)
        {
            bool readMembers=members && (refresh || phase=="roster" && single==null);
            var next=new Dictionary<string,string>();
            var versions=new Dictionary<string,int>();
            bool changed=refresh;
            foreach(var item in enabled)
            {
                string jid=item.Key;
                // A pause followed immediately by a resume can fit between two
                // pump ticks. The old grant is still revoked in that case.
                if((!refresh || profiles && events && !members) && watchVersions.GetValueOrDefault(jid)==item.Version &&
                    watches.TryGetValue(jid,out var token))next.Add(jid,token);
                else if(refresh || phase!="directory" && (readMembers || events))
                {
                    next.Add(jid,Guid.NewGuid().ToString("N"));
                    if(readMembers)awaiting[jid]=item;
                    changed=true;
                }
                if(next.ContainsKey(jid))versions.Add(jid,item.Version);
            }
            if((!changed && next.Count==watches.Count) || device.Connection!=connection)return;
            if(!refresh)
                foreach(var jid in watches.Keys)
                    if((!next.ContainsKey(jid) || single?.Key==jid && next[jid]!=watches[jid]) && awaiting.Remove(jid))
                    {
                        if(single!=null)EndSingle("cancelled","此群已暂停监测，未写入本次名册。");
                        else skipped++;
                    }
            watches=next;
            watchVersions=versions;
            if(!device.WatchGroups(connection,watches.Select(row=>(row.Key,row.Value)),members,events,profiles:profiles))return;
            if(events)deviceEvents="live";
            if(!refresh && phase!="roster")return;
            if(awaiting.Count==0)EndRound();
            else
            {
                phase="roster";
                deadline=Environment.TickCount64+60000;
            }
        }

        static string Observation(JsonElement packet)
        {
            if(!packet.TryGetProperty("at",out var time) || time.ValueKind!=JsonValueKind.Number ||
                !time.TryGetInt64(out long at) || at<1_230_768_000 || at>DateTimeOffset.UtcNow.ToUnixTimeSeconds()+86400)return "";
            return DateTimeOffset.FromUnixTimeSeconds(at).LocalDateTime.ToString("yyyy-MM-dd HH:mm:ss",CultureInfo.InvariantCulture);
        }

        WahaClient.GroupMember? DeviceMember(JsonElement row)
        {
            if(row.ValueKind!=JsonValueKind.Object || row.TryGetProperty("body",out _) || row.TryGetProperty("text",out _))return null;
            string identity=row.Text("identity"),number=row.Text("phone"),role=row.Text("role");
            if(role is not ("" or "owner" or "admin" or "member"))return null;
            if(Regex.IsMatch(identity,@"\A[1-9][0-9]{6,14}@s\.whatsapp\.net\z"))
            {
                var pn="+"+identity[..identity.IndexOf('@')];
                if(number!="" && number!=pn)return null;
                number=pn;
            }
            else if(!Regex.IsMatch(identity,@"\A[0-9]{1,22}@lid\z"))return null;
            if(number==phone || number!="" && !Regex.IsMatch(number,@"\A\+[1-9][0-9]{6,14}\z"))return null;
            return WahaClient.MemberInfo(row,identity,number,role);
        }

        bool DeviceRoster(SqliteConnection db,Target item,JsonElement packet)
        {
            var observation=Observation(packet);
            if(observation=="" || !packet.TryGetProperty("people",out var people) ||
                people.ValueKind!=JsonValueKind.Array || people.GetArrayLength()>4096)return false;
            var rows=new Dictionary<string,WahaClient.GroupMember>();
            foreach(var row in people.EnumerateArray())
            {
                var member=DeviceMember(row);
                if(member!=null && !rows.TryAdd(member.identity,member))return false;
            }
            int ignored=people.GetArrayLength()-rows.Count;
            bool complete=packet.Flag("complete") && ignored==0;
            stamp=observation;
            WahaClient.Roster roster=new(rows.Values.OrderBy(m=>m.identity,StringComparer.Ordinal).ToArray(),ignored);
            if(single==null)StageRoster(item,roster,complete);
            else SaveRoster(db,item,roster,complete);
            return true;
        }

        void ReadEvent(JsonElement packet)
        {
            var observed=Observation(packet);
            var member=DeviceMember(packet);
            string source=packet.Text("source"),kind=packet.Text("kind") switch {
                "进群"=>"join","退群"=>packet.Flag("removed")?"remove":packet.Flag("unknown")?"unknown":"leave",_=>""
            };
            if(observed=="" || member==null || source.Length is 0 or >160 || kind==""){eventSkipped++;return;}
            changes.Add(new(source,packet.Text("jid"),kind,observed,member));
        }
    }
}
