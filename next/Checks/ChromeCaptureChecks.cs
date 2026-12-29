using System.Text.Json;
using Nexus;

// Temporary encrypted workspace only. Never open Chrome, pair or contact a device.
internal static class ChromeCaptureChecks
{
    static void Check(bool ok,string label)
    {
        if(!ok)throw new Exception("Chrome 采集隔离检查失败 · "+label);
    }

    public static void Run(string folder,string password)
    {
        string? token=null;
        JsonElement Rpc(DesktopSession host,string action,object args,bool blocked=false)
        {
            var payload=JsonSerializer.Serialize(new {id=1,action,args,session=token});
            var reply=JsonSerializer.Deserialize<JsonElement>(host.Dispatch(payload));
            if(blocked)
            {
                Check(reply.Text("error")==ChromeCapture.ReadOnly,"旧命令未拦截 "+action);
                return default;
            }
            Check(reply.TryGetProperty("result",out var result),action+" "+reply.Text("error"));
            return result;
        }

        const string phone="+12025550123",peer="+12025550124";
        Dictionary<string,string> accounts=[];
        Dictionary<string,int> rooms=[];
        int thread,privateMessage;
        string webKey;
        using(var legacy=new DesktopSession(folder))
        {
            JsonElement Seed(string op,object args)=>Rpc(legacy,op,args);
            token=Seed("session.create",new {password}).Text("session");
            foreach(var role in new[]{"assistant","third","support","vip"})
                accounts.Add(role,Seed("desk.newWhatsApp",new {role,confirm=true}).Text("code"));
            webKey=legacy.WebProfile(token,accounts["assistant"],1);
            thread=Fixtures.GroupChat(Seed,"测试客户",phone,accounts["assistant"]).Int("threadId");
            privateMessage=Seed("workspace.record",new {threadId=thread,text="旧来信",outgoing=false}).Int("id");
            Seed("workspace.draft",new {threadId=thread,text="私聊草稿"});
            foreach(var role in new[]{"support","vip"})
            {
                string account=accounts[role];
                int id=Seed("assistant.room",new {role,account,op="create",name="同名群"}).Int("id");
                rooms.Add(role,id);
                Seed("assistant.room",new {role,account,id,op="record",outgoing=false,sender="样例",text=role});
                Seed("assistant.room",new {role,account,id,op="draft",text=role+"草稿"});
            }
        }

        // A pending delivery and a disconnect checkpoint must not become a new send
        // or disappear when switching to Chrome. Unmatched numbers remain separate.
        string plan,checkpoint;
        using(var db=DesktopSession.Connect(Path.Combine(folder,"workspace.db"),password,false))
        {
            var sql=new ModuleDb(db);
            sql.Exec("""
                INSERT INTO wa_delivery(thread,account,peer,phase) VALUES($p0,$p1,$p2,'unknown');
                INSERT INTO as_pending(account,phone,external,stamp,outgoing,body,archived)
                VALUES($p3,$p4,'fixture','2026-01-01 12:00:00',0,'待关联',0);
                INSERT INTO wa_waiting_unread(pending) VALUES(last_insert_rowid());
                INSERT INTO wa_change(pending,kind,changed_at,preserved)
                 SELECT id,'edit',1,0 FROM as_pending WHERE account=$p3 AND external='fixture';
                INSERT INTO as_pending(account,phone,external,stamp,outgoing,body,archived,message)
                 SELECT $p1,$p2,'kept',stamp,outgoing,body,0,id FROM ws_message WHERE id=$p5;
                INSERT INTO wa_change(pending,kind,changed_at,preserved) VALUES(last_insert_rowid(),'revoke',2,1);
                INSERT INTO as_meta(message,filename,attachment) VALUES($p5,'test.txt',X'4142')
                """,thread,accounts["assistant"],phone,accounts["third"],peer,privateMessage);
            var device=Directory.CreateDirectory(DirectClient.Folder(db,accounts["assistant"],1)).FullName;
            plan=Path.Combine(device,"receive.sealed");
            checkpoint=DeviceImport.CheckpointFile(device);
            File.WriteAllText(plan,"test-plan");
            File.WriteAllText(checkpoint,"test-checkpoint");
        }

        using var host=new DesktopSession(folder){ChromeChat=true};
        JsonElement Call(string action,object args)=>Rpc(host,action,args);
        void Reject(string action,object args)=>Rpc(host,action,args,true);
        token=Call("session.unlock",new {password}).Text("session");
        var profiles=host.WebProfiles(token,[..accounts.Values,""]);
        Check(profiles.Count==4 && profiles.Values.Distinct().Count()==4 && profiles[accounts["assistant"]]!=webKey,
            "四种用途隔离，排除监控号和旧版登录");
        Check(host.WebRemovalProfile(token,accounts["assistant"],legacy:true)==webKey &&
            host.WebRemovalProfile(token,accounts["third"],legacy:true)==null &&
            host.WebRemovalProfile(token,accounts["assistant"])==profiles[accounts["assistant"]],"分别撤销旧版和 Chrome 登录");
        var cache=host.CacheProfiles(token);
        Check(cache.Count==4 && profiles.All(p=>cache[p.Key]==p.Value && host.CacheReady(token,p.Key,p.Value)),
            "缓存只匹配当前账号");
        Check(Call("groupSync.list",new {}).GetProperty("rows").GetArrayLength()==0,"专用监控仍可用");
        var unread=Call("chat.unread",new {}).GetRawText();
        var history=Call("chrome.history",new {}).GetProperty("rows");
        Check(history.GetArrayLength()==4,"私聊、待关联与两个群各自保留");
        foreach(var (role,account) in accounts)
        {
            var entry=history.EnumerateArray().Single(row=>row.Text("account")==account);
            var data=Call("chrome.history",entry);
            var item=data.GetProperty("messages")[0];
            var info=data.GetProperty("info");
            Check(item.Text("body")==role switch {"assistant"=>"旧来信","third"=>"待关联",_=>role},"历史归属 "+role);
            if(role=="third")Check(item.Text("change")=="edit"&&!item.Flag("preserved"),"待关联编辑标志");
            if(role=="assistant")
            {
                Check(item.Text("change")=="revoke"&&item.Flag("preserved"),"撤回后保全的原文标志");
                Check(info.Flag("uncertain") && info.Text("draft")=="私聊草稿","待确认和私聊草稿");
                var file=Call("chrome.history",new {kind="thread",target=thread,account,file=privateMessage});
                Check(file.Text("data")=="QUI=","可读取旧附件");
            }
            if(rooms.TryGetValue(role,out int id))
            {
                Check(info.Text("draft")==role+"草稿","群草稿 "+role);
                foreach(string op in new[]{"read","record","draft"})
                    Reject("assistant.room",new {account,role,op,id,last=item.Int("id"),readTicket="旧连接"});
            }
            Check(!Call("send.available",new {role,account}).Flag("available"),"采集不授予发送 "+role);
            foreach(var op in new[]{"send.prepare","send.start","send.resolve","send.change","send.changeStart",
                "seat.prepare","seat.send","seat.resolve","device.enableSend","device.enableMessaging"})
                Reject(op,new {role,account,confirm=true,send=true});
            var grants=JsonSerializer.SerializeToElement(new {role,scope=rooms.ContainsKey(role)?"rooms":"all",
                send=true,autoRead=true,sendFiles=true,allRooms=true,allRoomMedia=true,resume=true,confirm=true});
            foreach(var op in new[]{"device.start","seat.watchAll"})
            {
                var args=ChromeCapture.Enforce(op,grants);
                Check(!args.Flag("send") && !args.Flag("autoRead") && !args.Flag("sendFiles") &&
                    args.Flag("allRooms") && args.Flag("allRoomMedia") && args.Flag("resume"),"剥离旧授权 "+op);
            }
        }
        Reject("workspace.read",new {threadId=thread});
        Reject("workspace.read",new {threadId=thread,readTicket="旧连接"});
        Reject("assistant.waitingRead",new {account=accounts["third"],phone=peer,readTicket="旧连接"});
        Reject("assistant.waitingDraft",new {account=accounts["third"],phone=peer});
        Reject("workspace.draft",new {threadId=thread,text="改写草稿"});
        Reject("assistant.file",new {threadId=thread,draft=true,remove=true});
        Reject("assistant.message",new {threadId=thread,op="edit"});
        Reject("assistant.inlineTranslation",new {threadId=thread,messageId=0,op="save"});
        Reject("assistant.replyFile",new {threadId=thread,op="approve",append=new {}});
        Check(Call("chat.unread",new {}).GetRawText()==unread,"查看历史不清除未读");
        Call("session.lock",new {});
        Check(!host.CacheReady(token,accounts["assistant"],profiles[accounts["assistant"]]),"锁定释放访问");
        Check(File.ReadAllText(plan)=="test-plan" && File.ReadAllText(checkpoint)=="test-checkpoint","保留后台补收");
        WorkbenchModeChecks.Run(folder,password,thread,accounts["assistant"],plan,checkpoint);
        Console.WriteLine("Chrome · 四类账号隔离、只读历史、后台采集与权限检查通过");
    }
}
