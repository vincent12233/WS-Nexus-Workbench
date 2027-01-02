using Microsoft.Data.Sqlite;

namespace Nexus;

// Messages that somebody pinned for everyone on a phone. This computer only shows them.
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
