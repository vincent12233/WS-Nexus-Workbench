using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Data.Sqlite;

namespace Nexus;

// Keep only the id of a quoted message, never the text a sender attached to it.
// The excerpt is read from this conversation's own copy each time, so withheld,
// recalled or cleared content cannot return through someone else's quote.
internal static class MessageReplies
{
    internal const string Schema = """
        CREATE TABLE IF NOT EXISTS wa_reply(
            pending INTEGER PRIMARY KEY REFERENCES as_pending(id) ON DELETE CASCADE, original TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS seat_reply(
            message INTEGER PRIMARY KEY REFERENCES as_room_message(id) ON DELETE CASCADE, original TEXT NOT NULL);
        """;

    // Column expressions for a linked thread (p,m), the waiting list (p) and a group (m).
    // NULL is not a reply. An empty object is a reply whose original is not on this computer.
    internal const string Thread = """
        (SELECT coalesce((SELECT json_object('id',o.id,'outgoing',json(iif(o.outgoing,'true','false')),
                'text',substr(o.body,1,240),'filename',coalesce(f.filename,''))
            FROM as_pending q JOIN ws_message o ON o.id=q.message LEFT JOIN as_meta f ON f.message=o.id
            WHERE q.account=p.account AND q.phone=p.phone AND o.thread=m.thread AND q.external IN (
                'wa:true_'||substr(p.phone,2)||'@c.us_'||w.original,'wa:false_'||substr(p.phone,2)||'@c.us_'||w.original)
              AND NOT EXISTS(SELECT 1 FROM maintenance_cleared WHERE message=o.id) LIMIT 1),'{}')
            FROM wa_reply w WHERE w.pending=p.id)
        """;
    internal const string Waiting = """
        (SELECT coalesce((SELECT json_object('id',q.id,'outgoing',json(iif(q.outgoing,'true','false')),
                'text',substr(q.body,1,240),'filename',coalesce(o.filename,''))
            FROM as_pending q LEFT JOIN wa_waiting_media o ON o.pending=q.id
            WHERE q.account=p.account AND q.phone=p.phone AND q.message IS NULL AND q.external IN (
                'wa:true_'||substr(p.phone,2)||'@c.us_'||w.original,'wa:false_'||substr(p.phone,2)||'@c.us_'||w.original)
            LIMIT 1),'{}') FROM wa_reply w WHERE w.pending=p.id AND p.message IS NULL)
        """;
    internal const string Room = """
        (SELECT coalesce((SELECT json_object('id',o.id,'outgoing',json(iif(o.outgoing,'true','false')),
                'sender',o.sender,'text',substr(o.body,1,240),'filename',coalesce(x.filename,''))
            FROM seat_link k JOIN seat_seen q ON q.room=k.room AND q.external IN (
                'true_'||k.jid||'_'||w.original,'false_'||k.jid||'_'||w.original)
            JOIN as_room_message o ON o.id=q.message AND o.room=k.room LEFT JOIN seat_media x ON x.message=o.id
            WHERE k.room=m.room LIMIT 1),'{}') FROM seat_reply w WHERE w.message=m.id)
        """;

    internal static JsonNode? Read(SqliteDataReader row,int column)=>row.IsDBNull(column)?null:JsonNode.Parse(row.GetString(column));

    // An optional field that fails this check is ignored. It never discards the message itself.
    internal static string Key(JsonElement packet,string own)
    {
        string key=DirectClient.PacketKey(packet,"replyTo");
        return key==own || key.Length==64 && key.All(char.IsAsciiHexDigitUpper)?"":key;
    }

    internal static void Save(ModuleDb sql,string account,string peer,string external,string? original)
    {
        if(string.IsNullOrEmpty(original))return;
        sql.Exec("""
            INSERT OR IGNORE INTO wa_reply(pending,original)
            SELECT p.id,$p3 FROM as_pending p WHERE p.account=$p0 AND p.phone=$p1 AND p.external=$p2
              AND NOT EXISTS(SELECT 1 FROM wa_change WHERE pending=p.id AND kind='revoke')
              AND NOT EXISTS(SELECT 1 FROM maintenance_cleared WHERE message=p.message)
            """,account,peer,external,original);
    }

    internal static void SaveRoom(ModuleDb sql,int room,string external,string original)
    {
        if(original!="")
            sql.Exec("""
                INSERT OR IGNORE INTO seat_reply(message,original)
                SELECT message,$p2 FROM seat_seen m WHERE room=$p0 AND external=$p1
                  AND NOT EXISTS(SELECT 1 FROM seat_change c WHERE c.message=m.message AND c.kind='revoke')
                """,room,external,original);
    }
}
