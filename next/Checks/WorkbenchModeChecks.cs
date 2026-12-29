using System.Text.Json;
using Nexus;
using Nexus.Windows;

internal static class WorkbenchModeChecks
{
    // Playwright uses this isolated test pipe to run the same Windows startup
    // script, permissions and encrypted workspace as the native WebView host.
    internal static void Fixture(string kind)
    {
        if(!File.Exists(".workbench-fixture") || Path.GetDirectoryName(DesktopSession.DefaultFolder)!=Environment.CurrentDirectory ||
           Path.GetFullPath(Environment.GetEnvironmentVariable("XDG_DATA_HOME")??".missing")!=Environment.CurrentDirectory)
            throw new InvalidOperationException("An isolated test workspace is required.");
        var mode=WorkbenchMode.Open(DesktopSession.DefaultFolder);
        Console.InputEncoding=Console.OutputEncoding=new System.Text.UTF8Encoding(false);
        if(kind=="script")
        {
            Console.Write(WorkbenchMode.Script(mode.Current));
            return;
        }
        if(kind!="pipe")throw new ArgumentException(nameof(kind));
        using var session=new DesktopSession {Workbench=mode};
        while(Console.ReadLine() is {} line)
        {
            using var doc=JsonDocument.Parse(line);
            var msg=doc.RootElement;
            if(msg.ValueKind==JsonValueKind.String)
            {
                Console.WriteLine("{}"); // native-only window notifications
                continue;
            }
            Console.WriteLine(msg.Text("action")=="workbench.setMode"
                ?session.DispatchWithModeGesture(line,msg.Text("testGesture"))
                :session.Dispatch(line));
        }
    }

    static void Check(bool ok,string label)
    {
        if(!ok)throw new Exception("工作台模式检查失败 · "+label);
    }

    // Continue the encrypted Chrome fixture through two real session restarts.
    internal static void Run(string folder,string password,int thread,string account,string plan,string checkpoint)
    {
        string? token=null;
        JsonElement Call(DesktopSession host,string action,object args,bool reject=false,string? gesture=null)
        {
            var request=JsonSerializer.Serialize(new {id=1,action,args,session=token});
            var response=JsonSerializer.Deserialize<JsonElement>(gesture==null
                ?host.Dispatch(request):host.DispatchWithModeGesture(request,gesture));
            Check(response.TryGetProperty("error",out _)==reject,action+" "+response.Text("error"));
            return reject?default:response.GetProperty("result");
        }

        var direct=new {mode="direct",confirm=true};
        var chrome=new {mode="chrome",confirm=true};
        var file=Path.Combine(folder,"workbench.mode");
        Check(WorkbenchMode.Read(folder)==ChatMode.Chrome && !File.Exists(file),"旧安装保留 Chrome");
        File.WriteAllText(file,"direct garbage");
        Check(WorkbenchMode.Read(folder)==ChatMode.Chrome,"配置损坏默认保留 Chrome");
        var directScript=WorkbenchMode.Script(ChatMode.Direct);
        Check(directScript.Contains("nexusBackupPicker") && !directScript.Contains("nexusWhatsAppWeb")
            && !directScript.Contains("nexusChromeChat") && !directScript.Contains("nexusWebCache"),"独立备份入口");
        using(var original=new DesktopSession(folder){Workbench=WorkbenchMode.Open(folder)})
        {
            Call(original,"workbench.setMode",direct,true,"direct");
            token=Call(original,"session.demo",new {}).Text("session");
            Call(original,"workbench.setMode",direct,true,"direct");
            Call(original,"session.lock",new {});
            token=Call(original,"session.unlock",new {password}).Text("session");
            var before=Call(original,"workbench.mode",new {mode="direct"});
            Check(before.Flag("invalidPreference"),"配置损坏时提醒用户");
            Check(before.Text("mode")=="chrome" && before.Int("drafts")==3 && before.Int("unknown")==1,"当前模式和旧草稿");
            var web=Call(original,"workbench.capabilities",new {mode="direct"});
            Check(web.Text("mode")=="chrome" && web.TryGetProperty("canSend",out _) && !web.Flag("canSend"),"网页不能伪造自研能力");
            Call(original,"workbench.setMode",direct,true);
            Call(original,"workbench.setMode",direct,true,"chrome");
            Call(original,"workbench.setMode",new {mode="direct"},true,"direct");
            var saved=Call(original,"workbench.setMode",direct,gesture:"direct");
            Check(original.ChromeChat && saved.Flag("restartRequired") && saved.Text("nextMode")=="direct","仅下次生效");
            Call(original,"workspace.draft",new {threadId=thread,text="禁止"},true);
            Call(original,"session.lock",new {});
            Call(original,"workbench.setMode",chrome,true,"chrome");
        }
        using(var host=new DesktopSession(folder){Workbench=WorkbenchMode.Open(folder)})
        {
            var oldToken=token;
            token=Call(host,"session.unlock",new {password}).Text("session");
            Check(!host.ChromeChat && !Call(host,"workbench.mode",new {}).Flag("restartRequired"),"重启自研模式");
            (token,oldToken)=(oldToken,token);
            Call(host,"workbench.setMode",chrome,true,"chrome");
            token=oldToken;
            var saved=Call(host,"workspace.thread",new {threadId=thread});
            Check(saved.Text("draft")=="私聊草稿","保留旧草稿");
            var watch=Call(host,"workbench.capabilities",new {role="assistant",account,generation=1,kind="thread",target=thread});
            Check(watch.Text("mode")=="direct" && !watch.Flag("canReceive") && !watch.Flag("canSend") &&
                !watch.Flag("canMarkRead") && !watch.Flag("canSendFiles") && watch.GetProperty("reasons").GetArrayLength()>0,
                "未连接不发放设备能力");
            Check(host.WebRemovalProfile(token,account)!=null,"撤权仍可清理原浏览器登录");
            try
            {
                host.WebProfile(token,account,1);
                Check(false,"自研窗口不能发放网页资料密钥");
            }
            catch(InvalidOperationException) { }
            var unread=Call(host,"chat.unread",new {}).GetRawText();
            foreach(var op in new[]{"workspace.draft","workspace.read"})
                Call(host,op,new {threadId=thread,generation=2,text="已过期",expectedDraft="私聊草稿"},true);
            Check(Call(host,"workspace.read",new {threadId=thread}).Flag("stale"),"缺少可见消息编号不清除未读");
            Check(Call(host,"workspace.read",new {threadId=thread,lastId=saved.Int("lastId"),
                latestInsert=saved.Int("latestInsert")+1,readTicket="过期"}).Flag("stale"),"旧页不清除未读");
            Check(Call(host,"chat.unread",new {}).GetRawText()==unread,"拒绝旧页后保留未读");
            Call(host,"workspace.draft",new {threadId=thread,generation=1,expectedDraft="私聊草稿",text="新草稿"});
            Check(Call(host,"groupSync.list",new {}).GetProperty("rows").GetArrayLength()==0,"监控独立");
            Check(Call(host,"chrome.history",new {}).GetProperty("rows").GetArrayLength()==4,"可查其他历史");
            var proof=new {account,threadId=thread,role="assistant",send=true,autoRead=true,sendFiles=true,confirm=true};
            foreach(var op in new[]{"web.open","web.saved","web.peer","web.phrases","web.extension","web.number",
                "cache.memory","device.enableMessaging","workspace.record","workspace.attachDraft","assistant.waitingDraft",
                "seat.prepare","seat.send","send.change","send.changeStart"})
                Call(host,op,proof,true);
            foreach(var blocked in new[]{"send.start","send.prepare","send.resolve","device.enableSend"})
                Call(host,blocked,proof,true);
            var receive=ChromeCapture.ReceiveOnly(JsonSerializer.SerializeToElement(proof));
            Check(!receive.Flag("send") && !receive.Flag("sendFiles") && !receive.Flag("autoRead")
                && receive.Flag("confirm"),"只接收");
            var pending=Call(host,"workbench.setMode",chrome,gesture:"chrome");
            Check(pending.Text("mode")=="direct" && pending.Flag("restartRequired"),"恢复 Chrome 需重启");
            Check(!Call(host,"send.available",proof).Flag("available"),"暂停新发送");
            Call(host,"workspace.draft",new {threadId=thread,expectedDraft="新草稿",text="最后保存"});
            Check(!Call(host,"workbench.setMode",direct,gesture:"direct").Flag("restartRequired"),"取消切换");
            Call(host,"workbench.setMode",chrome,gesture:"chrome");
        }
        using(var back=new DesktopSession(folder){Workbench=WorkbenchMode.Open(folder)})
        {
            token=Call(back,"session.unlock",new {password}).Text("session");
            Check(back.ChromeChat && Call(back,"workspace.thread",new {threadId=thread}).Text("draft")=="最后保存","切回旧模式");
            Check(Call(back,"workbench.mode",new {}).Int("unknown")==1,"保留未核对发送");
            Call(back,"workspace.draft",new {threadId=thread,text="禁止"},true);
        }
        Check(File.ReadAllText(plan)=="test-plan" && File.ReadAllText(checkpoint)=="test-checkpoint","切换不清除接收与补收");
        Console.WriteLine("工作台模式 · 受信确认、重启隔离、草稿和接收计划保留通过");
    }
}
