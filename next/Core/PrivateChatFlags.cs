using System.Text.Json;

namespace Nexus;

public static partial class Workspace
{
    // A conversation can be filed or unfiled without changing the phone-side
    // identity. Never use a bare phone number as the key for a chat preference.
    internal const string PrivateFlagsSchema = """
        CREATE TABLE IF NOT EXISTS wa_chat_flags(
            account TEXT NOT NULL REFERENCES ws_account(code) ON DELETE CASCADE,
            generation INTEGER NOT NULL,
            phone TEXT NOT NULL,
            phone_pin INTEGER, phone_mute INTEGER,
            local_pin INTEGER, local_mute INTEGER,
            marked INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(account,generation,phone)
        );
        """;

    internal const string ChatBindings = """
        (SELECT b.code,b.generation,b.role FROM maintenance_account b
         JOIN as_auth h ON h.account=b.code AND h.archive=1
         WHERE b.role IN ('assistant','third') AND b.enabled=1 AND b.scope='all'
           AND b.binding<>'' AND b.transport='device')
        """;

    internal const string Flags = """
        (SELECT f.*,coalesce(f.local_pin,f.phone_pin,0) pin,
            coalesce(f.local_mute,f.phone_mute,0) mute
         FROM wa_chat_flags f JOIN
        """ + " " + ChatBindings + " b ON b.code=f.account AND b.generation=f.generation)";

    // Start with the small preference sets, never sort the entire recent
    // message index to locate the few pinned or manually flagged threads.
    const string FlagThreads = """
        SELECT t.id FROM
        """ + " " + Flags + """
         f CROSS JOIN ws_customer c ON c.phone=f.phone AND c.archived=0 AND c.phone<>''
         CROSS JOIN ws_thread t ON t.customer=c.id AND t.account=f.account
        """;
    const string PinnedThreads = "SELECT thread FROM as_pref WHERE pinned=1 AND thread NOT IN ("+
        FlagThreads+" WHERE f.local_pin=0) UNION "+FlagThreads+" WHERE f.pin=1";

    internal static void SavePhoneFlags(ModuleDb sql,string account,long generation,
        string phone,bool? pinned,long? muteUntil)
    {
        sql.Exec("""
            INSERT INTO wa_chat_flags(account,generation,phone,phone_pin,phone_mute)
            VALUES($p0,$p1,$p2,$p3,$p4)
            ON CONFLICT(account,generation,phone) DO UPDATE SET
                phone_pin=coalesce(excluded.phone_pin,phone_pin),
                phone_mute=coalesce(excluded.phone_mute,phone_mute)
            """,account,generation,phone,pinned,muteUntil);
    }

    internal static void ClearPhoneFlags(ModuleDb sql,string account,long generation)
    {
        sql.Exec("""
            DELETE FROM wa_chat_flags WHERE account=$p0 AND generation=$p1 AND marked=0
                AND local_pin IS NULL AND local_mute IS NULL;
            UPDATE wa_chat_flags SET phone_pin=NULL,phone_mute=NULL WHERE account=$p0 AND generation=$p1
                AND (phone_pin IS NOT NULL OR phone_mute IS NOT NULL)
            """,account,generation);
    }

    internal static bool IsPinned(ModuleDb sql,int thread)=>
        sql.Id($"SELECT 1 WHERE $p0 IN ({PinnedThreads})",thread)==1;

    // The conversation toolbar and the inbox menu must toggle the same pin.
    internal static void TogglePin(ModuleDb sql,int thread)
    {
        bool value=!IsPinned(sql,thread);
        int saved=sql.Exec($"""
            INSERT INTO wa_chat_flags(account,generation,phone,local_pin)
            SELECT t.account,b.generation,c.phone,$p1 FROM ws_thread t
            JOIN ws_customer c ON c.id=t.customer JOIN {ChatBindings} b ON b.code=t.account
            WHERE t.id=$p0 AND c.phone<>'' AND c.archived=0
            ON CONFLICT(account,generation,phone) DO UPDATE SET local_pin=excluded.local_pin
            """,thread,value);
        if(saved==1)sql.Exec("UPDATE as_pref SET pinned=0 WHERE thread=$p0 AND pinned=1",thread);
        else sql.Exec("INSERT INTO as_pref(thread,pinned) VALUES($p0,1) ON CONFLICT(thread) DO UPDATE SET pinned=1-pinned",thread);
    }

    static object ManageChat(ModuleDb sql,JsonElement args)
    {
        string account=args.Text("account",30),role=args.Text("role",20),phone=args.Text("phone",24);
        int thread=args.Int("threadId"),generation=args.Int("generation",-1);
        static Exception Changed()=>new InvalidOperationException("账号或会话已变化，请重新打开会话菜单。");
        if(phone=="" || generation<0 || sql.Id($"SELECT 1 FROM {ChatBindings} WHERE code=$p0 AND role=$p1 AND generation=$p2",
            account,role,generation)!=1)throw Changed();
        if(thread>0)
        {
            if(sql.Id("""
                SELECT 1 FROM ws_thread t JOIN ws_customer c ON c.id=t.customer
                WHERE t.id=$p0 AND t.account=$p1 AND c.phone=$p2 AND c.archived=0 AND c.id=$p3
                """,thread,account,phone,args.Int("customerId"))!=1)throw Changed();
        }
        else if(thread==0 && args.Int("lastPendingId",-1)==0)
        {
            // A directory-only chat has no message ID. Require its exact current
            // directory entry; a newly received message invalidates this action.
            if(args.Int("directoryGeneration",-1)!=generation || !HasDirectory(sql,account,phone) && !HasNewChat(sql,account,phone))throw Changed();
        }
        else if(thread!=0 || sql.Id("""
            SELECT 1 FROM as_pending WHERE id=$p0 AND account=$p1 AND phone=$p2 AND message IS NULL
            """,args.Int("lastPendingId"),account,phone)!=1)throw Changed();
        string op=args.Text("op",20);
        sql.Exec("INSERT OR IGNORE INTO wa_chat_flags(account,generation,phone) VALUES($p0,$p1,$p2)",account,generation,phone);
        string update=op switch {
            "pin"=>"local_pin=1","unpin"=>"local_pin=0",
            "mute8h"=>"local_mute=unixepoch()+28800","mute7d"=>"local_mute=unixepoch()+604800",
            "mute"=>"local_mute=-1","unmute"=>"local_mute=0",
            "mark"=>"marked=1","unmark"=>"marked=0",
            "follow"=>"local_pin=NULL,local_mute=NULL",
            _=>throw new ArgumentException("未知的会话操作。")
        };
        sql.Exec("UPDATE wa_chat_flags SET "+update+" WHERE account=$p0 AND generation=$p1 AND phone=$p2",account,generation,phone);
        if(thread>0 && op is "pin" or "unpin" or "follow")
            sql.Exec("UPDATE as_pref SET pinned=0 WHERE thread=$p0 AND pinned=1",thread);
        return new {saved=true};
    }
}
