using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace Nexus.Windows;

internal sealed class ChromeLaunchException(string message) : InvalidOperationException(message);

// A dedicated browser process, never a window found by title or a process
// obtained by name. Keep the original handle alive until shutdown completes.
internal sealed class ChromeWindow(ProcessStartInfo start)
{
    Process? browser;
    SafeFileHandle? lifetime;
    nint handle;
    Task? shutdown;
    readonly HashSet<nint> additional = [];

    internal static string Executable()
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        foreach (var hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
        foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
        {
            using var root = RegistryKey.OpenBaseKey(hive, view);
            using var policy = root.OpenSubKey(@"SOFTWARE\Policies\Google\Chrome");
            if (policy?.GetValue("UserDataDir") != null)
                throw new ChromeLaunchException("Chrome 策略锁定了用户数据目录，无法隔离账号。请联系管理员。");
        }
        foreach (var root in new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86,
            Environment.SpecialFolder.LocalApplicationData })
        {
            var path = Path.Combine(Environment.GetFolderPath(root),"Google","Chrome","Application","chrome.exe");
            if (Path.IsPathFullyQualified(path) && File.Exists(path) &&
                FileVersionInfo.GetVersionInfo(path).ProductName == "Google Chrome")
                return path;
        }
        throw new ChromeLaunchException("未找到 Google Chrome，请安装桌面版 Google Chrome 后重试。");
    }

    // The caller supplies a native-owned slot only. Neither path nor URL
    // can be chosen by the web page, extension or shared UI.
    internal static ProcessStartInfo Arguments(string executable, string folder) => new(executable)
    {
        UseShellExecute = false, WindowStyle = ProcessWindowStyle.Hidden,
        ArgumentList = {
            "--user-data-dir=" + folder, "--profile-directory=Default", "--no-first-run",
            "--no-default-browser-check", "--disable-background-mode", "--disable-sync",
            "--start-minimized", "--app=" + WebChatPolicy.Home
        }
    };

    internal async Task LaunchAsync(CancellationToken cancelled)
    {
        cancelled.ThrowIfCancellationRequested();
        lifetime = CreateJobObjectW(0,null);
        // Kill only this browser on abnormal host termination, never unrelated
        // applications opened through an external link or a download.
        var limits = new JobLimits { Flags = 0x2000 | 0x1000 }; // KILL_ON_JOB_CLOSE | SILENT_BREAKAWAY_OK
        if (lifetime.IsInvalid || !SetInformationJobObject(lifetime,9,ref limits,Marshal.SizeOf<JobLimits>()))
            throw new IOException();
        browser = Process.Start(start) ?? throw new IOException();
        if (!AssignProcessToJobObject(lifetime,browser.SafeHandle)) throw new IOException();
        long until = Environment.TickCount64 + 45_000;
        while (Environment.TickCount64 < until && !browser.HasExited)
        {
            cancelled.ThrowIfCancellationRequested();
            handle = Windows().FirstOrDefault(BrowserFrame);
            if (Alive)
            {
                // Chrome can issue its own ShowWindow after creating a hidden
                // frame. Drain that initial sequence before accepting web.place.
                for (int i=0;i<12 && Alive;i++)
                {
                    Hide();
                    await Task.Delay(40,cancelled);
                }
                if (Alive && !Displayed) return;
            }
            await Task.Delay(100,cancelled);
        }
        throw new IOException();
    }

    bool Owns(nint window) => window != 0 && browser != null &&
        GetWindowThreadProcessId(window,out int pid) != 0 && pid == browser.Id && !browser.HasExited;

    static bool BrowserFrame(nint hwnd)
    {
        var name = new StringBuilder(64);
        return GetWindow(hwnd,4) == 0 && GetClassNameW(hwnd,name,name.Capacity)>0 &&
            name.ToString()=="Chrome_WidgetWin_1";
    }

    List<nint> Windows()
    {
        List<nint> result = [];
        EnumWindows((hwnd,_) =>
        {
            if (Owns(hwnd)) result.Add(hwnd);
            return true;
        },0);
        return result;
    }

    internal bool Alive => Owns(handle);
    internal bool Crashed => browser is {HasExited:true,ExitCode:not 0};
    internal bool Active => Alive && GetForegroundWindow() == handle;
    internal bool Displayed => Alive && IsWindowVisible(handle) && !IsIconic(handle);
    // The extension's parent process identifies the profile, not an individual
    // tab. A second visible browser window makes customer following ambiguous.
    internal bool Matches(int pid) => Displayed && browser!.Id == pid &&
        !Windows().Any(h=>h!=handle && BrowserFrame(h) && IsWindowVisible(h));
    internal int? ProcessId => Alive ? browser!.Id : null;

    internal void Hide()
    {
        if (!Alive) return;
        ShowWindowAsync(handle,0);
        foreach (var hwnd in Windows())
        {
            if (hwnd==handle || !IsWindowVisible(hwnd) || !Owns(hwnd)) continue;
            if (BrowserFrame(hwnd)) additional.Add(hwnd);
            ShowWindowAsync(hwnd,0);
        }
    }

    const uint NoFocus = 0x4000 | 0x200 | 0x10; // async, no owner Z-order change, no activation
    internal void Raise()
    {
        if (Displayed) SetWindowPos(handle,0,0,0,0,0,NoFocus | 0x03);
    }

    internal bool Place(int x,int y,int width,int height,bool maximize=false)
    {
        if (!Alive) return false;
        foreach (var other in additional)
            if (Owns(other) && BrowserFrame(other)) ShowWindowAsync(other,4);
        additional.Clear();
        if (maximize) return ShowWindowAsync(handle,3);
        if (IsIconic(handle) || IsZoomed(handle)) ShowWindowAsync(handle,4); // restore without stealing focus
        return SetWindowPos(handle,0,x,y,width,height,NoFocus | 0x40);
    }

    internal Task CloseAsync() => shutdown ??= StopAsync();

    async Task StopAsync()
    {
        try
        {
            if (browser == null || browser.HasExited) return;
            // A download confirmation, Ctrl+N, or a browser still starting
            // can create more windows after the first WM_CLOSE. Keep hiding
            // those too, but give Chrome time to flush its cookie store.
            var sent = new HashSet<nint>();
            var exited = browser.WaitForExitAsync();
            long until = Environment.TickCount64 + 10_000;
            while (!browser.HasExited && Environment.TickCount64 < until)
            {
                foreach (var hwnd in Windows())
                {
                    if (!Owns(hwnd)) continue;
                    if (IsWindowVisible(hwnd)) ShowWindowAsync(hwnd,0);
                    if (BrowserFrame(hwnd) && sent.Add(hwnd) && Owns(hwnd)) PostMessageW(hwnd,0x10,0,0);
                }
                await Task.WhenAny(exited,Task.Delay(100));
            }
            if (!browser.HasExited)
            {
                browser.Kill(entireProcessTree:false);
                await Task.WhenAny(exited,Task.Delay(1000));
            }
        }
        catch (Exception e) when (e is InvalidOperationException or System.ComponentModel.Win32Exception)
        {
            // An exiting browser may have already released all its handles.
        }
        finally
        {
            lifetime?.Dispose();
            browser?.Dispose();
            browser = null;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Input { public uint Size, Time; }
    internal static uint LastInput()
    {
        var input = new Input { Size=(uint)Marshal.SizeOf<Input>() };
        return GetLastInputInfo(ref input) ? input.Time : 0;
    }
    internal static bool CacheIdle()
    {
        uint t = LastInput();
        return t != 0 && unchecked((uint)Environment.TickCount64 - t) >= 120_000;
    }

    // The Windows desktop build is x64. JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    // has a 64-byte basic block, 48 bytes of I/O counters and four SIZE_Ts.
    [StructLayout(LayoutKind.Explicit, Size=144)]
    struct JobLimits { [FieldOffset(16)] public uint Flags; }

    delegate bool WindowCallback(nint window,nint data);
    [DllImport("kernel32.dll",ExactSpelling=true)] static extern SafeFileHandle CreateJobObjectW(nint attributes,string? name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(SafeFileHandle job,int info,ref JobLimits value,int size);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(SafeFileHandle job,SafeProcessHandle process);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback,nint data);
    [DllImport("user32.dll")] static extern nint GetWindow(nint h,uint command);
    [DllImport("user32.dll",ExactSpelling=true)] static extern bool PostMessageW(nint hwnd,uint msg,nint w,nint l);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern int GetClassNameW(nint hwnd,StringBuilder name,int size);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(nint h,out int pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(nint hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(nint hwnd);
    [DllImport("user32.dll")] static extern bool IsZoomed(nint hwnd);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(nint hwnd,int mode);
    [DllImport("user32.dll")] static extern bool SetWindowPos(nint h,nint after,int x,int y,int width,int height,uint flags);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Input input);
    [DllImport("user32.dll")] static extern nint GetForegroundWindow();
}
