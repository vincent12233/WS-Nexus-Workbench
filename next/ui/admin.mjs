// The native browser launcher owns the fixed target. Never forward an input URL.
export const defaultAdminOrigin='https://nexus-admin-production-25c847e2.up.railway.app'
export const usesDefaultAdmin=address=>address.trim().toLowerCase().replace(/\/$/,'')===defaultAdminOrigin

// Keep the code out of URLs, browser storage and the persistent connection status.
export function pairingRequest(address,code,confirmed){
  const value=address.trim()
  const invalid=()=>{throw Error('请输入 HTTPS 根地址，例如 https://admin.example.com。不要填写路径、账号或参数。')}
  if(!/^https:\/\/[^/?#\\@%\s]+\/?$/i.test(value))invalid()
  let url
  try {url=new URL(value)}catch{invalid()}
  if(!url.hostname||url.username||url.password||url.pathname!=='/'||url.search||url.hash||url.port==='0')invalid()
  const host=url.hostname.toLowerCase().replace(/\.$/,'')
  if(host.startsWith('[')?/^\[::(?:1|ffff:7f[0-9a-f]{2}:[0-9a-f]+)?\]$/.test(host):
    !host.includes('.')||host.endsWith('.localhost')||/^(127|169\.254)\./.test(host)||host==='0.0.0.0'){
    throw Error('请填写远程服务器的完整域名或 IP 地址，不能使用本机地址。')
  }
  const key=code.trim()
  if(!/^[a-zA-Z0-9_-]{32}$/.test(key))throw Error('请输入 Web 管理后台生成的 32 位一次性配对码。')
  if(!confirmed)throw Error('请核对地址并确认同步范围。')
  return {origin:url.origin,code:key,confirm:true}
}

// One coordinator per unlocked workbench, including when the pairing tab is closed.
// Native requests start the network transfer off the session lock. Poll for its
// result while pending, and only start another heartbeat after the last one ends.
export function webAdminClient({call,update,apply,after=setTimeout,cancel=clearTimeout}){
  let state=null,busy=false,stopped=false,timer
  async function run(action,args){
    if(stopped||busy)return false
    cancel(timer)
    busy=true
    let error=''
    update({state,busy,error})
    try{
      const result=await call('webAdmin.'+action,args)
      if(stopped)return false
      if(action==='sync'){
        state=result.state
        if(result.options)await apply(result.options,()=>!stopped)
      }else state=result
      return true
    }catch(e){
      // A failed native write may already have consumed the pending network
      // result. Recheck locally before offering another action to the operator.
      error=/[\u3400-\u9fff]/.test(e.message)?e.message:'Web 管理连接异常，请稍后重试。'
      if(!stopped&&(state?.pending||action==='pair'||action==='disconnect')){
        try{state=await call('webAdmin.state')}catch{ /* Keep the previous state for retry. */ }
      }
      return false
    }finally{
      busy=false
      if(!stopped){
        update({state,busy,error})
        if(state?.pending||state?.connected){
          const delay=error?60000:state.pending?1000:action==='state'||action==='pair'||action==='reporting'?0:60000
          timer=after(()=>run('sync'),delay)
        }else if(!state)timer=after(()=>run('state'),60000)
      }
    }
  }
  return {
    start:()=>run('state'),
    retry:()=>run(state?.connected||state?.pending?'sync':'state'),
    reporting:enabled=>state?.connected&&!state.pending&&run('reporting',{enabled,confirm:true}),
    pair:args=>state&&!state.connected&&!state.pending&&run('pair',args),
    disconnect:()=>state?.connected&&run('disconnect',{confirm:true}),
    stop(){stopped=true;cancel(timer)}
  }
}
