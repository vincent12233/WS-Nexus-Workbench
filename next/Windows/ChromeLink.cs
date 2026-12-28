using System.Buffers.Binary;
using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;

namespace Nexus.Windows;

// Chrome starts another copy of the exe in stdio mode. It has no workspace,
// no database handle, and no methods for executing commands supplied by a page.
internal static class ChromeNativeMain
{
    internal const string Origin="chrome-extension://eghphphhdemjipamcnfljejgklmblncm/";
    internal const string Name="com.wsnexus.customer";
    internal static string Pipe=>"WSNexus.ChromeContext."+WindowsIdentity.GetCurrent().User!.Value;
    [DllImport("kernel32.dll")]
    internal static extern bool GetNamedPipeClientProcessId(SafePipeHandle handle,out int pid);
    [DllImport("kernel32.dll")]
    static extern bool GetNamedPipeServerProcessId(SafePipeHandle handle,out int pid);
    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(IntPtr handle,int type,out BasicInfo info,int size,out int length);
    [StructLayout(LayoutKind.Sequential)]
    struct BasicInfo { public IntPtr Reserved,Peb,Reserved2,Reserved3,Id,Parent; }

    internal static bool SameProgram(Process process)=>string.Equals(process.MainModule?.FileName,
        Environment.ProcessPath,StringComparison.OrdinalIgnoreCase);
    internal static Process Parent(Process child)
    {
        if(NtQueryInformationProcess(child.Handle,0,out var info,Marshal.SizeOf<BasicInfo>(),out _)!=0)
            throw new InvalidDataException();
        return Process.GetProcessById(info.Parent.ToInt32());
    }
    internal static int ChromeParent(int pid)
    {
        using var child=Process.GetProcessById(pid);
        if(!SameProgram(child))return 0;
        using var parent=Parent(child);
        if(parent.StartTime>child.StartTime)return 0;
        if(parent.ProcessName.Equals("chrome",StringComparison.OrdinalIgnoreCase))return parent.Id;
        // Depending on browser policy, Windows may start the host via cmd.exe.
        if(!parent.ProcessName.Equals("cmd",StringComparison.OrdinalIgnoreCase))return 0;
        using var browser=Parent(parent);
        return browser.StartTime<=parent.StartTime&&browser.ProcessName.Equals("chrome",StringComparison.OrdinalIgnoreCase)?browser.Id:0;
    }
    internal static async Task<string> ReadAsync(Stream input,CancellationToken token)
    {
        var size=new byte[4];
        await input.ReadExactlyAsync(size,token);
        int count=BinaryPrimitives.ReadInt32LittleEndian(size);
        if(count is <1 or >128)throw new InvalidDataException();
        var body=new byte[count];
        await input.ReadExactlyAsync(body,token);
        using var doc=JsonDocument.Parse(body,new JsonDocumentOptions{MaxDepth=2,AllowDuplicateProperties=false});
        var value=doc.RootElement;
        if(value.ValueKind!=JsonValueKind.Object||value.EnumerateObject().Count()!=1||
           !value.TryGetProperty("phone",out var field)||field.GetString() is not string phone||
           (phone.Length!=0 && (phone.Length is <8 or >16 || phone[0]!='+'||phone[1]=='0'||!phone[1..].All(char.IsAsciiDigit))))
            throw new InvalidDataException();
        return phone;
    }
    internal static bool TryHandle(string[] args)
    {
        if(args.Length==0||!args[0].StartsWith("chrome-extension://",StringComparison.Ordinal))return false;
        if(args[0]!=Origin||args.Length>2||args.Length==2&&!args[1].StartsWith("--parent-window=",StringComparison.Ordinal)||
           Environment.GetEnvironmentVariable("WSNEXUS_QA_ONLY")=="1")return true;
        try
        {
            using var input=Console.OpenStandardInput();
            Forward(input,Pipe).GetAwaiter().GetResult();
        }
        catch(EndOfStreamException) { }
        catch(Exception) { Environment.ExitCode=1; }
        return true;
    }
    internal static async Task Forward(Stream input,string pipeName)
    {
        using var pipe=new NamedPipeClientStream(".",pipeName,PipeDirection.Out,PipeOptions.Asynchronous|PipeOptions.CurrentUserOnly);
        await pipe.ConnectAsync(2000);
        if(!GetNamedPipeServerProcessId(pipe.SafePipeHandle,out int pid))return;
        using var process=Process.GetProcessById(pid);
        if(!SameProgram(process))return;
        while(true)
        {
            string phone=await ReadAsync(input,CancellationToken.None);
            var body=JsonSerializer.SerializeToUtf8Bytes(new {phone});
            byte[] bytes=new byte[4+body.Length];
            BinaryPrimitives.WriteInt32LittleEndian(bytes,body.Length);
            body.CopyTo(bytes,4);
            await pipe.WriteAsync(bytes);
        }
    }
}

internal sealed partial class DesktopApp
{
    CancellationTokenSource? chromeLifetime;
    // Only a selected, managed Chrome process can supply a candidate. Never
    // accept account identifiers, paths, chat contents, or commands from it.
    readonly Dictionary<string,(string Phone,long Time,Guid Connection)> chromeContacts=[];
    string ChromeCandidate(string view)=>chromeContacts.TryGetValue(view,out var x)&&
        Environment.TickCount64-x.Time<9000?x.Phone:"";
    void DropChromeLink(string view)
    {
        if(chromeContacts.Remove(view))_=ClearChromeContext(view);
    }
    async Task ClearChromeContext(string view)
    {
        try { await OpenTargetAsync(JsonSerializer.Serialize(new {view,phone="",suspended=true}),"nexus-chrome-context"); }
        catch(Exception) { /* The workspace may have already navigated to the lock screen. */ }
    }
    void StopChromeLink()
    {
        chromeLifetime?.Cancel();
        chromeLifetime?.Dispose();
        chromeLifetime=null;
        chromeContacts.Clear();
    }
    const string HostKey=@"Software\Google\Chrome\NativeMessagingHosts\"+ChromeNativeMain.Name;
    static string LinkManifest=>Path.Combine(Environment.GetFolderPath(
        Environment.SpecialFolder.LocalApplicationData),"WSNexus-Next","ChromeLink","host.json");
    void UnregisterChromeLink()
    {
        using var key=Microsoft.Win32.Registry.CurrentUser.OpenSubKey(HostKey,true);
        if(key?.GetValue("") is string file && string.Equals(file,LinkManifest,StringComparison.OrdinalIgnoreCase))
            key.DeleteValue("",false);
        foreach(var view in chromeContacts.Keys.ToArray())DropChromeLink(view);
        StopChromeLink();
    }
    void RegisterChromeLink()
    {
        var root=Directory.CreateDirectory(Path.Combine(Environment.GetFolderPath(
            Environment.SpecialFolder.LocalApplicationData),"WSNexus-Next","ChromeLink"));
        if(root.Attributes.HasFlag(FileAttributes.ReparsePoint))throw new IOException();
        string file=Path.Combine(root.FullName,"host.json");
        string temporary=Path.Combine(root.FullName,Guid.NewGuid().ToString("N")+".tmp");
        using(var output=new FileStream(temporary,FileMode.CreateNew))
            JsonSerializer.Serialize(output,new {name=ChromeNativeMain.Name,description="WS Nexus 客户联动",
                path=Environment.ProcessPath,type="stdio",allowed_origins=new[]{ChromeNativeMain.Origin}});
        File.Move(temporary,file,true);
        using var key=Microsoft.Win32.Registry.CurrentUser.CreateSubKey(HostKey);
        key.SetValue("",file);
        StartChromeLink();
        if(chromeLifetime==null)throw new IOException();
    }

    void StartChromeLink()
    {
        if(chromeLifetime!=null)return;
        try
        {
            using var registration=Microsoft.Win32.Registry.CurrentUser.OpenSubKey(HostKey);
            if(registration?.GetValue("") is not string path ||
                !string.Equals(path,LinkManifest,StringComparison.OrdinalIgnoreCase))return;
            var listener=MakeListener(true);
            chromeLifetime=new CancellationTokenSource();
            _=ListenChrome(listener,chromeLifetime.Token);
        }
        catch(Exception) { /* Optional extension must never prevent unlock. */ }
    }
    static NamedPipeServerStream MakeListener(bool first)=>new(ChromeNativeMain.Pipe,PipeDirection.In,
        NamedPipeServerStream.MaxAllowedServerInstances,PipeTransmissionMode.Byte,
        PipeOptions.Asynchronous|PipeOptions.CurrentUserOnly|(first?PipeOptions.FirstPipeInstance:0));
    async Task ListenChrome(NamedPipeServerStream listener,CancellationToken token)
    {
        try
        {
            while(!token.IsCancellationRequested)
            {
                await listener.WaitForConnectionAsync(token);
                var connected=listener;
                listener=MakeListener(false);
                _=ReceiveChrome(connected,token);
            }
        }
        catch(Exception) { if(!token.IsCancellationRequested)StopChromeLink(); }
        finally { listener.Dispose(); }
    }
    async Task ReceiveChrome(NamedPipeServerStream client,CancellationToken token)
    {
        string? view=null;
        var connection=Guid.NewGuid();
        try
        {
            if(!ChromeNativeMain.GetNamedPipeClientProcessId(client.SafePipeHandle,out int pid))return;
            int chrome=ChromeNativeMain.ChromeParent(pid);
            if(chrome==0)return;
            while(!token.IsCancellationRequested)
            {
                using var expiry=CancellationTokenSource.CreateLinkedTokenSource(token);
                expiry.CancelAfter(TimeSpan.FromSeconds(10));
                string phone=await ChromeNativeMain.ReadAsync(client,expiry.Token);
                if(token.IsCancellationRequested)break;
                view=ChromeViewFor(chrome);
                if(view==null)continue;
                bool changed=!chromeContacts.TryGetValue(view,out var previous)||previous.Phone!=phone||
                    previous.Connection!=connection;
                chromeContacts[view]=(phone,Environment.TickCount64,connection);
                if(changed)await OpenTargetAsync(JsonSerializer.Serialize(new {view,phone}),"nexus-chrome-context");
            }
        }
        catch(Exception) { /* Invalid input/EOF ends only this extension connection. */ }
        finally
        {
            client.Dispose();
            if(!token.IsCancellationRequested&&view!=null&&chromeContacts.TryGetValue(view,out var previous)&&previous.Connection==connection)
            {
                DropChromeLink(view);
            }
        }
    }
}
