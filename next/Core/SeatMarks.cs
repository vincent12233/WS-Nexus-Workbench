using System.Text.Json;

namespace Nexus;

// This workspace's own star and pin on a group message. Neither is sent to the group
// or to the phone, so no connection and no outbound grant is involved.
internal static class SeatMarks
{
    internal const int PinLimit = 3;

    internal const string Schema = """
        CREATE TABLE IF NOT EXISTS seat_mark(
            message INTEGER PRIMARY KEY REFERENCES as_room_message(id) ON DELETE CASCADE,
            star INTEGER NOT NULL DEFAULT 0 CHECK(star IN (0,1)), pinned INTEGER NOT NULL DEFAULT 0);
        """;

    // Column expressions for a group message (m).
    internal const string Star = "EXISTS(SELECT 1 FROM seat_mark k WHERE k.message=m.id AND k.star=1)";
    internal const string Pin = "EXISTS(SELECT 1 FROM seat_mark k WHERE k.message=m.id AND k.pinned>0)";

    internal static string Match(string kind)=>
        $"i.id IN (SELECT message FROM seat_mark WHERE {(kind=="star"?"star=1":"pinned>0")})";

    // The caller verified that this room belongs to the account and role, and that the account is enabled.
    internal static object Set(ModuleDb sql,int room,string op,JsonElement args)
    {
        int message=args.Int("messageId");
        if(!args.TryGetProperty("value",out var value) || value.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
            throw new ArgumentException("请重新选择要标记的消息。");
        bool on=value.GetBoolean();
        if(sql.Id($"SELECT 1 FROM as_room_message m WHERE m.room=$p0 AND m.id=$p1 AND NOT {SeatChanges.IsRevoked}",room,message)!=1)
            throw new InvalidOperationException("原消息已变化，请重新打开会话。");
        if(op=="pin" && on && sql.Id("""
            SELECT count(*) FROM seat_mark k CROSS JOIN as_room_message m ON m.id=k.message
            WHERE k.pinned>0 AND m.room=$p0 AND m.id<>$p1
            """,room,message)>=PinLimit)throw new InvalidOperationException($"每个群最多置顶 {PinLimit} 条消息，请先取消一条。");
        sql.Exec("INSERT OR IGNORE INTO seat_mark(message) VALUES($p0)",message);
        if(op=="star")sql.Exec("UPDATE seat_mark SET star=$p1 WHERE message=$p0",message,on?1:0);
        // Pinning twice keeps the first time, so a repeated click never changes the order.
        else sql.Exec("UPDATE seat_mark SET pinned=CASE WHEN $p1=0 THEN 0 WHEN pinned>0 THEN pinned ELSE $p1 END WHERE message=$p0",
            message,on?DateTimeOffset.UtcNow.ToUnixTimeMilliseconds():0L);
        sql.Exec("DELETE FROM seat_mark WHERE message=$p0 AND star=0 AND pinned=0",message);
        var state=sql.Rows("SELECT star,pinned>0 FROM seat_mark WHERE message=$p0",r=>(Star:r.GetBoolean(0),Pin:r.GetBoolean(1)),message).SingleOrDefault();
        return new {id=message,star=state.Star,pin=state.Pin,pins=Pins(sql,room,SeatNotices.Names(sql))};
    }

    // Shown above the conversation: what is pinned for everyone, then the marks made here, newest pin first.
    internal static object[] Pins(ModuleDb sql,int room,Func<string,SeatNotices.Member?> name)=>sql.Rows($"""
        WITH shared AS MATERIALIZED ({PhonePins.Room})
        SELECT m.id,m.outgoing,m.sender,substr(m.body,1,300),coalesce(f.filename,''),
            coalesce((SELECT json_extract(q.data,'$.Name') FROM seat_poll q WHERE q.message=m.id),''),coalesce(k.pinned,0)>0,s.person
        FROM (SELECT id FROM shared UNION SELECT o.message FROM seat_mark o CROSS JOIN as_room_message i ON i.id=o.message
              WHERE o.pinned>0 AND i.room=$p0) x
        CROSS JOIN as_room_message m ON m.id=x.id LEFT JOIN seat_mark k ON k.message=m.id LEFT JOIN seat_media f ON f.message=m.id
        LEFT JOIN shared s ON s.id=m.id ORDER BY s.at DESC NULLS LAST,k.pinned DESC,m.id DESC
        """,r=>{
            var by=r.IsDBNull(7)?null:name(r.GetString(7));
            return (object)new {local=r.GetBoolean(6),shared=!r.IsDBNull(7),mine=by?.Me==true,
            by=by is null or {Me:true}?"":by.Name==""?by.Phone:by.Name,id=r.GetInt32(0),outgoing=r.GetBoolean(1),sender=r.GetString(2),
            name=r.GetBoolean(1) || !r.GetString(2).StartsWith('+')?"":name(r.GetString(2))?.Name??"",
            text=r.GetString(3),filename=r.GetString(4),poll=r.GetString(5)};},room).ToArray();
}
