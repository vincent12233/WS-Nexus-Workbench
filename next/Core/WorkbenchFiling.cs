using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

internal sealed partial class DeviceImport
{
    internal object FileContact(SqliteConnection db,JsonElement args)
    {
        if(!args.Flag("confirm") || args.Text("role")!="assistant" ||
            args.EnumerateObject().Any(p=>p.Name is not ("confirm" or "role" or "account" or "phone" or "name" or
                "ticket" or "approval" or "expectedSender" or "generation" or "sourceId" or "latestPendingId")))
            throw new ArgumentException("请核对本次助理会话和来信号码后确认建档。");
        string account=args.Text("account",30),peer=args.Text("phone",24),name=args.Text("name",120);
        int source=args.Int("sourceId"),latest=args.Int("latestPendingId");
        var job=Online(db,account,"assistant",peer,false);
        using var tx=db.BeginTransaction();
        var sql=new ModuleDb(db,tx);
        job.CheckFiling(sql,args);

        // A number typed by the operator or imported from a text file is not an
        // incoming device message. Recheck its owner and the displayed boundary.
        if(source<=0 || latest<source || !Assistant.UnmatchedNumber(sql,peer) || sql.Id("""
            SELECT 1 FROM as_pending p JOIN wa_incoming i ON i.pending=p.id
            WHERE p.id=$p0 AND p.account=$p1 AND p.phone=$p2 AND p.message IS NULL AND p.outgoing=0
              AND NOT EXISTS(SELECT 1 FROM wa_change WHERE pending=p.id AND (kind='revoke' OR preserved=1))
              AND $p3=(SELECT max(id) FROM as_pending INDEXED BY as_waiting
                  WHERE account=$p1 AND phone=$p2 AND message IS NULL)
            """,source,account,peer,latest)!=1)
            throw new InvalidOperationException("来信或客户归属已变化，请查看最新消息并核对客户。");

        // Ordinary CRM creation links all eligible accounts. Keep the shortcut
        // single-owner, including directory-only chats and historical aliases.
        if(sql.Id($"""
            SELECT 1 WHERE EXISTS(SELECT 1 FROM wa_identity WHERE phone=$p0)
              OR EXISTS(SELECT 1 FROM as_pending p INDEXED BY as_waiting
                  WHERE p.phone IN ($p0,$p1) AND p.message IS NULL AND
                    (p.account<>$p2 OR p.phone<>$p0 OR NOT EXISTS(SELECT 1 FROM wa_incoming WHERE pending=p.id)))
              OR EXISTS(SELECT 1 {Workspace.DirectoryRows} AND w.key='directory:'||$p0 AND w.account<>$p2)
            """,peer,peer[1..],account)!=0)
            throw new InvalidOperationException("此号码还有其他账号或历史记录，请在「核对客户」中确认归属。");

        // Never forward caller-supplied IDs, permissions, or profile fields to Save.
        Customers.InTransaction(db,tx,"customers.save",JsonSerializer.SerializeToElement(new {phone=peer,name=name==""?peer:name}));
        long threadId=Assistant.LinkedThread(sql,source,account,peer);
        if(threadId<=0 || sql.Id("""
            SELECT count(*) FROM ws_thread WHERE customer=(SELECT customer FROM ws_thread WHERE id=$p0)
            """,threadId)!=1)
            throw new InvalidOperationException("无法唯一关联此会话，本次未建档，请核对客户。");
        tx.Commit();
        return new {threadId};
    }

    sealed partial class Job
    {
        internal void CheckFiling(ModuleDb sql,JsonElement args)
        {
            Validate(sql);
            if(!Primary || !Background || Restoring || phase!="online" || !access.Archive || access.Paused ||
                direct?.Me!=Phone || access.Phone!=Phone || args.Text("expectedSender",24)!=Phone ||
                args.Text("ticket",40)!=Ticket || args.Int("approval",-1)!=ApprovalVersion ||
                args.Int("generation",-1)!=access.Generation)throw Changed();
        }
    }
}
