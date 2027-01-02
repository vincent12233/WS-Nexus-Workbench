using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

// A poll and the votes that reached this computer. The latest vote of a person replaces
// the earlier one, and an empty choice withdraws it. Everyone else is unknown, never
// counted as not voting. Votes are opened here, so the poll's secret stays in this database.
internal static class MessagePolls
{
    internal const string Schema = """
        CREATE TABLE IF NOT EXISTS wa_poll(
            pending INTEGER PRIMARY KEY REFERENCES as_pending(id) ON DELETE CASCADE, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS wa_vote(
            pending INTEGER NOT NULL REFERENCES wa_poll(pending) ON DELETE CASCADE, mine INTEGER NOT NULL CHECK(mine IN (0,1)),
            choice TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(pending,mine)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS seat_poll(
            message INTEGER PRIMARY KEY REFERENCES as_room_message(id) ON DELETE CASCADE, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS seat_vote(
            message INTEGER NOT NULL REFERENCES seat_poll(message) ON DELETE CASCADE, person TEXT NOT NULL,
            choice TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(message,person)) WITHOUT ROWID;
        """;

    // Column expressions for a private row (p) and a group message (m). NULL is not a poll.
    internal const string Private = """
        (SELECT json_object('data',json(q.data),'votes',(SELECT json_group_array(json_array(iif(v.mine,'me',''),json(v.choice),v.at))
            FROM wa_vote v WHERE v.pending=q.pending)) FROM wa_poll q WHERE q.pending=p.id)
        """;
    internal const string Room = """
        (SELECT json_object('data',json(q.data),'votes',(SELECT json_group_array(json_array(v.person,json(v.choice),v.at))
            FROM seat_vote v WHERE v.message=q.message)) FROM seat_poll q WHERE q.message=m.id)
        """;

    internal sealed record Poll(string Name,string[] Options,int Max,string Secret)
    {
        public override string ToString()=>"投票";
    }

    // An optional field that fails this check is ignored. It never discards the message itself.
    internal static string Parse(JsonElement packet)
    {
        if(!packet.TryGetProperty("poll",out var poll) || poll.ValueKind!=JsonValueKind.Object ||
            !poll.TryGetProperty("options",out var list) || list.ValueKind!=JsonValueKind.Array || list.GetArrayLength() is 0 or >32 ||
            !poll.TryGetProperty("max",out var limit) || limit.ValueKind!=JsonValueKind.Number || !limit.TryGetInt32(out int max))return "";
        static bool Shown(string? text,int length)=>!string.IsNullOrWhiteSpace(text) && text.Length<=length && !text.Contains('\0');
        string name=DirectClient.WireText(poll,"name",1000),secret=DirectClient.WireText(poll,"secret",44);
        var options=list.EnumerateArray().Select(x=>x.ValueKind==JsonValueKind.String?x.GetString()!:"").ToArray();
        if(!Shown(name,1000) || !options.All(x=>Shown(x,300)) || options.Distinct(StringComparer.Ordinal).Count()!=options.Length ||
            max<0 || max>=options.Length && max!=0)return "";
        return JsonSerializer.Serialize(new Poll(name,options,max,Bytes(secret,32,32)==null?"":secret));
    }

    static byte[]? Bytes(string value,int least,int most)
    {
        var data=new byte[most+3];
        return value!="" && Convert.TryFromBase64String(value,data,out int count) && count>=least && count<=most?data[..count]:null;
    }

    // A later copy can be the first one that carries the secret.
    const string Newer="DO UPDATE SET data=excluded.data WHERE data->>'Secret'='' AND excluded.data->>'Secret'<>''";

    internal static void Save(ModuleDb sql,string account,string peer,string external,string poll)
    {
        if(poll!="")
            sql.Exec($"""
                INSERT INTO wa_poll(pending,data) SELECT p.id,$p3 FROM as_pending p WHERE p.account=$p0 AND p.phone=$p1 AND p.external=$p2
                  AND NOT EXISTS(SELECT 1 FROM wa_change WHERE pending=p.id AND kind='revoke')
                  AND NOT EXISTS(SELECT 1 FROM maintenance_cleared WHERE message=p.message)
                ON CONFLICT(pending) {Newer}
                """,account,peer,external,poll);
    }

    internal static void SaveRoom(ModuleDb sql,int room,string external,string poll)
    {
        if(poll!="")
            sql.Exec($"""
                INSERT INTO seat_poll(message,data) SELECT message,$p2 FROM seat_seen m WHERE room=$p0 AND external=$p1
                  AND NOT EXISTS(SELECT 1 FROM seat_change c WHERE c.message=m.message AND c.kind='revoke')
                ON CONFLICT(message) {Newer}
                """,room,external,poll);
    }

    // The option numbers, or null when this vote cannot be verified against the poll.
    internal static int[]? Open(Poll poll,string id,DirectClient.VoteBox vote)
    {
        var chosen=vote.Chosen;
        if(chosen==null)
        {
            if(Bytes(poll.Secret,32,32) is not {} secret)return null;
            foreach(var creator in vote.Creators)
                foreach(var voter in vote.Voters)
                    if(chosen==null)chosen=Unseal(secret,id,creator,voter,vote.Iv,vote.Payload);
        }
        if(chosen==null || poll.Max>0 && chosen.Length>poll.Max)return null;
        var digests=poll.Options.Select(x=>Convert.ToBase64String(SHA256.HashData(Encoding.UTF8.GetBytes(x)))).ToArray();
        var numbers=chosen.Select(x=>Array.IndexOf(digests,x)).Distinct().Order().ToArray();
        return numbers is [<0,..]?null:numbers;
    }

    // The platform's own scheme: the poll's secret, its id and both addresses give the key of one vote.
    static string[]? Unseal(byte[] secret,string id,string creator,string voter,byte[] iv,byte[] payload)
    {
        byte[] start=HMACSHA256.HashData(new byte[32],secret),
            key=HMACSHA256.HashData(start,Encoding.UTF8.GetBytes(id+creator+voter+"Poll Vote\u0001")),
            text=new byte[payload.Length-16];
        try
        {
            using var box=new AesGcm(key,16);
            box.Decrypt(iv,payload.AsSpan(0,text.Length),payload.AsSpan(text.Length),text,Encoding.UTF8.GetBytes(id+"\0"+voter));
        }
        catch(CryptographicException){return null;}
        // PollVoteMessage has a single field: a list of 32-byte digests.
        if(text.Length%34!=0 || text.Length>34*32)return null;
        var found=new List<string>();
        for(int i=0;i<text.Length;i+=34)
        {
            if(text[i]!=0x0A || text[i+1]!=32)return null;
            found.Add(Convert.ToBase64String(text,i+2,32));
        }
        return found.ToArray();
    }

    internal static bool SaveVote(ModuleDb sql,long pending,bool mine,int[] choice,long at)=>sql.Exec("""
        INSERT INTO wa_vote(pending,mine,choice,at) VALUES($p0,$p1,$p2,$p3)
        ON CONFLICT(pending,mine) DO UPDATE SET choice=excluded.choice,at=excluded.at WHERE excluded.at>at OR excluded.at=at AND excluded.choice<>choice
        """,pending,mine,JsonSerializer.Serialize(choice),at)>0;

    internal static bool SaveRoomVote(ModuleDb sql,long message,string identity,string phone,int[] choice,long at)
    {
        if(phone!="" && Maintenance.IsExcluded(sql,phone))return false;
        string person=phone==""?identity:phone;
        bool Put(string vote,long time)=>sql.Exec("""
            INSERT INTO seat_vote(message,person,choice,at) VALUES($p0,$p1,$p2,$p3)
            ON CONFLICT(message,person) DO UPDATE SET choice=excluded.choice,at=excluded.at WHERE excluded.at>at OR excluded.at=at AND excluded.choice<>choice
            """,message,person,vote,time)>0;
        // The number behind an opaque address can become known between two votes.
        if(person!=identity)
            foreach(var (vote,time) in sql.Rows("SELECT choice,at FROM seat_vote WHERE message=$p0 AND person=$p1",
                r=>(r.GetString(0),r.GetInt64(1)),message,identity))
            {
                Put(vote,time);
                sql.Exec("DELETE FROM seat_vote WHERE message=$p0 AND person=$p1",message,identity);
            }
        return Put(JsonSerializer.Serialize(choice),at);
    }

    sealed record Vote(SeatNotices.Member Person,int[] Choice,long At);

    // What a bubble shows. The secret stays here, and names are read only for the details.
    internal static object? Read(SqliteDataReader row,int column,Func<string,SeatNotices.Member?>? name=null,bool details=false)
    {
        if(row.IsDBNull(column))return null;
        using var doc=JsonDocument.Parse(row.GetString(column));
        var poll=doc.RootElement.GetProperty("data").Deserialize<Poll>()!;
        name??=person=>new("","",null,person=="me");
        // An excluded member is left out of the count as well.
        var votes=doc.RootElement.GetProperty("votes").EnumerateArray()
            .Select(x=>(Person:name(x[0].GetString()!),Choice:x[1].Deserialize<int[]>()!,At:x[2].GetInt64()))
            .Where(x=>x.Person!=null && x.Choice.Length>0)
            .Select(x=>new Vote(x.Person!,x.Choice,x.At)).OrderByDescending(x=>x.Person.Me).ThenBy(x=>x.At).ToArray();
        return new {name=poll.Name,multiple=poll.Max!=1,readable=poll.Secret!="" || votes.Length>0,people=votes.Length,
            options=poll.Options.Select((text,i)=>{
                var chosen=votes.Where(x=>x.Choice.Contains(i)).ToArray();
                return new {text,count=chosen.Length,mine=chosen.Any(x=>x.Person.Me),
                    voters=details?chosen.Select(x=>new {x.Person.Phone,x.Person.Name,x.Person.Customer,x.Person.Me,
                        time=DateTimeOffset.FromUnixTimeMilliseconds(x.At).LocalDateTime.ToString("yyyy-MM-dd HH:mm:ss",
                            System.Globalization.CultureInfo.InvariantCulture)}).ToArray():null};
            }).ToArray()};
    }

    internal static object Details(ModuleDb sql,int room,int message)
    {
        var name=SeatNotices.Names(sql);
        return sql.Rows($"SELECT {Room} FROM as_room_message m WHERE m.room=$p0 AND m.id=$p1",r=>Read(r,0,name,true),room,message)
            .SingleOrDefault()??throw new InvalidOperationException("投票已变化，请重新打开会话。");
    }
}

internal sealed partial class DirectClient
{
    // Target is a private phone or a group. Voter is "me" or a member's address.
    // A pin for everyone waits for its message in the same way. Its voter is empty when unknown.
    internal sealed record VoteKey(string Connection,string Target,string Token,string Id,bool Outgoing,string Voter,bool Pin)
    {
        public override string ToString()=>"投票";
    }
    internal sealed record VoteBox(string Phone,long At,bool Archived,byte[] Iv,byte[] Payload,string[] Creators,string[] Voters,string[]? Chosen,int Seconds,long Expires)
    {
        public override string ToString()=>"投票";
    }
    // Keep only the latest vote of each person until its poll is stored, without holding up the reader.
    readonly Dictionary<VoteKey,VoteBox> votes=new();
    bool newVotes;
    internal bool CanSaveVote(string peer,bool archived)=>Includes(peer) && (!archived || ArchiveVerified);
    internal bool VotesReady=>Volatile.Read(ref newVotes);

    void ReceiveVote(JsonElement data,bool pin)
    {
        string connection=WireText(data,"connectionId"),token=WireText(data,"token"),id=PacketKey(data,"id"),
            target=WireText(data,PrivateSocket?"phone":"jid"),voter="me",phone="";
        if(!active || archiveWaiting || role=="monitor" || connection=="" || connection!=Connection || id.Length is 0 or >140 ||
            id.Length==64 && id.All(char.IsAsciiHexDigitUpper) ||
            !TryFlag(data,"outgoing",out bool outgoing) || !(TryFlag(data,"mine",out bool mine) || pin && !data.TryGetProperty("mine",out _)) || !OptionalFlag(data,"archived",out bool archived) ||
            !data.TryGetProperty("at",out var time) || time.ValueKind!=JsonValueKind.Number || !time.TryGetInt64(out long at) || !ReactionTime(at))return;
        int seconds=0;
        if(pin && (!data.TryGetProperty("seconds",out var length) || length.ValueKind!=JsonValueKind.Number ||
            !length.TryGetInt32(out seconds) || seconds is <0 or >366*86400))return;
        bool unknown=pin && !data.TryGetProperty("mine",out _);
        if(unknown)voter="";
        if(PrivateSocket)
        {
            if(!Includes(target) || archived && !ArchiveVerified)return;
            if(!mine && !unknown)voter="peer";
        }
        else
        {
            if(role is not ("support" or "vip") || token=="" || !Selected(connection,target,token))return;
            if(!mine && !unknown)
            {
                voter=WahaClient.RoomAuthor(WireText(data,"identity",64));
                phone=WireText(data,"phone",24);
                if(voter=="" || phone!="" && !Phone(phone))return;
                if(voter.StartsWith('+'))
                {
                    if(phone!="" && phone!=voter)return;
                    phone=voter;
                }
                if(phone==self)return;
            }
        }
        string[]? List(string field,int most,Func<string,bool> valid)=>
            data.TryGetProperty(field,out var list) && list.ValueKind==JsonValueKind.Array && list.GetArrayLength()<=most &&
            list.EnumerateArray().All(x=>x.ValueKind==JsonValueKind.String && valid(x.GetString()!))?
                list.EnumerateArray().Select(x=>x.GetString()!).ToArray():null;
        static bool Address(string value)=>value.Length<=64 && WahaClient.RoomAuthor(value)!="";
        var chosen=List("chosen",32,x=>x.Length==44 && Convert.TryFromBase64String(x,new byte[33],out int n) && n==32);
        byte[] iv=[],payload=[];
        string[] creators=[],voters=[];
        if(chosen==null && !pin)
        {
            if(List("creators",4,Address) is not {Length:>0} from || List("voters",4,Address) is not {Length:>0} by ||
                !data.TryGetProperty("iv",out var nonce) || nonce.ValueKind!=JsonValueKind.String || !nonce.TryGetBytesFromBase64(out iv!) || iv.Length!=12 ||
                !data.TryGetProperty("payload",out var box) || box.ValueKind!=JsonValueKind.String || !box.TryGetBytesFromBase64(out payload!) ||
                payload.Length is <16 or >4096)return;
            (creators,voters)=(from,by);
        }
        var key=new VoteKey(connection,target,token,id,outgoing,voter,pin);
        lock(votes)
        {
            if(votes.TryGetValue(key,out var held)?held.At>at:votes.Count>=2048)return;
            votes[key]=new(phone==""?held?.Phone??"":phone,at,archived,iv,payload,creators,voters,chosen,seconds,Environment.TickCount64+60_000);
            newVotes=true;
        }
    }

    internal KeyValuePair<VoteKey,VoteBox>[] Votes()
    {
        // A reconnect checks the same conversations again before anything is stored.
        if(!active || archiveWaiting)return [];
        lock(votes)
        {
            newVotes=false;
            return votes.Count==0?[]:votes.ToArray();
        }
    }

    // Only after the commit, and only what has not changed since.
    internal void ForgetVotes(List<KeyValuePair<VoteKey,VoteBox>> done)
    {
        lock(votes)
            foreach(var (key,vote) in done)
                if(votes.TryGetValue(key,out var held) && ReferenceEquals(held,vote))votes.Remove(key);
    }
}

internal sealed partial class DeviceImport
{
    sealed partial class Job
    {
        void DrainVotes(SqliteConnection db,DirectClient device)
        {
            var batch=device.Votes();
            if(batch.Length==0 || rooms!=null && !device.CanSaveSeat)return;
            var done=new List<KeyValuePair<DirectClient.VoteKey,DirectClient.VoteBox>>();
            bool saved=false;
            using(var tx=db.BeginTransaction())
            {
                var sql=new ModuleDb(db,tx);
                Validate(sql);
                foreach(var row in batch)
                {
                    var (key,vote)=row;
                    // Judge each vote by the grant under which it arrived.
                    Subscription? grant=null;
                    if(rooms is {} state
                        ?key.Connection!=state.Connection || !state.ByGroup.TryGetValue(key.Target,out grant) || grant.Token!=key.Token
                        :!device.CanSaveVote(key.Target,vote.Archived) || !Allowed(sql,key.Target))
                    {
                        done.Add(row);
                        continue;
                    }
                    var found=grant!=null?sql.Rows(key.Pin?$"""
                        SELECT m.id,'' FROM seat_seen s JOIN as_room_message m ON m.id=s.message
                        WHERE s.room=$p0 AND s.external IN ($p1,$p2) AND NOT {SeatChanges.IsRevoked}
                        """:"""
                        SELECT q.message,q.data FROM seat_seen s JOIN seat_poll q ON q.message=s.message WHERE s.room=$p0 AND s.external IN ($p1,$p2)
                        """,r=>(Id:r.GetInt64(0),Data:r.GetString(1)),grant.Id,
                            WahaClient.RoomKey(key.Target,true,key.Id),WahaClient.RoomKey(key.Target,false,key.Id)):
                        sql.Rows($"""
                        SELECT p.id,{(key.Pin?"'' FROM as_pending p":"q.data FROM as_pending p JOIN wa_poll q ON q.pending=p.id")}
                        LEFT JOIN ws_message m ON m.id=p.message LEFT JOIN ws_thread t ON t.id=m.thread AND t.account=p.account
                        LEFT JOIN ws_customer c ON c.id=t.customer
                        WHERE p.account=$p0 AND p.phone=$p1 AND p.external=$p2 AND (p.message IS NULL OR c.phone=p.phone)
                          AND {PrivateMarks.Present} AND NOT EXISTS(SELECT 1 FROM maintenance_cleared WHERE message=p.message)
                        """,r=>(Id:r.GetInt64(0),Data:r.GetString(1)),Account,key.Target,"wa:"+DirectClient.Key(key.Target,key.Outgoing,key.Id));
                    if(found.Count!=1)
                    {
                        // The vote can overtake its poll. Without one it says nothing.
                        if(vote.Expires<=Environment.TickCount64)done.Add(row);
                        continue;
                    }
                    done.Add(row);
                    if(key.Pin)
                    {
                        string person=vote.Phone==""?key.Voter:Maintenance.IsExcluded(sql,vote.Phone)?"":vote.Phone;
                        if(!PhonePins.Save(sql,grant!=null,found[0].Id,person,vote.At,vote.Seconds))continue;
                        saved=true;
                        // The same pin made on our phone settles an unconfirmed one from here.
                        if(grant==null && person=="me")sql.Exec("""
                            DELETE FROM wa_delivery WHERE account=$p0 AND peer=$p1 AND digest=$p2 AND operation GLOB $p4
                                AND phase IN ('sending','unknown') AND stamp<=strftime('%Y-%m-%d %H:%M:%f',$p3/1000.0,'unixepoch','localtime')
                            """,Account,key.Target,Workspace.ChangeMarker(found[0].Id,vote.Seconds==0?"":vote.Seconds.ToString(System.Globalization.CultureInfo.InvariantCulture)),
                            vote.At,vote.Seconds==0?"unpin:*":"pin:*");
                        continue;
                    }
                    var poll=JsonSerializer.Deserialize<MessagePolls.Poll>(found[0].Data)!;
                    if(MessagePolls.Open(poll,key.Id,vote) is not {} choice)continue;
                    saved|=grant==null?MessagePolls.SaveVote(sql,found[0].Id,key.Voter=="me",choice,vote.At):
                        MessagePolls.SaveRoomVote(sql,found[0].Id,key.Voter,vote.Phone,choice,vote.At);
                }
                if(saved)tx.Commit();
            }
            device.ForgetVotes(done);
            Committed|=saved;
        }
    }
}
