using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

internal static class GroupReplyChecks
{
    internal static void Run(SqliteConnection db)
    {
        static void Check(bool passed,string name)
        {
            if(!passed)throw new Exception("群待回复验证失败 · "+name);
        }
        static void Reject(Action change)
        {
            try { change(); }
            catch(Exception e) when(e is InvalidOperationException or ArgumentException) { return; }
            throw new Exception("过期或无权限的群待回复操作未被拒绝");
        }
        static JsonElement Json(object value)=>JsonSerializer.SerializeToElement(value);
        JsonElement Api(string name,object args)=>Json(Assistant.Run(db,"assistant."+name,Json(args)));
        JsonElement Queue()=>Api("groupReplies",new {});
        const string account="S",role="support",jid="1234567890@g.us";
        void Account(string operation,int revision)=>Maintenance.Run(db,"maintenance.account",
            Json(new {code=account,role,revision,operation,confirm=true,binding="客服",scope="all"}));
        Account("bind",0);
        var sql=new ModuleDb(db);
        var id=Api("room",new {role,account,op="create",name="测试群"}).Int("id");
        var local=Api("room",new {role,account,id,op="record",sender="成员",text="问询"});
        var messageId=local.GetProperty("messages")[0].Int("id");
        JsonElement Change(string op,int version,string owner="")=>Api("groupReplies",
            new {role,account,id,generation=1,messageId,op,version,owner});
        Check(Queue().Int("open")==0 && local.GetProperty("messages")[0].Flag("canMarkReply"),"本地记录仅手动标记");
        Change("mark",0);
        Reject(()=>Change("mark",0));
        Reject(()=>Change("assign",1,new string('X',61)));
        Reject(()=>Change("assign",1,"A\nB"));
        Change("assign",1,"A");
        Reject(()=>Change("done",1));
        Change("assign",2);
        Change("done",3);
        Reject(()=>Change("assign",4,"B"));
        long before=sql.Id("SELECT total_changes()");
        Check(Queue().Int("open")==0 && Queue().Int("done")==1 && sql.Id("SELECT total_changes()")==before,
            "无副作用的待回复统计");
        Change("reopen",4);
        Account("pause",1);
        Check(Queue().Int("open")==0 && !Api("room",new {role,account,id}).GetProperty("messages")[0].Flag("canMarkReply"),"停用时隐藏");
        Reject(()=>Change("done",5));
        Account("resume",2);
        Check(Queue().Int("open")==1,"同代次恢复");

        var seat=new SeatOnline.Seat(account,role,1);
        var room=SeatOnline.Bind(sql,seat,new(jid,"设备群"));
        var link=SeatOnline.Read(sql,seat,room);
        long now=DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        WahaClient.RoomMessage In(string key)=>new(WahaClient.RoomKey(jid,false,key),"问题",false,now,"+12025550130");
        void Save(WahaClient.RoomMessage row,long threshold=1)=>SeatOnline.Save(sql,seat,link,[row],threshold);
        var replay=In("live");
        Save(replay);
        Save(replay with {MentionsMe=true});
        Check(Queue().Int("open")==2,"同一条实时来信重放可补充可信提及");
        Save(In("quiet"),0);
        Save(In("quiet") with {MentionsMe=true});
        Check(Queue().Int("open")==2,"历史消息重放保持静默");
        var own=new WahaClient.RoomMessage(WahaClient.RoomKey(jid,true,"own"),"发言",true,now,account,-1);
        Save(own);
        Save(In("reply") with {QuotedOwnId=own.Id});
        Check(Queue().Int("open")==2,"失败发送不能证实引用");
        SeatOnline.UpdateAck(sql,room,own.Id,2);
        Check(Queue().Int("open")==3,"后到的送达回执可证实原发言");
        var mention=Api("groupReplies",new {filter="mention"}).GetProperty("rows")[0];
        Api("groupReplies",new {role,account,id=room,generation=1,op="done",messageId=mention.Int("messageId"),version=1});
        Save(replay with {MentionsMe=true});
        Check(Queue().Int("done")==1 && Queue().Int("open")==2,"重复信号不重开已完成任务");
        Save(In("bulk") with {MentionsMe=true,Body=new string('文',239)+"🌍 预览",At=now-3700});
        var summary=Api("groupReplies",new {limit=0});
        Check(summary.GetProperty("counts")[0].Int("mentions")==1 && summary.Int("overdue")==1 &&
            Queue().GetProperty("rows")[0].Text("text",500)==new string('文',239)+"🌍",
            "仅汇总未完成的提及，按 Unicode 字符截断预览");
        var hidden=Api("room",new {account,role,id,op="record",sender="+1 (202) 555-0111",text="本地发言"});
        var localId=hidden.GetProperty("messages").EnumerateArray().Single(x=>x.Text("text")=="本地发言").Int("id");
        Api("groupReplies",new {role,account,id,generation=1,op="mark",messageId=localId,version=0});
        sql.Exec("INSERT INTO crm_excluded(phone,reason) VALUES('12025550111','已排除')");
        Check(Queue().Int("open")==3,"格式化号码的任务同样受排除保护");
        Reject(()=>Api("groupReplies",new {role,account,id,generation=1,op="done",messageId=localId,version=1}));
        Account("revoke",3);
        Reject(()=>Account("bind",4));
        Check(Queue().Int("open")==0,"撤权后不再显示旧任务");
        Reject(()=>Change("done",5));
        Account("delete",4);
        Check(Queue().GetProperty("accounts").GetArrayLength()==0,"删除后隐藏席位");
        Reject(()=>Change("done",5));
        Console.WriteLine("群待回复状态、授权代次和重放检查通过");
    }
}
