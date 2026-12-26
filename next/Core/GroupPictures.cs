using System.Text.Json;

namespace Nexus;

// Group pictures are part of the encrypted workspace, never downloaded by the UI.
// A new picture gets a new, opaque key. Lists do not transfer image bytes.
internal static class GroupPictures
{
    internal const string Schema="""
        CREATE TABLE IF NOT EXISTS as_group_picture(
            account TEXT NOT NULL REFERENCES maintenance_account(code) ON DELETE CASCADE,
            generation INTEGER NOT NULL, jid TEXT NOT NULL, tag TEXT NOT NULL UNIQUE,
            photo TEXT NOT NULL, PRIMARY KEY(account,generation,jid));
        """;

    internal const string SeatKey="""
        (SELECT p.tag FROM as_group_picture p
         WHERE p.account=r.account AND p.generation=r.generation AND p.jid=l.jid
           AND a.generation=r.generation AND a.enabled=1 AND a.scope='all' AND a.binding<>'' AND a.transport<>'deleted')
        """;

    internal const string MonitorKey="""
        (SELECT p.tag FROM as_group_picture p JOIN maintenance_account a ON a.code=p.account
         WHERE g.watched=1 AND p.account='' AND p.generation=g.generation AND p.jid=g.external_id
           AND a.generation=p.generation AND a.enabled=1 AND a.scope='all' AND a.binding<>'' AND a.transport<>'deleted')
        """;

    internal static object Read(ModuleDb sql,JsonElement args)
    {
        string tag=args.Text("picture",32);
        var photo=sql.Scalar("""
            SELECT p.photo FROM as_group_picture p JOIN maintenance_account a
              ON a.code=p.account AND a.generation=p.generation
            WHERE p.tag=$p0 AND a.enabled=1 AND a.scope='all' AND a.binding<>'' AND a.transport<>'deleted'
              AND ((a.role='monitor' AND EXISTS(
                SELECT 1 FROM ws_group g WHERE g.account=p.account AND g.generation=p.generation
                  AND g.external_id=p.jid AND g.watched=1))
              OR (a.role IN ('support','vip') AND EXISTS(
                SELECT 1 FROM seat_link l WHERE l.account=p.account AND l.generation=p.generation AND l.jid=p.jid)))
            """,tag) as string;
        return new {photo=photo??""};
    }

    internal static string? Decode(JsonElement packet)
    {
        if(!packet.TryGetProperty("data",out var data) || data.ValueKind!=JsonValueKind.String)return null;
        var encoded=data.GetString()!;
        if(encoded.Length==0)return "";
        if(encoded.Length>699052)return null;
        try { return WahaClient.ContactImage(encoded,maxBytes:512*1024); }
        catch(Exception e) when(e is FormatException or InvalidOperationException) { return null; }
    }

    // null means unavailable or malformed. Only an explicit empty response clears a known picture.
    internal static bool Save(ModuleDb sql,string account,long generation,string jid,string? photo)
    {
        if(photo==null || !GroupsCatalog.GroupId(jid))return false;
        if(photo=="")return sql.Exec("""
            DELETE FROM as_group_picture WHERE account=$p0 AND generation=$p1 AND jid=$p2
            """,account,generation,jid)>0;
        return sql.Exec("""
            INSERT INTO as_group_picture(account,generation,jid,tag,photo)
            VALUES($p0,$p1,$p2,$p3,$p4)
            ON CONFLICT(account,generation,jid) DO UPDATE SET tag=excluded.tag,photo=excluded.photo
              WHERE as_group_picture.photo<>excluded.photo
            """,account,generation,jid,Guid.NewGuid().ToString("N"),photo)>0;
    }
}
