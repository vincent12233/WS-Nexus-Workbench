using System.Net.Http;
using System.Net.Sockets;
using System.Threading.Channels;
using Microsoft.Data.Sqlite;

namespace Nexus;

public static class StorageChecks
{
    static void Check(bool ok,string label)
    {
        if(!ok)throw new Exception("本机存储等待检查失败 · "+label);
    }

    static void Classify()
    {
        foreach(int code in new[]{5,6,10,13,14,15})
            Check(StorageWait.Is(new SqliteException("x",code)),"可恢复的 SQLite 错误 "+code);
        // Read-only, damaged, constraint, wrong password.
        foreach(int code in new[]{1,8,11,19,26})
            Check(!StorageWait.Is(new SqliteException("x",code)),"不可恢复的 SQLite 错误 "+code);
        Check(StorageWait.Is(new IOException("x")) && StorageWait.Is(new UnauthorizedAccessException()),"被占用的文件");
        foreach(var error in new Exception[]{new FileNotFoundException(),new DirectoryNotFoundException(),new EndOfStreamException(),
            new IOException("x",new SocketException(10054)),new HttpIOException(HttpRequestError.ResponseEnded),
            new InvalidOperationException("授权已变化"),new InvalidDataException(),new OperationCanceledException()})
            Check(!StorageWait.Is(error),"不应等待 "+error.GetType().Name);
    }

    static void Wait()
    {
        using var db=new SqliteConnection("Data Source=:memory:");
        db.Open();
        var wait=new StorageWait();
        Check(wait.Ready(db) && wait.Settle()==null && wait.Notice=="","没有等待时不提示");
        Check(wait.Hold(new SqliteException("x",5))==1 && wait.Waiting && !wait.Ready(db),"首次等待一秒");
        Check(wait.Notice.Contains("占用") && wait.Hold(new SqliteException("x",13))==3 && wait.Notice.Contains("磁盘空间不足"),"说明原因");
        Check(wait.Hold(new IOException())==10 && wait.Hold(new IOException())==30 && wait.Hold(new IOException())==30,"最长间隔三十秒");
        Check(wait.Settle()!=null && wait.Notice=="" && wait.Ready(db),"恢复后清除提示");
        // A full disk lets small writes through now and then. That must not reset the interval.
        Check(wait.Hold(new SqliteException("x",13))==30,"反复失败时不缩短间隔");
        wait.Clear();
        Check(wait.Hold(new SqliteException("x",13))==1,"重新打开后重新计数");
    }

    static void Replay()
    {
        var channel=Channel.CreateBounded<int>(8);
        var held=new Held<int>(channel.Reader);
        List<int> Take(int count)
        {
            var rows=new List<int>();
            while(rows.Count<count && held.TryRead(out int row))rows.Add(row);
            return rows;
        }
        for(int i=1;i<=5;i++)channel.Writer.TryWrite(i);
        Check(held.Count==5 && Take(3).SequenceEqual([1,2,3]) && held.Count==2,"取出");
        held.Replay();
        channel.Writer.TryWrite(6);
        Check(held.Count==6 && Take(2).SequenceEqual([1,2]),"按到达顺序重放");
        held.Replay();
        Check(Take(9).SequenceEqual([1,2,3,4,5,6]) && !held.Ready,"再次失败也不丢失或重复");
        held.Settle();
        held.Replay();
        Check(!held.Ready && held.Count==0,"保存后不再重放");
    }

    static void Log()
    {
        var folder=Path.Combine(Path.GetTempPath(),"nexus-log-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        try
        {
            string workspace=Path.Combine(folder,"workspace.db"),secret="/home/张三/+12025550199";
            Exception fault;
            try { throw new IOException(secret,new SqliteException(secret,10)); }
            catch(IOException e){fault=e;}
            RunLog.Write(workspace,"command.fault","action=desk.version",fault);
            string text=RunLog.Read(workspace);
            Check(text.Contains("IOException") && text.Contains("sqlite=10") && text.Contains("StorageChecks.Log"),"错误类型与位置");
            Check(!text.Contains("张三") && !text.Contains("2025550199"),"不记录错误正文");
            foreach(var memory in new[]{"",":memory:"})RunLog.Write(memory,"app.open");
            Check(Directory.GetFiles(folder).Length==1,"体验工作区不写日志");
            // The folder is gone or read-only. Work goes on.
            RunLog.Write(Path.Combine(folder,"missing","workspace.db"),"app.open");
            Parallel.For(0,400,i=>RunLog.Write(workspace,"parallel","n="+i));
            Check(RunLog.Read(workspace).Split('\n').Count(l=>l.Contains(" parallel n="))==400,"并发写入");
        }
        finally { Directory.Delete(folder,true); }
    }

    static void InterruptedReceive()
    {
        string root=Directory.CreateTempSubdirectory("nexus-incoming-").FullName;
        try
        {
            using var db=DesktopSession.Connect(":memory:","",true);
            var scope=new {account="A",generation=1,epoch=Guid.NewGuid()};
            var other=new {scope.account,scope.generation,epoch=Guid.NewGuid()};
            var file=Path.Combine(root,"pending.sealed");
            var page=new DeviceImport.TextBatch(
                [new("+12025550102",new("one","synthetic-incoming",false,1730000000,Notify:true))],
                [new(9,"123456789@g.us",new("two","synthetic-group",false,1730000000,"+12025550102"))]);
            DeviceImport.SavePlan(db,scope,file,page);
            Check(!System.Text.Encoding.UTF8.GetString(File.ReadAllBytes(file)).Contains("synthetic"),"密文收件批次");
            Check(DeviceImport.LoadPlan<DeviceImport.TextBatch>(db,other,file)==null,"不同授权不能恢复收件批次");
            var replay=DeviceImport.LoadPlan<DeviceImport.TextBatch>(db,scope,file)!;
            Check(replay.Private.Single()==page.Private.Single() && replay.Rooms.Single()==page.Rooms.Single(),"中断批次可恢复");
            var bytes=File.ReadAllBytes(file);
            bytes[^1]^=1;
            File.WriteAllBytes(file,bytes);
            Check(DeviceImport.LoadPlan<DeviceImport.TextBatch>(db,scope,file)==null,"损坏批次不恢复");
        }
        finally { Directory.Delete(root,true); }
    }

    public static void Run()
    {
        InterruptedReceive();
        Classify();
        Wait();
        Replay();
        Log();
        Console.WriteLine("PASS storage wait, packet replay and private log");
    }
}
