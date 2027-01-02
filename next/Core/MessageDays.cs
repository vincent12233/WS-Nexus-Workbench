using System.Globalization;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

// The first message of a chosen day, in the order in which the conversation shows it.
// A day without messages leads to the next one that has some, or else to the last message.
// This only reads. Opening an older page never marks anything as read.
internal static class MessageDays
{
    static string Day(JsonElement args)=>
        DateOnly.TryParseExact(args.Text("day",10),"yyyy-MM-dd",CultureInfo.InvariantCulture,DateTimeStyles.None,out var day)
            ?day.ToString("yyyy-MM-dd",CultureInfo.InvariantCulture):throw new ArgumentException("请选择有效的日期。");

    static (long Id,string Stamp) Find(ModuleDb sql,string source,string stamp,string id,string[] order,string day,object[] values)
    {
        (long,string) Row(SqliteDataReader r)=>(r.GetInt64(0),r.GetString(1));
        string bound="$p"+values.Length;
        var found=sql.Rows($"SELECT {id},{stamp} {source} AND {stamp}>={bound} ORDER BY {string.Join(",",order)} LIMIT 1",Row,[..values,day]);
        if(found.Count==0)
            found=sql.Rows($"SELECT {id},{stamp} {source} ORDER BY {string.Join(",",order.Select(x=>x+" DESC"))} LIMIT 1",Row,values);
        return found.Count==0?(0,""):found[0];
    }

    static string DayOf(string stamp)=>stamp.Length<10?"":stamp[..10];

    internal static object Thread(ModuleDb sql,JsonElement args,int thread)
    {
        var row=Find(sql,"FROM ws_message m WHERE m.thread=$p0 AND NOT EXISTS(SELECT 1 FROM maintenance_cleared WHERE message=m.id)",
            "m.stamp","m.id",["m.stamp","m.id"],Day(args),[thread]);
        return new {id=row.Id,day=DayOf(row.Stamp)};
    }

    // The caller verified that this room belongs to the account and role.
    internal static object Room(ModuleDb sql,JsonElement args,int room)
    {
        // Messages recovered later come first within one second, as in the timeline.
        var row=Find(sql,"FROM as_room_message m LEFT JOIN seat_seen s ON s.message=m.id WHERE m.room=$p0",
            "m.stamp","m.id",["m.stamp",$"coalesce(s.quiet,0)<{SeatOnline.Backfill}","m.id"],Day(args),[room]);
        return new {id=row.Id,day=DayOf(row.Stamp)};
    }

    // An unfiled chat is paged by offset within a frozen ID boundary.
    internal static object Waiting(ModuleDb sql,JsonElement args)
    {
        object[] values=[args.Text("account",30),args.Text("phone",24),Math.Max(0,args.Int("through"))];
        const string source="""
            FROM as_pending p INDEXED BY as_waiting WHERE p.account=$p0 AND p.phone=$p1 AND p.message IS NULL AND ($p2=0 OR p.id<=$p2)
            """;
        // Either the first message of a day, or the page that shows one known message.
        int anchor=args.Int("anchor");
        var row=anchor>0?sql.Rows($"SELECT p.id,p.stamp {source} AND p.id=$p3",r=>(Id:r.GetInt64(0),Stamp:r.GetString(1)),[..values,anchor]).SingleOrDefault():
            Find(sql,source,"p.stamp","p.id",["p.stamp","p.id"],Day(args),values);
        if(anchor>0 && row.Id==0)throw new InvalidOperationException("原消息已变化，请重新打开会话。");
        long newer=row.Id==0?0:sql.Id("SELECT count(*) "+source+" AND (p.stamp,p.id)>($p3,$p4)",[..values,row.Stamp,row.Id]);
        return new {id=row.Id,day=DayOf(row.Stamp),offset=newer/50*50};
    }
}
