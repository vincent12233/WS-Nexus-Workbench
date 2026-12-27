import { BrandMark } from './brand.jsx'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Lock, ArrowRight, Monitor, Phone, Radio, Eye, EyeSlash, Sun, Moon } from './icons.js'
import { FirstRestore } from './maintenance.jsx'
import { call, lockSession, trial } from './api.js'

export function Brand({workspace}) {
  return <div class="brand">
    <BrandMark/><span class={workspace?'workspace-name':undefined} title={workspace}>{workspace||'WS Nexus'}</span>
  </div>
}

function WorkspaceArt() {
  // Draw the same mark used by the desktop icon on three translucent planes.
  return <svg class="entry-art" viewBox="0 0 400 390" aria-hidden="true">
    <defs>
      <pattern id="node-grid" width="20" height="20" patternUnits="userSpaceOnUse">
        <circle cx="10" cy="10" r="1" fill="#a8dcff" opacity=".22"/>
      </pattern>
      <linearGradient id="glass" x2="1" y2="1">
        <stop stop-color="#8fffe9" stop-opacity=".78"/><stop offset=".46" stop-color="#38d7c8" stop-opacity=".42"/>
        <stop offset="1" stop-color="#315aec" stop-opacity=".24"/>
      </linearGradient>
      <linearGradient id="rim" x2=".25" y2="1">
        <stop stop-color="#87deff" stop-opacity=".4"/><stop offset="1" stop-color="#95ffe7"/>
      </linearGradient>
      <path id="plane" d="M185 87 Q200 79 215 87 L320 144 Q337 154 320 164 L215 222 Q200 230 185 222 L80 164 Q63 154 80 144Z"/>
    </defs>
    <rect width="400" height="390" fill="url(#node-grid)"/>
    <g stroke="#8cefe6" fill="none" stroke-width="1">
      <path d="M-8 122 194 10 Q200 7 206 10 L408 122 M-8 270 194 382 Q200 385 206 382 L408 270" opacity=".25"/>
      <path d="M-8 148 200 32 408 148 M-8 244 200 360 408 244" stroke-dasharray="3 6" opacity=".55"/>
      <path d="M0 88 116 152 M400 90 285 153 M0 304 115 240 M400 304 285 240" opacity=".65"/>
    </g>
    {[[40,110],[356,114],[40,282],[356,280],[200,32],[200,360]].map(([cx,cy])=>
      <g key={cx+'-'+cy} fill="#8fffe9"><circle cx={cx} cy={cy} r="10" opacity=".13"/><circle cx={cx} cy={cy} r="3.5"/></g>)}
    {[86,43,0].map((y,i)=><g key={y} transform={'translate(0 '+y+')'} opacity={.46+i*.27}>
      <use href="#plane" y="7" fill="#113354" stroke="#69d2ed"/>
      <use href="#plane" fill="url(#glass)" stroke="url(#rim)" stroke-width="1.8"/>
    </g>)}
    <g transform="matrix(2.55 -1.4 2.55 1.4 118 155)"><BrandMark size={32}/></g>
  </svg>
}

function PasswordField({confirm,exists,busy}) {
  const [visible,reveal]=useState(false)
  const input=useRef(null)
  const field=confirm?'confirm':'password'
  const name=confirm?'确认密码':'资料库密码'
  useLayoutEffect(()=>{
    if(!confirm&&document.activeElement===document.body)input.current.focus({preventScroll:true})
  },[])
  useEffect(()=>{if(busy)reveal(false)},[busy])
  useEffect(()=>{
    const hide=()=>reveal(false)
    window.addEventListener('blur',hide)
    document.addEventListener('visibilitychange',hide)
    return ()=>{window.removeEventListener('blur',hide);document.removeEventListener('visibilitychange',hide)}
  },[])
  return <div class="entry-secret">
    <label for={'entry-'+field}>{name}</label>
    <div>
      <input ref={input} id={'entry-'+field} name={field} type={visible?'text':'password'} autoComplete="off" spellCheck={false}
        placeholder={confirm?'再输入一次':exists?'请输入密码':'至少 8 个字符'} required minLength={8} maxLength={256}/>
      <button type="button" class="entry-visibility" title={(visible?'隐藏':'显示')+name}
        aria-label={'显示'+name} aria-pressed={visible} aria-controls={'entry-'+field} disabled={busy}
        onMouseDown={e=>{if(e.button===0)e.preventDefault()}} onClick={()=>reveal(value=>!value)}>
        {visible?<EyeSlash/>:<Eye/>}
      </button>
    </div>
  </div>
}

export function Entry({initial,open, dark,toggle}) {
  const [status,setStatus]=useState(initial)
  const background=status?.background
  const exists=background||status?.exists
  const [error, setError] = useState('')
  const [recovering,recover]=useState(false)
  const [restored,finish]=useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(()=>{
    if(trial||initial)return
    call('session.status').then(setStatus).catch(e=>setError(e.message))
  },[])
  useEffect(()=>{
    if(!background||busy)return
    let active=true,pending=false
    async function check(){
      if(pending||document.hidden)return
      pending=true
      try {
        const next=await call('session.status')
        if(active&&!next.background)setStatus({...next,stopped:true})
      } catch {
        if(active)setError('暂时无法核对后台接收状态。')
      } finally { pending=false }
    }
    const timer=setInterval(check,5000)
    document.addEventListener('visibilitychange',check)
    return ()=>{active=false;clearInterval(timer);document.removeEventListener('visibilitychange',check)}
  },[background,busy])
  async function enter(e) {
    e.preventDefault()
    const element=e.currentTarget
    const demo = element.tagName === 'BUTTON'
    if (busy || !trial&&!status || demo&&background) return
    const empty = demo && element.value==='empty'
    const form = !demo && new FormData(element)
    if (!demo && !exists && form.get('password') !== form.get('confirm')) {
      setError('两次输入的密码不一致。')
      return
    }
    setBusy(true)
    setError('')
    try {
      const action = demo ? 'demo' : exists ? 'unlock' : 'create'
      const session = await call('session.'+action, demo ? {empty} : {password:form.get('password')})
      try { await open({...session,empty}) }
      catch (problem) { setStatus(await lockSession()); throw problem }
    } catch (problem) {
      if(background)element.reset()
      setError(background?'无法解锁，请检查资料库密码后重试。':problem.message)
      setBusy(false)
    }
  }
  if(recovering)return <FirstRestore dark={dark} close={async created=>{
    try {
      setStatus(await call('session.status'));finish(!!created);setError('')
    } catch(e) {setError(e.message)}
    recover(false)
  }}/>
  return <div class={'shell entry'+(dark?' dark':'')}>
    <section>
      <header>
        <Brand/>
        <WorkspaceArt/>
        <button class="entry-theme" type="button" onClick={toggle}>{dark?<Sun/>:<Moon/>}{dark?"浅色":"深色"}</button>
        <span><Lock/>{trial?'云端试用':'本机加密'}</span></header>
      <form onSubmit={enter} autoComplete="off">
        {trial?<><h1>试用工作台</h1>
          <p>用示例客户体验跟进和业务登记，或从空白工作区开始，试试独立手机号登记。</p>
          <div class="trial-notice"><strong>仅使用虚构资料</strong><br/>操作和文件在云端临时处理。刷新、退出或闲置 30 分钟后清空。不会连接真实账号。</div>
          {error&&<p role="alert" class="attention">{error}</p>}
          <button type="button" data-entry="demo" class="btn primary" onClick={enter} disabled={busy}><Monitor/>{busy?'正在打开…':'打开示例工作区'}</button>
          <button type="button" class="btn" value="empty" onClick={enter} disabled={busy}>从空白工作区开始<ArrowRight/></button>
          {!busy&&<a class="btn" style="text-decoration:none" href="/phone"><Phone/>用手机离线整理</a>}
          <p class="footnote">手机页可在本机加密保存号码清单和私聊。<br/>完整资料库请使用桌面版。</p>
        </>:<>
        <h1>{!status ? '本地工作区' : exists ? '解锁工作区' : '创建本机资料库'}</h1>
        {status && <>
          {background?<p class="entry-receiving" role="status"><Radio/>已锁定，后台接收继续运行。</p>:
          status.stopped&&exists?<p role="status">后台接收已停止，请解锁后检查授权和连接。</p>:
          <p>{restored?'已从备份创建新库。请输入新密码解锁，账号和自动接收已暂停。':exists ? '请输入本机资料库密码。旧格式资料库会先保存加密副本，再升级。' : '从空白资料库开始，旧版数据保持原样。请保管好密码，丢失后无法找回。'}</p>}
          <PasswordField key={exists?'unlock':'create'} exists={exists} busy={busy}/>
          {!exists && <PasswordField confirm busy={busy}/>}
        </>}
        {error && <p role="alert" class="attention">{error}</p>}
        {status && <>
          <button class="btn primary" disabled={busy}>{busy?'正在打开…':exists?'解锁并进入':'创建并进入'}<ArrowRight/></button>
          {background?<p class="footnote">完全退出应用后，后台接收停止。</p>:<>
            <button class="btn" data-entry="demo" type="button" onClick={enter} disabled={busy}><Monitor/>打开示例工作区</button>
            {!exists && <button class="btn" type="button" disabled={busy} onClick={()=>recover(true)}>从备份创建<ArrowRight/></button>}
            <p class="footnote">本机应用数据目录 · WSNexus-Next<br/>示例独立运行，退出后清空。</p>
          </>}
        </>}
        </>}
      </form>
    </section>
  </div>
}
