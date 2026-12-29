using System.Text.Json;
using Nexus;
using Nexus.Windows;

internal static class WorkbenchModeChecks
{
    // Playwright uses this isolated test pipe to run the same Windows startup
    // script, permissions and encrypted workspace as the native WebView host.
    internal static void Fixture(string kind)
    {
        var root=new DirectoryInfo(Environment.CurrentDirectory);
        var windowsTemp=OperatingSystem.IsWindows() && string.Equals(root.Parent?.FullName,
            Path.TrimEndingDirectorySeparator(Path.GetTempPath()),StringComparison.OrdinalIgnoreCase)
            && Environment.GetEnvironmentVariable("HOME")==root.FullName && !root.Attributes.HasFlag(FileAttributes.ReparsePoint);
        if(!File.Exists(".workbench-fixture") ||
           !(OperatingSystem.IsWindows()?windowsTemp:Path.GetDirectoryName(DesktopSession.DefaultFolder)==root.FullName) ||
           Path.GetFullPath(Environment.GetEnvironmentVariable("XDG_DATA_HOME")??".missing")!=Environment.CurrentDirectory)
            throw new InvalidOperationException("An isolated test workspace is required.");
        var mode=WorkbenchMode.Open();
        Console.InputEncoding=Console.OutputEncoding=new System.Text.UTF8Encoding(false);
        if(kind=="script")
        {
            Console.Write(WorkbenchMode.Script);
            return;
        }
        if(kind!="pipe")throw new ArgumentException(nameof(kind));
        using var session=new DesktopSession(Path.Combine(root.FullName,"WSNexus-Next")) {Workbench=mode};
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

    // Continue the encrypted Chrome fixture through upgrade and real session restarts.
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
        Check(!File.Exists(file) && WorkbenchMode.Open().Current==ChatMode.Direct,"旧安装默认自研工作台");
        var directScript=WorkbenchMode.Script;
        Check(directScript.Contains("nexusBackupPicker") && !directScript.Contains("nexusWhatsAppWeb")
            && !directScript.Contains("nexusChromeChat") && !directScript.Contains("nexusWebCache")
            && !directScript.Contains("nexusTakeModeGesture"),"不启用网页宿主或切换命令");
        using(var upgraded=new DesktopSession(folder){Workbench=WorkbenchMode.Open()})
        {
            token=Call(upgraded,"session.unlock",new {password}).Text("session");
            var mode=Call(upgraded,"workbench.mode",new {mode="chrome"});
            Check(!upgraded.ChromeChat && mode.Text("mode")=="direct" && !mode.Flag("invalidPreference")
                && !mode.Flag("restartRequired") && !mode.Flag("canSwitch") && !File.Exists(file),"升级后直接进入自研工作台，不改写偏好");
            Check(mode.Int("drafts")==3 && mode.Int("unknown")==1 &&
                Call(upgraded,"workspace.thread",new {threadId=thread}).Text("draft")=="私聊草稿" &&
                Call(upgraded,"chrome.history",new {}).GetProperty("rows").GetArrayLength()==4,"升级保留草稿、发送核对及历史");
            Call(upgraded,"web.open",new {account},true);
            Call(upgraded,"web.saved",new {account},true);
            Call(upgraded,"workbench.setMode",chrome,true,"chrome");
            Check(!File.Exists(file),"禁止创建模式设置");
        }
        const string stale="WSNexus.Workbench/1 chrome";
        File.WriteAllText(file,stale);
        using(var original=new DesktopSession(folder){Workbench=WorkbenchMode.Open()})
        {
            Call(original,"workbench.setMode",direct,true,"direct");
            token=Call(original,"session.demo",new {}).Text("session");
            Call(original,"workbench.setMode",direct,true,"direct");
            Call(original,"session.lock",new {});
            token=Call(original,"session.unlock",new {password}).Text("session");
            var before=Call(original,"workbench.mode",new {mode="chrome"});
            Check(!original.ChromeChat && before.Text("mode")=="direct" && before.Text("nextMode")=="direct" &&
                !before.Flag("restartRequired") && !before.Flag("invalidPreference") && !before.Flag("canSwitch"),
                "旧版已选择 Chrome 仍仅进入内置消息工作台");
            foreach(var action in new[]{"web.open","web.saved","web.extension","cache.memory"})
                Call(original,action,new {account},true);
            Call(original,"workbench.setMode",chrome,true);
            Call(original,"workbench.setMode",chrome,true,"chrome");
            Call(original,"workbench.setMode",direct,true,"direct");
            Call(original,"session.lock",new {});
            Call(original,"workbench.setMode",chrome,true,"chrome");
        }
        Check(File.ReadAllText(file)==stale,"旧版已保存设置保持原样");
        using(var host=new DesktopSession(folder){Workbench=WorkbenchMode.Open()})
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
            Call(host,"workbench.setMode",chrome,true,"chrome");
            var current=Call(host,"workbench.mode",new {});
            Check(current.Text("mode")=="direct" && !current.Flag("restartRequired"),"拒绝切换后仍可继续工作");
            Call(host,"workspace.draft",new {threadId=thread,expectedDraft="新草稿",text="最后保存"});
        }
        Check(File.ReadAllText(file)==stale,"重启仍保留旧设置文件");
        const string damaged="WSNexus.Workbench/1 chrome damaged";
        File.WriteAllText(file,damaged);
        using(var back=new DesktopSession(folder){Workbench=WorkbenchMode.Open()})
        {
            token=Call(back,"session.unlock",new {password}).Text("session");
            Check(!back.ChromeChat && Call(back,"workspace.thread",new {threadId=thread}).Text("draft")=="最后保存",
                "损坏的设置不影响内置消息工作台或草稿");
            Check(Call(back,"workbench.mode",new {}).Int("unknown")==1,"保留未核对发送");
            Call(back,"web.open",new {account},true);
        }
        Check(File.ReadAllText(file)==damaged,"保留损坏的旧设置文件");
        Check(File.ReadAllText(plan)=="test-plan" && File.ReadAllText(checkpoint)=="test-checkpoint","升级不清除接收与补收");
        Console.WriteLine("内置消息工作台 · 旧配置隔离、禁止切换、草稿和接收计划保留通过");
    }
}
