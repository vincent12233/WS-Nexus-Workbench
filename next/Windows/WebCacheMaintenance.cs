namespace Nexus.Windows;

// One job per unlocked desktop session. Paths, profile keys and the immutable
// deletion plan stay native. No RPC accepts a path or a list of target files.
internal sealed class WebCacheMaintenance : IDisposable
{
    internal const int DefaultLimit=256;
    readonly WebChatProfiles profiles;
    readonly Func<IReadOnlyDictionary<string,string>> bindings;
    readonly Func<string,string,bool> ready;
    readonly Func<bool> idle;
    readonly Func<long> clock;
    readonly Action<int> persist;
    readonly CancellationTokenSource lifetime=new();
    readonly object gate=new();
    readonly Timer? timer;
    int setting;
    bool running;
    long nextCheck,validUntil;
    readonly HashSet<string> deferred=[];
    long retryUntil;
    string preview="",error="";
    WebChatProfiles.Estimate? estimate;
    object? last;

    internal WebCacheMaintenance(WebChatProfiles profiles,Func<IReadOnlyDictionary<string,string>> bindings,
        Func<string,string,bool> ready,Func<bool> idle,int saved,Action<int> persist,bool schedule=true,Func<long>? clock=null)
    {
        this.profiles=profiles;
        this.bindings=bindings;
        this.ready=ready;
        this.idle=idle;
        this.clock=clock??(()=>Environment.TickCount64);
        this.persist=persist;
        setting=saved is >=16 and <=8192 or >=-8192 and <=-16?saved:DefaultLimit;
        if(schedule)timer=new Timer(_=>Check(),null,TimeSpan.FromMinutes(1),TimeSpan.FromMinutes(1));
    }

    internal object Request(string action,int limit=0,bool automatic=false,string ticket="")
    {
        lock(gate)
        {
            if(lifetime.IsCancellationRequested)throw new InvalidOperationException("工作区已锁定。");
            if(action!="cache.status" && running)throw new InvalidOperationException("正在处理缓存，请稍候。");
            var now=clock();
            if(now>=validUntil){preview="";estimate=null;}
            switch(action)
            {
                case "cache.settings":
                    if(limit is <16 or >8192)throw new InvalidOperationException("请设置 16 至 8192 MB 的整数上限。");
                    int value=automatic?limit:-limit;
                    persist(value);
                    setting=value;
                    deferred.Clear();
                    nextCheck=0;
                    break;
                case "cache.estimate": Start(false,null);break;
                case "cache.clear":
                    if(ticket=="" || ticket!=preview || estimate?.Count is not >0)
                        throw new InvalidOperationException("清理范围已变化，请重新估算。");
                    Start(false,estimate);
                    break;
                case "cache.status":break;
                default: throw new InvalidOperationException();
            }
            return new {running,limit=Math.Abs(setting),automatic=setting>0,preview,error,last,
                estimate=estimate==null?null:new {bytes=estimate.Bytes,files=estimate.Count,
                    busy=estimate.Busy,locked=estimate.Locked,unsafeFiles=estimate.Unsafe}};
        }
    }

    internal void Check()
    {
        lock(gate)
        {
            long now=clock();
            // Expire native file metadata even if the page was closed and
            // automatic cleanup has been switched off.
            if(now>=validUntil){preview="";estimate=null;}
            if(lifetime.IsCancellationRequested || running || setting<=0 || now<nextCheck || now<validUntil || !idle())return;
            Start(true,null);
        }
    }

    void Start(bool automatic,WebChatProfiles.Estimate? plan)
    {
        running=true;
        preview=error="";
        estimate=null;
        validUntil=0;
        var token=lifetime.Token;
        bool Ready(string account,string key)=>!token.IsCancellationRequested && (!automatic || idle()) && ready(account,key);
        _=Task.Run(()=>
        {
            int delay=30;
            try
            {
                var scope=plan??profiles.Scan(bindings(),Ready,token);
                token.ThrowIfCancellationRequested();
                if(plan==null && !automatic)
                {
                    lock(gate)
                    {
                        estimate=scope;
                        preview=Guid.NewGuid().ToString("N");
                        validUntil=clock()+5*60_000;
                    }
                    return;
                }
                if(automatic)
                {
                    // Finish an over-limit round for the same bindings that were
                    // busy, even if other accounts have since fallen below the limit.
                    if(scope.Bytes>=setting*1024L*1024)
                    {
                        deferred.Clear();
                        deferred.UnionWith(scope.Deferred);
                        retryUntil=clock()+60*60_000;
                    }
                    else
                    {
                        if(clock()>=retryUntil)deferred.Clear();
                        foreach(var (account,files) in scope.Files.ToArray())
                            if(!deferred.Contains(files[0].Key))scope.Files.Remove(account);
                        if(deferred.Count>0)delay=10;
                        if(scope.Files.Count==0)return;
                    }
                }
                var result=profiles.Clear(scope,Ready,token);
                if(automatic)
                {
                    foreach(var items in scope.Files.Values)
                    {
                        string key=items[0].Key;
                        if(result.Deferred.Contains(key))deferred.Add(key);
                        else deferred.Remove(key);
                    }
                }
                if(result.Busy>0)delay=10;
                lock(gate)last=new {automatic,at=DateTime.Now.ToString("yyyy-MM-dd HH:mm"),
                    bytes=result.Bytes,files=result.Count,busy=result.Busy,locked=result.Locked,
                    unsafeFiles=result.Unsafe,changed=result.Changed};
            }
            catch(OperationCanceledException) when(token.IsCancellationRequested){}
            catch(Exception){lock(gate)error="缓存检查未完成，请稍后重新估算。";}
            finally
            {
                lock(gate)
                {
                    running=false;
                    if(automatic || plan!=null)nextCheck=clock()+delay*60_000;
                }
            }
        });
    }

    public void Dispose()
    {
        timer?.Dispose();
        lifetime.Cancel();
    }
}
