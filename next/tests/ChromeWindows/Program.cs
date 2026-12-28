using Nexus.Windows;

if (OperatingSystem.IsWindows() && args is ["--test-forward",var key] && Guid.TryParseExact(key,"N",out var id))
{
    await NativeBridgeTests.ForwardAsync(id);
    return;
}

static void Check(bool ok,string detail)
{
    if (!ok) throw new InvalidOperationException(detail);
}

static void CacheCheck(WebChatProfiles store,string key,string slot)
{
    string Fixture(string subpath)
    {
        string path=Path.Combine(slot,subpath);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path,"fixture");
        return path;
    }
    string cache=Fixture(@"Default\Cache\Cache_Data\abcdef0123456789_0");
    string code=Fixture(@"Default\Code Cache\js\abcdef0123456789_1");
    string[] protectedFiles=[
        Fixture(@"Default\Network\Cookies"), Fixture(@"Default\IndexedDB\abcdef0123456789_0"),
        Fixture(@"Default\Service Worker\CacheStorage\abcdef0123456789_0"),
        Fixture(@"EBWebView\Default\Cache\Cache_Data\abcdef0123456789_0"),
        Fixture(@"Default\Local Storage\leveldb\abcdef0123456789_0")];
    var bindings=new Dictionary<string,string>{{"sample",key}};
    bool Valid(string a,string k)=>bindings.GetValueOrDefault(a)==k;
    var preview=store.Scan(bindings,Valid,default);
    Check(preview.Count==2 && store.Clear(preview,Valid,default).Count==2,"Chrome cache allowlist");
    Check(!File.Exists(cache)&&!File.Exists(code)&&protectedFiles.All(File.Exists),"unexpected deletion");
}

static async Task SmokeAsync(string first,string second)
{
    var chrome=ChromeWindow.Executable();
    ChromeWindow Blank(string folder)
    {
        var start=ChromeWindow.Arguments(chrome,folder);
        Check(start.ArgumentList.Remove("--app=https://web.whatsapp.com/"),"unexpected launch URL");
        start.ArgumentList.Add("--app=about:blank");
        start.ArgumentList.Add("--disable-background-networking");
        Check(start.ArgumentList.All(arg=>!arg.Contains("whatsapp")),"live page forbidden");
        return new(start);
    }
    var one=Blank(first);
    var two=Blank(second);
    try
    {
        await Task.WhenAll(one.LaunchAsync(default),two.LaunchAsync(default));
        await Task.Delay(750);
        Check(one.Alive && two.Alive && one.ProcessId!=two.ProcessId,"profiles did not separate");
        Check(!one.Displayed && !two.Displayed,"unexpected active window");
        Check(!one.Matches(two.ProcessId!.Value),"wrong native messaging parent");
        using var firstProcess=System.Diagnostics.Process.GetProcessById(one.ProcessId!.Value);
        using var secondProcess=System.Diagnostics.Process.GetProcessById(two.ProcessId!.Value);
        _=firstProcess.Handle;
        _=secondProcess.Handle;
        foreach (string folder in new[]{first,second})
            Check(File.Exists(Path.Combine(folder,"Local State")),"Chrome used an unexpected user data directory");
        await one.CloseAsync();
        Check(firstProcess.WaitForExit(1500) && !secondProcess.HasExited && !one.Alive && two.Alive,
            "wrong browser closed");
        await two.CloseAsync();
        Check(secondProcess.WaitForExit(1500),"managed second browser still running");
        Console.WriteLine($"Blank Chrome processes exited with {firstProcess.ExitCode}/{secondProcess.ExitCode}.");
    }
    finally { await Task.WhenAll(one.CloseAsync(),two.CloseAsync()); }
    Check(!one.Alive && !two.Alive,"managed process remained open");
    Console.WriteLine("Two isolated blank Chrome profiles launched, stayed hidden and closed independently.");
}

var temp=Directory.CreateTempSubdirectory("nexus chrome fixture ");
try
{
    string root=Path.Combine(temp.FullName,"profiles");
    var store=new WebChatProfiles(root,chrome:true);
    string keyA=new('A',64),keyB=new('B',64);
    string first=store.Open(keyA),second=store.Open(keyB);
    var command=ChromeWindow.Arguments("chrome.exe",first);
    Check(command.WindowStyle==System.Diagnostics.ProcessWindowStyle.Hidden && !command.UseShellExecute,"unsafe launcher");
    Check(command.ArgumentList.Count(x=>x.StartsWith("--user-data-dir="))==1 &&
        command.ArgumentList.Contains("--user-data-dir="+first) &&
        command.ArgumentList.Contains("--app=https://web.whatsapp.com/"),"profile and fixed target");
    Check(command.ArgumentList.All(x=>!x.Contains("remote-debugging") && !x.Contains("no-sandbox")),"unsafe switches");
    store.SetPaused(keyA,true);
    store=new WebChatProfiles(root,chrome:true);
    Check(store.Paused(keyA) && !store.Paused(keyB),"manual close not persisted per profile");
    store.SetPaused(keyA,false);
    Check(!store.Paused(keyA) && store.Open(keyA)==first,"reopen lost login slot");
    File.WriteAllText(Path.Combine(first,"Default"),"unexpected file");
    try { store.Open(keyA); throw new Exception("wrong profile type accepted"); }
    catch (InvalidDataException) { }
    File.Delete(Path.Combine(first,"Default"));
    store.SetPaused(keyA,true);
    store.Forget(keyA);
    Check(!store.Paused(keyA) && store.Open(keyA)!=first && store.Open(keyB)==second,"manual close leaked after rebind");
    Check(SpinWait.SpinUntil(()=>!Directory.Exists(first),5000),"slot not reclaimed");
    if (OperatingSystem.IsWindows())
    {
        await NativeBridgeTests.RunAsync();
        CacheCheck(store,keyA,store.Open(keyA));
        if (args is ["--smoke-chrome"]) await SmokeAsync(store.Open(new string('C',64)),second);
    }
    Console.WriteLine("Chrome launch policy, account isolation, persistent pause and protected cache checks passed.");
}
finally
{
    for (int attempt=0;;attempt++)
    {
        try { temp.Delete(recursive:true); break; }
        catch (IOException) when (attempt<10) { await Task.Delay(250); }
    }
}
