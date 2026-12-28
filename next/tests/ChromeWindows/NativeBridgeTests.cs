using System.Buffers.Binary;
using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;

[assembly: SupportedOSPlatform("windows")]

namespace Nexus.Windows;

// Link the production wire code without booting WinUI. The real listener,
// workspace, Native Messaging manifest and registry must not be touched.
internal sealed partial class DesktopApp
{
    string? ChromeViewFor(int pid) => throw new NotSupportedException();
    Task OpenTargetAsync(string? detail,string name) => throw new NotSupportedException();
}

internal static class NativeBridgeTests
{
    static string TestPipe(Guid id) => "WSNexus.Test.ChromeWindows."+id.ToString("N");
    static void Check(bool ok,string detail)
    {
        if (!ok) throw new InvalidOperationException(detail);
    }

    static byte[] Frame(string json)
    {
        var data=Encoding.UTF8.GetBytes(json);
        var result=new byte[4+data.Length];
        BinaryPrimitives.WriteInt32LittleEndian(result,data.Length);
        data.CopyTo(result,4);
        return result;
    }
    static async Task RejectAsync(byte[] data)
    {
        try { await ChromeNativeMain.ReadAsync(new MemoryStream(data),default); }
        catch (Exception ex) when (ex is InvalidDataException or EndOfStreamException or JsonException or InvalidOperationException)
        { return; }
        throw new Exception("unexpected native payload accepted");
    }

    internal static async Task ForwardAsync(Guid id)
    {
        using var input=Console.OpenStandardInput();
        try { await ChromeNativeMain.Forward(input,TestPipe(id)); }
        catch (EndOfStreamException) { }
    }

    internal static async Task RunAsync()
    {
        Check(!ChromeNativeMain.TryHandle([]) && !ChromeNativeMain.TryHandle(["--check-startup"]),
            "regular launch swallowed by Chrome host");
        Check(ChromeNativeMain.TryHandle(["chrome-extension://invalid/"]) &&
            ChromeNativeMain.TryHandle([ChromeNativeMain.Origin,"--unexpected"]),
            "invalid native invocation reached workspace");
        await RejectAsync([0,0,0,0]);
        await RejectAsync([129,0,0,0]);
        await RejectAsync([3,0,0,0,1]);
        foreach (string json in new[] { "{}", "[]", "{", """{"phone":null}""", """{"phone":123}""",
            """{"phone":"","phone":""}""", """{"phone":"","view":"chosen-by-page"}""",
            """{"phone":"+01234567"}""", """{"phone":"+123456"}""", """{"phone":"+1234567890123456"}""",
            """{"phone":"1234567890"}""", """{"phone":"+1234567٢"}""" })
            await RejectAsync(Frame(json));

        var id=Guid.NewGuid();
        using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(25));
        using var server=new NamedPipeServerStream(TestPipe(id),PipeDirection.In,1,PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous|PipeOptions.CurrentUserOnly|PipeOptions.FirstPipeInstance);
        var start=new ProcessStartInfo(Environment.ProcessPath!)
        {
            UseShellExecute=false,RedirectStandardInput=true,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden
        };
        if (Path.GetFileNameWithoutExtension(start.FileName).Equals("dotnet",StringComparison.OrdinalIgnoreCase))
            start.ArgumentList.Add(typeof(NativeBridgeTests).Assembly.Location);
        start.ArgumentList.Add("--test-forward");
        start.ArgumentList.Add(id.ToString("N"));
        using var child=Process.Start(start)!;
        try
        {
            await server.WaitForConnectionAsync(timeout.Token);
            Check(ChromeNativeMain.GetNamedPipeClientProcessId(server.SafePipeHandle,out int pid) && pid==child.Id,
                "unexpected pipe owner");
            using var parent=ChromeNativeMain.Parent(child);
            Check(parent.Id==Environment.ProcessId && ChromeNativeMain.SameProgram(child),"Windows parent process");
            Check(ChromeNativeMain.ChromeParent(child.Id)==0,"an unrelated process claimed a Chrome profile");
            foreach (var phone in new[] { "+12025550123", "" })
            {
                var frame=Frame(JsonSerializer.Serialize(new {phone}));
                await child.StandardInput.BaseStream.WriteAsync(frame.AsMemory(0,2),timeout.Token);
                await child.StandardInput.BaseStream.WriteAsync(frame.AsMemory(2),timeout.Token);
                await child.StandardInput.BaseStream.FlushAsync(timeout.Token);
                Check(await ChromeNativeMain.ReadAsync(server,timeout.Token)==phone,"native handoff or clearing");
            }
            child.StandardInput.Close();
            await child.WaitForExitAsync(timeout.Token);
            Check(child.ExitCode==0,"host failed to close at EOF");
        }
        finally
        {
            if (!child.HasExited) child.Kill();
        }
        Console.WriteLine("Native Messaging input bounds, private pipe, parent PID, contact and clearing passed.");
    }
}
