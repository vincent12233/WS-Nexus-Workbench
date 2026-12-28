using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Site = Nexus.Windows.WebChatSessions<Nexus.Windows.ChromeWindow>.Site;

namespace Nexus.Windows;

// This host manages independent Chrome windows. WebView2 only supplies the
// offline workspace's coordinate system; WhatsApp never navigates that view.
internal sealed class ChromeChat
{
    readonly WebView2 workspace;
    readonly Window owner;
    readonly Func<string,string,Task> report;
    readonly Action<string> dropLink;
    readonly Lazy<WebChatProfiles> profiles = new(() => new WebChatProfiles(
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "WSNexus-Next","WhatsAppChrome"),chrome:true));
    internal WebChatProfiles CacheStore => profiles.Value;
    readonly DispatcherTimer timer = new() {Interval=TimeSpan.FromSeconds(1)};
    readonly WebChatSessions<ChromeWindow> sites = new(page=>page.Hide(),_=>{});
    readonly Dictionary<string,Task> closing = new();
    Func<string[],IReadOnlyDictionary<string,string>>? verify;
    uint lastInput;
    int ticks;
    bool checking, cleanupPending, minimized;
    string mode = "";
    (double X,double Y,double Width,double Height)? split;
    internal long LayoutVersion { get; private set; }

    internal ChromeChat(WebView2 workspace, Window owner, Func<string,string,Task> report, Action<string> dropLink)
    {
        this.workspace=workspace;
        this.owner=owner;
        this.report=report;
        this.dropLink=dropLink;
        workspace.SizeChanged+=(_,_)=>{ Hide(); RequestLayout(); };
        timer.Tick+=(_,_)=>Tick();
    }

    internal bool Saved(string key) => !cleanupPending && CacheStore.HasProfile(key);
    internal bool Paused(string key) => !cleanupPending && CacheStore.Paused(key);
    internal bool Matches(string key,string view) => sites.Matches(key,view);
    internal string? SelectedView(int pid) => sites.Visible is {Loaded:true} site &&
        site.Page.Matches(pid) ? site.View : null;

    internal void Open(string account,string key,string view,bool background,
        Func<string[],IReadOnlyDictionary<string,string>> bindings)
    {
        if (sites.Matches(key,view)) return;
        if (cleanupPending) ForgetAll();
        if (background && (!Saved(key) || Paused(key)))
            throw new ChromeLaunchException("该账号已手动关闭或尚未登录，请在账号栏主动打开。");
        if (sites.Find(view)!=null || sites.Snapshot().Any(s=>s.Account==account || s.Key==key))
            throw new ChromeLaunchException("该账号的 Chrome 窗口已打开。");
        string executable=ChromeWindow.Executable();
        CacheStore.PageActive(key,true);
        try
        {
            string folder=CacheStore.Open(key);
            if (!background) CacheStore.SetPaused(key,false);
            sites.Add(account,key,view,new ChromeWindow(ChromeWindow.Arguments(executable,folder)),folder);
        }
        catch { CacheStore.PageActive(key,false); throw; }
        verify=bindings;
        timer.Start();
        Pump();
    }

    void Pump()
    {
        while (sites.TakeStart() is {} site) _=LaunchAsync(site);
    }

    async Task LaunchAsync(Site site)
    {
        var token=site.Lifetime.Token;
        try
        {
            // A reload must not hand off a URL to a previous process that
            // is still flushing its profile or handling WM_CLOSE.
            if (closing.TryGetValue(site.Key,out var previous)) await previous.WaitAsync(token);
            token.ThrowIfCancellationRequested();
            await site.Page.LaunchAsync(token);
            if (!sites.Live(site)) return;
            site.FirstLoad.TrySetResult();
            _=report(site.View,"ready"); // readiness of the window, not a login or delivery receipt
        }
        catch (Exception) { if (sites.Live(site)) Remove(site,"failed"); }
        finally { sites.Started(site); Pump(); }
    }

    void Tick()
    {
        foreach (var site in sites.Snapshot())
        {
            if (!site.Loaded) continue;
            if (site.Page.Alive)
            {
                if ((site!=sites.Visible || minimized) && site.Page.Displayed) site.Page.Hide();
                if (site==sites.Visible && site.Page.ProcessId is {} pid && !site.Page.Matches(pid))
                    dropLink(site.View);
                continue;
            }
            bool failed=site.Page.Crashed;
            if (!failed)
            {
                try { CacheStore.SetPaused(site.Key,true); }
                catch (Exception) { failed=true; }
            }
            Remove(site,failed?"failed":"closed");
        }
        uint input=ChromeWindow.LastInput();
        if (lastInput!=0 && input!=0 && input!=lastInput && sites.Visible is {Loaded:true} current && current.Page.Active)
            _=report(current.View,"activity");
        lastInput=input;
        if (++ticks>=10) { ticks=0; _=CheckSessionsAsync(); }
    }

    // The offline UI may be throttled in the tray. Check binding generations
    // on a native timer as well, and never apply a result to replacement views.
    async Task CheckSessionsAsync()
    {
        if (checking || verify is not {} check) return;
        checking=true;
        try
        {
            var snapshot=sites.Snapshot();
            IReadOnlyDictionary<string,string>? valid=null;
            try { valid=await Task.Run(()=>check(snapshot.Select(s=>s.Account).ToArray())); }
            catch (Exception) { /* An unverifiable session cannot keep a chat window open. */ }
            foreach (var site in snapshot)
                if (sites.Live(site) && !site.Authorized(valid)) Remove(site,"closed");
        }
        finally { checking=false; }
    }

    void Remove(Site site,string? state=null)
    {
        if (!sites.Live(site)) return;
        sites.Remove(site);
        var stopped=site.Page.CloseAsync();
        dropLink(site.View);
        if (closing.TryGetValue(site.Key,out var previous) && !previous.IsCompleted)
            stopped=Task.WhenAll(previous,stopped);
        closing[site.Key]=stopped;
        CacheStore.PageActive(site.Key,false);
        if (sites.Count==0)
        {
            timer.Stop();
            verify=null;
            lastInput=0;
        }
        if (state!=null) _=report(site.View,state);
    }

    internal void CloseView(string view,bool notify=false,bool manual=false)
    {
        if (sites.Find(view) is not {} site) return;
        try { if (manual) CacheStore.SetPaused(site.Key,true); }
        finally { Remove(site,notify?"closed":null); }
    }

    internal void CloseAccount(string account)
    {
        foreach (var site in sites.Snapshot().Where(s=>s.Account==account)) Remove(site,"closed");
    }

    internal void Close()
    {
        LayoutVersion++;
        foreach (var site in sites.Snapshot()) Remove(site);
    }

    internal Task FinishClosingAsync() => Task.WhenAll(closing.Values);

    internal void Forget(string key,string? legacy)
    {
        foreach (var site in sites.Snapshot().Where(s=>s.Key==key)) Remove(site,"closed");
        CacheStore.Forget(key);
        if (legacy!=null) new WebChatProfiles().Forget(legacy); // no copying browser credentials between profiles
    }

    internal void ForgetAll()
    {
        Close();
        cleanupPending=true;
        CacheStore.ForgetAll();
        new WebChatProfiles().ForgetAll();
        cleanupPending=false;
    }

    internal void Hide()
    {
        LayoutVersion++;
        if (sites.Visible is {} current) dropLink(current.View);
        sites.Hide();
        mode="";
        split=null;
    }

    internal void RequestLayout()
    {
        if (sites.Count!=0) _=report("","layout");
    }

    bool Minimized => owner.AppWindow.Presenter is OverlappedPresenter {State:OverlappedPresenterState.Minimized};
    internal void OwnerMoved()
    {
        minimized=Minimized;
        if (!owner.AppWindow.IsVisible || minimized)
        {
            if (sites.Visible is {} visibleSite)
            {
                dropLink(visibleSite.View);
                visibleSite.Page.Hide();
            }
            return;
        }
        if (mode=="split" && sites.Visible is {Loaded:true} site && split is {} bounds)
            PlaceSplit(site.Page,bounds);
        else if (sites.Visible is {Loaded:true} visible && !visible.Page.Displayed) RequestLayout();
    }

    internal void RaiseSplit()
    {
        // Reassert the chat above its sibling workspace only. Never create a
        // system-wide always-on-top window or force keyboard focus into Chrome.
        if (minimized && !Minimized) OwnerMoved();
        if (mode=="split" && !Minimized) sites.Visible?.Page.Raise();
    }

    internal bool Place(string view,JsonElement args)
    {
        if (sites.Find(view) is not {} site || Minimized) return false;
        minimized=false;
        var next=args.TryGetProperty("mode",out var layout) && layout.ValueKind==JsonValueKind.String
            ?layout.GetString():"split";
        if (next is not ("split" or "float" or "pure" or "second")) return false;
        var bounds=WebChatPolicy.Bounds(args,workspace.ActualWidth,workspace.ActualHeight);
        if (next=="split" && bounds==null)
        {
            if (site==sites.Visible) Hide();
            return false;
        }
        bool same=sites.Visible==site && mode==next;
        if (sites.Visible is {} previous && previous!=site) dropLink(previous.View);
        if (!sites.Select(site)) return false;
        mode=next;
        split=bounds;
        Pump();
        if (!sites.Live(site)) return false;
        if (!site.Loaded) return true; // ready triggers fresh placement after initial layout
        if (mode=="split") return PlaceSplit(site.Page,bounds!.Value);
        if (same && site.Page.Displayed) return true;
        if (mode=="pure") return site.Page.Place(0,0,0,0,maximize:true);
        var here=DisplayArea.GetFromWindowId(owner.AppWindow.Id,DisplayAreaFallback.Primary);
        var other=mode=="second"?DisplayArea.FindAll().FirstOrDefault(d=>!d.DisplayId.Equals(here.DisplayId)):null;
        var work=(other??here).WorkArea;
        if (other!=null) return site.Page.Place(work.X,work.Y,work.Width,work.Height);
        return site.Page.Place(work.X+work.Width/8,work.Y+work.Height/8,work.Width*3/4,work.Height*3/4);
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Point { public int X,Y; }
    [DllImport("user32.dll")] static extern bool ClientToScreen(nint hwnd,ref Point point);

    bool PlaceSplit(ChromeWindow window,(double X,double Y,double Width,double Height) bounds)
    {
        var origin=new Point();
        if (!ClientToScreen(WinRT.Interop.WindowNative.GetWindowHandle(owner),ref origin)) return false;
        double scale=workspace.XamlRoot?.RasterizationScale??1;
        return window.Place(origin.X+(int)Math.Ceiling(bounds.X*scale),
            origin.Y+(int)Math.Ceiling(bounds.Y*scale),(int)(bounds.Width*scale),(int)(bounds.Height*scale));
    }

    internal object MemorySample()
    {
        var pages=sites.Snapshot();
        var ids=new HashSet<int>();
        bool partial=pages.Length!=0; // Chrome renderers and other browser profiles are intentionally not enumerated
        foreach (var site in pages)
            if (site.Page.ProcessId is {} id) ids.Add(id);
        try
        {
            foreach (var info in workspace.CoreWebView2.Environment.GetProcessInfos())
                if (info.ProcessId>0) ids.Add((int)info.ProcessId);
        }
        catch (Exception) { partial=true; }
        long browserBytes=0;
        foreach (int id in ids)
        {
            try { using var process=Process.GetProcessById(id); browserBytes+=process.WorkingSet64; }
            catch (Exception) { partial=true; }
        }
        using var host=Process.GetCurrentProcess();
        return new {hostBytes=host.WorkingSet64,browserBytes,partial,pages=pages.Length,
            reduced=0,at=DateTime.Now.ToString("HH:mm:ss")};
    }
}
