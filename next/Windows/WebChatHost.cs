using System.Text.Json;

namespace Nexus.Windows;

internal sealed partial class DesktopApp
{
    ChromeChat? webChat;
    string? ChromeViewFor(int chromePid) => workspaceOpen && localSession && !closeRequested && !failed &&
        window.AppWindow.IsVisible ? webChat?.SelectedView(chromePid) : null;
    WebCacheMaintenance? webCache;
    const string CachePreference=@"HKEY_CURRENT_USER\Software\WSNexus-Next";
    void StopCache()
    {
        StopChromeLink();
        webCache?.Dispose();
        webCache=null;
    }
    void StartCache(string token)
    {
        StopCache();
        if(!localSession || webChat==null || session==null)return;
        StartChromeLink();
        try
        {
            int saved=Microsoft.Win32.Registry.GetValue(CachePreference,"WebCacheMB",null) is int value?
                value:WebCacheMaintenance.DefaultLimit;
            webCache=new WebCacheMaintenance(webChat.CacheStore,()=>session.CacheProfiles(token),
                (account,key)=>session.CacheReady(token,account,key),ChromeWindow.CacheIdle,saved,
                setting=>Microsoft.Win32.Registry.SetValue(CachePreference,"WebCacheMB",setting));
        }
        catch(Exception) { /* Optional maintenance must never prevent login or message reception. */ }
    }

    // Only the trusted offline document receives these small, typed status events.
    async Task WebEventAsync(string view,string state)
    {
        try
        {
            var json=JsonSerializer.Serialize(new {view,state});
            await OpenTargetAsync(json,"nexus-wa-status");
        }
        catch (Exception)
        {
            // A transient failure delivering UI events cannot own a browser's lifetime.
            if(state=="layout")webChat?.Hide();
        }
    }

    // Mode changes only take effect after normal shutdown. Do not disconnect
    // receivers here: explicit disconnect would also delete their checkpoints.
    async Task<string?> DispatchModeAsync(string json,int epoch)
    {
        if(scope.Workbench==null || json.Length>4096 || !json.Contains("\"workbench.setMode\"",StringComparison.Ordinal))
            return null;
        using var request=JsonDocument.Parse(json);
        if(request.RootElement.ValueKind!=JsonValueKind.Object || !request.RootElement.TryGetProperty("action",out var action) ||
            action.ValueKind!=JsonValueKind.String || !action.ValueEquals("workbench.setMode"))
            return null;
        bool Allowed()=>workspaceOpen && localSession && !closeRequested && !failed && epoch==workspaceEpoch &&
            window.AppWindow.IsVisible && browser.CoreWebView2.Source==Address;
        if(!Allowed())return null;
        var gesture=await browser.CoreWebView2.ExecuteScriptAsync("window.nexusTakeModeGesture()");
        if(!Allowed() || gesture is not ("\"chrome\"" or "\"direct\""))return null;
        var reply=await Task.Run(()=>session!.DispatchWithModeGesture(json,gesture[1..^1]));
        if(scope.Workbench.RestartRequired && webChat!=null)
        {
            webChat.Close(notify:true);
            await webChat.FinishClosingAsync();
        }
        return reply;
    }

    // Runs on the same serialized queue as workspace calls. The remote control
    // has neither a web-message handler nor a reference to this dispatcher.
    async Task<string?> DispatchWebAsync(string json,int epoch,long? layout)
    {
        if(scope.Workbench==null || json.Length>4096 ||
           !json.Contains("\"web.",StringComparison.Ordinal) && !json.Contains("\"maintenance.account\"",StringComparison.Ordinal)
           && !json.Contains("\"cache.",StringComparison.Ordinal))
            return null;
        using var request=JsonDocument.Parse(json);
        var root=request.RootElement;
        if(root.ValueKind!=JsonValueKind.Object || !root.TryGetProperty("action",out var op) ||
            op.ValueKind!=JsonValueKind.String || !root.TryGetProperty("args",out var args) ||
            args.ValueKind!=JsonValueKind.Object || !root.TryGetProperty("id",out var number) ||
            number.ValueKind!=JsonValueKind.Number || !number.TryGetInt64(out var id) ||
            !root.TryGetProperty("session",out var keyValue) || keyValue.ValueKind!=JsonValueKind.String)return null;
        string? action=op.GetString();
        if(action is not ("web.saved" or "web.open" or "web.place" or "web.close" or "web.forget" or "web.number" or "web.extension" or "maintenance.account"
            or "cache.status" or "cache.estimate" or "cache.settings" or "cache.clear" or "cache.memory"))
            return null;
        var token=keyValue.GetString()!;
        string Field(string name)=>args.TryGetProperty(name,out var value) &&
            value.ValueKind==JsonValueKind.String?value.GetString()!:"";
        if(action=="maintenance.account")
        {
            var code=Field("code").Trim();
            var operation=Field("operation").Trim();
            if(operation is not ("pause" or "scope" or "revoke" or "delete"))return null;
            string? key=null,legacy=null;
            if(operation is "delete" or "revoke")
            {
                try
                {
                    (key,legacy)=await Task.Run(()=>(session!.WebRemovalProfile(token,code),
                        session!.WebRemovalProfile(token,code,legacy:true)));
                }
                catch(Exception) { return Reject("暂时无法核对网页登录，未更改账号。请稍后重试。"); }
            }
            var reply=await Task.Run(()=>session!.Dispatch(json));
            using var result=JsonDocument.Parse(reply);
            if(result.RootElement.TryGetProperty("result",out _))
            {
                webChat?.CloseAccount(code);
                if(key!=null)
                {
                    try
                    {
                        if(webChat!=null)webChat.Forget(key,legacy);
                        else
                        {
                            ChromeChat.Profiles().Forget(key);
                            if(legacy!=null)new WebChatProfiles().Forget(legacy);
                        }
                    }
                    catch (Exception) { window.Title=Title+" · 请在手机上解除对应的网页版关联"; }
                }
            }
            return reply;
        }

        if(webChat==null)return null; // Direct mode: no web, extension or cache commands.
        string view=Field("view");
        string Reject(string error)=>JsonSerializer.Serialize(new {id,error});
        string Ok(object result)=>JsonSerializer.Serialize(new {id,result});
        bool Allowed()=>localSession && workspaceOpen && !closeRequested && !failed && epoch==workspaceEpoch &&
            browser.CoreWebView2.Source==Address;
        if(action.StartsWith("cache.",StringComparison.Ordinal))
        {
            if(!Allowed() || webCache==null)return Reject("存储维护仅在已解锁的 Windows 本机工作区可用。");
            var maintenance=webCache;
            try
            {
                await Task.Run(()=>session!.WebProfiles(token,[]));
                if(!Allowed() || maintenance!=webCache)return Reject("工作区已变化，请重新进入。");
                if(action=="cache.memory")return Ok(webChat.MemorySample());
                if(action=="cache.clear" && !args.Flag("confirm"))return Reject("请确认本次清理。");
                if(action=="cache.settings" && (!args.TryGetProperty("automatic",out var automatic) ||
                    automatic.ValueKind is not (JsonValueKind.False or JsonValueKind.True)))return Reject("请核对自动清理设置。");
                return Ok(maintenance.Request(action,args.Int("limit"),args.Flag("automatic"),Field("preview")));
            }
            catch(InvalidOperationException ex){return Reject(ex.Message);}
            catch(Exception){return Reject("本机缓存维护不可用，请检查工作区和设置权限。");}
        }
        if(action=="web.extension")
        {
            if(!Allowed())return Reject("请先解锁工作区。");
            string operation=Field("operation");
            if(operation!="status"&&!args.Flag("confirm"))return Reject("请确认 Chrome 联动操作。");
            try
            {
                await Task.Run(()=>session!.WebProfiles(token,[]));
                if(!Allowed())return Reject("工作区已变化，请重新进入。");
                switch(operation)
                {
                    case "status": break;
                    case "enable": RegisterChromeLink(); break;
                    case "disable": UnregisterChromeLink(); break;
                    default: return Reject("未知联动操作。");
                }
                return Ok(new {registered=chromeLifetime!=null,folder=Path.Combine(AppContext.BaseDirectory,"ChromeExtension")});
            }
            catch(Exception){return Reject("无法设置 Chrome 联动，请检查当前工作区和本机权限。");}
        }
        if(!WebChatPolicy.IsView(view))return Reject("Chrome 窗口已变化，请重新打开。");
        try
        {
            if(!Allowed())return Reject("请在解锁的本机工作区打开 Chrome。");
            if(action=="web.close")
            {
                await Task.Run(()=>session!.WebProfiles(token,[]));
                if(!Allowed())return Reject("工作区已变化，请重新进入。");
                webChat.CloseView(view,manual:args.Flag("manual"));
                return Ok(new {ok=true});
            }
            var account=args.Text("account",30);
            int generation=args.Int("generation",-1);
            string key=await Task.Run(()=>session!.WebProfile(token,account,generation));
            if(!Allowed())return Reject("工作区已变化，请重新打开网页版。");
            if(action=="web.saved")return Ok(new {saved=webChat.Saved(key),paused=webChat.Paused(key)});
            if(action=="web.forget")
            {
                if(!args.Flag("confirm"))return Reject("请确认清除该账号的网页登录。");
                string? legacy=await Task.Run(()=>session!.WebRemovalProfile(token,account,legacy:true));
                if(!Allowed())return Reject("工作区已变化，请重新进入。");
                webChat.Forget(key,legacy);
                return Ok(new {ok=true});
            }
            // Opening and placement are separate. A background start must never
            // cover a different chat, a dialog or a workspace restored from the tray.
            if(action=="web.open")
            {
                if(scope.Workbench.RestartRequired)return Reject(DirectWorkbench.Restart);
                webChat.Open(account,key,view,args.Flag("background"),accounts=>session!.WebProfiles(token,accounts));
                return Ok(new {ok=true});
            }
            if(!window.AppWindow.IsVisible)return Ok(new {hidden=true});
            if(!webChat.Matches(key,view))return Reject("网页版已关闭，请重新打开。");
            if(action=="web.number")
            {
                return Ok(new {phone=ChromeCandidate(view)});
            }
            // A hide can overtake a database check. A stale layout must never
            // show the remote control over a confirmation or a lock screen.
            bool placed=window.AppWindow.IsVisible && layout==webChat.LayoutVersion && webChat.Place(view,args);
            return Ok(new {ok=true,placed});
        }
        catch(ChromeLaunchException error)
        {
            return Reject(error.Message);
        }
        catch(Exception)
        {
            if(action=="web.open")webChat.CloseView(view,notify:true);
            return Reject(action=="web.forget"?"网页登录未能清除，请在手机上检查关联设备。":
                "Chrome 窗口操作失败，请检查账号绑定及本机配置。");
        }
    }
}
