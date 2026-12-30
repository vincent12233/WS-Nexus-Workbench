using System.ComponentModel;
using System.Diagnostics;
using Microsoft.Data.Sqlite;

namespace Nexus;

// A helper process can end while its pairing and the person's approval stay valid:
// a crash, a locked file, a network fault it could not name. Start it again, slower each time.
internal sealed class RestartPlan
{
    internal const int Limit=6;
    internal const long Settled=60_000,StuckAfter=120_000;
    static readonly int[] Seconds=[1,3,10,30,60];
    int attempts,faults;

    // The primary helper backs off for up to 60.5s with a 25s connection
    // timeout. A new attempt renews the deadline. A quiet online inbox never
    // needs a restart, nor does a QR challenge waiting for the user.
    internal static bool Stalled(string status,long silentFor)=>
        status is ("STARTING" or "RECONNECTING") && silentFor>=StuckAfter;

    // Network trouble can last all night and never uses up the limit.
    // Null means that the same fault keeps coming back and the person has to look.
    internal long? Next(long onlineFor,bool network)
    {
        if(onlineFor>=Settled)attempts=faults=0;
        if(!network && ++faults>Limit)return null;
        return 1000L*Seconds[Math.Min(attempts++,Seconds.Length-1)];
    }
}

internal sealed partial class DirectClient
{
    readonly RestartPlan restarts=new();
    // Only a confirmed background receiver, or its sealed plan, sets this.
    volatile bool keepRunning;
    long restartAt,routeAt;
    string route="";
    volatile bool network;
    Task reader=Task.CompletedTask;

    internal void KeepRunning()=>keepRunning=true;

    readonly string tag=Guid.NewGuid().ToString("N")[..6];
    // The account code is chosen by the person, so the log names the role and a random tag instead.
    void Note(string entry,string details="",Exception? error=null)=>
        RunLog.Write(workspace,entry,$"role={role} engine={Engine} link={tag}"+(details==""?"":" "+details),error);

    void Interrupted(string reason)
    {
        long now=Environment.TickCount64;
        long online=state.Uptime(now);
        if(!keepRunning || stop.IsCancellationRequested || restarts.Next(online,network) is not {} delay)
        {
            Note("helper.exit",$"online={online/1000}s network={network} retry=no");
            Fail(reason);
            return;
        }
        Note("helper.exit",$"online={online/1000}s network={network} retry={delay/1000}s");
        Disconnected("RECONNECTING");
        Volatile.Write(ref restartAt,now+delay);
    }

    // A command that cannot reach the helper ends that process. The reader first
    // takes the lines already received and then decides what happens next.
    void Abandon(string reason)
    {
        if(keepRunning)Terminate();
        else Fail(reason);
    }

    // The job calls this on the desktop thread. The key is derived again each time and never kept.
    internal void Revive(SqliteConnection db)
    {
        if(!keepRunning || stop.IsCancellationRequested)return;
        long now=Environment.TickCount64,due=Volatile.Read(ref restartAt);
        if(due!=0)
        {
            if(now<due || !reader.IsCompleted)return;
            Volatile.Write(ref restartAt,0);
            state=new("STARTING");
            try { Launch(db,false); }
            catch(Exception e) when(e is IOException or UnauthorizedAccessException or Win32Exception)
            {
                Note("helper.fault",error:e);
                Terminate();
                Interrupted("设备进程无法启动，请重新连接。");
            }
            // The key could not be read, so no process was started. Ask again once the file answers.
            catch(SqliteException e) when(StorageWait.Is(e))
            {
                state=new("RECONNECTING");
                Volatile.Write(ref restartAt,now);
                throw;
            }
            return;
        }
        var current=state;
        var status=current.Status;
        if(status is not ("STARTING" or "RECONNECTING"))return;
        // The helper reads the proxy only at its start. After a VPN or proxy switch
        // it would otherwise keep calling an address that no longer answers.
        bool moved=now>=routeAt && DeviceNetwork.Current(Engine==Native)!=route;
        if(now>=routeAt)routeAt=now+5000;
        if(!moved && !RestartPlan.Stalled(status,now-current.Since))return;
        // Route lookup can overlap an incoming online event or another
        // attempt. Only retire the process for the state we actually checked.
        if(!ReferenceEquals(current,state) || stop.IsCancellationRequested)return;
        network=true;
        Note(moved?"network.moved":"helper.stuck",$"status={status} silent={(now-current.Since)/1000}s");
        Terminate();
    }
}
