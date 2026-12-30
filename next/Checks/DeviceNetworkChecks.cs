namespace Nexus;

internal static class DeviceNetworkChecks
{
    internal static void Run()
    {
        static void Check(bool ok,string message)
        {
            if(!ok)throw new Exception("设备网络检查失败 · "+message);
        }

        // A VPN or proxy switch must be visible to a helper that cannot get through.
        static string Route(string? servers,string? bypass=null)=>
            DeviceNetwork.Configure(new Dictionary<string,string?>(),false,()=>(servers,bypass));
        Check(Route("127.0.0.1:7890")==Route("https=127.0.0.1:7890")&&Route(null)==Route("")&&
            new[]{Route(null),Route("127.0.0.1:7890"),Route("127.0.0.1:7897"),Route("127.0.0.1:7890","localhost")}
                .Distinct().Count()==4,"识别代理切换");

        // One fault recurring without a stable minute stops. Network trouble never does.
        var plan=new RestartPlan();
        var waits=Enumerable.Range(0,RestartPlan.Limit).Select(_=>plan.Next(0,false)).ToArray();
        Check(waits.SequenceEqual(new long?[]{1000,3000,10000,30000,60000,60000}),"重启间隔");
        Check(plan.Next(0,false)==null,"反复出错时停止");
        Check(plan.Next(RestartPlan.Settled,false)==1000,"稳定运行后重新计次");
        for(int i=0;i<500;i++)Check(plan.Next(0,true) is >0 and <=60000,"断网期间持续重连");
        Check(plan.Next(0,false)==60000,"断网不占用出错次数");
        foreach(var status in new[]{"STARTING","RECONNECTING"})
        {
            Check(!RestartPlan.Stalled(status,85_500),"连接退避和握手期间保留进程");
            Check(!RestartPlan.Stalled(status,RestartPlan.StuckAfter-1) &&
                RestartPlan.Stalled(status,RestartPlan.StuckAfter),"持续无进展才重启进程");
        }
        foreach(var status in new[]{"WORKING","SCAN_QR_CODE","FAILED","REVOKED"})
            Check(!RestartPlan.Stalled(status,long.MaxValue),"空闲、待扫码和终止状态不触发重启");

        foreach(var native in new[]{false,true})
        {
            var direct=new Dictionary<string,string?>(StringComparer.OrdinalIgnoreCase){
                ["NODE_OPTIONS"]="--inspect",["node_extra_ca_certs"]="file",["SSLKEYLOGFILE"]="file",
                ["NODE_TLS_REJECT_UNAUTHORIZED"]="0"
            };
            DeviceNetwork.Configure(direct,native,()=>default);
            Check(!direct.ContainsKey("HTTPS_PROXY")&&!direct.ContainsKey("SSLKEYLOGFILE")&&
                !direct.ContainsKey("NODE_OPTIONS")&&!direct.ContainsKey("NODE_EXTRA_CA_CERTS")&&
                !direct.ContainsKey("NODE_TLS_REJECT_UNAUTHORIZED"),"直连和运行环境");
            Check(native?direct.Count==0:direct.Count==2&&direct["NODE_USE_SYSTEM_CA"]=="1"&&
                direct["NODE_USE_ENV_PROXY"]=="1","系统证书与下载代理");

            var manual=new Dictionary<string,string?>(StringComparer.OrdinalIgnoreCase){["no_proxy"]="local.example"};
            DeviceNetwork.Configure(manual,native,()=>("http=other:80; https=127.0.0.1:7890; socks=other:1080",
                "localhost;*.internal.example;192.168.0.1;<local>"));
            Check(manual["HTTPS_PROXY"]=="http://127.0.0.1:7890"&&
                manual["NO_PROXY"]=="local.example,localhost,*.internal.example,192.168.0.1","系统代理和例外");

            var custom=new Dictionary<string,string?>{["https_proxy"]="http://localhost:3128",["NO_PROXY"]="*"};
            DeviceNetwork.Configure(custom,native,()=>throw new Exception("不应覆盖环境代理"));
            Check(custom["https_proxy"]=="http://localhost:3128"&&custom["NO_PROXY"]=="*"&&
                !custom.ContainsKey("HTTPS_PROXY"),"已有环境优先");

            foreach(var value in new[]{"http=other:80;ftp=other:21","socks://nonhttp:1080","user:pass@relay:68",
                "https://relay.example/path","https://relay.example?query","http://:bad"})
            {
                var env=new Dictionary<string,string?>();
                DeviceNetwork.Configure(env,native,()=>(value,"*"));
                Check(!env.ContainsKey("HTTPS_PROXY")&&!env.ContainsKey("NO_PROXY"),"无效或不适用的设置");
            }
            var single=new Dictionary<string,string?>();
            DeviceNetwork.Configure(single,native,()=>("https://relay.example:9876/",null));
            Check(single["HTTPS_PROXY"]=="https://relay.example:9876","单一代理");
        }
    }
}
