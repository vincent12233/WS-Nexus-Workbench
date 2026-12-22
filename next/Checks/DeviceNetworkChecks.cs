namespace Nexus;

internal static class DeviceNetworkChecks
{
    internal static void Run()
    {
        static void Check(bool ok,string message)
        {
            if(!ok)throw new Exception("设备网络检查失败 · "+message);
        }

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
