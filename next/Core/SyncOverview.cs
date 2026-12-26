namespace Nexus;

internal sealed partial class DeviceImport
{
    // Only queried while the center is open. Read the three partial outbox indexes
    // in one snapshot, including unresolved sends that survived a restart. Never
    // expose a peer, draft, group title, operation or device credential here.
    static object SyncOverview(ModuleDb sql) => new {
        rows=sql.Rows("""
            WITH outstanding AS (
                SELECT account,phase,stamp FROM wa_delivery INDEXED BY wa_delivery_pending
                WHERE phase IN ('sending','unknown')
                UNION ALL
                SELECT d.account,d.phase,d.stamp FROM wa_waiting_delivery d INDEXED BY wa_waiting_block
                JOIN maintenance_account a ON a.code=d.account AND a.generation=d.generation
                WHERE d.phase IN ('sending','unknown')
                UNION ALL
                SELECT l.account,d.phase,d.stamp FROM seat_delivery d INDEXED BY seat_pending
                JOIN seat_link l ON l.room=d.room
                JOIN maintenance_account a ON a.code=l.account AND a.generation=l.generation
                WHERE d.phase IN ('sending','unknown')
            )
            SELECT a.code,a.role,a.generation,count(o.phase) FILTER(WHERE o.phase='unknown'),
                count(o.phase) FILTER(WHERE o.phase='sending'),coalesce(max(o.stamp),'')
            FROM maintenance_account a LEFT JOIN outstanding o ON o.account=a.code
            WHERE a.role IN ('assistant','third','support','vip') AND a.binding<>''
                AND a.enabled=1 AND a.scope='all'
            GROUP BY a.code ORDER BY a.code
            """,r=>new {
                account=r.GetString(0),role=r.GetString(1),generation=r.GetInt64(2),
                unconfirmed=r.GetInt32(3),sending=r.GetInt32(4),lastAttempt=r.GetString(5)
            })
    };
}
