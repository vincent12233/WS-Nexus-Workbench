import {useLayoutEffect,useRef,useState} from 'preact/hooks'
import {call,trial} from './api.js'
import {Page,Modal} from './modules.jsx'
import {ArrowsOut,Check,Shield,RotateCcw} from './icons.js'
import {defaultAdminOrigin,usesDefaultAdmin,pairingRequest,webAdminClient} from './admin.mjs'
import './admin.css'

export function useWebAdmin(enabled,apply){
  const client=useRef(null)
  const [status,update]=useState({state:null,busy:true,error:''})
  useLayoutEffect(()=>{
    if(!enabled)return
    const session=webAdminClient({call,update,apply})
    client.current=session
    session.start()
    return ()=>{session.stop();client.current=null}
  },[enabled])
  return {...status,client:client.current}
}

function Pair({client,busy}){
  const [origin,setOrigin]=useState(defaultAdminOrigin)
  const [code,setCode]=useState('')
  const [confirm,agree]=useState(false)
  const [detailed,detail]=useState(false)
  const [problem,warn]=useState('')
  function changeOrigin(value){
    setOrigin(value);setCode('');agree(false);detail(false);warn('')
  }
  async function openDefault(){
    if(!usesDefaultAdmin(origin)||busy)return
    try{warn('');await call('webAdmin.openDefault')}catch(e){warn(e.message)}
  }
  function submit(e){
    e.preventDefault()
    if(busy)return
    try{
      const request=pairingRequest(origin,code,confirm)
      warn('');setCode('');agree(false)
      client.pair({...request,detailed})
    }catch(error){warn(error.message)}
  }
  return <form onSubmit={submit} autoComplete="off" noValidate>
    <h2>连接远程管理后台</h2>
    <p>登录 Web 管理后台，点击「添加设备」生成配对码。配对码有效期为 10 分钟，只能使用一次。</p>
    <div class="web-server">
      <label class="field">服务器地址
        <input type="url" dir="ltr" autoComplete="off" spellCheck={false} value={origin} maxLength={320}
          placeholder="https://admin.example.com" disabled={busy}
          onInput={e=>changeOrigin(e.currentTarget.value)}/>
      </label>
      {usesDefaultAdmin(origin)?
        <button type="button" class="btn" disabled={busy} onClick={openDefault}><ArrowsOut/>在浏览器打开管理后台</button>:
        <button type="button" class="btn" disabled={busy} onClick={()=>changeOrigin(defaultAdminOrigin)}><RotateCcw/>恢复默认地址</button>}
    </div>
    {!usesDefaultAdmin(origin)&&<p>请自行在浏览器中打开自定义地址，核对域名后使用该网站生成的配对码。</p>}
    <label class="field">一次性配对码
      <input type="password" dir="ltr" autoComplete="one-time-code" spellCheck={false} value={code}
        placeholder="粘贴 32 位配对码" disabled={busy} maxLength={80}
        onInput={e=>{setCode(e.currentTarget.value);warn('')}}/>
    </label>
    <Scope/>
    <label class="web-consent"><input type="checkbox" checked={detailed} disabled={busy}
      onChange={e=>detail(e.currentTarget.checked)}/>允许另行上报渠道汇总，便于管理员排查接收异常（可选）。</label>
    <label class="web-consent"><input type="checkbox" checked={confirm} disabled={busy}
      onChange={e=>{agree(e.currentTarget.checked);warn('')}}/>我信任此服务器，并允许管理员查看上述状态和管理这些偏好。</label>
    {problem&&<p class="attention" role="alert">{problem}</p>}
    <button class="btn primary" type="submit" disabled={busy||!confirm||!code.trim()||!origin.trim()}>配对并连接</button>
  </form>
}

function Scope(){
  return <div class="web-scope">
    <strong><Shield/>同步范围</strong>
    <p>工作区解锁后约每分钟同步应用版本、系统类型、账号分类与在线数量、今日收发总数、资源用量、备份和自动化状态。</p>
    <p>开启渠道汇总后，另传每个渠道的实时与补收计数、导入量、距上次实时新增的分钟数、断线待核对和收发回执异常数量。</p>
    <p>企业后台的员工可查看汇总状态。管理员可调整自动锁定，管理员和操作员可调整通知、关闭窗口行为、深浅模式和界面密度。同步时以 Web 设置为准。</p>
    <p>不上传手机号、客户资料、消息正文或 WhatsApp 凭据。锁定或退出后暂停同步。</p>
  </div>
}

function Connected({state,busy,client}){
  const [prompt,ask]=useState(false)
  const [error,warn]=useState('')
  async function open(){
    try{warn('');await call('webAdmin.open')}catch(e){warn(e.message)}
  }
  const license=state.license
  const expiry=license?.expiresAt&&new Date(license.expiresAt)
  const days=expiry?Math.ceil((expiry.getTime()-Date.now())/86400000):null
  const last=state.lastSuccess&&new Date(state.lastSuccess).toLocaleString('zh-CN',{hour12:false})
  return <>
    <h2><Check/>已配对</h2>
    <strong class="web-origin" dir="ltr">{state.origin}</strong>
    <p role="status">{state.pending?'正在同步…':last?'上次同步成功于 '+last:'等待首次同步'}
      {state.revision>0&&' · 设置版本 '+state.revision}</p>
    {license&&<div class="web-scope">
      <strong>{license.company} · {license.plan}</strong>
      <p>{license.maxDevices?'设备名额 '+license.maxDevices+' 台':'不限设备数量'} · {expiry?'有效至 '+expiry.toLocaleString('zh-CN'):'长期有效'}</p>
      {expiry&&days<=14&&<p class="attention" role="status">
        {days>0?'授权还剩 '+days+' 天，请联系企业管理员续期。':state.graceEnded?'授权宽限期已结束，现可在本机管理偏好。':
          '授权已到期。保留已同步的偏好至宽限期结束（'+license.graceHours+' 小时），请联系管理员续期。'}
        本机消息、备份与导出不受影响。</p>}
    </div>}
    <div class="web-actions">
      <button class="btn primary" onClick={open}><ArrowsOut/>在浏览器打开管理后台</button>
      <button class="btn" disabled={busy||state.pending} onClick={()=>client.retry()}><RotateCcw/>立即同步</button>
    </div>
    {error&&<p class="attention" role="alert">{error}</p>}
    <Scope/>
    {license&&<>
      <p>渠道汇总 · {state.detailed?'已启用':'未启用'}。关闭后，下次成功同步将清除后台的渠道汇总。</p>
      <button class="btn" disabled={busy||state.pending} onClick={()=>ask('report')}>{state.detailed?'停止上报渠道汇总':'开启渠道汇总'}</button>
      {prompt==='report'&&<Modal title="渠道汇总" close={()=>ask(false)}>
        <p>{state.detailed?'停止上报各渠道的汇总。基础设备状态仍会继续同步。':'确认向已配对的企业后台提供各渠道汇总。仅提供统计数据，登录名、对话、消息编号和客户资料留在本机。'}</p>
        <div class="form-actions"><button class="btn" onClick={()=>ask(false)}>取消</button>
          <button class="btn primary" disabled={busy||state.pending} onClick={()=>{ask(false);client.reporting(!state.detailed)}}>{state.detailed?'确认停止':'确认开启'}</button></div>
      </Modal>}
    </>}
    <button class="link" disabled={busy} onClick={()=>ask(true)}>断开 Web 管理</button>
    {prompt===true&&<Modal title="断开 Web 管理" close={()=>ask(false)}>
      <p>断开后停止上传状态和接收设置，保留当前偏好及 WhatsApp 连接。请在 Web 后台核对设备是否已移除，离线时需要手动撤销。</p>
      <div class="form-actions"><button class="btn" onClick={()=>ask(false)}>取消</button>
        <button class="btn primary" disabled={busy} onClick={()=>{ask(false);client.disconnect()}}>确认断开</button></div>
    </Modal>}
  </>
}

export function Admin({active,demo,webAdmin}){
  const {state,busy,error,client}=webAdmin
  if(!active)return null
  return <Page class="web-connection" title="Web 管理" icon={ArrowsOut}>
    <div class="web-link">
      {demo||trial?<><h2>远程管理仅适用于桌面工作区</h2><p>示例和试用工作区不会连接管理服务器，也不会上传状态或设置。</p></>:<>
        {(error||state?.error)&&<p class="attention" role="alert">{error||state.error}</p>}
        {!state?busy?<p role="status">正在读取配对状态…</p>:
          <button class="btn" onClick={()=>client.retry()}>重新读取</button>:
          state.connected?<Connected state={state} client={client} busy={busy}/>:
          state.pending?<p role="status">正在核对配对码…</p>:<Pair client={client} busy={busy}/>}
      </>}
    </div>
  </Page>
}
