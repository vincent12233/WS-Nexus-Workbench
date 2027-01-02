using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

// What one open private chat shows under the name. It lives in memory only: it
// is never written to the workspace, a customer record or the log.
internal sealed class PeerWatch(string connection,string phone,int approval)
{
    // A phone repeats its typing signal while the person keeps typing. Without
    // a fresh one, the last known state counts again.
    internal static readonly TimeSpan TypingFor=TimeSpan.FromSeconds(25);
    internal string Id {get;}=Guid.NewGuid().ToString("N");
    internal string Connection=>connection;
    internal string Phone=>phone;
    internal int Approval=>approval;
    readonly object gate=new();
    string state="",typing="";
    long lastSeen,typingSince;

    internal void Receive(string presence,long seen,long now)
    {
        lock(gate)
        {
            if(presence is "composing" or "recording"){typing=presence;typingSince=now;return;}
            typing="";
            state=presence;
            lastSeen=seen;
        }
    }
    internal void Unnamed(){lock(gate){state="unnamed";typing="";}}
    internal void EndTyping(){lock(gate)typing="";}
    internal (string State,long LastSeen) Read(long now)
    {
        lock(gate)
        {
            if(typing!="" && now-typingSince<TypingFor.TotalMilliseconds)return (typing=="composing"?"typing":"recording",0);
            return state switch {"available"=>("online",0),"unavailable"=>("offline",lastSeen),"unnamed"=>("unnamed",0),_=>("",0)};
        }
    }
    // WhatsApp leaves the time out when the contact hides it. A malformed or
    // future value is treated the same way, never as a guess.
    internal static long SeenAt(JsonElement row,DateTimeOffset now)=>
        row.TryGetProperty("lastSeen",out var at) && at.ValueKind==JsonValueKind.Number && at.TryGetInt64(out long seconds) &&
        seconds>=1_230_768_000 && seconds<=now.ToUnixTimeSeconds()+300?seconds:0;
}

internal sealed partial class DeviceImport
{
    sealed record PeerView(Job Owner,PeerWatch Watch,int Customer,int Thread,int Generation)
    {
        // The chat renews this while it is in front. Without it the account goes offline.
        internal long Until {get;set;}
    }
    static readonly TimeSpan peerLease=TimeSpan.FromSeconds(12);
    PeerView? peerView;

    void StopPeerView()
    {
        if(peerView is not {} view)return;
        peerView=null;
        view.Owner.UnwatchPeer(view.Watch);
    }

    internal object PeerPresence(SqliteConnection db,JsonElement args)
    {
        string request=args.Text("request",32);
        if(args.Flag("cancel"))
        {
            if(peerView?.Watch.Id==request)StopPeerView();
            return new {cancelled=true};
        }
        Job job;
        try
        {
            if(!WorkbenchPreferences.Read(new ModuleDb(db)).presence)throw Changed();
            job=ChatPeer(db,args);
            job.ContactToken(false);
        }
        catch{StopPeerView();throw;}
        string phone=args.Text("phone",24);
        int customer=args.Int("customerId"),thread=args.Int("threadId"),generation=args.Int("generation",-1);
        if(peerView is not {} view || view.Owner!=job || view.Watch.Phone!=phone || view.Customer!=customer ||
            view.Thread!=thread || view.Generation!=generation || !job.Watching(view.Watch))
        {
            StopPeerView();
            peerView=view=new(job,job.WatchPeer(phone),customer,thread,generation);
        }
        view.Until=Environment.TickCount64+(long)peerLease.TotalMilliseconds;
        var (state,lastSeen)=view.Watch.Read(Environment.TickCount64);
        return new {request=view.Watch.Id,state,lastSeen};
    }

    sealed partial class Job
    {
        internal PeerWatch WatchPeer(string peer)=>direct!.WatchPeer(peer);
        internal void UnwatchPeer(PeerWatch watch)=>direct?.UnwatchPeer(watch);
        internal bool Watching(PeerWatch watch)=>direct?.Watching(watch)==true;
    }
}

internal sealed partial class DirectClient
{
    PeerWatch? peerWatch;
    // A late stop must never overtake its own start and leave the account shown as online.
    Task presenceWrites=Task.CompletedTask;

    internal bool Watching(PeerWatch watch)=>ReferenceEquals(Volatile.Read(ref peerWatch),watch) && active && !ContactsPaused &&
        watch.Connection==Connection && watch.Approval==ApprovalVersion && Includes(watch.Phone);

    internal PeerWatch WatchPeer(string phone)
    {
        var watch=new PeerWatch(Connection,phone,ApprovalVersion);
        if(!PrivateSocket || watch.Connection=="" || ContactsPaused || !active || !Includes(phone))
            throw new InvalidOperationException("请重新核对设备连接和联系人。");
        Volatile.Write(ref peerWatch,watch);
        presenceWrites=WritePresence(presenceWrites,watch,true);
        return watch;
    }

    internal void UnwatchPeer(PeerWatch watch)
    {
        Interlocked.CompareExchange(ref peerWatch,null,watch);
        presenceWrites=WritePresence(presenceWrites,watch,false);
    }

    async Task WritePresence(Task previous,PeerWatch watch,bool on)
    {
        await previous.ConfigureAwait(false);
        if(on && !Watching(watch))return;
        try
        {
            await Write(new {action="desktop-presence",connectionId=watch.Connection,request=watch.Id,phone=watch.Phone,watch=on},
                watch.Connection,stop.Token).ConfigureAwait(false);
        }
        // The next poll starts again. A closed connection is offline already.
        catch(Exception e) when(e is IOException or OperationCanceledException or InvalidOperationException) { }
    }

    void ReceivePresence(JsonElement data)
    {
        if(Volatile.Read(ref peerWatch) is not {} watch || !Watching(watch) || data.Text("connectionId")!=watch.Connection ||
            data.Text("request")!=watch.Id || data.Text("phone")!=watch.Phone)return;
        string presence=data.Text("presence",20);
        if(data.Text("result",20)=="unnamed")watch.Unnamed();
        else if(data.Text("result",20)=="ok" && presence is ("available" or "unavailable" or "composing" or "recording"))
            watch.Receive(presence,PeerWatch.SeenAt(data,DateTimeOffset.UtcNow),Environment.TickCount64);
    }

    // The message itself ends the typing notice, even if the phone never says so.
    void ArrivedFrom(JsonElement data)
    {
        if(Volatile.Read(ref peerWatch) is {} watch && data.Text("phone")==watch.Phone &&
            TryFlag(data,"outgoing",out bool mine) && !mine && data.Flag("notify"))watch.EndTyping();
    }
}
