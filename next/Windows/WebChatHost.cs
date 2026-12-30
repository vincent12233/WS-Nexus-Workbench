using System.Text.Json;

namespace Nexus.Windows;

internal sealed partial class DesktopApp
{
    // The legacy native bridge has no chat view to address in this host.
    string? ChromeViewFor(int chromePid)=>null;

    // Clean up an older installation's logins only on explicit account
    // revocation/deletion. Opening or upgrading a workspace never touches them.
    async Task<string?> DispatchAccountCleanupAsync(string json)
    {
        if(!scope.OwnsDailyProfiles || json.Length>4096 ||
           !json.Contains("\"maintenance.account\"",StringComparison.Ordinal))return null;
        using var request=JsonDocument.Parse(json);
        var root=request.RootElement;
        if(root.ValueKind!=JsonValueKind.Object || !root.TryGetProperty("action",out var op) ||
            op.ValueKind!=JsonValueKind.String || !op.ValueEquals("maintenance.account") ||
            !root.TryGetProperty("args",out var args) || args.ValueKind!=JsonValueKind.Object ||
            !root.TryGetProperty("id",out var number) || number.ValueKind!=JsonValueKind.Number ||
            !number.TryGetInt64(out var id) || !root.TryGetProperty("session",out var keyValue) ||
            keyValue.ValueKind!=JsonValueKind.String)return null;
        string Field(string name)=>args.TryGetProperty(name,out var value) &&
            value.ValueKind==JsonValueKind.String?value.GetString()!.Trim():"";
        if(Field("operation") is not ("delete" or "revoke"))return null;
        string token=keyValue.GetString()!,code=Field("code");
        string? key,legacy;
        try
        {
            (key,legacy)=await Task.Run(()=>(session!.WebRemovalProfile(token,code),
                session!.WebRemovalProfile(token,code,legacy:true)));
        }
        catch(Exception) { return JsonSerializer.Serialize(new {id,error="暂时无法核对网页登录，未更改账号。请稍后重试。"}); }
        var reply=await Task.Run(()=>session!.Dispatch(json));
        using var result=JsonDocument.Parse(reply);
        if(key!=null && result.RootElement.TryGetProperty("result",out _))
        {
            try
            {
                ChromeChat.Profiles().Forget(key);
                if(legacy!=null)new WebChatProfiles().Forget(legacy);
            }
            catch(Exception) { window.Title=Title+" · 请在手机上解除对应的网页版关联"; }
        }
        return reply;
    }
}
