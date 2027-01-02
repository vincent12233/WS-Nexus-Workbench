using System.ComponentModel;
using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Microsoft.Data.Sqlite;

namespace Nexus;

// The linked-device helper is never loaded in the web trial. Only the desktop command
// thread inspects the database. The child communicates over its own redirected pipes.
internal sealed partial class DirectClient : IDisposable
{
    static readonly string Runtime=Path.Combine(AppContext.BaseDirectory,"Device");
    static readonly string Script=Path.Combine(Runtime,"login.mjs");
    static string? Metadata(string key)=>Assembly.GetEntryAssembly()?.GetCustomAttributes<AssemblyMetadataAttribute>()
        .FirstOrDefault(a=>a.Key==key)?.Value;
    static readonly string? Digest=Metadata("DeviceScriptSHA256"),NodeDigest=Metadata("DeviceNodeSHA256");
    static string Node => NodeDigest!=null ? Path.Combine(Runtime,"node.exe")
        : OperatingSystem.IsWindows()
        ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs","node.exe")
        : OperatingSystem.IsLinux() && File.Exists(Path.Combine(Runtime,"node")) ? Path.Combine(Runtime,"node")
        : OperatingSystem.IsMacOS() && File.Exists("/opt/homebrew/bin/node") ? "/opt/homebrew/bin/node"
        : File.Exists("/usr/local/bin/node") ? "/usr/local/bin/node" : "/usr/bin/node";
    internal static bool Installed => Digest?.Length==64 && File.Exists(Script) && File.Exists(Node);

    internal const string Primary="baileys", Native="whatsmeow";
    static readonly string NativePath=Path.Combine(Runtime,OperatingSystem.IsWindows()?"Nexus.Linked.exe":"Nexus.Linked");
    static readonly string? NativeDigest=Metadata("DeviceNativeSHA256");
    internal static bool Available(string engine)=>engine==Native
        ? NativeDigest?.Length==64 && File.Exists(NativePath) : engine==Primary && Installed;
    // Same files and digests as the constructor, without starting the helper.
    internal static string Verify(string engine)
    {
        if(!Available(engine))return "missing";
        static bool Same(string path,string? digest)
        {
            using var file=File.OpenRead(path);
            return Convert.ToHexString(SHA256.HashData(file))==digest;
        }
        try
        {
            return engine==Native?Same(NativePath,NativeDigest)?"ok":"changed":
                Same(Script,Digest) && (NodeDigest==null || Same(Node,NodeDigest))?"ok":"changed";
        }
        catch(Exception e) when(e is IOException or UnauthorizedAccessException){ return "changed"; }
    }
    internal string Engine { get; }
    readonly string preference;
    // Only a confirmed start changes the local preference. A missing program
    // or a different engine never authorizes fallback to another pairing.
    internal static string Choose(SqliteConnection db,string account,long generation,JsonElement args)
    {
        if(args.TryGetProperty("engine",out var key))
            return key.ValueKind==JsonValueKind.String && key.GetString() is Primary or Native
                ?key.GetString()!:throw new ArgumentException("请选择可用的扫码方式。");
        return Preferred(db,account,generation);
    }
    internal static string Preferred(SqliteConnection db,string account,long generation)=>
        File.Exists(Path.Combine(Folder(db,account,generation),"whatsmeow.default"))?Native:Primary;

    // Replaced only by Revive, once the previous reader has finished.
    volatile Process child=new();
    readonly FileStream lease;
    readonly CancellationTokenSource stop=new();
    readonly SemaphoreSlim writer=new(1,1);
    readonly Channel<(JsonElement Data,bool Archive)> inbox=Channel.CreateBounded<(JsonElement,bool)>(8);
    // The helper waits for a credit before writing another history page. Keep one
    // extra window for authenticated pages received just before a socket rotates.
    // Neither history nor directory packets occupy slots needed by live messages.
    const int HistoryWindow=4;
    readonly Channel<(JsonElement Data,bool Archive)> historyPages=Channel.CreateBounded<(JsonElement,bool)>(HistoryWindow*2);
    readonly Channel<(JsonElement Data,bool Archive)> historyOffers=Channel.CreateBounded<(JsonElement,bool)>(64);
    // Some devices deliver one chat at a time. Drain up to 100 metadata rows
    // together so a directory of individual updates cannot monopolize the pipe.
    readonly Channel<(string Phone,long At)> directory=
        Channel.CreateBounded<(string,long)>(10000);
    // Archive metadata stays separate from regular conversation timestamps and
    // is persisted by the device job only after the same scope checks.
    internal sealed record PhoneFlag(string Phone,bool? Pinned,long? MuteUntil);
    internal sealed record ArchivePacket(string Connection,bool Snapshot,(string Phone,bool Archived)[] Rows,PhoneFlag[]? Flags=null);
    readonly Channel<ArchivePacket> archivePackets=Channel.CreateBounded<ArchivePacket>(32);
    // Best-effort hints only. Never wait on a profile lookup to read messages.
    internal readonly Channel<(string Peer,int Approval)> NameHints=Channel.CreateBounded<(string,int)>(10000);
    // What one desktop pass takes stays on hand until that pass is saved.
    readonly Held<(JsonElement Data,bool Archive)> live,pages,offers;
    readonly Held<(string Phone,long At)> contacts;
    readonly Held<ArchivePacket> archives;
    readonly List<Action> replies=[];
    internal int HistoryQueued=>pages.Count;
    internal bool LiveReady=>live.Ready;
    internal bool PacketsReady=>live.Ready || pages.Ready || offers.Ready || contacts.Ready || archives.Ready;

    // The rows are saved. Now the helper may send the next page or the approved files.
    internal void Settle()
    {
        live.Settle();
        pages.Settle();
        offers.Settle();
        contacts.Settle();
        archives.Settle();
        foreach(var reply in replies)reply();
        replies.Clear();
    }

    // Nothing was saved. The same packets come first in the next pass, with every check made again.
    internal void Replay()
    {
        live.Replay();
        pages.Replay();
        offers.Replay();
        contacts.Replay();
        archives.Replay();
        replies.Clear();
    }
    // A fresh primary pairing can learn its owner once, before WORKING is published.
    string self,identity;
    readonly string scope,role,account,workspace;
    static string OwnerDigest(string value)=>Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("WSNexus/inbox/1/"+value[1..])));
    readonly long generation;
    readonly bool monitorActions;
    readonly bool offeredMedia;
    volatile IReadOnlySet<string>? known;
    bool followCustomers;
    string? customerRequest;
    internal bool CheckingCustomers=>Volatile.Read(ref customerRequest)!=null;
    internal string? TakeCustomerRequest()=>Interlocked.Exchange(ref customerRequest,null);
    bool PrivateSocket=>role is "assistant" or "third";
    bool AllPrivate=>PrivateSocket && scope=="" && known==null;
    // Full-inbox and fixed-peer packets were authenticated at enqueue.
    // Roster-bound sessions keep waiting for the renewed contact scope.
    internal bool CanDrain=>Status=="WORKING" || (PrivateSocket && known==null && active && Status=="RECONNECTING");
    internal string CheckedStatus(string expected)=>expected==self ? state.Status :
        throw new InvalidOperationException("设备本人号码已变化，请重新核对。");
    internal volatile bool GroupGap;
    volatile bool active,media,archiveWaiting,archiveLimited,includeArchived;
    volatile string verifiedArchive="";
    sealed record HistoryState(string Result="",int Attempt=0,int Progress=-1,bool Gap=false,long Due=0,bool MissingNumbers=false,bool NumberConflict=false)
    {
        // Scheduling, reconnecting or receiving an empty response is not
        // evidence that a previously incomplete transfer has been repaired.
        // Preserve only diagnostic flags across connections, never grants.
        internal HistoryState Restart(string result="")=>new(result,Gap:Gap,MissingNumbers:MissingNumbers,NumberConflict:NumberConflict);
    }
    HistoryState history=new();
    // Only the reader advances this counter. A fast reconnect or archive
    // recheck must invalidate confirmations even between two desktop polls.
    volatile int approvalVersion;
    internal int ApprovalVersion=>approvalVersion;
    sealed record View(string Status,string Error="",string Image="",string Connection="",long PreviousUptime=0)
    {
        // Publish the timestamp and state together. Each reconnect attempt
        // reports progress even if the visible status has not changed.
        internal long Since {get;}=Environment.TickCount64;
        // Freeze at the first disconnect. Waiting for the network must not
        // count as a stable minute and reset the crash budget.
        internal long Uptime(long now)=>Status=="WORKING"?now-Since:PreviousUptime;
    }
    volatile View state=new("STARTING");
    internal string Status=>state.Status;
    internal string Me=>Status=="WORKING"?self:"";
    internal string Image=>state.Image;
    internal string Error=>state.Error;
    internal string Connection=>state.Connection;
    internal bool ArchiveWaiting=>archiveWaiting;
    internal bool ArchiveLimited=>archiveLimited;
    internal bool ContactsPaused=>archiveWaiting || archiveLimited;
    internal bool ContactsReady=>!ContactsPaused && Connection!="" && verifiedArchive==Connection;
    internal int MediaIssues {get;private set;}
    internal int InvalidRows {get;private set;}
    internal int FilteredRows {get;private set;}
    internal bool ArchiveVerified=>includeArchived && !archiveWaiting && Connection!="" && verifiedArchive==Connection;

    sealed class Pending(string target,string grant="",string text="",string originalId="",string control="",bool outgoing=true,
        string sendConnection="",bool recoverText=false,string? submission=null,int sendApproval=-1,
        CancellationToken sendToken=default,int? requiredApproval=null)
    {
        internal readonly string Control=control;
        internal readonly int? RequiredApproval=requiredApproval;
        internal readonly bool Outgoing=outgoing;
        internal readonly string Target=target, Grant=grant, Text=text, OriginalId=originalId,
            Id=submission??Guid.NewGuid().ToString("N").ToUpperInvariant();
        internal readonly TaskCompletionSource<WahaClient.Sent> Result=new(TaskCreationOptions.RunContinuationsAsynchronously);
        long echo;
        int? echoAck;
        bool reported;
        readonly object evidenceGate=new();
        long verifiedEcho;
        int? verifiedAck;
        internal bool HasEvidence=>reported || echo!=0 || verifiedAck>0;

        // Only the reader writes evidence. The 45s submission deadline can
        // also take a snapshot, so publish the echo and its status together.
        internal void ObserveReceipt(string connection,string peer,string token,string id,int ack)
        {
            if(connection==sendConnection && peer==Target && token==Grant && id==Id)
                lock(evidenceGate)verifiedAck=Workspace.MergeAck(verifiedAck,ack);
        }

        internal bool CanRecover(string connection,int approval)=>recoverText && !sendToken.IsCancellationRequested && connection!="" &&
            connection==sendConnection && approval==sendApproval;

        internal void Interrupted(string connection)
        {
            // A receipt cannot attest to the original text. A matching echo
            // alone is saved as an observation, leaving the draft blocked.
            lock(evidenceGate)
            {
                if(recoverText && connection!="" && connection==sendConnection && !sendToken.IsCancellationRequested && verifiedEcho>0)
                    Result.TrySetResult(new(Key(Target,true,Id),verifiedEcho,verifiedAck){EchoOnly=verifiedAck is not >0});
                else Result.TrySetException(Unknown());
            }
        }

        // A stale "pending" or server status cannot cancel an earlier failure.
        // Only evidence of actual delivery or reading can supersede it.
        internal void Complete(string id,long at,int? status)
        {
            var ack=Workspace.MergeAck(verifiedAck,status);
            if(ack==-1)Result.TrySetException(Unknown());
            else Result.TrySetResult(new(id,at,ack));
        }

        static long SentTime(JsonElement data)=>data.TryGetProperty("at",out var value) &&
            value.ValueKind==JsonValueKind.Number && value.TryGetInt64(out long at) &&
            at>=1_230_768_000 && at<=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+86400?at:0;

        internal void ObserveText(JsonElement data)
        {
            // Media is confirmed by the helper after checking the upload and caption.
            // An SDK caption echo is not evidence that the attachment was uploaded.
            if(Control!="send")return;
            var at=SentTime(data);
            if(at==0 || data.TryGetProperty("jid",out _) || !data.TryGetProperty("body",out var body) ||
                body.ValueKind!=JsonValueKind.String || !body.ValueEquals(Text))
            {
                Result.TrySetException(Unknown());
                return;
            }
            echo=at;
            echoAck=Workspace.MergeAck(echoAck,Ack(data));
            if(sendConnection!="" && WireText(data,"connectionId")==sendConnection)
            {
                lock(evidenceGate)
                {
                    verifiedEcho=at;
                    verifiedAck=Workspace.MergeAck(verifiedAck,Ack(data));
                }
            }
            if(reported)CompleteText();
        }

        internal void ConfirmPrivate(string kind,JsonElement data)
        {
            if(data.TryGetProperty("jid",out _) || data.TryGetProperty("phone",out var peer) &&
                (peer.ValueKind!=JsonValueKind.String || !peer.ValueEquals(Target)))
            {
                Result.TrySetException(Unknown());
                return;
            }
            if(Control=="media-send" && kind=="private-uploaded" && SentTime(data) is >0 and var at)
                Complete(Key(Target,true,Id),at,Ack(data));
            else if(Control=="send" && kind=="private-sent")
            {
                // Normally the helper emits the text first, then an id-only confirmation.
                // Tolerate a late echo without blocking the single reader or treating the id as proof.
                if(reported)return;
                reported=true;
                if(echo!=0)CompleteText();
                else _=ExpireMissingEcho(Result);
            }
            else Result.TrySetException(Unknown());
        }

        void CompleteText()=>Complete(Key(Target,true,Id),echo,echoAck);

        static async Task ExpireMissingEcho(TaskCompletionSource<WahaClient.Sent> result)
        {
            await Task.Delay(3000);
            result.TrySetException(Unknown());
        }
    }
    Pending? sending;
    static WahaClient.Uncertain Unknown()=>new("设备未确认发送结果，请在手机中核对后再处理。");

    static bool Phone(string value)=>value.Length is >=8 and <=16 && value[0]=='+' && value[1]!='0' && value[1..].All(char.IsAsciiDigit);
    internal static string Folder(SqliteConnection db,string account,long generation)
    {
        if(!Path.IsPathFullyQualified(db.DataSource) || generation<=0)
            throw new InvalidOperationException("请先在本机加密工作区绑定账号。");
        var name=Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new {account,generation})));
        var folder=db.DataSource+".device-"+name;
        if(new DirectoryInfo(folder).LinkTarget!=null) throw new InvalidOperationException("设备目录不能使用链接。");
        return folder;
    }
    static FileStream Lock(string folder)
    {
        if(OperatingSystem.IsWindows()) Directory.CreateDirectory(folder);
        else Directory.CreateDirectory(folder,UnixFileMode.UserRead|UnixFileMode.UserWrite|UnixFileMode.UserExecute);
        foreach(var file in new[]{"device.lock","incoming.sealed","device.sealed","device.sealed.tmp","whatsmeow.default",
                "whatsmeow.sealed","whatsmeow.paired","whatsmeow.sealed-journal","whatsmeow.sealed-wal","whatsmeow.sealed-shm"})
            if(new FileInfo(Path.Combine(folder,file)).LinkTarget!=null)throw new InvalidOperationException("设备文件不能使用链接。");
        try{return File.Open(Path.Combine(folder,"device.lock"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);}
        catch(IOException){throw new InvalidOperationException("此账号的设备连接正在使用，请先停止连接。");}
    }
    internal static bool HasSession(SqliteConnection db,string account,long generation,string engine=Primary)
    {
        string folder=Folder(db,account,generation);
        return engine==Native?File.Exists(Path.Combine(folder,"whatsmeow.paired")):
            engine==Primary&&File.Exists(Path.Combine(folder,"device.sealed"));
    }

    internal static void Forget(SqliteConnection db,string account,long generation,string? engine=null)
    {
        string folder=Folder(db,account,generation);
        if(!Directory.Exists(folder))return;
        using var held=Lock(folder);
        var marker=Path.Combine(folder,"whatsmeow.default");
        if(engine==null || (engine==Native)==File.Exists(marker))File.Delete(Path.Combine(folder,"receive.sealed"));
        if(engine is null or Primary)
        {
            File.Delete(DeviceImport.CheckpointFile(folder));
            File.Delete(Path.Combine(folder,"device.sealed"));
            File.Delete(Path.Combine(folder,"device.sealed.tmp"));
            foreach(var file in Directory.EnumerateFiles(folder,"device.sealed.revoked-*"))File.Delete(file);
        }
        if(engine is null or Native)
        {
            foreach(var file in new[]{"whatsmeow.paired","whatsmeow.sealed","whatsmeow.sealed-journal","whatsmeow.sealed-wal","whatsmeow.sealed-shm"})
                File.Delete(Path.Combine(folder,file));
            if(engine==null)File.Delete(marker);
        }
    }

    internal DirectClient(SqliteConnection db,string account,long generation,string expectedMe,bool media,string peer="",string role="assistant",bool monitorActions=false,bool requestHistory=false,string engine=Primary,bool verifyUnconfirmed=false,bool identifyOwner=false)
    {
        if(role is not ("assistant" or "third" or "support" or "vip" or "monitor") || (role=="monitor")!=(account=="")
            || role is not ("assistant" or "third") && (media || peer!=""))
            throw new InvalidOperationException("请核对当前账号用途和接收范围。");
        this.role=role;
        this.account=account;
        workspace=db.DataSource;
        live=new(inbox.Reader);
        pages=new(historyPages.Reader);
        offers=new(historyOffers.Reader);
        contacts=new(directory.Reader);
        archives=new(archivePackets.Reader);
        this.generation=generation;
        this.monitorActions=monitorActions;
        Engine=engine;
        bool native=engine==Native;
        if(!Available(engine))throw new InvalidOperationException(native?"此安装包未包含内置备用连接组件，请使用完整版。":"此安装包缺少设备组件或 Node.js 22 以上运行环境。");
        if(identifyOwner ? native || role=="monitor" || expectedMe!="" || peer!="" || verifyUnconfirmed :
            !Phone(expectedMe) || peer!=""&&(!Phone(peer)||peer==expectedMe))
            throw new ArgumentException("请核对本机号码和联系人号码，均需包含 + 和国家区号。");
        self=expectedMe;
        scope=peer;
        offeredMedia=media;
        identity=identifyOwner?"":OwnerDigest(self);
        var folder=Folder(db,account,generation);
        var sql=new ModuleDb(db);
        preference=Path.Combine(folder,"whatsmeow.default");
        lease=Lock(folder);
        try
        {
            var paired=HasSession(db,account,generation,engine);
            if(identifyOwner && (paired || sql.Id("SELECT 1 FROM wa_identity WHERE account=$p0",account)!=0))
                throw new InvalidOperationException("已有账号或配对，请核对原账号后再连接。");
            if(requestHistory && (!PrivateSocket || peer!="" || paired))
                throw new InvalidOperationException("首次关联的授权已变化，请重新核对。");
            // A phone-side unlink retires the pairing independently of this workspace.
            // Drop the old receive preference before a new QR can be issued, even
            // when the user cancels after pairing the same number but before Start.
            if(!paired && native==File.Exists(preference))File.Delete(Path.Combine(folder,"receive.sealed"));
            // A scan can finish just before the approval dialog is closed. Only
            // a manual identity probe can reopen that pairing without a binding.
            // The helper must still prove the expected phone before "ready".
            if(verifyUnconfirmed && !paired)
                throw new InvalidOperationException("本机配对已变化，请重新核对身份。");
            if(paired && sql.Id("""
                SELECT 1 FROM wa_identity WHERE account=$p0 AND generation=$p1 AND phone=$p2
                """,account,generation,self)!=1 &&
                (!verifyUnconfirmed || sql.Id("SELECT 1 FROM wa_identity WHERE account=$p0",account)!=0))
                throw new InvalidOperationException("本机有未确认的旧配对，未读取。请核对本人号码，或清除本机配对后重新扫码。");
            Launch(db,requestHistory);
        }
        catch { Dispose();throw; }
    }

    void Launch(SqliteConnection db,bool requestHistory)
    {
        bool native=Engine==Native;
        // Pin both handles through process start. A missing bundled runtime never falls back to the system one.
        using var script=File.OpenRead(native?NativePath:Script);
        using var node=native||NodeDigest==null?null:File.OpenRead(Node);
        if(Convert.ToHexString(SHA256.HashData(script))!=(native?NativeDigest:Digest) ||
            node!=null && Convert.ToHexString(SHA256.HashData(node))!=NodeDigest)
            throw new InvalidOperationException("设备组件校验失败，请重新安装完整程序。");
        var owner=(byte[])new ModuleDb(db).Scalar("SELECT owner FROM maintenance_local WHERE id=1")!;
        var key=HMACSHA256.HashData(owner,JsonSerializer.SerializeToUtf8Bytes(new {purpose=native?"whatsmeow-v1":"direct-v1",account,generation}));
        CryptographicOperations.ZeroMemory(owner);
        try
        {
            var start=new ProcessStartInfo(native?NativePath:Node){
                WorkingDirectory=Path.GetDirectoryName(preference)!,CreateNoWindow=true,UseShellExecute=false,
                RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,
                StandardInputEncoding=new UTF8Encoding(false),StandardOutputEncoding=new UTF8Encoding(false)
            };
            if(!native)start.ArgumentList.Add(Script);
            route=DeviceNetwork.Configure(start.Environment,native);
            var process=new Process{StartInfo=start};
            var previous=child;
            child=process;
            previous.Dispose();
            routeAt=Environment.TickCount64+5000;
            network=false;
            process.Start();
            process.ErrorDataReceived+=(_,_)=>{};
            process.BeginErrorReadLine();
            process.StandardInput.AutoFlush=true;
            // The registration flag negotiates history with the phone.
            // Discovery and decoding still require a separate verified start.
            process.StandardInput.WriteLine(native
                ?JsonSerializer.Serialize(new {key,me=self,desktopPrivate=PrivateSocket,desktopGroups=!PrivateSocket,
                    groupChat=role is "support" or "vip",monitorActions,privateHistoryWindow=HistoryWindow,requestHistory})
                :PrivateSocket
                ?JsonSerializer.Serialize(new {key,identifyOwner=self=="",desktopPrivate=true,privateAccounts=Array.Empty<object>(),privateHistoryWindow=HistoryWindow,requestHistory})
                :JsonSerializer.Serialize(new {key,identifyOwner=self=="",desktopGroups=true,allGroups=true,groupChat=role!="monitor",monitorActions}));
            reader=Task.Run(()=>ReadLoop(process));
            Note("helper.start");
        }
        finally { CryptographicOperations.ZeroMemory(key); }
    }

    HistoryState History=>Volatile.Read(ref history);
    internal string HistorySync=>History.Result;
    internal int HistoryAttempt=>History.Attempt;
    internal int HistoryProgress=>History.Progress;
    internal bool HistoryGap=>History.Gap;
    internal bool HistoryMissingNumbers=>History.MissingNumbers;
    internal bool HistoryNumberConflict=>History.NumberConflict;
    internal long HistoryWaitSeconds=>Math.Max(0,(History.Due-Environment.TickCount64+999)/1000);
    internal bool CanRetryArchive=>AllPrivate && active && Status=="WORKING" &&
        !archiveWaiting && (verifiedArchive==Connection || ArchiveLimited) &&
        HistorySync is "partial" or "directory-error" or "scheduled" or "recent" or "expired" or "declined" or "phone-offline" or "error" or "timeout" or "empty" or "busy";

    internal void RetryArchive(int approval)
    {
        var id=Connection;
        var previous=History;
        var retrying=previous.Restart("retrying");
        if(!CanRetryArchive || approval!=ApprovalVersion || id!=Connection ||
            !ReferenceEquals(Interlocked.CompareExchange(ref history,retrying,previous),previous))
            throw new InvalidOperationException("当前无法重试历史接收，请重新核对连接和接收状态。");
        _=Retry(id);

        async Task Retry(string connection)
        {
            try { await Write(new {action="desktop-retry-sync",connectionId=connection},connection,stop.Token); }
            catch { if(Connection==connection)Interlocked.CompareExchange(ref history,previous.Restart("error"),retrying); }
        }
    }

    internal void Activate(bool media,bool includeArchived=false,IReadOnlySet<string>? known=null,bool followCustomers=false)
    {
        if(Status!="WORKING" || media&&!offeredMedia)throw new InvalidOperationException("请重新核对设备登录与媒体授权。");
        if(known!=null && (!AllPrivate || known.Count==0&&!followCustomers || known.Count>10000 || known.Any(p=>!Phone(p)||p==self)))
            throw new InvalidOperationException("请重新核对本机已有私聊范围。");
        if(Engine==Native)
        {
            if(!File.Exists(preference))using(File.Open(preference,FileMode.CreateNew,FileAccess.Write,FileShare.None)){}
        }
        else File.Delete(preference);
        this.known=known;
        this.followCustomers=followCustomers;
        this.media=media;
        this.includeArchived=includeArchived;
        active=true;
        if(PrivateSocket)_=Configure(initialSync:true);
    }

    async Task Write(object command,string connection,CancellationToken token,CancellationToken? writing=null,Pending? submission=null,
        int? requiredApproval=null)
    {
        await writer.WaitAsync(token).ConfigureAwait(false);
        try
        {
            if(connection=="" || state.Connection!=connection || !active)throw new InvalidOperationException("连接已改变，请重新核对账号。");
            var line=JsonSerializer.Serialize(command);
            token.ThrowIfCancellationRequested();
            // A reconnect or archive change can occur while serializing a large attachment.
            if(requiredApproval is {} expected && (connection!=Connection || expected!=ApprovalVersion || !active))
                throw new InvalidOperationException("账号或连接已变化，请重新确认。");
            if(submission?.RequiredApproval is {} required &&
                (connection!=Connection || required!=ApprovalVersion || archiveWaiting))
                throw new InvalidOperationException(submission.Control=="send"?"文字回复授权已变化，请重新核对。":"附件发送授权已变化，请重新核对。");
            if(submission!=null && PrivateSocket && (submission.Result.Task.IsCompleted || !Includes(submission.Target)))
                throw new InvalidOperationException("未发送，请重新核对联系人授权。");
            await child.StandardInput.WriteLineAsync(line.AsMemory(),writing??token).ConfigureAwait(false);
        }
        finally { writer.Release(); }
    }

    internal async Task Configure(IReadOnlySet<string>? update=null,string? request=null,bool initialSync=false)
    {
        if(update!=null)
        {
            known=update;
            // Re-adding the same customer cannot authorize a previous send.
            // Keep unrelated customers' pending operations intact.
            if(PrivateSocket && Volatile.Read(ref sending) is {} pending && !update.Contains(pending.Target))
                pending.Result.TrySetException(Unknown());
        }
        if(Status!="WORKING")return;
        string id=state.Connection;
        try
        {
            if(update==null && request!=null)
            {
                await Write(new {action="customer-checked",connectionId=id,request},id,stop.Token);
                return;
            }
            if(update==null)await Write(new {action="media-setting",enabled=media},id,stop.Token);
            if(known!=null)await Write(new {action="sync-settings",directory=false,discover=false,automatic=false,
                connectionId=id,includeArchived,known,followCustomers,request},id,stop.Token);
            else if(scope=="")await Write(new {action="sync-settings",directory=true,discover=true,automatic=true,initialSync,
                connectionId=id,includeArchived,historyMedia=media},id,stop.Token);
            else await Write(new {action="add",phone=scope,connectionId=id,includeArchived},id,stop.Token);
        }
        catch { if(state.Connection==id)Abandon("设备接收设置未生效，请重新连接。"); }
    }

    void Fail(string reason,string status="FAILED")
    {
        if(!stop.IsCancellationRequested)Note("helper.end",$"status={status}");
        archiveWaiting=archiveLimited=false;
        verifiedArchive="";
        state=new(status,reason);
        sending?.Result.TrySetException(Unknown());
        if(!stop.IsCancellationRequested)stop.Cancel();
    }

    // The next connection gets its own approval, archive state and history.
    void Disconnected(string status)
    {
        var pending=Volatile.Read(ref sending);
        string previous=Connection;
        bool recover=pending!=null && CanRecoverSend(pending,previous);
        TakeCustomerRequest();
        archiveWaiting=archiveLimited=false;
        verifiedArchive="";
        Volatile.Write(ref history,History.Restart());
        selection=null;
        state=new(status,PreviousUptime:state.Uptime(Environment.TickCount64));
        pending?.Interrupted(recover?previous:"");
        foreach(var request in reading.Values)request.Result.TrySetResult(false);
    }

    async Task ReadLoop(Process process)
    {
        try
        {
            while(await process.StandardOutput.ReadLineAsync(stop.Token) is { } line)
            {
                if(!line.StartsWith("WSN1 ",StringComparison.Ordinal))continue;
                if(line.Length>12*1024*1024)throw new InvalidDataException();
                using var packet=JsonDocument.Parse(line.AsMemory(5));
                var data=packet.RootElement;
                string kind=data.Text("state");
                if(kind is "online" or "paired" or "reconnecting" or "offline" or "identity-mismatch" or "revoked" or "banned" or
                    "outdated" or "replaced" or "store-error" or "session-error" or "failed")Note("helper.state","state="+kind);
                if(kind=="qr")
                {
                    if(active){Fail("手机需要重新配对，请重新打开设备连接。","REVOKED");return;}
                    string qr=WahaClient.PairingImage(data.GetProperty("image").GetBytesFromBase64(),"image/png");
                    state=new("SCAN_QR_CODE",Image:qr);
                    continue;
                }
                if(kind is "connecting" or "paired" or "reconnecting")
                {
                    Disconnected(kind=="reconnecting"?"RECONNECTING":"STARTING");
                    continue;
                }
                if(kind=="identity-mismatch"){Fail("扫码账号与登记的本人号码不一致，未开始接收。");return;}
                if(kind=="revoked"){Fail("关联已在手机上解除，请重新配对。","REVOKED");return;}
                if(kind=="offline")
                {network=true;Interrupted("无法连接 WhatsApp。请检查电脑网络和代理设置，保留原配对后重试。");return;}
                if(kind=="banned")
                {Fail("WhatsApp 已临时限制此账号。请在手机上查看提示，解除后再重新连接。");return;}
                if(kind=="outdated")
                {Fail("WhatsApp 已不接受当前版本的设备组件，请更新程序后重新连接。");return;}
                if(kind=="replaced")
                {Fail("此连接已被另一台设备替换。请检查是否在别处启动了同一连接。");return;}
                if(kind is "store-error" or "session-error" or "failed")
                {
                    const string problem="设备会话不可用，请核对手机关联和本机配对。";
                    // An invalid identity or scope is final. A crash or a locked file may be gone next time.
                    if(kind=="session-error")Fail(problem);
                    else Interrupted(problem);
                    return;
                }
                if(self=="")
                {
                    var owner=data.Text("owner",24);
                    if(kind!="online" || !Phone(owner) || data.Text("sourceIdentity")!=OwnerDigest(owner))
                    {
                        Note("helper.rejected","reason=unverified-owner");
                        Fail("无法核实扫码账号，请检查手机关联后重试。");
                        return;
                    }
                    self=owner;
                    identity=OwnerDigest(owner);
                }
                if(data.Text("sourceIdentity")!=identity)
                {Note("helper.rejected","reason=identity-mismatch");Fail("手机登录身份与本人号码不符，接收和发送均已停止。");return;}
                if(kind=="online")
                {
                    var id=data.Text("connectionId");
                    if(!Guid.TryParseExact(id,"D",out _))throw new InvalidDataException();
                    archiveWaiting=archiveLimited=false;
                    verifiedArchive="";
                    Volatile.Write(ref history,History.Restart());
                    approvalVersion++;
                    state=new("WORKING",Connection:id);
                    if(active && PrivateSocket)await Configure();
                    continue;
                }
                var packetConnection=data.Text("connectionId");
                if(packetConnection!="" && packetConnection!=Connection)continue;
                if(kind=="archive-limited")
                {
                    // The helper acknowledged the private message scope on this socket.
                    // Contact data and explicitly archived packets still need an actual index.
                    if(active && PrivateSocket && includeArchived && Status=="WORKING" &&
                        packetConnection!="" && packetConnection==Connection)
                    {
                        if(verifiedArchive==packetConnection)approvalVersion++;
                        verifiedArchive="";
                        archiveLimited=true;
                        archiveWaiting=false;
                    }
                    continue;
                }
                if(kind is "archive-wait" or "archive-ready")
                {
                    // Group access follows the selected JID and its current grant. Late
                    // archive notices must not invalidate a seat's send or history approval.
                    if(PrivateSocket && Status=="WORKING")
                    {
                        archiveWaiting=kind=="archive-wait";
                        verifiedArchive=archiveWaiting?"":packetConnection;
                        archiveLimited=false;
                        if(archiveWaiting)approvalVersion++;
                    }
                    continue;
                }
                if(kind=="group-discovery-gap")
                {
                    // A watch can be revoked between the fresh directory and
                    // this packet. Only accept the still-current all-room grant.
                    if(role is ("support" or "vip") && GroupConnection(packetConnection) &&
                        selection is {AllRooms:true} watch && watch.Connection==packetConnection &&
                        watch.Tokens.TryGetValue(WireText(data,"jid"),out var token) && token==WireText(data,"token"))
                        GroupGap=true;
                    continue;
                }
                if(kind=="group-gap" && role is ("support" or "vip") && packetConnection!="" && packetConnection==Connection)
                {
                    GroupGap=true;
                    continue;
                }
                if(!active || Status!="WORKING")continue;
                if(kind=="customer-refresh" && followCustomers && packetConnection==Connection)
                {
                    var request=data.Text("request",36);
                    if(Guid.TryParseExact(request,"D",out _))Volatile.Write(ref customerRequest,request);
                    continue;
                }
                if(kind=="private-sync" && AllPrivate && packetConnection==Connection)
                {
                    var result=data.Text("result",32);
                    if(result is "partial" or "receiving" or "recent" or "scheduled" or "requested" or "accepted" or "received" or "expired" or "declined" or
                        "unsupported" or "phone-offline" or "error" or "timeout" or "empty" or "busy" or "directory-error")
                    {
                        int attempt=result is "accepted" or "receiving" ? HistoryAttempt : Math.Clamp(data.Int("attempt"),0,2);
                        int progress=result=="receiving"?Math.Clamp(data.Int("progress",-1),-1,100):-1;
                        long due=result=="scheduled"?Environment.TickCount64+1000L*Math.Clamp(data.Int("delaySeconds"),0,1800):0;
                        var prior=History;
                        bool carry=result!="received";
                        Volatile.Write(ref history,new(result,attempt,progress,data.Flag("gap") || carry && prior.Gap,due,
                            data.Flag("missingNumbers") || carry && prior.MissingNumbers,
                            data.Flag("numberConflict") || carry && prior.NumberConflict));
                    }
                    continue;
                }
                if(archiveWaiting && kind is "desktop-change" or "desktop-reaction")continue;
                if(kind=="desktop-history"){ReceiveHistory(data);continue;}
                if(kind=="desktop-book"){ReceiveBook(data);continue;}
                if(kind=="desktop-self"){ReceiveSelf(data);continue;}
                if(kind=="desktop-self-edit"){ReceiveSelfEdit(data);continue;}
                if(kind=="group-info"){ReceiveGroupInfo(data);continue;}
                if(kind=="group-info-edit"){ReceiveGroupEdit(data);continue;}
                if(kind=="desktop-contact"){ReceiveContact(data);continue;}
                if(kind=="desktop-number"){ReceiveNumber(data);continue;}
                if(kind=="desktop-presence"){ReceivePresence(data);continue;}
                if(kind=="group-presence"){ReceiveRoomPresence(data);continue;}
                if(kind=="desktop-name-ready")
                {
                    string peer=data.Text("phone",24);
                    if(PrivateSocket && ContactsReady && packetConnection==Connection && Includes(peer))
                        NameHints.Writer.TryWrite((peer,ApprovalVersion));
                    continue;
                }
                if(kind is "group-read" or "group-read-error"){CompleteRead(kind,data);continue;}
                if(kind is "private-read" or "private-command-error" && CompleteRead(kind,data))continue;
                if(kind=="desktop-self-read"){await QueueSelfRead(data);continue;}
                if(kind=="desktop-ack"){await QueueReceipt(data);continue;}
                if(kind=="group-receipt"){ReceiveMemberReceipt(data);continue;}
                if(kind is "desktop-vote" or "desktop-pin"){ReceiveVote(data,kind=="desktop-pin");continue;}
                if(!PrivateSocket)
                {
                    if(!GroupPacket(kind,data))continue;
                    if(kind is "group-text" or "group-media-offer")ArrivedFrom(data);
                    await inbox.Writer.WriteAsync((data.Clone(),false),stop.Token);
                    continue;
                }
                if(kind is "private-sent" or "private-uploaded" or "private-changed" or "private-reacted" or "private-pinned" or "private-read" or "private-command-error")
                {
                    if(sending is not { } pending || PacketKey(data,"id")!=pending.Id)continue;
                    if(kind is "private-changed" or "private-reacted" or "private-pinned" or "private-read")
                    {
                        if(pending.OriginalId=="" || packetConnection=="" || archiveWaiting || !Includes(pending.Target) ||
                            data.Text("phone")!=pending.Target || PacketKey(data,"originalId")!=pending.OriginalId)continue;
                        string key=Key(pending.Target,pending.Outgoing,pending.OriginalId);
                        if(kind=="private-read")
                        {
                            if(pending.Control=="read")pending.Result.TrySetResult(new(key,0,null));
                            continue;
                        }
                        bool reaction=kind=="private-reacted",pin=kind=="private-pinned";
                        if(!TryFlag(data,"outgoing",out var direction) || pending.Outgoing!=direction ||
                            (pin ? !PhonePins.Is(pending.Control) || !data.TryGetProperty("seconds",out var length) || length.ValueKind!=JsonValueKind.Number ||
                                        !length.TryGetInt32(out int seconds) || seconds!=PhonePins.Seconds(pending.Text) :
                             reaction ? pending.Control!="react" || !data.TryGetProperty("emoji",out var emoji) ||
                                        emoji.ValueKind!=JsonValueKind.String || !emoji.ValueEquals(pending.Text)
                                      : pending.Control is not ("edit" or "revoke") || data.Text("change")!=pending.Control))continue;
                        long at=data.GetProperty("at").GetInt64();
                        if(reaction || pin?ReactionTime(at):at>0)pending.Result.TrySetResult(new(key,at,null));
                        else pending.Result.TrySetException(Unknown());
                    }
                    else if(kind=="private-command-error")
                    {
                        bool knownDispatch=TryFlag(data,"dispatched",out var dispatched);
                        if(knownDispatch && dispatched && CanRecoverSend(pending,packetConnection) &&
                            !data.TryGetProperty("jid",out _) && (!data.TryGetProperty("phone",out var recipient) ||
                             recipient.ValueKind==JsonValueKind.String && recipient.ValueEquals(pending.Target)))
                            pending.Interrupted(packetConnection);
                        else pending.Result.TrySetException(pending.HasEvidence || !knownDispatch || dispatched
                            ?Unknown():new InvalidOperationException("设备未发出消息，请核对连接、联系人及归档状态。"));
                    }
                    else if(pending.OriginalId=="")pending.ConfirmPrivate(kind,data);
                }
                else if(kind=="private-text" && sending is {OriginalId:""} current && PacketKey(data)==current.Id &&
                    data.TryGetProperty("phone",out var peer) && peer.ValueKind==JsonValueKind.String &&
                    peer.ValueEquals(current.Target) && TryFlag(data,"outgoing",out var outgoing) && outgoing)
                {
                    if(data.TryGetProperty("archived",out _) && (!TryFlag(data,"archived",out var archived) ||
                        archived && (!ArchiveVerified || packetConnection!=Connection)))continue;
                    current.ObserveText(data);
                }
                else if(kind=="private-directory")
                    await QueueDirectory(data,packetConnection);
                else if(kind is "private-archive" or "private-chat-flags")
                    await QueueArchive(data,packetConnection,kind=="private-chat-flags");
                else if(kind=="private-batch")
                {
                    if(data.TryGetProperty("texts",out var texts) && texts.ValueKind==JsonValueKind.Array &&
                        texts.GetArrayLength() is >0 and <=100)
                        await historyPages.Writer.WriteAsync((data.Clone(),ArchiveVerified && Connection==packetConnection),stop.Token);
                    else if(data.Flag("flow"))_=ReturnHistoryCredit(packetConnection);
                }
                else if(kind=="private-media-offer" && data.Flag("history"))
                    await historyOffers.Writer.WriteAsync((data.Clone(),ArchiveVerified && Connection==packetConnection),stop.Token);
                else if(kind is "desktop-change" or "desktop-reaction" or "private-text" or "private-media-offer" or "private-media" or "private-media-error")
                {
                    if(kind is "private-text" or "private-media-offer")ArrivedFrom(data);
                    await inbox.Writer.WriteAsync((data.Clone(),ArchiveVerified && Connection==packetConnection),stop.Token);
                }
            }
            Interrupted("设备进程已结束，请重新连接。");
        }
        catch(OperationCanceledException) when(stop.IsCancellationRequested){}
        catch { if(!stop.IsCancellationRequested)Interrupted("设备进程未能返回有效状态，请重新连接。"); }
        finally { Terminate(process); }
    }

    internal static string Key(string phone,bool outgoing,string id)=>(outgoing?"true_":"false_")+phone[1..]+"@c.us_"+id;
    // A digest of an overlong WAHA ID can deduplicate a message, but cannot identify it on the phone.
    internal static string? ReferenceKey(string external,string address,bool outgoing,bool group=false)
    {
        var prefix=group?(outgoing?"true_":"false_")+address+"_":"wa:"+Key(address,outgoing,"");
        if(!external.StartsWith(prefix,StringComparison.Ordinal))return null;
        var key=external[prefix.Length..];
        return key.Length is 0 or >160 || key.Any(c=>c=='@' || char.IsWhiteSpace(c) || char.IsControl(c)) ||
            key.Length==64 && key.All(char.IsAsciiHexDigitUpper)?null:key;
    }
    internal static int? Ack(JsonElement packet)=>packet.TryGetProperty("ack",out var status) && status.ValueKind==JsonValueKind.Number &&
        status.TryGetInt32(out int ack) && ack is >=-1 and <=4 ? ack : null;
    // The helper sends bare keys. Never trim a different key into an existing ID.
    internal static string PacketKey(JsonElement item,string field="key")=>item.TryGetProperty(field,out var key) &&
        key.ValueKind==JsonValueKind.String && key.GetString() is {Length:>0 and <=160} id &&
        !id.Any(c=>c=='@' || char.IsWhiteSpace(c) || char.IsControl(c))?id:"";
    // Protocol fields are already canonical. A malformed field must never
    // be trimmed into another contact or throw away a whole page of traffic.
    internal static string WireText(JsonElement row,string field,int max=240)=>
        row.TryGetProperty(field,out var v) && v.ValueKind==JsonValueKind.String &&
        v.GetString() is {} text && text.Length<=max && !text.Contains('\0')?text:"";

    internal static bool OptionalFlag(JsonElement row,string field,out bool value)
    {
        value=false;
        return !row.TryGetProperty(field,out _) || TryFlag(row,field,out value);
    }

    internal static bool TryFlag(JsonElement row,string field,out bool value)
    {
        row.TryGetProperty(field,out var flag);
        value=flag.ValueKind==JsonValueKind.True;
        return flag.ValueKind is JsonValueKind.True or JsonValueKind.False;
    }
    internal static bool ReactionTime(long at)=>at>=1_230_768_000_000 && at<=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+86_400_000;
    static WahaClient.Reaction? Reaction(JsonElement row)=>
        row.ValueKind==JsonValueKind.Object && TryFlag(row,"mine",out var mine) &&
        row.TryGetProperty("at",out var stamp) && stamp.ValueKind==JsonValueKind.Number && stamp.TryGetInt64(out var at) &&
        row.TryGetProperty("emoji",out var emoji) && emoji.ValueKind==JsonValueKind.String &&
        emoji.GetString() is {} text?new(mine,text,at):null;

    internal static WahaClient.Reaction[]? Reactions(JsonElement row)=>
        row.TryGetProperty("reactions",out var items) && items.ValueKind==JsonValueKind.Array && items.GetArrayLength() is 1 or 2
            ?items.EnumerateArray().Select(Reaction).OfType<WahaClient.Reaction>().ToArray():null;

    bool Includes(string number)=>Phone(number)&&number!=self&&(known?.Contains(number)??(scope==""||number==scope));

    // Only a verified full-inbox grant can discover a peer without a message.
    // Do not retain names, contact cards or arbitrary fields from the helper.
    async ValueTask QueueDirectory(JsonElement data,string connection)
    {
        if(!AllPrivate || connection=="" || connection!=Connection || archiveWaiting ||
            verifiedArchive!=connection && !ArchiveLimited ||
            !data.TryGetProperty("chats",out var chats) || chats.ValueKind!=JsonValueKind.Array ||
            chats.GetArrayLength() is 0 or >100)return;
        long limit=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+300;
        foreach(var row in chats.EnumerateArray())
        {
            if(row.ValueKind!=JsonValueKind.Object || row.TryGetProperty("jid",out _) ||
                !row.TryGetProperty("phone",out var peer) || peer.ValueKind!=JsonValueKind.String ||
                peer.GetString() is not {} phone || !Includes(phone) ||
                !row.TryGetProperty("at",out var stamp) || stamp.ValueKind!=JsonValueKind.Number ||
                !stamp.TryGetInt64(out long at) || at!=0 && (at<1_230_768_000 || at>limit) ||
                row.TryGetProperty("archived",out _) && (!TryFlag(row,"archived",out bool archived) || archived && !ArchiveVerified))
                continue;
            await directory.Writer.WriteAsync((phone,at),stop.Token);
        }
    }

    internal IReadOnlyList<(string Phone,long At)> PollDirectory()
    {
        if(!active || !AllPrivate || !CanDrain)return [];
        var rows=new List<(string Phone,long At)>();
        while(rows.Count<100 && contacts.TryRead(out var row))
            rows.Add(row);
        return rows;
    }

    async ValueTask QueueArchive(JsonElement data,string connection,bool flags)
    {
        if(!PrivateSocket || connection=="" || connection!=Connection || !includeArchived || archiveWaiting ||
            verifiedArchive!=connection && !archiveLimited ||
            !data.TryGetProperty("chats",out var chats) || chats.ValueKind!=JsonValueKind.Array ||
            chats.GetArrayLength()>20000)return;
        bool reset=false;
        if(!flags && !TryFlag(data,"snapshot",out reset))return;
        var changes=new List<PhoneFlag>();
        var rows=new List<(string Phone,bool Archived)>();
        foreach(var row in chats.EnumerateArray())
        {
            if(row.ValueKind!=JsonValueKind.Object ||
                !row.TryGetProperty("phone",out var peer) || peer.ValueKind!=JsonValueKind.String ||
                peer.GetString() is not {} phone || !Phone(phone) || phone==self || !Includes(phone))continue;
            if(flags)
            {
                bool? pin=TryFlag(row,"pinned",out bool pinned)?pinned:null;
                long? until=row.TryGetProperty("muteUntil",out var n) && n.ValueKind==JsonValueKind.Number &&
                    n.TryGetInt64(out var stamp) && stamp is >=-1 and <=253402300799 ? stamp:null;
                if(pin!=null || until!=null)changes.Add(new(phone,pin,until));
            }
            else if(TryFlag(row,"archived",out bool archived))rows.Add((phone,archived));
        }
        if(flags)
        {
            if(changes.Count>0)await archivePackets.Writer.WriteAsync(new(connection,false,[],changes.ToArray()),stop.Token);
            return;
        }
        if(!reset && rows.Count==0)return;
        await archivePackets.Writer.WriteAsync(new(connection,reset,rows.ToArray()),stop.Token);
    }

    internal IReadOnlyList<ArchivePacket> PollArchive()
    {
        var rows=new List<ArchivePacket>();
        if(!active || !PrivateSocket || !CanDrain)return rows;
        while(rows.Count<8 && archives.TryRead(out var packet))
            if(packet.Connection==Connection && includeArchived && !archiveWaiting)rows.Add(packet);
        return rows;
    }

    async Task ReturnHistoryCredit(string connection)
    {
        if(connection=="" || Connection!=connection)return;
        try { await Write(new {action="desktop-history-drained",connectionId=connection},connection,stop.Token); }
        catch { if(!stop.IsCancellationRequested && connection==Connection)Abandon("设备历史接收中断，请重新连接。"); }
    }

    internal IReadOnlyList<(string Phone,WahaClient.Message Message,string Connection)> Poll(
        Func<string,bool> allowed,Func<string,bool> mediaAllowed,Func<string,string,bool,int> matchCount)
    {
        var rows=new List<(string,WahaClient.Message,string)>();
        if(!PrivateSocket || !active || !CanDrain)return rows;
        bool CanFetch(string phone)=>media && Includes(phone) && allowed(phone) && mediaAllowed(phone);
        void Add(JsonElement item,bool verified,bool file=false,bool batch=false,string connection="")
        {
            // A malformed history entry must not cancel the whole connection or
            // roll back unrelated live messages in the same poll.
            bool archived=false;
            if(item.ValueKind!=JsonValueKind.Object ||
                !item.TryGetProperty("phone",out var address) || address.ValueKind!=JsonValueKind.String ||
                address.GetString() is not {} phone || !Phone(phone) ||
                !item.TryGetProperty("at",out var stamp) || stamp.ValueKind!=JsonValueKind.Number ||
                !stamp.TryGetInt64(out long at) || at<1_230_768_000 || at>DateTimeOffset.UtcNow.ToUnixTimeSeconds()+86400 ||
                !TryFlag(item,"outgoing",out bool outgoing) ||
                !OptionalFlag(item,"archived",out archived) || !OptionalFlag(item,"history",out var history) ||
                !OptionalFlag(item,"notify",out var notify) ||
                !item.TryGetProperty(file?"caption":"body",out var caption) || caption.ValueKind!=JsonValueKind.String)
            {InvalidRows++;return;}
            var id=PacketKey(item);
            var body=caption.GetString()!;
            if(id=="" || body.Length>16000 || body.Contains('\0')){InvalidRows++;return;}
            if(archived && !verified || !Includes(phone) || !allowed(phone)){FilteredRows++;return;}
            byte[]? bytes=null;
            string name="";
            if(file)
            {
                if(!CanFetch(phone) || history&&!AllPrivate)return;
                name=WahaClient.MediaName(WireText(item,"name"),WireText(item,"mime"));
                if(name==""){MediaIssues++;return;}
                if(!item.TryGetProperty("data",out var encoded) || encoded.ValueKind!=JsonValueKind.String ||
                    !encoded.TryGetBytesFromBase64(out bytes) || bytes.Length is 0 or >8*1024*1024 ||
                    !WahaClient.ValidMedia(bytes,name)){MediaIssues++;return;}
                if(string.IsNullOrWhiteSpace(body))body="[附件]";
            }
            if(!string.IsNullOrWhiteSpace(body))
                rows.Add((phone,new(Key(phone,outgoing,id),body,outgoing,at,outgoing?Ack(item):null,name,bytes,archived,
                    !batch && !history && notify,Reactions:Reactions(item),ReplyTo:MessageReplies.Key(item,id),
                    Poll:file?"":MessagePolls.Parse(item)),connection));
        }
        bool Consume((JsonElement Data,bool Archive) packet)
        {
            var payload=packet.Data;
            string connection=payload.Text("connectionId");
            // ReadLoop verified the session before enqueue. A reconnect can precede this poll.
            // Recheck the current contact grant, but never reuse a download token on another socket.
            bool verified=packet.Archive;
            switch(payload.Text("state"))
            {
                case "desktop-reaction":
                case "desktop-change":
                    string peer=WireText(payload,"phone",24),original=PacketKey(payload,"id"),change=WireText(payload,"change");
                    if(connection=="" || !OptionalFlag(payload,"archived",out var archived) || archived&&!verified ||
                        original=="" || !Includes(peer) || !allowed(peer) || payload.TryGetProperty("jid",out _) ||
                        !TryFlag(payload,"outgoing",out var sent))break;
                    string keyId=Key(peer,sent,original);
                    if(payload.Text("state")=="desktop-reaction")
                    {
                        if(Reaction(payload) is {} reaction)
                            rows.Add((peer,new(keyId,"",sent,0,ReceiptOnly:true,Reactions:[reaction]),connection));
                        break;
                    }
                    if(change is not ("edit" or "revoke"))break;
                    string text=change=="edit"?WireText(payload,"body",16000):"";
                    if(!payload.TryGetProperty("at",out var stamp) || stamp.ValueKind!=JsonValueKind.Number ||
                        !stamp.TryGetInt64(out long at) || at<0 || at>DateTimeOffset.UtcNow.ToUnixTimeSeconds()+86400 ||
                        change=="edit" && (at<1_230_768_000 || string.IsNullOrWhiteSpace(text)))
                    {InvalidRows++;break;}
                    rows.Add((peer,new(keyId,text,sent,0,Change:change,ChangedAt:at),connection));
                    break;
                case "private-media-offer":
                    if(Status!="WORKING")break;
                    if(connection=="")connection=Connection;
                    if(connection!=Connection)break;
                    string phone=payload.Text("phone"),key=PacketKey(payload);
                    bool outgoing=payload.Flag("outgoing");
                    bool allow=key!="" && (!payload.Flag("archived") || verified) &&
                        (!payload.Flag("history") || AllPrivate) && CanFetch(phone);
                    if(allow)
                    {
                        var id=Key(phone,outgoing,key);
                        int matches=matchCount(phone,id,outgoing);
                        allow=matches==0;
                        if(matches==1)
                        {
                            int? ack=outgoing?Ack(payload):null;
                            var reactions=Reactions(payload);
                            if(ack!=null || reactions!=null)
                                rows.Add((phone,new(id,"",outgoing,0,ack,ReceiptOnly:true,Reactions:reactions),connection));
                        }
                    }
                    replies.Add(()=>_=Fetch(payload.Text("token"),allow,connection));
                    break;
                case "private-media-error":
                    if(CanFetch(payload.Text("phone")))MediaIssues++;
                    break;
                case "private-media": Add(payload,verified,file:true,connection:connection);return false;
                default: Add(payload,verified,connection:connection);break;
            }
            return true;
        }
        // Service live traffic first, then a bounded share of pending downloads
        // and one history page. Continuous arrivals must not starve backfill.
        for(int i=0;i<8 && live.TryRead(out var next);i++)
            if(!Consume(next))return rows; // One attachment per commit, ahead of later history.
        for(int i=0;i<8 && offers.TryRead(out var offer);i++)Consume(offer);
        if(pages.TryRead(out var page))
        {
            if(page.Data.Flag("flow"))replies.Add(()=>_=ReturnHistoryCredit(page.Data.Text("connectionId")));
            foreach(var row in page.Data.GetProperty("texts").EnumerateArray())Add(row,page.Archive,batch:true);
        }
        return rows;
    }

    async Task Fetch(string token,bool allow,string connection)
    {
        try {await Write(new {action="media-fetch",token,allow},connection,stop.Token);}
        catch { if(!stop.IsCancellationRequested && connection==Connection && Status=="WORKING")Abandon("设备附件接收中断，请重新连接。"); }
    }

    internal Task<WahaClient.Sent> Send(string expectedMe,string peer,string text,string filename,
        byte[]? attachment,bool confirm,CancellationToken token,Workspace.Quote? replyTo=null,int? requiredApproval=null,string? submission=null)
    {
        var connection=state.Connection;
        if(!PrivateSocket || !confirm || !active || connection=="" || expectedMe!=self || !Includes(peer))
            throw new InvalidOperationException("请重新核对账号、接收范围及发送对象。");
        if(attachment!=null && !media)throw new InvalidOperationException("请先授权媒体并重新连接。");
        if(attachment==null && string.IsNullOrWhiteSpace(text))throw new InvalidOperationException("请填写回复。");
        var pending=new Pending(peer,text:text,control:attachment==null?"send":"media-send",
            sendConnection:connection,recoverText:attachment==null && replyTo==null,sendApproval:ApprovalVersion,
            sendToken:token,submission:submission,requiredApproval:requiredApproval);
        string mime=attachment==null?"":WahaClient.Mime(filename);
        string kind=WahaClient.MediaKind(mime,text);
        var quote=replyTo==null?null:new {id=replyTo.Id,outgoing=replyTo.Outgoing,text=replyTo.Text};
        return Submit(pending,new {action=pending.Control,phone=peer,id=pending.Id,text,quote,
            connectionId=connection,kind,name=filename,mime,data=attachment},connection,token);
    }

    internal Task<WahaClient.Sent> SubmitControl(string expectedMe,string peer,string originalId,bool outgoing,
        string kind,string text,CancellationToken token)
    {
        var connection=Connection;
        if(!PrivateSocket || !active || archiveWaiting || connection=="" || expectedMe!=self || !Includes(peer) || originalId=="")
            throw new InvalidOperationException("请重新核对账号、接收范围及发送对象。");
        var pending=new Pending(peer,text:text,originalId:originalId,control:kind,outgoing:outgoing);
        string id=pending.Id;
        object command=kind switch {
            "read"=>new {action="desktop-read",phone=peer,id,originalId,connectionId=connection},
            "react"=>new {action="desktop-react",phone=peer,id,originalId,outgoing,emoji=text,connectionId=connection},
            "pin" or "unpin"=>new {action="desktop-pin",phone=peer,id,originalId,outgoing,seconds=PhonePins.Seconds(text),connectionId=connection},
            _=>new {action="desktop-change",phone=peer,id,originalId,text,connectionId=connection}
        };
        return Submit(pending,command,connection,token);
    }

    bool CanRecoverSend(Pending pending,string connection)=>PrivateSocket && active && !archiveWaiting &&
        !stop.IsCancellationRequested && connection==Connection && pending.CanRecover(connection,ApprovalVersion) && Includes(pending.Target);

    async Task<WahaClient.Sent> Submit(Pending pending,object command,string connection,CancellationToken token)
    {
        if(Interlocked.CompareExchange(ref sending,pending,null)!=null)
            throw new InvalidOperationException("本账号仍有待确认的发送。");
        LastSubmission=pending.Id;
        bool started=false,acquired=false;
        try
        {
            // A lock cancels queued sends and receipt waits. Once a line starts,
            // truncating it would corrupt the next command on this receiver's pipe.
            using var deadline=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
            deadline.CancelAfter(TimeSpan.FromSeconds(45));
            using var activeSend=CancellationTokenSource.CreateLinkedTokenSource(token,deadline.Token);
            using var attempt=pending.Control=="read"?TrackRead(pending.Target,[pending.OriginalId],activeSend):null;
            if(pending.Control=="read")
            {
                int approval=ApprovalVersion;
                await receiptGate.WaitAsync(activeSend.Token);
                acquired=true;
                if(approval!=ApprovalVersion || archiveWaiting || Connection!=connection || !Includes(pending.Target))
                    throw new InvalidOperationException("连接已改变，请重新核对账号。");
            }
            if(PrivateSocket)await Write(new {action="add",phone=pending.Target,connectionId=connection},connection,activeSend.Token,deadline.Token);
            started=true;
            await Write(command,connection,activeSend.Token,deadline.Token,pending);
            if(pending.Control=="read")return await AwaitRead(pending.Result.Task,connection,pending.Id,activeSend.Token);
            try {return await pending.Result.Task.WaitAsync(activeSend.Token);}
            catch(OperationCanceledException) when(deadline.IsCancellationRequested && !token.IsCancellationRequested &&
                CanRecoverSend(pending,connection))
            {
                // Only a fully written plain text can recover on timeout.
                // Locking the workspace or withdrawing a grant never qualifies.
                pending.Interrupted(connection);
                return await pending.Result.Task;
            }
        }
        catch(InvalidOperationException ex) when(ex is not ObjectDisposedException){throw;}
        catch {throw started?Unknown():new InvalidOperationException("未发送，请重新核对设备连接。");}
        finally
        {
            if(acquired)receiptGate.Release();
            Interlocked.CompareExchange(ref sending,null,pending);
        }
    }

    void Terminate()=>Terminate(child);
    static void Terminate(Process process)
    {
        try { if(!process.HasExited){process.Kill();process.WaitForExit(500);} }
        catch(Exception e) when(e is InvalidOperationException or Win32Exception) { }
    }

    int disposed;
    public void Dispose()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        active=false;
        try
        {
            Fail("设备已停止。");
            if(Engine==Native)
            {
                try { child.StandardInput.Close();child.WaitForExit(350); }
                catch(Exception e) when(e is IOException or InvalidOperationException) { }
            }
            Terminate();
            child.Dispose();
        }
        // A broken child pipe must not prevent releasing this account or stop other receivers.
        catch(Exception e) when(e is IOException or InvalidOperationException or Win32Exception) { }
        finally { lease.Dispose(); }
    }
}
