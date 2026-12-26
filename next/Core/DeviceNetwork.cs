using System.Runtime.InteropServices;

namespace Nexus;

// Only the short-lived WhatsApp helper inherits these settings. Never write them
// to the desktop environment, a workspace, logs or command line arguments.
internal static class DeviceNetwork
{
    // Returns the route that these settings select, to notice a later switch of VPN or proxy.
    internal static string Configure(IDictionary<string,string?> env,bool native,
        Func<(string? Servers,string? Bypass)>? readSettings=null)
    {
        Apply(env,native,readSettings);
        return string.Join('\n',new[]{"https_proxy","HTTPS_PROXY","no_proxy","NO_PROXY"}
            .Select(key=>env.TryGetValue(key,out var value)?value:""));
    }

    internal static string Current(bool native)=>Configure(new System.Diagnostics.ProcessStartInfo().Environment,native);

    static void Apply(IDictionary<string,string?> env,bool native,Func<(string? Servers,string? Bypass)>? readSettings)
    {
        foreach(var key in env.Keys.Where(k=>k.StartsWith("NODE_",StringComparison.OrdinalIgnoreCase)).ToArray())
            env.Remove(key);
        env.Remove("SSLKEYLOGFILE");
        if(!native)
        {
            // The socket has an explicit agent. SDK fetches (history, media and
            // portraits) use the bundled Node runtime's global dispatcher.
            env["NODE_USE_SYSTEM_CA"]="1";
            env["NODE_USE_ENV_PROXY"]="1";
        }
        string? Read(string key)=>env.TryGetValue(key,out var value)&&!string.IsNullOrWhiteSpace(value)?value:null;
        if((Read("https_proxy")??Read("HTTPS_PROXY"))!=null)return;
        var (servers,bypass)=readSettings!=null?readSettings():WindowsSettings();
        if(HttpsProxy(servers) is not { } proxy)return;
        env["HTTPS_PROXY"]=proxy;
        if(string.IsNullOrWhiteSpace(bypass))return;

        // Both runtimes support hostnames, *.domain and * in NO_PROXY. Windows
        // <local> denotes dotless intranet names, never WhatsApp service hosts.
        var extra=bypass.Split([';',' ',',','\t'],StringSplitOptions.RemoveEmptyEntries)
            .Where(s=>s=="*" || Uri.CheckHostName(s.StartsWith("*.")?s[2..]:s)!=UriHostNameType.Unknown);
        var current=Read("no_proxy")??Read("NO_PROXY");
        string merged=string.Join(',',extra.Prepend(current).Where(x=>x!=null));
        if(merged.Length==0)return;
        if(env.ContainsKey("no_proxy"))env["no_proxy"]=merged;
        env["NO_PROXY"]=merged;
    }

    // For the self-check only. Repeats Configure on a copy of the environment and names the
    // source of the result. Addresses stay inside this process.
    internal static (string Kind,Uri? Proxy) Route(bool native,string host,IDictionary<string,string?>? environment=null,
        Func<(string? Servers,string? Bypass,bool Script,bool Detect)>? readSettings=null)
    {
        var env=environment??Environment.GetEnvironmentVariables().Cast<System.Collections.DictionaryEntry>()
            .ToDictionary(e=>(string)e.Key,e=>(string?)e.Value,OperatingSystem.IsWindows()?StringComparer.OrdinalIgnoreCase:StringComparer.Ordinal);
        string? Read(string key)=>env.TryGetValue(key,out var value)&&!string.IsNullOrWhiteSpace(value)?value:null;
        bool own=(Read("https_proxy")??Read("HTTPS_PROXY"))!=null;
        var settings=own?default:readSettings!=null?readSettings():ReadWindows();
        Configure(env,native,()=>(settings.Servers,settings.Bypass));
        if((Read("https_proxy")??Read("HTTPS_PROXY")) is not { } address)
            return (!string.IsNullOrWhiteSpace(settings.Servers)?"invalid":settings.Script?"pac":settings.Detect?"auto":"none",null);
        var skip=(Read("no_proxy")??Read("NO_PROXY")??"").Split([',',' '],StringSplitOptions.RemoveEmptyEntries);
        if(skip.Any(s=>s=="*" || host.Equals(s.TrimStart('*').TrimStart('.'),StringComparison.OrdinalIgnoreCase) ||
            host.EndsWith("."+s.TrimStart('*').TrimStart('.'),StringComparison.OrdinalIgnoreCase)))return ("bypass",null);
        if(!address.Contains("://"))address="http://"+address;
        return Uri.TryCreate(address,UriKind.Absolute,out var proxy) && proxy.Scheme is "http" or "https"
            ?(own?"environment":"manual",proxy):("invalid",null);
    }

    static string? HttpsProxy(string? servers)
    {
        if(string.IsNullOrWhiteSpace(servers))return null;
        var entries=servers.Split([';',' ','\t'],StringSplitOptions.RemoveEmptyEntries);
        var address=entries.FirstOrDefault(e=>e.StartsWith("https=",StringComparison.OrdinalIgnoreCase))?[6..]
            ??entries.FirstOrDefault(e=>!e.Contains('='));
        if(string.IsNullOrEmpty(address))return null;
        // "https=host:port" is an HTTP CONNECT proxy for HTTPS destinations.
        if(!address.Contains("://"))address="http://"+address;
        if(!Uri.TryCreate(address,UriKind.Absolute,out var uri)||uri.Scheme is not ("https" or "http")||
            uri.UserInfo!=""||uri.PathAndQuery!="/"||uri.Fragment!=""||uri.Port==0)return null;
        return uri.GetLeftPart(UriPartial.Authority);
    }

    // Read fixed Windows Internet Options at each launch. Do not run PAC scripts
    // or apply a single URL's auto-detected route to unrelated media hosts.
    static (string? Servers,string? Bypass) WindowsSettings()
    {
        var settings=ReadWindows();
        return (settings.Servers,settings.Bypass);
    }

    static (string? Servers,string? Bypass,bool Script,bool Detect) ReadWindows()
    {
        if(!OperatingSystem.IsWindows()||!WinHttpGetIEProxyConfigForCurrentUser(out var settings))return default;
        try {return (Marshal.PtrToStringUni(settings.Proxy),Marshal.PtrToStringUni(settings.Bypass),settings.AutoConfigUrl!=0,settings.AutoDetect!=0);}
        finally
        {
            if(settings.AutoConfigUrl!=0)GlobalFree(settings.AutoConfigUrl);
            if(settings.Proxy!=0)GlobalFree(settings.Proxy);
            if(settings.Bypass!=0)GlobalFree(settings.Bypass);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ProxySettings
    {
        internal int AutoDetect;
        internal nint AutoConfigUrl,Proxy,Bypass;
    }

    [DllImport("winhttp.dll",ExactSpelling=true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    static extern bool WinHttpGetIEProxyConfigForCurrentUser(out ProxySettings settings);

    [DllImport("kernel32.dll",ExactSpelling=true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    static extern nint GlobalFree(nint memory);
}
