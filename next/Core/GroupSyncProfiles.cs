using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

internal sealed partial class GroupSync
{
    sealed partial class Job
    {
        bool profiles;
        string defaultChannel="";
        int profileNames,profilePhotos,profileChecked,profileSkipped;
        long nextProfile;
        int profileRetries;
        readonly HashSet<(Groups.Peer Peer,string Token)> approvedPeers=new();
        // Give new arrivals and previously unchecked members priority over
        // repeated attempts when a large roster takes longer than the refresh interval.
        long sequence;
        sealed record Candidate(long Attempt,long Order,Groups.Peer Peer,Groups.ProfileTarget? Expected=null,int Retry=0);
        readonly SortedSet<Candidate> candidates=new(Comparer<Candidate>.Create((a,b)=>
            (a.Attempt,a.Order).CompareTo((b.Attempt,b.Order))));
        readonly Dictionary<string,long> lastAttempt=new(StringComparer.Ordinal);
        // Roster refreshes clear candidates every round. Keep this per-phone
        // cooldown across rounds, never a grant or any image bytes.
        readonly Dictionary<string,long> nextPortraitReview=new(StringComparer.Ordinal);
        readonly Dictionary<(string Token,string Identity,string Phone),Groups.ProfileTarget> missingNames=new();
        readonly HashSet<string> checkedPhones=new(StringComparer.Ordinal);
        sealed record Lookup(Groups.ProfileTarget Target,string Connection,string Token,
            CancellationTokenSource Stop,Task<(string Name,string Photo)> Response)
        {
            public string HeaderName="";
            public int Retry;
        }
        Lookup? lookup;
        int ProfilePending=>candidates.Count+(lookup==null?0:1);

        void CancelProfile()
        {
            if(lookup==null)return;
            lookup.Stop.Cancel();
            lookup.Stop.Dispose();
            lookup=null;
        }

        void ResetProfiles()
        {
            CancelProfile();
            candidates.Clear();
            missingNames.Clear();
            checkedPhones.Clear();
            approvedPeers.Clear();
            profileRetries=0;
            profileNames=profilePhotos=profileChecked=profileSkipped=0;
        }

        // Keep the event and roster paths fast. No image data lives in this queue.
        void EnqueueProfile(Target item,WahaClient.GroupMember person,bool recheck=false)
        {
            if(!profiles || person.phone=="" || person.phone==phone || person.identity=="")return;
            var peer=new Groups.Peer(item.Id,item.Key,person.identity,person.phone,item.Version);
            if(approvedPeers.Count<20000)approvedPeers.Add((peer,watches.GetValueOrDefault(item.Key)??""));
            if(recheck)checkedPhones.Remove(person.phone);
            if(checkedPhones.Contains(person.phone))return;
            candidates.Add(new(recheck?-1:lastAttempt.GetValueOrDefault(person.phone),++sequence,
                peer));
            if(candidates.Count>10000)
            {
                candidates.Remove(candidates.Max!);
                profileSkipped++;
            }
        }

        object RetryProfiles(ModuleDb sql,JsonElement args)
        {
            if(!Background || !members || !profiles)throw new ArgumentException("请先授权后台同步名册及补齐成员资料。");
            if(phase!="waiting" || NeedsRecovery || direct!=null && (connection=="" || direct.Connection!=connection))
                throw new ArgumentException("请等待群组同步或连接恢复后再试。");
            var item=new Target(args.Int("groupId"),args.Text("externalId",180),args.Int("version"));
            if(generation!=args.Int("generation") || !directory.ContainsKey(item.Key) || !Watched(sql,item))
                throw new ArgumentException("群组或授权已变化，请刷新后重试。");
            var token=watches.GetValueOrDefault(item.Key)??"";
            var queued=candidates.Select(c=>c.Peer.Phone).ToHashSet();
            if(lookup!=null)queued.Add(lookup.Target.Peer.Phone);
            int count=0;
            foreach(var target in Groups.RetryTargets(sql,item.Id,item.Key,args))
            {
                if(candidates.Count>=10000)break;
                if(!approvedPeers.Contains((target.Peer,token)) || !queued.Add(target.Peer.Phone))continue;
                candidates.Add(new(-1,++sequence,target.Peer,target));
                count++;
            }
            return new {count};
        }

        bool Current(Lookup pending)=>directory.ContainsKey(pending.Target.Peer.Group) &&
            (direct==null || connection==pending.Connection && direct.Connection==connection &&
                watches.GetValueOrDefault(pending.Target.Peer.Group)==pending.Token);

        void ReceiveProfile(SqliteConnection db,Lookup pending)
        {
            lookup=null;
            using var stop=pending.Stop;
            profileChecked++;
            (string Name,string Photo) card;
            try { card=pending.Response.GetAwaiter().GetResult(); }
            catch(WahaClient.IdentityMismatch){throw;}
            catch(Exception ex) when(ex is WahaClient.Transient or OperationCanceledException or IOException or HttpRequestException)
            {
                // Pause only profile traffic. Never discard the remaining roster on a 429.
                // Keep the original customer proof so a retry cannot cross a reassignment.
                nextProfile=Environment.TickCount64+(ex is WahaClient.Throttled?60000:2000*(pending.Retry+1));
                if(Current(pending) && pending.Retry<2 && candidates.Count<10000)
                {
                    profileRetries++;
                    candidates.Add(new(-1,++sequence,pending.Target.Peer,pending.Target,pending.Retry+1));
                }
                else profileSkipped++;
                return;
            }
            catch(Exception ex) when(ex is InvalidOperationException or ArgumentException or FormatException or
                JsonException or InvalidDataException or OverflowException)
            {
                profileSkipped++;
                return;
            }
            if(stop.IsCancellationRequested || !Current(pending)){profileSkipped++;return;}
            if(direct!=null && pending.Target.Name && card.Name=="")
            {
                card.Name=pending.HeaderName;
                if(card.Name=="" && missingNames.Count<10000)
                    missingNames[(pending.Token,pending.Target.Peer.Identity,pending.Target.Peer.Phone)]=pending.Target;
            }
            if(card==("","")){profileSkipped++;return;}
            using var tx=db.BeginTransaction();
            var sql=new ModuleDb(db,tx);
            Validate(sql);
            var filled=Groups.CompleteProfile(sql,pending.Target,card.Name,card.Photo);
            if(!Current(pending) || !filled.Name && !filled.Photo){profileSkipped++;return;}
            // A photo saved here advances the customer version. Accept a later
            // name against that version only, never after another edit or lock.
            var peer=pending.Target.Peer;
            var hint=(pending.Token,peer.Identity,peer.Phone);
            if(filled.Photo && missingNames.ContainsKey(hint) && Groups.MissingProfile(sql,peer) is {Name:true} next)
                missingNames[hint]=next;
            tx.Commit();
            if(filled.Name)profileNames++;
            if(filled.Photo)profilePhotos++;
            Committed=true;
        }

        ((string,string,string) Hint,Groups.ProfileTarget Target)? unsavedName;

        // A nickname can arrive after the avatar. Accept one name only for a
        // previously requested member, scoped to this exact group watch.
        void ReceiveName(SqliteConnection db,JsonElement packet)
        {
            string token=packet.Text("token"),key=packet.Text("jid");
            if(DeviceMember(packet) is not {name:{Length:>0} label} member || watches.GetValueOrDefault(key)!=token)return;
            if(lookup is {Target.Name:true} pending && pending.Token==token && pending.Target.Peer.Identity==member.identity &&
                pending.Target.Peer.Phone==member.phone && pending.Target.Peer.Group==key)
            {
                pending.HeaderName=label;
                return;
            }
            var hint=(token,member.identity,member.phone);
            if(!missingNames.Remove(hint,out var original) || original.Peer.Group!=key)return;
            unsavedName=(hint,original);
            using var tx=db.BeginTransaction();
            var sql=new ModuleDb(db,tx);
            Validate(sql);
            if(!Groups.CompleteProfile(sql,original,label,"").Name || direct?.Connection!=connection)return;
            tx.Commit();
            unsavedName=null;
            profileNames++;
            Committed=true;
        }

        // The existing desktop pump is the only writer. A slow portrait must not
        // delay a join, a departure, or the private-message receiver.
        void PollProfiles(SqliteConnection db)
        {
            if(lookup is {} pending)
            {
                if(!Current(pending)){CancelProfile();profileSkipped++;}
                else if(pending.Response.IsCompleted)ReceiveProfile(db,pending);
                else return;
            }
            if(nextProfile>Environment.TickCount64 || candidates.Count==0 || EventsReady || NeedsRecovery)return;
            var sql=new ModuleDb(db);
            using var batch=sql.ReuseCommands();
            long until=Environment.TickCount64+15;
            while(candidates.Count!=0)
            {
                var candidate=candidates.Min!;
                candidates.Remove(candidate);
                var peer=candidate.Peer;
                if(lastAttempt.Count>=20000)lastAttempt.Clear();
                lastAttempt[peer.Phone]=Environment.TickCount64;
                string token=watches.GetValueOrDefault(peer.Group)??"";
                // Only the approved recurring roster can revisit an existing
                // photo. Event-only and ad hoc scans still fill missing fields.
                bool refresh=candidate.Expected?.Photo ?? (Background && members &&
                    Environment.TickCount64>=nextPortraitReview.GetValueOrDefault(peer.Phone));
                if(directory.ContainsKey(peer.Group) && (candidate.Expected!=null || !checkedPhones.Contains(peer.Phone)) &&
                   (direct==null || token!="" && connection==direct.Connection) &&
                   approvedPeers.Contains((peer,token)) && Groups.MissingProfile(sql,peer,refresh) is {} target &&
                   (candidate.Expected==null || candidate.Expected==target))
                {
                    checkedPhones.Add(peer.Phone);
                    if(target.Photo)
                    {
                        if(nextPortraitReview.Count>=20000)nextPortraitReview.Clear();
                        nextPortraitReview[peer.Phone]=Environment.TickCount64+24*60*60*1000;
                    }
                    var stop=CancellationTokenSource.CreateLinkedTokenSource(cancel.Token);
                    stop.CancelAfter(TimeSpan.FromSeconds(25));
                    var task=direct!=null ?
                        direct.GroupProfile(connection,peer.Group,token,peer.Identity,peer.Phone,target.Name,target.Photo,stop.Token) :
                        client!.VerifiedProfile(phone,peer.Phone,target.Photo,stop.Token,retryPhoto:candidate.Retry<2,
                            customerPortrait:target.Photo);
                    lookup=new(target,connection,token,stop,task){Retry=candidate.Retry};
                    nextProfile=Environment.TickCount64+500;
                    return;
                }
                if(Environment.TickCount64>=until)return;
            }
        }
    }
}
