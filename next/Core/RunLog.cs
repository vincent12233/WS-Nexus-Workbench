using System.Diagnostics;
using System.Globalization;
using System.Text;
using Microsoft.Data.Sqlite;

namespace Nexus;

// Plain text beside the encrypted workspace, so it holds only what a stranger may read:
// time, version, component, a state, an error type or code, and the method that failed.
// Never an error message, because those can contain a path, a name or a number.
internal static class RunLog
{
    const int Limit=512*1024;
    static readonly Lock gate=new();

    static string? File(string workspace)=>workspace is "" or ":memory:"?null:Path.ChangeExtension(workspace,".log");
    static string Older(string file)=>Path.ChangeExtension(file,".1.log");

    // A log that cannot be written must never stop the work it describes.
    internal static void Write(string workspace,string entry,string details="",Exception? error=null)
    {
        if(File(workspace) is not {} file)return;
        try
        {
            var line=new StringBuilder(DateTimeOffset.Now.ToString("yyyy-MM-dd HH:mm:ss.fff zzz",CultureInfo.InvariantCulture))
                .Append(' ').Append(entry);
            if(details!="")line.Append(' ').Append(details);
            if(error!=null)line.Append(' ').Append(Describe(error));
            line.Append('\n');
            lock(gate)
            {
                if(new FileInfo(file) is {Exists:true,Length:>=Limit})System.IO.File.Move(file,Older(file),true);
                System.IO.File.AppendAllText(file,line.ToString());
            }
        }
        catch(Exception e) when(e is IOException or UnauthorizedAccessException or NotSupportedException){ }
    }

    internal static string Describe(Exception error)
    {
        var text=new StringBuilder();
        for(var e=error;e!=null && text.Length<600;e=e.InnerException)
        {
            if(text.Length>0)text.Append(" < ");
            text.Append(e.GetType().Name);
            if(e is SqliteException sql)text.Append(CultureInfo.InvariantCulture,$" sqlite={sql.SqliteErrorCode}/{sql.SqliteExtendedErrorCode}");
            else text.Append(CultureInfo.InvariantCulture,$" 0x{e.HResult:X8}");
        }
        var frames=new StackTrace(error,false).GetFrames().Select(f=>f.GetMethod())
            .Where(m=>m?.DeclaringType?.Namespace=="Nexus").Select(m=>m!.DeclaringType!.Name+"."+m.Name).Take(6);
        return text.Append(" at ").AppendJoin(" < ",frames).ToString();
    }

    internal static string Read(string workspace)
    {
        if(File(workspace) is not {} file)return "";
        lock(gate)
            return string.Concat(new[]{Older(file),file}.Where(System.IO.File.Exists).Select(System.IO.File.ReadAllText));
    }
}
