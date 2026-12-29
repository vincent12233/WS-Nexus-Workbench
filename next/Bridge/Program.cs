using System.Text;
using Nexus;

// One private pipe per window. No listener, web server or user data in command-line arguments.
Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
using var session = OperatingSystem.IsWindows() ? WindowsTestSession() : new DesktopSession();
if (OperatingSystem.IsWindows() && args is ["--check-test-home"])
{
    Console.WriteLine("WSNexus isolated Windows Bridge/1");
    return;
}
while (Console.ReadLine() is { } request)
    Console.WriteLine(session.Dispatch(request));

// Windows ignores HOME and XDG_DATA_HOME for LocalApplicationData. Never
// let a test pipe fall back to the installed application's workspace.
static DesktopSession WindowsTestSession()
{
    string? home = Environment.GetEnvironmentVariable("XDG_DATA_HOME");
    if (string.IsNullOrEmpty(home) || home != Environment.GetEnvironmentVariable("HOME") ||
        !Path.IsPathFullyQualified(home))
        throw new InvalidOperationException("A disposable test home is required.");
    var folder = new DirectoryInfo(home);
    var temp = Path.TrimEndingDirectorySeparator(Path.GetFullPath(Path.GetTempPath()));
    if (!folder.Exists || !string.Equals(folder.Parent?.FullName, temp, StringComparison.OrdinalIgnoreCase)
        || folder.Attributes.HasFlag(FileAttributes.ReparsePoint))
        throw new InvalidOperationException("Expected a temporary test directory.");
    return new DesktopSession(Path.Combine(folder.FullName, "WSNexus-Next"));
}
