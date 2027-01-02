using Microsoft.Data.Sqlite;

namespace Nexus;

// Messages that are pinned for everyone in their chat, from a phone or from here.
// The latest pin or unpin of a message counts, so a late packet never brings an old pin back.
// Person is "me", "peer" or a member's address, and empty when it is not known.
internal static class PhonePins
{
    internal const int Shown = 3;

    internal const string Schema = """
        CREATE TABLE IF NOT EXISTS wa_pin(
            pending INTEGER PRIMARY KEY REFERENCES as_pending(id) ON DELETE CASCADE,
            person TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS seat_pin(
            message INTEGER PRIMARY KEY REFERENCES as_room_message(id) ON DELETE CASCADE,
            person TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER NOT NULL);
        """;

    // A statement on id, person and at of the pins in force, newest first. WhatsApp keeps three per chat.
    internal static string Private(string id,string where)=>$"""
        SELECT {id} id,w.person,w.at FROM wa_pin w CROSS JOIN as_pending p ON p.id=w.pending
        WHERE w.until>{Now} AND {where} ORDER BY w.at DESC,w.pending DESC LIMIT {Shown}
        """;
    internal static readonly string Room=$"""
        SELECT w.message id,w.person,w.at FROM seat_pin w CROSS JOIN as_room_message m ON m.id=w.message
        WHERE w.until>{Now} AND m.room=$p0 ORDER BY w.at DESC,w.message DESC LIMIT {Shown}
        """;
    const string Now="unixepoch()*1000";

    internal const string PrivateChat="EXISTS(SELECT 1 FROM ws_message WHERE id=p.message AND thread=$p0)";

    // Pin carries one of the phone's own lengths in seconds. Unpin carries nothing.
    internal static bool Is(string kind)=>kind is "pin" or "unpin";
    internal static void Check(string kind,string text)
    {
        if(kind=="pin"?text is not ("86400" or "604800" or "2592000"):text!="")throw new ArgumentException("请重新选择置顶时长。");
    }
    internal static int Seconds(string text)=>text==""?0:int.Parse(text,System.Globalization.CultureInfo.InvariantCulture);

    // Whether a message is pinned now, when that was last said, and the pin that a further one replaces.
    internal sealed record State(bool Pinned,long At,int Replaces);
    internal static State Of(ModuleDb sql,bool room,int chat,int message,long key)
    {
        var shown=sql.Rows(room?Room:Private("p.message",PrivateChat),r=>r.GetInt32(0),chat);
        bool pinned=shown.Contains(message);
        return new(pinned,sql.Id(room?"SELECT at FROM seat_pin WHERE message=$p0":"SELECT at FROM wa_pin WHERE pending=$p0",key),
            pinned || shown.Count<Shown?0:shown[^1]);
    }
    internal static void Allow(State state,string kind)
    {
        if(state.Pinned==(kind=="pin"))throw new InvalidOperationException(kind=="pin"?"这条消息已为所有人置顶。":"这条消息没有为所有人置顶，请刷新后核对。");
        // An older time would lose against the pin that is already known here.
        if(state.At>=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())throw new InvalidOperationException("置顶状态刚刚更新，请稍后核对。");
    }

    internal static bool Save(ModuleDb sql,bool room,long message,string person,long at,int seconds)
    {
        string table=room?"seat_pin":"wa_pin",key=room?"message":"pending";
        // The history can repeat a pin without saying who made it.
        return sql.Exec($"""
            INSERT INTO {table}({key},person,at,until) VALUES($p0,$p1,$p2,$p3)
            ON CONFLICT({key}) DO UPDATE SET person=excluded.person,at=excluded.at,until=excluded.until
            WHERE excluded.at>at OR excluded.at=at AND person='' AND excluded.person<>'' AND excluded.until=until
            """,message,person,at,seconds==0?0L:at+seconds*1000L)>0;
    }
}
