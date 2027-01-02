using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

// What the one open conversation shows in its header. It lives in memory only:
// it is never written to the workspace, a customer record or the log.
internal abstract class PresenceWatch(string connection,int approval)
{
    // A phone repeats its typing signal while the person keeps typing. Without
    // a fresh one, the last known state counts again.
    internal static readonly TimeSpan TypingFor=TimeSpan.FromSeconds(25);
    internal string Id {get;}=Guid.NewGuid().ToString("N");
    internal string Connection=>connection;
    internal int Approval=>approval;
    protected readonly object gate=new();
    internal abstract object Command(bool on);
}

internal sealed class PeerWatch(string connection,string phone,int approval) : PresenceWatch(connection,approval)
{
    internal string Phone=>phone;
    internal override object Command(bool on)=>new {action="desktop-presence",connectionId=Connection,request=Id,phone,watch=on};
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

// Who is writing in the open group, by verified number where there is one.
internal sealed class RoomWatch(string connection,string jid,string token,int approval) : PresenceWatch(connection,approval)
{
    const int Limit=64;
    readonly Dictionary<string,(string Phone,bool Voice,long Since,long First)> typing=new();
    bool unnamed;
    internal string Jid=>jid;
    internal string Token=>token;
    internal override object Command(bool on)=>new {action="group-presence",connectionId=Connection,request=Id,jid,token,watch=on};

    internal void Unnamed(){lock(gate)unnamed=true;}
    internal void Receive(string identity,string phone,string state,long now)
    {
        lock(gate)
        {
            unnamed=false;
            // A repeated signal keeps the member's place, so names do not swap while two people write.
            long first=Forget(identity,phone)??now;
            if(state!="" && typing.Count<Limit)typing[identity]=(phone,state=="recording",now,first);
        }
    }
    // A message can name its author by number or by the group's own identity.
    internal void Arrived(string author)
    {
        lock(gate)Forget(author,author.EndsWith("@s.whatsapp.net",StringComparison.Ordinal)?"+"+author[..^15]:"");
    }
    long? Forget(string identity,string phone)
    {
        long? first=null;
        foreach(var key in typing.Where(p=>p.Key==identity || phone!="" && p.Value.Phone==phone).Select(p=>p.Key).ToArray())
            if(typing.Remove(key,out var row) && !(first<=row.First))first=row.First;
        return first;
    }
    internal (bool Unnamed,(string Phone,bool Voice)[] People) Read(long now)
    {
        lock(gate)
        {
            foreach(var key in typing.Where(p=>now-p.Value.Since>=TypingFor.TotalMilliseconds).Select(p=>p.Key).ToArray())typing.Remove(key);
            return (unnamed,typing.Values.OrderBy(p=>p.First).Select(p=>(p.Phone,p.Voice)).ToArray());
        }
    }
}

internal sealed partial class DeviceImport
{
    // One conversation at a time, private or group, so at most one account is online for it.
    sealed record PeerView(Job Owner,PresenceWatch Watch,(int,int,int) Target)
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
        bool room=args.Text("role",20) is "support" or "vip";
        try
        {
            if(!WorkbenchPreferences.Read(new ModuleDb(db)).presence)throw Changed();
            job=room?RoomPeer(db,args):ChatPeer(db,args);
            if(!room)job.ContactToken(false);
        }
        catch{StopPeerView();throw;}
        // The checks above bind these to the account, the connection and the exact number or group.
        var target=room?(args.Int("id"),0,args.Int("generation",-1)):
            (args.Int("customerId"),args.Int("threadId"),args.Int("generation",-1));
        string phone=args.Text("phone",24),jid=args.Text("jid",64);
        bool Same(PresenceWatch watch)=>watch is PeerWatch peer?!room && peer.Phone==phone:watch is RoomWatch group && room && group.Jid==jid;
        if(peerView is not {} view || view.Owner!=job || view.Target!=target || !Same(view.Watch) || !job.Watching(view.Watch))
        {
            StopPeerView();
            peerView=view=new(job,room?job.WatchRoom(db,args):job.WatchPeer(phone),target);
        }
        view.Until=Environment.TickCount64+(long)peerLease.TotalMilliseconds;
        if(view.Watch is RoomWatch typing)
        {
            var (unnamed,all)=typing.Read(Environment.TickCount64);
            var name=SeatNotices.Names(new ModuleDb(db));
            // An excluded number is left out, as in the group's own history.
            var people=all.Where(p=>p.Phone=="" || name(p.Phone)!=null).ToArray();
            return new {request=view.Watch.Id,state=unnamed?"unnamed":people.Length==0?"":"typing",total=people.Length,
                people=people.Take(3).Select(p=>new {phone=p.Phone,name=p.Phone==""?"":name(p.Phone)!.Name,voice=p.Voice}).ToArray()};
        }
        var (state,lastSeen)=((PeerWatch)view.Watch).Read(Environment.TickCount64);
        return new {request=view.Watch.Id,state,lastSeen};
    }

    Job RoomPeer(SqliteConnection db,JsonElement args)
    {
        if(!jobs.TryGetValue(args.Text("ticket",32),out var job) || !job.Primary ||
            job.Account!=args.Text("account",30) || job.Role!=args.Text("role",20))throw Changed();
        job.CheckAccess(db);
        job.RequireRooms(db,args,args);
        return job;
    }

    sealed partial class Job
    {
        internal PeerWatch WatchPeer(string peer)=>direct!.WatchPeer(peer);
        internal RoomWatch WatchRoom(SqliteConnection db,JsonElement args)
        {
            var (client,connection,jid,token)=GroupTarget(db,args);
            return client.WatchRoom(connection,jid,token);
        }
        internal void UnwatchPeer(PresenceWatch watch)=>direct?.UnwatchPeer(watch);
        internal bool Watching(PresenceWatch watch)=>direct?.Watching(watch)==true;
    }
}

internal sealed partial class DirectClient
{
    PresenceWatch? presenceWatch;
    // A late stop must never overtake its own start and leave the account shown as online.
    Task presenceWrites=Task.CompletedTask;

    internal bool Watching(PresenceWatch watch)=>ReferenceEquals(Volatile.Read(ref presenceWatch),watch) && InScope(watch);
    bool InScope(PresenceWatch watch)=>active && watch.Connection!="" && watch.Connection==Connection && watch.Approval==ApprovalVersion &&
        watch switch {
            PeerWatch peer=>PrivateSocket && !ContactsPaused && Includes(peer.Phone),
            RoomWatch room=>role is "support" or "vip" && GroupConnection(room.Connection) && Selected(room.Connection,room.Jid,room.Token),
            _=>false
        };

    internal PeerWatch WatchPeer(string phone)=>Begin(new PeerWatch(Connection,phone,ApprovalVersion));
    internal RoomWatch WatchRoom(string connection,string jid,string token)=>Begin(new RoomWatch(connection,jid,token,ApprovalVersion));
    T Begin<T>(T watch) where T:PresenceWatch
    {
        if(!InScope(watch))throw new InvalidOperationException("请重新核对设备连接和当前会话。");
        Volatile.Write(ref presenceWatch,watch);
        presenceWrites=WritePresence(presenceWrites,watch,true);
        return watch;
    }

    internal void UnwatchPeer(PresenceWatch watch)
    {
        Interlocked.CompareExchange(ref presenceWatch,null,watch);
        presenceWrites=WritePresence(presenceWrites,watch,false);
    }

    async Task WritePresence(Task previous,PresenceWatch watch,bool on)
    {
        await previous.ConfigureAwait(false);
        if(on && !Watching(watch))return;
        try
        {
            await Write(watch.Command(on),watch.Connection,stop.Token).ConfigureAwait(false);
        }
        // The next poll starts again. A closed connection is offline already.
        catch(Exception e) when(e is IOException or OperationCanceledException or InvalidOperationException) { }
    }

    void ReceivePresence(JsonElement data)
    {
        if(Volatile.Read(ref presenceWatch) is not PeerWatch watch || !Watching(watch) || data.Text("connectionId")!=watch.Connection ||
            data.Text("request")!=watch.Id || data.Text("phone")!=watch.Phone)return;
        string presence=data.Text("presence",20);
        if(data.Text("result",20)=="unnamed")watch.Unnamed();
        else if(data.Text("result",20)=="ok" && presence is ("available" or "unavailable" or "composing" or "recording"))
            watch.Receive(presence,PeerWatch.SeenAt(data,DateTimeOffset.UtcNow),Environment.TickCount64);
    }

    void ReceiveRoomPresence(JsonElement data)
    {
        if(Volatile.Read(ref presenceWatch) is not RoomWatch watch || !Watching(watch) || data.Text("connectionId")!=watch.Connection ||
            data.Text("request")!=watch.Id || WireText(data,"jid")!=watch.Jid || WireText(data,"token")!=watch.Token)return;
        string identity=WireText(data,"identity",64),phone=WireText(data,"phone",24),typing=WireText(data,"typing",20);
        if(WireText(data,"result")=="unnamed")watch.Unnamed();
        else if(WireText(data,"result")=="ok" && identity!="" && (phone=="" || Phone(phone)) && phone!=self &&
            typing is ("" or "composing" or "recording"))
            watch.Receive(identity,phone,typing,Environment.TickCount64);
    }

    // The message itself ends the typing notice, even if the phone never says so.
    void ArrivedFrom(JsonElement data)
    {
        // A damaged flag is for the receiver to count. It must never throw here and drop the packet.
        if(!TryFlag(data,"outgoing",out bool mine) || mine || !TryFlag(data,"notify",out bool live) || !live)return;
        if(Volatile.Read(ref presenceWatch) is PeerWatch peer && WireText(data,"phone")==peer.Phone)peer.EndTyping();
        if(Volatile.Read(ref presenceWatch) is RoomWatch room && WireText(data,"jid")==room.Jid)room.Arrived(WireText(data,"author"));
    }
}
