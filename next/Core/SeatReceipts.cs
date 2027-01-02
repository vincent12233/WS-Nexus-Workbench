using System.Globalization;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

// Who received or read one of this seat's own group messages. Only receipts that
// reached this computer are kept. A member without one is unknown, never unread.
internal static class SeatReceipts
{
    internal const string Schema = """
        CREATE TABLE IF NOT EXISTS seat_receipt(
            message INTEGER NOT NULL REFERENCES as_room_message(id) ON DELETE CASCADE, person TEXT NOT NULL,
            delivered TEXT NOT NULL, read TEXT NOT NULL, PRIMARY KEY(message,person)) WITHOUT ROWID;
        """;

    internal static string Earliest(string one,string two)=>one=="" || two!="" && string.CompareOrdinal(two,one)<0?two:one;

    internal static string Time(long at)=>at==0?"":
        DateTimeOffset.FromUnixTimeSeconds(at).LocalDateTime.ToString("yyyy-MM-dd HH:mm:ss",CultureInfo.InvariantCulture);

    // The caller verified this seat and its current watch in the same transaction.
    internal static void Save(ModuleDb sql,long message,string identity,string phone,string delivered,string read)
    {
        if(phone!="" && Maintenance.IsExcluded(sql,phone))return;
        string person=phone==""?identity:phone;
        // The number behind an opaque address can become known between two receipts.
        foreach(var known in new[]{person,identity}.Distinct())
            foreach(var row in sql.Rows("SELECT delivered,read FROM seat_receipt WHERE message=$p0 AND person=$p1",
                r=>(Delivered:r.GetString(0),Read:r.GetString(1)),message,known))
            {
                delivered=Earliest(delivered,row.Delivered);
                read=Earliest(read,row.Read);
                if(known!=person)sql.Exec("DELETE FROM seat_receipt WHERE message=$p0 AND person=$p1",message,known);
            }
        sql.Exec("""
            INSERT INTO seat_receipt(message,person,delivered,read) VALUES($p0,$p1,$p2,$p3)
            ON CONFLICT(message,person) DO UPDATE SET delivered=excluded.delivered,read=excluded.read
            """,message,person,delivered,read);
    }

    internal static object Read(ModuleDb sql,int room,int message)
    {
        if(sql.Id($"""
            SELECT 1 FROM as_room_message m JOIN seat_seen s ON s.message=m.id AND s.room=m.room
            WHERE m.room=$p0 AND m.id=$p1 AND m.outgoing=1 AND NOT {SeatChanges.IsRevoked}
            """,room,message)!=1)throw new InvalidOperationException("原消息已变化，请重新打开会话。");
        var name=SeatNotices.Names(sql);
        var rows=sql.Rows("SELECT person,delivered,read FROM seat_receipt WHERE message=$p0",
            r=>(Member:name(r.GetString(0)),Delivered:r.GetString(1),Read:r.GetString(2)),message)
            // A number that must not be recorded stays out, as in the group's own history.
            .Where(r=>r.Member is {Me:false}).ToArray();
        object[] List(bool read)=>rows.Where(r=>r.Read!=""==read)
            .OrderBy(r=>read?r.Read:r.Delivered,StringComparer.Ordinal).ThenBy(r=>r.Member!.Phone,StringComparer.Ordinal)
            .Select(r=>(object)new {phone=r.Member!.Phone,name=r.Member.Name,customer=r.Member.Customer,delivered=r.Delivered,read=r.Read}).ToArray();
        return new {read=List(true),delivered=List(false)};
    }
}

internal sealed partial class DirectClient
{
    internal sealed record MemberReceipt(string Connection,string Jid,string Token,string Id,string Identity)
    {
        public override string ToString()=>"群成员回执";
    }
    internal readonly record struct MemberTimes(string Phone,long Delivered,long Read,long Expires);
    // A large group answers in a burst. Keep one entry per member and message, without holding up the reader.
    readonly Dictionary<MemberReceipt,MemberTimes> memberReceipts=new();
    bool newMemberReceipts;
    internal bool MemberReceiptsReady=>Volatile.Read(ref newMemberReceipts);

    void ReceiveMemberReceipt(JsonElement data)
    {
        string connection=WireText(data,"connectionId"),jid=WireText(data,"jid"),token=WireText(data,"token"),
            id=PacketKey(data,"id"),identity=WahaClient.RoomAuthor(WireText(data,"identity",64)),phone=WireText(data,"phone",24);
        if(!active || PrivateSocket || role is not ("support" or "vip") || connection=="" || connection!=Connection || token=="" ||
            !Selected(connection,jid,token) || id.Length is 0 or >140 || identity=="" || phone!="" && !Phone(phone))return;
        // A phone address names its own number.
        if(identity.StartsWith('+'))
        {
            if(phone!="" && phone!=identity)return;
            phone=identity;
        }
        if(phone==self || !TryFlag(data,"read",out bool read) || !data.TryGetProperty("at",out var time) ||
            time.ValueKind!=JsonValueKind.Number || !time.TryGetInt64(out long at) ||
            at<1_230_768_000 || at>DateTimeOffset.UtcNow.ToUnixTimeSeconds()+86400)return;
        var key=new MemberReceipt(connection,jid,token,id,identity);
        lock(memberReceipts)
        {
            if(!memberReceipts.TryGetValue(key,out var held))
            {
                // Beyond this bound a member stays unknown. The message's own status is not affected.
                if(memberReceipts.Count>=8192)return;
                held=new("",0,0,Environment.TickCount64+60_000);
            }
            static long First(long one,long two)=>one==0?two:Math.Min(one,two);
            memberReceipts[key]=held with {Phone=phone==""?held.Phone:phone,
                Delivered=read?held.Delivered:First(held.Delivered,at),Read=read?First(held.Read,at):held.Read};
            newMemberReceipts=true;
        }
    }

    internal KeyValuePair<MemberReceipt,MemberTimes>[] MemberReceipts()
    {
        lock(memberReceipts)
        {
            newMemberReceipts=false;
            return memberReceipts.Count==0?[]:memberReceipts.ToArray();
        }
    }

    // Only after the commit, and only what has not changed since.
    internal void ForgetMemberReceipts(List<KeyValuePair<MemberReceipt,MemberTimes>> done)
    {
        lock(memberReceipts)
            foreach(var (key,times) in done)
                if(memberReceipts.TryGetValue(key,out var held) && held==times)memberReceipts.Remove(key);
    }
}

internal sealed partial class DeviceImport
{
    sealed partial class Job
    {
        void DrainMemberReceipts(SqliteConnection db,DirectClient device)
        {
            var batch=device.MemberReceipts();
            if(batch.Length==0)return;
            var done=new List<KeyValuePair<DirectClient.MemberReceipt,DirectClient.MemberTimes>>();
            using(var tx=db.BeginTransaction())
            {
                var sql=new ModuleDb(db,tx);
                Validate(sql);
                foreach(var message in batch.GroupBy(r=>(r.Key.Connection,r.Key.Jid,r.Key.Token,r.Key.Id)))
                {
                    // Judge each receipt by the watch under which it arrived, as for the message's own status.
                    if(rooms is not {} state || !device.CanSaveSeat || message.Key.Connection!=state.Connection ||
                        !state.ByGroup.TryGetValue(message.Key.Jid,out var grant) || grant.Token!=message.Key.Token)
                    {
                        done.AddRange(message);
                        continue;
                    }
                    long id=sql.Id("""
                        SELECT s.message FROM seat_seen s JOIN as_room_message m ON m.id=s.message AND m.outgoing=1
                        WHERE s.room=$p0 AND s.external=$p1
                        """,grant.Id,WahaClient.RoomKey(message.Key.Jid,true,message.Key.Id));
                    foreach(var row in message)
                    {
                        // The receipt can overtake the message that it is about.
                        if(id==0 && row.Value.Expires>Environment.TickCount64)continue;
                        if(id!=0)SeatReceipts.Save(sql,id,row.Key.Identity,row.Value.Phone,
                            SeatReceipts.Time(row.Value.Delivered),SeatReceipts.Time(row.Value.Read));
                        done.Add(row);
                    }
                }
                if(done.Count>0)tx.Commit();
            }
            device.ForgetMemberReceipts(done);
        }
    }
}
