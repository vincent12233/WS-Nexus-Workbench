namespace Nexus;

public static partial class Workspace
{
    // Only chat-level archive state confirmed by the phone for the current
    // account generation belongs here. Message rows keep their own archived
    // evidence in as_pending.
    internal const string ArchiveSchema = """
        CREATE TABLE IF NOT EXISTS wa_archive(
            account TEXT NOT NULL REFERENCES ws_account(code) ON DELETE CASCADE,
            generation INTEGER NOT NULL,
            phone TEXT NOT NULL,
            stamp TEXT NOT NULL DEFAULT(datetime('now','localtime')),
            PRIMARY KEY(account,generation,phone)
        );
        """;

    // Keep the original inbox queries and filter before paging, including
    // drafts, directory-only rows and unfiled conversations. SQL aliases are
    // internal constants, never the search string or a client-provided name.
    internal static string ArchivePredicate(string scope,string accountColumn,string phoneColumn)
    {
        if(scope is not ("active" or "archived"))return "1";
        return (scope=="active"?"NOT ":"")+$"""
            EXISTS(SELECT 1 FROM wa_archive ar
              JOIN maintenance_account am ON am.code=ar.account AND am.generation=ar.generation
              JOIN as_auth ah ON ah.account=ar.account AND ah.archive=1
              WHERE ar.account={accountColumn} AND ar.phone={phoneColumn} AND am.enabled=1
                AND am.binding<>'' AND am.transport='device' AND am.scope='all'
                AND am.role IN ('assistant','third'))
            """;
    }

    internal static bool SavePrivateArchive(ModuleDb sql,string account,long generation,
        bool snapshot,IReadOnlyList<(string Phone,bool Archived)> rows)
    {
        // A snapshot is the complete in-scope archived set for this generation.
        // Caller already checked the live account, connection and receive scope.
        if(snapshot)
            sql.Exec("DELETE FROM wa_archive WHERE account=$p0 AND generation=$p1",account,generation);
        foreach(var row in rows)
        {
            if(row.Archived)
                sql.Exec("""
                    INSERT INTO wa_archive(account,generation,phone,stamp)
                    VALUES($p0,$p1,$p2,datetime('now','localtime'))
                    ON CONFLICT(account,generation,phone) DO UPDATE SET stamp=excluded.stamp
                    """,account,generation,row.Phone);
            else if(!snapshot)
                sql.Exec("DELETE FROM wa_archive WHERE account=$p0 AND generation=$p1 AND phone=$p2",
                    account,generation,row.Phone);
        }
        return true;
    }

    internal static void ClearPrivateArchive(ModuleDb sql,string account,long generation)=>
        sql.Exec("DELETE FROM wa_archive WHERE account=$p0 AND generation=$p1",account,generation);
}
