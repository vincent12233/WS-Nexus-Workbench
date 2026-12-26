using System.Net.Http;
using System.Net.Sockets;
using Microsoft.Data.Sqlite;

namespace Nexus;

// Antivirus, a backup tool or a full disk can keep the workspace from saving for a while.
// That says nothing about the person's approval, so background work waits instead of ending.
// Every receiver and AI task shares one connection, so they also share one wait.
internal sealed class StorageWait
{
    const long Recent=60_000;
    static readonly int[] Seconds=[1,3,10,30];
    int attempts;
    long due,since,settledAt=-Recent;

    internal string Notice {get;private set;}="";
    internal bool Waiting=>Notice!="" && Environment.TickCount64<due;

    // A damaged or replaced file, a changed permission and a wrong password still end the work.
    internal static bool Is(Exception e)=>e switch
    {
        // Busy, locked, disk error, disk full, cannot open, lock protocol.
        SqliteException error=>error.SqliteErrorCode is 5 or 6 or 10 or 13 or 14 or 15,
        UnauthorizedAccessException=>true,
        FileNotFoundException or DirectoryNotFoundException or EndOfStreamException or HttpIOException=>false,
        IOException=>e.InnerException is not SocketException,
        _=>false
    };

    // Returns the seconds until the next attempt.
    internal int Hold(Exception e)
    {
        long now=Environment.TickCount64;
        if(Notice=="")
        {
            since=now;
            if(now-settledAt>=Recent)attempts=0;
        }
        int seconds=Seconds[Math.Min(attempts++,Seconds.Length-1)];
        due=now+seconds*1000;
        Notice=e is SqliteException {SqliteErrorCode:13}
            ?"磁盘空间不足，新内容暂未保存。请腾出空间，程序正在重试，无需重新连接。"
            :"资料库正被其他程序占用，新内容暂未保存。程序正在重试，无需重新连接。";
        return seconds;
    }

    // Ask for the write lock with a short limit first, so that the window stays usable during a long wait.
    internal bool Ready(SqliteConnection db)
    {
        if(Notice=="")return true;
        if(Waiting)return false;
        try
        {
            using var probe=db.CreateCommand();
            probe.CommandTimeout=1;
            probe.CommandText="BEGIN IMMEDIATE; ROLLBACK";
            probe.ExecuteNonQuery();
            return true;
        }
        catch(SqliteException e) when(Is(e)){Hold(e);return false;}
    }

    // Returns how long the wait lasted, or null when there was none.
    internal long? Settle()
    {
        if(Notice=="")return null;
        Notice="";
        settledAt=Environment.TickCount64;
        return (settledAt-since)/1000;
    }

    internal void Clear()
    {
        Notice="";
        attempts=0;
    }
}

// Packets taken from a queue stay here until the pass that took them has been saved.
// Only the desktop thread reads. The device reader keeps writing to the channel.
internal sealed class Held<T>(System.Threading.Channels.ChannelReader<T> source)
{
    readonly List<T> taken=[];
    Queue<T> again=[];

    internal bool Ready=>again.Count>0 || source.TryPeek(out _);
    internal int Count=>again.Count+source.Count;

    internal bool TryRead(out T item)
    {
        if(!again.TryDequeue(out item!) && !source.TryRead(out item!))return false;
        taken.Add(item);
        return true;
    }

    internal void Settle()=>taken.Clear();

    // Keep the order of arrival.
    internal void Replay()
    {
        if(taken.Count==0)return;
        again=new([..taken,..again]);
        taken.Clear();
    }
}
