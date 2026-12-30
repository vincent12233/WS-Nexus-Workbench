import { resumeReceiver } from './web-sessions.js'
import {canRetryArchive,readGuidance,seatRole,syncingHistory,waitingForArchive} from './reception-state.mjs'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { call } from './api.js'
import { Radio, History, Lock, Ellipsis, Settings } from './icons.js'
import { Modal } from './modules.jsx'
import { Authorize } from './assistant.jsx'
import { AllRoomAccess } from './seat-online.jsx'
import { ConnectionPicker, PairOnProbe, backupDevice, consumePairing, deviceName, deviceEngine, pairingVisible, usePairOnProbe } from './connection-picker.jsx'
import './device-sync.css'
import './quick-login.css'
import './workbench-pairing.css'

const chromeChat=window.nexusChromeChat===true
const workbench=window.nexusWorkbenchMode==='direct'
const receiveOnly=chromeChat||workbench
const actions={create:'创建并启动',start:'启动会话',restart:'重启会话',stop:'停止会话',logout:'退出登录',forget:'清除本机配对'}
const changed=()=>window.dispatchEvent(new Event('nexus-devices'))
const roleName=role=>role==='vip'?'VIP':role==='support'?'客服':role==='third'?'三方':'助理'
const eventState={connecting:'事件连接中',live:'变动接收中',retrying:'事件重连中',unavailable:'事件不可用'}
const valid=n=>/^\+\d{7,15}$/.test(n)
const offline={
  MISSING:'未找到此会话。请检查会话名称，或在本机新建。',
  SCAN_QR_CODE:'需要扫码。可在本机 WAHA 中登录，也可以在这里查看配对码。',
  STOPPED:'会话已停止。可以在这里重新启动。',
  STOPPING:'会话正在停止，请稍后重新核对。',
  STARTING:'会话正在启动，请稍后重新核对。',
  FAILED:'会话连接失败，请在本机 WAHA 中检查登录状态。'
}

export function DeviceImport(props) {
  const [updated,reload]=useState(null)
  const row=updated?.original===props.row?updated.row:props.row
  const inline=row.role==='third'||(row.role==='assistant'&&props.fromChat&&!props.webLogin&&!props.quickGrant)
  const Setup=inline?PrivateDevice:DeviceSetup
  return <Setup key={row.role+'/'+row.code+'/'+row.generation+'/'+row.revision} {...props} row={row}
    switched={next=>reload({original:props.row,row:next})}/>
}

export function QuickSummary({role,bound=false,media=false}){
  if(workbench&&!chromeChat)return <div class="wa-summary">
    <p>{seatRole(role)?'同步全部群聊文字和附件，含归档和新加入的群。不会自动建档。':
      '扫码后在本机保存全部私聊文字，含归档和手机返回的历史。'}</p>
    <small>{bound?'自动核对原号码':'自动识别号码'}，解锁后恢复接收。不自动发送。已读跟随消息设置。</small>
  </div>
  return <div class="wa-grants">
    <strong>扫码后自动识别本人号码{bound?'，并核对原绑定':''}</strong>
    <p>{seatRole(role)?'接收全部群聊的文字和附件，包含归档及新加入的群。'+(receiveOnly?'':'可手动发送文字和附件。'):'在本机保存全部私聊文字（含归档），并向手机请求历史。'}
      后台接收，下次解锁自动恢复接收。</p>
    {chromeChat?<p>此连接只在本机采集，消息发送和已读由 Chrome 中的 WhatsApp 处理。</p>:<p>本次允许手动发送，前台读到底时回传已读，对方可能看到蓝勾。锁定后仅接收。</p>}
    <small>{seatRole(role)?'不拉取成员名册，不自动建档。':media?'':'不开启附件。'}不开启 AI、自动回复或群管理。</small>
  </div>
}

export function PrivateFiles({checked,change,disabled=false}){
  return <label class="wa-files">
    <input type="checkbox" autoComplete="off" aria-label="接收私聊附件" checked={checked}
      disabled={disabled} onChange={e=>change(e.currentTarget.checked)}/>
    <span>接收图片和文件<small>{checked?'允许此账号在本机保存全部私聊附件，含归档、未关联号码和手机返回的历史。单件最多 8 MiB，恢复时沿用。':'可选，单件最多 8 MiB'}</small></span>
  </label>
}

// The foreground probe owns the QR and its expiry. Rotated images share
// one display window, so the countdown must not restart when the image changes.
const pairingWindowMs=30000
function WorkbenchPairing({progress,automatic,cancel,check,personal}){
  const [remaining,showSeconds]=useState(pairingWindowMs/1000)
  useEffect(()=>{
    const end=performance.now()+pairingWindowMs
    const timer=setInterval(()=>showSeconds(Math.max(0,Math.ceil((end-performance.now())/1000))),1000)
    return ()=>clearInterval(timer)
  },[])
  const image=progress.image
  const status=image?'等待手机扫码':progress.status==='RECONNECTING'?'正在重新连接，配对码已隐藏…':'正在核对登录身份…'
  return <div class={'wb-pairing'+(personal?' private-scan':'')}>
    <div class="wb-pair-instructions">
      <h3>使用手机登录 WhatsApp</h3>
      <ol>
        <li><span>在手机上打开 <strong>WhatsApp</strong></span></li>
        <li><span>安卓手机点右上角的 <b><Ellipsis/>菜单</b><br/>iPhone 点右下角的 <b><Settings/>设置</b></span></li>
        <li><span>选择 <strong>已关联设备</strong>，再点 <strong>关联设备</strong></span></li>
        <li><span>用手机扫描此处的二维码</span></li>
      </ol>
    </div>
    <div class="wb-pair-scan">
      <div class="wb-pair-frame">
        {image?<img alt="本机会话配对码" src={image} draggable={false}/>:<span class="wb-pair-spinner" aria-hidden="true"/>}
      </div>
      <div class="wb-pair-status">
        <span role="status">{status}</span>
        {image&&<span role="timer" aria-label="配对码剩余显示时间">{remaining} 秒</span>}
      </div>
    </div>
    <div class="wb-pair-footer">
      <div><Lock/><span>{image&&automatic&&'扫码后自动核对登录号码。'}配对码仅显示 30 秒，切换窗口会隐藏。请勿截图或分享。</span></div>
      <button type="button" class="link" onClick={cancel}>取消配对显示</button>
      {image&&!automatic&&<button type="button" class="btn primary" onClick={check}>我已扫码，核对身份</button>}
    </div>
  </div>
}

// A grant can advance the maintenance revision. Resume setup only for the
// original binding, after rereading its authority and resetting all consents.
function PrivateDevice(props) {
  const {refresh,notify,close,go,authorizationOnly}=props
  const [row,select]=useState(props.row)
  const [auth,edit]=useState(null)
  const same=r=>r.role===row.role&&r.generation===row.generation&&(r.code??r.account)===row.code
  async function editAuthorization(){
    try {
      const record=(await call('assistant.settings',{role:row.role})).find(same)
      if(!record)throw Error('账号已变化，请重新选择。')
      edit(record)
    }catch(e){notify(e.message);if(authorizationOnly)close()}
  }
  useEffect(()=>{if(authorizationOnly)editAuthorization()},[])
  async function authorized(){
    const current=(await call('maintenance.accounts')).rows.find(same)
    if(!current||!current.enabled||!current.binding||current.scope!=='all')throw Error('授权已变化，请重新选择账号。')
    select(current)
    changed()
    await refresh()
  }
  if(auth)return <Authorize accounts={[auth]} initial={row.code} close={authorizationOnly?close:()=>edit(null)} refresh={authorized} go={go}/>
  if(authorizationOnly)return <Modal title="三方私聊授权" close={close}><p role="status">正在核对授权…</p></Modal>
  return <DeviceSetup key={row.revision} {...props} row={row} editAuthorization={editAuthorization}/>
}

function DeviceSetup({row,go,close,refresh,notify,onFolderLogin,fromChat=false,editAuthorization,quickGrant,webLogin,switched,stayOnBoard}) {
  const account=row.code
  const seat=seatRole(row.role)
  const [allRooms,watchAll]=useState(true)
  const label=roleName(row.role)
  const [method,setMethod]=useState(seat?{transport:row.transport||'device'}:row.loginEngine?{engine:row.loginEngine}:{})
  const [requestedEngine,requestEngine]=useState('baileys')
  const access={account,role:row.role,revision:row.revision,generation:row.generation,...method}
  const [config,configure]=useState(null)
  const [progress,show]=useState({phase:'loading'})
  const [error,warn]=useState('')
  const [consent,allow]=useState(false)
  const [confirm,approve]=useState(false)
  const [range,selectRange]=useState(fromChat||row.transport==='device'||row.expandAll?'all':'single')
  const [interval,frequency]=useState(0)
  const [peer,identify]=useState('')
  const [pair,permitPair]=useState(false)
  const [me,setMe]=useState('')
  const [background,keep]=useState(false)
  const [resume,setResume]=useState(true)
  const [liveEvents,setLiveEvents]=useState(false)
  const [send,setSend]=useState(false)
  const [sendFiles,setSendFiles]=useState(false)
  const [autoRead,setAutoRead]=useState(false)
  const [media,setMedia]=useState(false)
  const [portraits,setPortraits]=useState(true)
  const [profileNames,setProfileNames]=useState(fromChat)
  const [suggestFill,setSuggestFill]=useState(row.role==='assistant')
  const [fillWhenLinked,setFillWhenLinked]=useState(fromChat)
  const [operation,ask]=useState('')
  const [quickMedia,setQuickMedia]=useState(row.quickStart&&row.quickFiles||false)
  const [manual,setManual]=useState(false)
  const quickOnce=useRef(!!row.quickStart)
  const direct=config?.transport==='device'
  const backup=backupDevice(config)
  const connection=direct?{...access,transport:'device',engine:deviceEngine(config)}:access
  const canCollect=!backup&&!seat&&background&&media
  const names=!backup&&!seat&&background&&profileNames
  const simple=!!quickGrant&&direct&&!seat
  const canResume=direct&&background
  const firstHistory=direct&&!seat&&range==='all'&&!config.remembered
  const single=range==='single',follow=range==='customers',known=range==='known'||follow
  const invalidPeer=phone=>!seat&&single&&(!valid(peer)||peer===phone)
  const scope=seat?{scope:'rooms',role:row.role}:{role:row.role,scope:range,peer:single?peer:'',media:!backup&&media,includeArchived:direct,
    ...(firstHistory&&consent?{requestHistory:true}:{})}
  const op=useRef(null)
  const requestPairing=usePairOnProbe(op)
  const phase=progress.phase
  const webConflict=webLogin&&me&&((config?.phone&&me!==config.phone)||(phase==='ready'&&me!==progress.phone))
  const webInput=<label class="field">本人登录号码<input type="tel" required value={me} readOnly={!!webLogin?.phone||!webLogin&&!!config?.phone} autoComplete="off" placeholder="带 + 和国家区号"
    maxLength={24} onInput={e=>{setMe(e.currentTarget.value.replace(/[ ()-]/g,''));allow(false);approve(false)}}/></label>
  const waiting=phase==='waiting'
  const busy=phase==='checking'||phase==='syncing'||phase==='loadingCode'||waiting
  function stop(){
    const job=op.current
    op.current=null
    if(!job)return
    clearTimeout(job.timer)
    if(job.ticket)call('device.stop',{ticket:job.ticket}).catch(()=>{})
  }
  function fail(e){
    stop()
    warn(e.message)
    show(p=>p.phase==='syncing'||p.phase==='waiting'?{...p,phase:'failed'}:{phase:'failed'})
  }
  useEffect(()=>{
    let active=true
    const revoke=()=>{
      quickOnce.current=false
      if(op.current?.quick||op.current?.granting)op.current.foregroundLost=true
    }
    window.addEventListener('blur',revoke)
    document.addEventListener('visibilitychange',revoke)
    call('device.info',access).then(info=>{
      if(!active)return
      if(method.engine&&(info.transport!=='device'||deviceEngine(info)!==method.engine))throw Error('接入方式已变化，请重新选择账号。')
      setMe(webLogin?webLogin.phone||'':info.phone)
      keep(fromChat||seat||info.transport==='device')
      const source=fromChat&&/^[A-Za-z0-9_.-]{1,30}$/.test(account)?'ws-'+row.role+'-'+account:'default'
      configure(info.port||info.transport==='device'?info:{...info,port:3000,source})
      show({phase:'setup'})
    }).catch(e=>{if(active)fail(e)})
    return ()=>{
      active=false;stop()
      window.removeEventListener('blur',revoke)
      document.removeEventListener('visibilitychange',revoke)
    }
  },[method])

  useLayoutEffect(()=>{
    if(phase!=='code'&&phase!=='loadingCode')return
    const job=op.current
    const deadline=performance.now()+pairingWindowMs
    let watching=true,timer,expiry
    function hide(){
      if(watching&&op.current===job)fail(new Error('配对码已隐藏，请重新核对。'))
    }
    async function verify(){
      try {
        const data=await call('device.poll',{ticket:job.ticket})
        if(!watching||op.current!==job)return
        if(!pairingVisible()||performance.now()>=deadline)return hide()
        if(data.phase==='ready')return job.quick?finishQuick(job,data):show(data)
        if(direct&&data.phase==='code'){
          // An unchanged code is omitted from polls. Keep the current
          // image only while the device is still offering that code.
          if(data.status!=='SCAN_QR_CODE')show({...data,image:null})
          else if(data.image)show(data)
        }
        timer=setTimeout(verify,1000)
      }catch(e){if(watching&&op.current===job)fail(e)}
    }
    if(phase==='code'){
      timer=setTimeout(verify,1000)
      expiry=setTimeout(hide,pairingWindowMs)
    }
    window.addEventListener('blur',hide)
    document.addEventListener('visibilitychange',hide)
    if(!pairingVisible())hide()
    return ()=>{
      watching=false
      clearTimeout(timer)
      clearTimeout(expiry)
      window.removeEventListener('blur',hide)
      document.removeEventListener('visibilitychange',hide)
    }
  },[phase])
  async function step(job,action,args){
    try {
      const data=await call('device.'+action,args)
      if(op.current!==job){
        if(action==='probe') call('device.stop',{ticket:data.ticket}).catch(()=>{})
        return
      }
      job.ticket=data.ticket
      if(data.phase==='code'&&!pairingVisible())throw Error('配对码已隐藏，请重新核对。')
      if(data.phase==='ready'){
        job.showPairing=false
        if(job.quick)return finishQuick(job,data)
      }
      if(data.phase==='offline'&&data.status==='SCAN_QR_CODE'&&consumePairing(job)){
        show({phase:'loadingCode'})
        return step(job,'code',{ticket:job.ticket,confirm:true})
      }
      if(action==='start'&&data.phone)webLogin?.confirm(data.phone)
      if(action==='start'&&data.phone)configure(current=>({...current,phone:data.phone}))
      if(action==='start'&&data.background){
        op.current=null
        changed()
        const channelInbox=!!(data.allRooms||row.role==='third'&&job.scanLogin)
        const hint=chromeChat||simple||channelInbox?'':!fromChat?'点击「查看会话」进入消息工作台。':data.send?'同步期间可直接回复。':'可在会话中授权回复。'
        notify(seat?(data.allRooms?'正在同步全部群聊，新加入的群也会自动接收':'正在读取群目录，请选择要接收的群聊'):label+' '+account+' 已开启后台接收。'+hint,true)
        if(onFolderLogin&&!seat&&fromChat){
          onFolderLogin({account,role:row.role,generation:data.generation})
          leave()
        }
        else if(!chromeChat&&(seat||channelInbox||fromChat&&!stayOnBoard))leave('chat',{role:row.role,synced:channelInbox||fromChat,channelInbox})
        else leave()
        return
      }
      show(data)
      if(data.phase==='checking'||data.phase==='syncing'||data.phase==='loadingCode'){
        job.timer=setTimeout(()=>step(job,'poll',{ticket:job.ticket}),70)
      } else if(data.phase==='waiting'){
        job.timer=setTimeout(()=>step(job,'poll',{ticket:job.ticket}),Math.max(1,Math.min(15,data.waitSeconds))*1000)
      } else if(data.phase==='offline'||data.phase==='done'){
        if(data.phase==='done')op.current=null
        if(data.phase==='offline')warn(direct?'需要扫码，请在下方确认后显示配对码。':offline[data.status]||'无法确认会话身份，请检查本机服务。')
      }
    }catch(e){if(op.current===job)fail(e)}
  }
  // One foreground action grants the advertised defaults, never web pairing,
  // unconfirmed credentials, implicit private media, contact enrichment or an unselected group.
  const quickAvailable=direct&&!backup&&config.installed&&!webLogin&&!simple&&!config.remembered&&
    (seat||row.role==='assistant'||row.role==='third')
  const privateQuick=quickAvailable&&workbench&&!chromeChat&&row.role==='assistant'&&config.engine==='baileys'
  const inlineGrant=privateQuick&&!config.phone&&!config.paused
  const canQuickMedia=privateQuick&&(config.media===true||inlineGrant)
  async function grantLogin(){
    const job=op.current={granting:true}
    warn('');show({phase:'checking'})
    try{
      const result=await call('desk.allowPrivateLogin',{...connection,archive:true,confirm:true,receivePrivateFiles:quickMedia})
      if(op.current!==job)return
      if(result.revision!==row.revision+1)throw Error('账号已变化，请重新登录。')
      const quickStart=!job.foregroundLost&&pairingVisible()
      op.current=null
      switched({...row,revision:result.revision,loginEngine:'baileys',quickStart,quickFiles:quickStart&&quickMedia})
      refresh().catch(e=>notify(e.message))
    }catch(e){if(op.current===job)fail(e)}
  }
  function quickLogin(){
    if(!quickAvailable||op.current||!pairingVisible())return
    if(inlineGrant&&(blocked||quickMedia&&!config.media))return grantLogin()
    if(blocked)return
    const defaults=seat?{role:row.role,scope:'rooms'}:
      {role:row.role,scope:'all',includeArchived:true,requestHistory:true,...(canQuickMedia&&quickMedia?{media:true}:{})}
    const job=op.current={showPairing:true,quick:defaults,scanLogin:true}
    warn('');show({phase:'checking'})
    step(job,'probe',{...connection,...defaults,manage:true,consent:true,me:config.phone||'',identifyOwner:!config.phone})
  }
  function finishQuick(job,data){
    if(op.current!==job)return
    if(job.foregroundLost||!pairingVisible()||!valid(data.phone)||config.phone&&config.phone!==data.phone||data.storeDisabled)
      return fail(new Error('未能在前台确认扫码身份，请重新检查设备连接。'))
    const grants=job.quick
    job.quick=null
    show({...data,phase:'syncing'})
    return step(job,'start',{...grants,ticket:job.ticket,confirm:true,interval:0,background:true,resume:true,send:!receiveOnly,autoRead:!receiveOnly,
      ...(seat?{allRooms:true,allRoomMedia:true,sendFiles:!receiveOnly}:{})})
  }
  function probe(event){
    event.preventDefault()
    const input=event.currentTarget.elements.namedItem('secret')
    if(operation||!consent||webConflict||webLogin&&!valid(me)||direct&&(!config.installed||!valid(me)||invalidPeer(me)))return
    if(webLogin&&!webLogin.current(me))return fail(new Error('网页登录已变化，请重新核对本人号码。'))
    const args={...connection,manage:true,consent,...(webLogin?{webPhone:me}:{}),...(direct?{me,...scope,verifyUnconfirmed:!!config.remembered&&!config.phone}:{port:Number(config.port),source:config.source,secret:input.value})}
    if(input)input.value=''
    const job=op.current={showPairing:direct&&requestPairing(event.currentTarget,simple&&consent)}
    show({phase:'checking'})
    step(job,'probe',args)
  }
  function pairing(action){
    const job=op.current
    if(!job||(action==='code'&&!pair))return
    warn('');permitPair(false)
    show({phase:action==='code'?'loadingCode':'checking'})
    step(job,action,{ticket:job.ticket,confirm:pair})
  }
  async function control(){
    const action=operation
    ask('');warn('');approve(false);permitPair(false)
    show({phase:'checking'})
    if(action==='transport'){
      try {
        const transport=direct?'waha':'device'
        await call('device.transport',{...access,engine:undefined,transport,confirm:true})
        changed()
        const current=(await call('maintenance.accounts')).rows.find(r=>r.role===row.role&&r.code===account)
        if(!current||current.generation!==row.generation||current.revision!==row.revision+1||
            current.transport!==transport||!current.binding||!current.enabled||current.scope!=='all'){
          leave()
          return notify('账号设置已变化，请重新选择账号。')
        }
        notify('已切换接入方式，请重新核对原账号身份')
        switched({...current,expandAll:row.expandAll,loginEngine:transport==='device'?requestedEngine:null})
        refresh().catch(e=>notify(e.message))
      } catch(e){fail(e)}
      return
    }
    if(action==='forget'){
      try {
        await call('device.forget',{...connection,confirm:true})
        configure({...config,remembered:false})
        notify('已清除这台电脑上的配对资料',true)
        reset()
      } catch(e){fail(e)}
      return
    }
    const job=op.current
    if(job)step(job,'control',{ticket:job.ticket,operation:action,confirm:true})
  }
  function start(){
    const job=op.current
    if(!job||!confirm||webConflict||progress.storeDisabled)return
    if(webLogin&&(!webLogin.current(me)||me!==progress.phone))return fail(new Error('网页登录已变化，请重新核对本人号码。'))
    show({...progress,phase:'syncing'})
    step(job,'start',{ticket:job.ticket,confirm,...(webLogin?{webPhone:me}:{}),...scope,interval,background,profileNames:names,resume:canResume&&resume,...(canCollect?{portraits}:{}),
      ...(seat&&direct&&allRooms?{allRooms:true,allRoomMedia:!backup}:{}),
      liveEvents,suggestFill,fillWhenLinked:suggestFill&&!known&&fillWhenLinked,send:!receiveOnly&&send,...(!receiveOnly&&autoRead&&send&&direct&&!simple&&(!seat||!backup)&&background?{autoRead:true}:{}),sendFiles:!receiveOnly&&!backup&&seat&&send&&sendFiles})
  }
  function chooseConnection(choice){
    const transport=choice==='waha'?'waha':'device'
    const engine=choice==='whatsmeow'?'whatsmeow':'baileys'
    if(!seat&&transport!==config.transport){
      requestEngine(engine);allow(false);approve(false);ask('transport')
      return
    }
    setResume(true);setProfileNames(false);setFillWhenLinked(false)
    reset(transport,engine)
  }
  function reset(transport=config.transport,engine=deviceEngine(config)){
    setQuickMedia(false)
    setLiveEvents(false)
    ask('');setMedia(false);setSend(false);setAutoRead(false);setSendFiles(false);keep(fromChat||seat||direct);stop();frequency(0);permitPair(false);warn('');allow(false);approve(false)
    if(direct||transport!==config.transport){
      configure(null);show({phase:'loading'});setMethod(transport==='device'?{transport,engine}:{transport})
    }else {selectRange(fromChat||row.expandAll?'all':'single');identify('');show({phase:'setup'})}
  }
  function leave(page,target){
    stop()
    close()
    if(page)go(page,{account,...target})
    refresh().catch(e=>notify(e.message))
  }
  const authorize=editAuthorization||(()=>leave('enrich',{tab:'coverage',account,authorize:true}))
  const picker=<>
    <label class="field">接收范围<select value={range}
      onChange={e=>{selectRange(e.currentTarget.value);if(direct)allow(false);approve(false);identify('');setSend(false);setAutoRead(false);setLiveEvents(false)}}>
      <option value="single">仅指定一位联系人</option><option value="all">全部可用私聊</option>
      <option value="customers">跟随客户中心</option><option value="known">仅本机已有私聊</option></select></label>
    {known&&<p class="mt-hint">{follow?'仅接收客户中心名单内的号码，最多 1 万个有效国际号码。持续接收时自动纳入新增客户。要接收未匹配号码，请选「全部可用私聊」。':'按'+label+' '+account+' 开始时已有的会话接收，最多 1 万个。不会自动收录新号码或同步通讯录。'}
      {direct?backup?'不请求整份历史。':'不请求整份历史，可按会话补收。':'WAHA 可能读取会话目录，只获取范围内的私聊消息。'}</p>}
    {single&&<p class="mt-hint">只接收下方号码的私聊，其他联系人不会出现在本次同步中。</p>}
    {single&&<label class="field">指定联系人号码<input value={peer} type="tel" autoComplete="off"
      placeholder="例如 +12025550123" maxLength={24} onInput={e=>{identify(e.currentTarget.value.replace(/[ ()-]/g,''));approve(false)}}/></label>}
    {direct&&<p class="mt-hint">所选私聊统一接收，包括已归档会话。{single?'单人模式不向手机请求完整历史。':!known&&'授权后先显示手机返回的会话，历史消息在后台补收。'}</p>}
    {!backup&&config?.media&&<label><input type="checkbox" checked={media} onChange={e=>{setMedia(e.currentTarget.checked);approve(false)}}/> 本次允许媒体附件（含待关联号码）
      <br/><span class="mt-hint">持续接收时可选自动采集头像。关闭授权后保留已下载文件。</span>
    </label>}
  </>
  const blocked=!seat&&config&&(config.paused||!config.archive)
  const reconnectOnce=useRef(!!row.reconnect)
  const paired=direct&&config.installed&&config.remembered&&config.phone&&!webLogin&&!simple&&!blocked
  async function reconnect(){
    const job=op.current={showPairing:false}
    warn('');show({phase:'checking'})
    try{
      if(await resumeReceiver(call,row,deviceEngine(config))){
        changed()
        if(op.current===job){op.current=null;close()}
        return
      }
      if(op.current!==job)return
      // Older pairings have no durable scope. Verify the saved identity now,
      // then require the normal scope confirmation before reading anything.
      step(job,'probe',{...connection,manage:true,consent:true,me:config.phone,...scope})
    }catch(e){if(op.current===job)fail(e)}
  }
  useEffect(()=>{
    if(phase!=='setup')return
    if(quickOnce.current){
      quickOnce.current=false
      if(!config.phone&&quickAvailable&&!blocked&&(!quickMedia||canQuickMedia&&config.media))quickLogin()
      return
    }
    if(!reconnectOnce.current)return
    reconnectOnce.current=false
    if(paired)reconnect()
  },[phase])
  const shortReconnect=workbench&&!chromeChat&&paired
  const collapsed=workbench&&!chromeChat&&(quickAvailable||shortReconnect)&&!manual
  const controls=phase==='setup' ? [...(direct&&config.remembered&&(!collapsed||operation==='forget')?['forget']:[]),...(!seat&&(blocked&&!direct||operation==='transport')?['transport']:[])] :
    direct?[]:
    phase==='ready'&&config.phone===progress.phone ? ['restart','stop','logout'] :
    phase==='offline'&&progress.status==='MISSING'?['create']:
    phase==='offline'&&progress.status==='STOPPED'?['start']:[]
  const operationName=key=>key==='transport'?'切换到'+(direct?'本机 WAHA':requestedEngine==='whatsmeow'?'内置备用 · Whatsmeow':'设备直连'):actions[key]
  const result=['done','failed','stopped'].includes(phase)
  const workbenchCode=workbench&&!chromeChat&&direct&&!webLogin&&phase==='code'
  return <Modal wide={workbenchCode} title={(seat?'连接'+(row.role==='vip'?' VIP ':'客服')+'群聊':row.role==='third'?'接收三方私聊':'接收私聊')+' · '+account} close={()=>leave()}>
    <section class={phase==='ready'?'mt-stack device-review':'mt-stack'}>
      {phase==='loading'&&<p role="status">正在检查本机授权…</p>}
      {phase==='setup'&&!operation&&(blocked&&(!inlineGrant||manual)?<div class="mt-stack">
        {inlineGrant&&manual&&<button type="button" class="link" onClick={()=>setManual(false)}>返回快捷扫码</button>}
        {simple&&!config.paused&&<>
          <p>允许本账号在这台电脑保存一对一聊天记录。首次采集请用网页登录的同一号码配对。</p>
          <button class="btn primary" onClick={quickGrant}>允许保存私聊并继续</button>
        </>}
        {(!simple||config.paused)&&<p>{config.paused?'接收已暂停。请在自动化中心检查本助理的接收范围。':row.role==='third'?'请先授权在本机保存此账号的三方私聊。':'请先在助理授权中开启一对一聊天记录导入。不会开启模型或媒体权限。'}</p>}
        {config.paused?<button class="btn" onClick={()=>leave('automation',{tab:'feeds'})}>查看接收范围</button>:
          <button class="btn" onClick={authorize}>检查{label}授权</button>}
      </div>:<form class={collapsed?'mt-stack wa-setup':'mt-stack'} onSubmit={probe} autoComplete="off">
        {quickAvailable&&!manual&&<div class="wa-fast">
          <QuickSummary role={row.role} bound={!!config.phone} media={canQuickMedia&&quickMedia}/>
          {canQuickMedia?<PrivateFiles checked={quickMedia} change={setQuickMedia}/>:
            privateQuick&&<button type="button" class="link" onClick={authorize}>管理附件授权</button>}
          <button class="btn primary" type="button" onClick={quickLogin}>扫码登录 WhatsApp</button>
        </div>}
        {shortReconnect&&!manual&&<p class="wa-summary">已关联 <bdi>{config.phone}</bdi>。沿用上次的接收范围，发送另行确认。</p>}
        {paired&&(!shortReconnect||!manual)&&<button type="button" class="btn primary" onClick={reconnect}>重新连接</button>}
        {!collapsed&&<ConnectionPicker config={config} choose={chooseConnection}/>}
        {(quickAvailable||shortReconnect)&&<button type="button" class="link" aria-expanded={manual}
          onClick={()=>{setManual(!manual);setQuickMedia(false);allow(false);approve(false)}}>{manual?shortReconnect?'返回重新连接':'返回快捷扫码':'手动设置（可选）'}</button>}
        {(!quickAvailable&&!shortReconnect||manual)&&<>
        {direct?<><p>{simple?webLogin?.phone?'已读取网页版本人号码。首次采集可能还需要扫码。':'请输入网页版个人资料中的本人号码，按提示用手机扫码。':<>通过电脑网络连接 WhatsApp。请用手机的“已关联设备”扫码。{seat?'核对本人号码后，可接收全部群聊或手动选群。':'核对账号后，统一接收所选范围的一对一聊天。'}配对资料加密保存在本机。</>}</p>
          {!config.installed?<p class="mt-error" role="alert">{backup?'此安装包缺少 Whatsmeow 组件，请安装完整版或改用设备直连。':'设备直连暂不可用。请安装含设备组件的完整程序，或选择内置备用。'}</p>:<>
            <small class="mt-hint">{backup?'内置备用仅收发文字。':''}{config.remembered?config.phone?'本机已保存此方式的配对。核对身份后即可尝试恢复。':'上次扫码后未完成确认。请填写原号码并核对本机配对，确认接收范围后再同步。':'两种接入方式分别配对，首次使用此方式需单独扫码。'}</small>
            {webInput}
            {simple?<details><summary>采集范围 · {single?'指定号码':follow?'跟随客户中心':known?'已有会话':'全部可用私聊'}{media?'和附件':''}</summary>{picker}</details>:!seat&&picker}
          </>}
        </>:<>
        {webLogin&&webInput}
        <p>启动本机 WAHA 后选择独立会话。{seat?'核对本人号码后可查看群目录，逐群选择接收范围。':'先核对本人号码，确认后才会读取私聊。'}</p>
        {config.phone&&<p class="mt-hint">上次核对的号码　<b>{config.phone}</b></p>}
        <div class="form-grid">
          <label class="field">本机端口<input type="number" min="1" max="65535" required placeholder="查看 WAHA 设置"
            value={config.port||''} onInput={e=>configure({...config,port:e.currentTarget.value})}/></label>
          <label class="field">会话名称<input maxLength={64} required value={config.source}
            onInput={e=>configure({...config,source:e.currentTarget.value})}/></label>
        </div>
        <label class="field">访问密钥<input name="secret" type="password" maxLength={256} autoComplete="new-password" placeholder="仅本次使用，未设置可留空"/></label>
        <small class="mt-hint">仅连接 127.0.0.1。每个号码单独使用一个会话。密钥仅本次使用。</small>
        <details><summary>如何连接已有的 WAHA 服务</summary>
          <p>在已安装 Docker Desktop 的电脑上双击 Start-WAHA.cmd，按 C 复制本机密钥。首次使用可在核对身份后确认创建会话，再用手机扫码。</p>
          <p>建议使用 GOWS。WAHA 会独立保存关联设备资料和手机提供的历史，可能超出工作台所选范围。仅在本人控制的电脑上使用。</p>
        </details>
        </>}
        {(!direct||config.installed)&&<>
        {firstHistory&&<p class="mt-hint">首次配对时向手机请求历史。核对本人号码并点击「开始接收」后，才会保存授权范围内的私聊。手机可能只返回部分历史。</p>}
        {webConflict&&<p class="mt-error" role="alert">本人号码与该助理原绑定号码不一致，请检查网页版登录账号。</p>}
        {!seat&&!backup&&!config.media&&<p class="mt-hint">接收附件和采集会话头像需要媒体权限。<button class="link" type="button" onClick={authorize}>检查{label}授权</button></p>}
        <label><input type="checkbox" checked={consent} onChange={e=>allow(e.currentTarget.checked)}/> 我允许检查此会话的登录身份{firstHistory&&'，并在首次关联时请求手机历史'}{simple&&'，需要配对时在本机显示二维码'}</label>
        {direct&&!simple&&!config.remembered&&<PairOnProbe key={me}/>}
        <div class="form-actions"><button class="btn primary" disabled={!!operation||!consent||!!webConflict||webLogin&&!valid(me)||direct&&(!valid(me)||invalidPeer(me))}>核对身份</button></div>
        </>}
        </>}
      </form>)}
      {phase==='ready'&&!operation&&<>
        <p role="status">登录号码　<strong><bdi>{progress.phone}</bdi></strong>　·　{direct?deviceName(config):[progress.engine,config.source].filter(Boolean).join(' · ')}</p>
        {progress.storeDisabled&&<p role="alert" class="mt-error">此会话关闭了 NOWEB 消息存储。请先在本机 WAHA 开启 store，或改用 GOWS。</p>}
        {progress.engine==='NOWEB'&&!progress.storeDisabled&&<small class="mt-hint">请确认 WAHA 的 NOWEB 存储已开启，否则可能没有聊天记录。</small>}
        {webLogin&&<p class={webConflict?'mt-error':'mt-hint'} role="status">{webConflict?'网页版与采集号码不一致，已阻止接收。':webLogin.phone?'与网页版本人资料号码一致。':'与手动填写的网页版号码一致，请确认这是当前登录账号。'}</p>}
        {seat&&direct&&<label><input type="checkbox" checked={allRooms} onChange={e=>{watchAll(e.currentTarget.checked);approve(false)}}/> 自动接收全部群聊（含新加入的群）</label>}
        {seat?<p class="mt-hint">{direct&&allRooms?(backup?'自动接收群文字消息。':'自动接收群文字和附件。') : backup?'仅接收所选群的新文字消息，断线期间可能漏收。':<>连接后可逐群选择是否接收附件。{direct?'仅接收所选群的新消息，手动补收仅含文字。断线期间可能漏收。':'每 15 秒检查一次本机服务提供的记录。'}</>}不拉取成员名册，不自动建档。</p>:
          direct?<p class="mt-hint">持续接收{single?peer+' 的私聊':follow?'客户中心当前及后续建档客户的私聊':known?'本次开始时'+label+' '+account+' 在本机已有的私聊':'全部可用私聊'}{media&&(single||known?'及已授权的实时附件':'，含授权范围内的实时附件和设备回传的历史附件')}。</p>:<>
          {picker}
          <label><input type="checkbox" checked={background} onChange={e=>{keep(e.currentTarget.checked);setLiveEvents(false);setSend(false);setAutoRead(false);approve(false)}}/> 保持在线连接 · 切换页面或锁定后继续接收</label>
          <label class="field">接收频率<select value={String(interval)} onChange={e=>{frequency(Number(e.currentTarget.value));setLiveEvents(false);approve(false)}}>
            <option value="0">{background?(liveEvents?'实时通知 + ':'')+'每 '+(single?5:15)+' 秒检查一次':'只接收一次'}</option>
            {[5,15,30].map(n=><option key={n} value={n}>每 {n} 分钟检查一次</option>)}
          </select></label>
        </>}
        {!backup&&!seat&&background&&<label><input type="checkbox" checked={profileNames} onChange={e=>{setProfileNames(e.currentTarget.checked);approve(false)}}/> 用 WhatsApp 显示名补齐仅有号码的客户姓名</label>}
        {canCollect&&<div>
          <label><input type="checkbox" checked={portraits} onChange={e=>{setPortraits(e.currentTarget.checked);approve(false)}}/> 自动采集会话头像</label>
          <p class="mt-hint">仅采集接收范围内可见的私聊头像。{!direct&&'仅使用本机 WAHA 返回的图片。'}待关联会话保存预览图，不单独建档。已关联客户定期检查设备大图，保留人工维护、锁定和更清晰的头像。停止采集后保留已保存的图片。</p>
        </div>}
        {!direct&&background&&!interval&&<>
          <label><input type="checkbox" checked={liveEvents} onChange={e=>{setLiveEvents(e.currentTarget.checked);approve(false)}}/> 接收 WAHA 实时通知 · 有新消息时提前同步</label>
          {liveEvents&&<p class="mt-hint">通知可能包含整个账号的消息。按所选范围同步，不保存通知正文。{!seat&&'已核实的私聊表情会关联到原消息。'}断开后仍定时检查。</p>}
        </>}
        {!receiveOnly&&!simple&&background&&<label><input type="checkbox" checked={send} onChange={e=>{setSend(e.currentTarget.checked);setAutoRead(false);setSendFiles(false);approve(false)}}/> 允许逐条发送 · 点击发送或回车直接发出</label>}
        {!receiveOnly&&!simple&&direct&&(!seat||!backup)&&background&&send&&<label>
          <input type="checkbox" checked={autoRead} onChange={e=>{setAutoRead(e.currentTarget.checked);approve(false)}}/> 本次连接自动回传{seat?'群聊':'私聊'}已读
          <br/><span class="mt-hint">仅回传本次连接收到、前台读到底时可见的新来信。对方可能看到蓝钩。锁定、断线或停止后关闭。</span>
        </label>}
        {!receiveOnly&&!backup&&seat&&send&&<label><input type="checkbox" checked={sendFiles} onChange={e=>{setSendFiles(e.currentTarget.checked);approve(false)}}/> 本次允许向{direct&&allRooms?'全部群':'已选群'}逐件发送附件，接收范围单独设置</label>}
        {canResume&&<label><input type="checkbox" checked={resume} onChange={e=>{setResume(e.currentTarget.checked);approve(false)}}/> 下次解锁自动恢复接收（不含发送）{seat?(allRooms?'，含新加入的群':'，只恢复已授权且群编号核对一致的群'):range==='known'?'，不增加新会话':''}</label>}
        {row.role==='assistant'&&<label><input type="checkbox" checked={suggestFill} onChange={e=>{setSuggestFill(e.currentTarget.checked);setFillWhenLinked(false);approve(false)}}/> 对照客户中心生成补档建议
          <br/><span class="mt-hint">按完整号码关联已有客户，从私聊问答提取建议。{!known&&'未匹配的消息保留在「待关联」，不新建客户。'}</span>
        </label>}
        {!seat&&suggestFill&&!known&&<label><input type="checkbox" checked={fillWhenLinked}
          onChange={e=>{setFillWhenLinked(e.currentTarget.checked);approve(false)}}/> 匹配后自动补空
          <br/><span class="mt-hint">待关联号码匹配到客户中心后，用本次授权的明确问答补充空白项。已有值、锁定项和冲突不改。可在补档批次中撤销。</span>
        </label>}
        {workbench?<p class="mt-hint">本次仅授权接收。{row.role==='assistant'&&!backup&&direct?'可在会话内另行授权回复和附件发送。':''}已读跟随消息设置。</p>:simple?<p class="mt-hint">锁定后可继续接收。停止连接或选择「断开并锁定」会取消自动恢复。</p>:<p class="mt-hint">{!seat&&!known&&<>{!direct&&!single?'包括已归档和未读私聊。':''}待关联号码也能授权回复。</>}{background?'锁定后继续接收。选择「断开并锁定」、撤销授权或完全退出应用后停止接收。':interval>0?'关闭窗口后停止定时接收。':''}{send?'锁定会取消发送授权。':seat?'不会发送消息。':'仅接收。可在私聊中点击「在线发送」另行授权。'}</p>}
        <label><input type="checkbox" checked={confirm} onChange={e=>approve(e.currentTarget.checked)}/> 我确认这是{label} {account} 的账号，同意读取{seat?(direct&&allRooms?'群目录以及全部现有和新加入群聊的消息':'群目录'):follow?'客户中心'+(background||interval?'当前及后续建档':'已有')+'客户的私聊文字':known?'本机已有私聊文字':single?'指定号码的私聊文字':'全部可用的一对一文字'}{direct&&!seat?'，含已归档私聊':''}{!seat&&media?'及授权范围内的附件':''}{names?'，用 WhatsApp 显示名补齐仅有号码的客户姓名':''}{canCollect&&portraits?'，并自动保存会话头像':''}{interval>0?'，并每 '+interval+' 分钟检查一次':''}</label>
        <div class="form-actions">
          <button class="btn" onClick={()=>leave()}>取消</button>
          <button class="btn primary" disabled={!confirm||progress.storeDisabled||!!webConflict||invalidPeer(progress.phone)} onClick={start}>{seat?'读取群目录':'开始接收'}</button>
        </div>
      </>}
      {controls.length>0&&(operation?<div class="device-control">
        <p>确认{operationName(operation)} · {operation==='transport'||direct?account:config.source}？{operation==='transport'?'保留原账号的历史和授权，仍需核对同一个登录号码。切换不会解除手机配对。':operation==='forget'?'仅清除「'+deviceName(config)+'」的配对，下次需要重新扫码。要解除手机关联，请在手机上退出此设备。':operation==='logout'?'将解除登录，下次需要重新配对。':operation==='stop'||operation==='restart'?'会中断当前会话的连接。':'将更改这台电脑上的 WAHA 会话。'}</p>
        <div class="form-actions"><button class="btn" onClick={()=>ask('')}>取消操作</button>
          <button class="btn primary" onClick={control}>确认{operationName(operation)}</button></div>
      </div>:<div class="mt-actions">{controls.map(key=><button key={key} class="link" onClick={()=>{ask(key);approve(false);allow(false)}}>{operationName(key)}</button>)}</div>)}
      {busy&&<p role="status">{waiting?'本轮已完成，约 '+Math.ceil(progress.waitSeconds/60)+' 分钟后再次检查':
        phase==='loadingCode'?'正在获取本机配对码…':phase==='checking'?'正在核对登录身份…':seat?'正在读取群目录…':
          background?'正在开启后台接收…':'正在接收私聊 · 已检查 '+progress.completed+' 个会话'}</p>}
      {interval>0&&progress.lastComplete&&<p class="mt-hint">已完成 {progress.rounds} 轮，共新增 {progress.added} 条。上次完成于 {progress.lastComplete}。下方仅显示当前一轮。</p>}
      {progress.unresolvedLids>0&&<small role="status">本轮有 {progress.unresolvedLids} 个会话未能核实号码，已跳过，后续同步会重新核对。</small>}
      {error&&<p class="mt-error" role="alert">{error}</p>}
      {phase==='offline'&&progress.status==='SCAN_QR_CODE'&&<>
        <p class="mt-hint">扫码将把手机账号关联到这台电脑。关闭窗口只停止读取，解除关联请到手机的“已关联设备”。</p>
        <label><input type="checkbox" checked={pair} onChange={e=>permitPair(e.currentTarget.checked)}/> 我确认这是自己的本机会话</label>
        <div class="form-actions"><button class="btn primary" disabled={!pair} onClick={()=>pairing('code')}>显示配对码</button></div>
      </>}
      {workbenchCode&&<WorkbenchPairing progress={progress} personal={row.role==='assistant'||row.role==='third'} automatic={simple||!!op.current?.quick}
        cancel={()=>reset()} check={()=>pairing('check')}/>}
      {!workbenchCode&&phase==='code'&&progress.image&&<>
        <p role="status">请用自己的 WhatsApp 账号，在手机的“已关联设备”中选择“关联设备”。</p>
        <img alt="本机会话配对码" src={progress.image} draggable={false} style="display:block;width:220px;max-width:100%;padding:10px;background:white;margin:auto" />
        <p class="mt-hint">配对码仅显示 30 秒，切换窗口会隐藏。请勿截图或分享。</p>
        <div class="form-actions">
          <button class="btn" onClick={()=>reset()}>取消配对显示</button>
          {simple||op.current?.quick?<small role="status">扫码后自动核对登录号码</small>:<button class="btn primary" onClick={()=>pairing('check')}>我已扫码，核对身份</button>}
        </div>
      </>}
      {!workbenchCode&&phase==='code'&&!progress.image&&<>
        <p role="status">{progress.status==='RECONNECTING'?'正在重新连接，配对码已隐藏…':'正在核对登录身份…'}</p>
        <button class="btn" onClick={()=>reset()}>取消配对显示</button>
      </>}
      {phase==='done'&&<strong>本轮接收完成</strong>}
      {phase==='stopped'&&<strong>已停止</strong>}
      {!seat&&(phase==='syncing'||waiting||result)&&progress.discovered!=null&&<>
        <div class="mt-compare">{[['已关联','linked'],['待关联','pending'],['重复','duplicate'],['跳过','skipped'],['待核实','invalid']].map(([label,key])=>
          <div key={key}>{label}<strong>{progress[key]}</strong></div>)}</div>
        <p class="mt-hint">{progress.followCustomers?'跟随客户中心 · ':progress.knownOnly&&'仅本机已有私聊 · '}本轮发现 {progress.discovered} 个私聊，排除 {progress.excluded} 个。群聊和不支持的类型会跳过，来源或方向不明的内容不写入。只统计本机服务此次返回的记录，无法证明历史完整。</p>
        {phase!=='done'&&<p class="mt-hint">已保存的批次会保留。重新接收时按原消息编号去重。</p>}
        {waiting&&<p class="mt-hint">保留此窗口以继续检查。停止后可查看归档。</p>}
      </>}
      {(busy||result||phase==='offline')&&<div class="form-actions">
        {busy&&<button class="btn" onClick={()=>{stop();show({...progress,phase:'stopped'})}}>停止接收</button>}
        {phase==='offline'&&!operation&&<button class="btn" onClick={()=>pairing('check')}>刷新登录状态</button>}
        {config&&(result||phase==='offline')&&<button class="btn" onClick={()=>reset()}>重新核对</button>}
        {!seat&&result&&progress.discovered!=null&&<>
          <button class="btn" onClick={()=>leave('automation',{tab:'batches'})}>查看接收批次</button>
          <button class="btn" onClick={()=>leave('chat',{role:row.role,synced:true})}>此{label}的会话</button>
        </>}
        {row.role==='assistant'&&result&&<button class="btn primary" onClick={()=>leave('enrich',{tab:'coverage'})}>查看归档</button>}
      </div>}
    </section>
  </Modal>
}

const historyStatus={
  partial:'历史批次未收齐，请在手机核对或重试。实时消息仍可接收。',
  recent:'最近 15 分钟内已请求过手机历史，未重复请求',requested:'已请求手机历史',accepted:'手机已接受，等待返回',received:'收到手机历史批次',
  retrying:'正在重试历史接收',empty:'手机未返回可用私聊消息',expired:'历史请求已过期',declined:'手机拒绝了历史请求',
  unsupported:'手机不支持此历史请求','phone-offline':'手机离线，未能补收历史',timeout:'等待手机历史超时',
  error:'历史接收中断',busy:'手机正在同步，请稍后重试','directory-error':'目录同步遇到问题，请核对接收记录'
}

function historyNotice(row){
  const {historySync,historyAttempt,historyGap,historyMissingNumbers,historyNumberConflict,historyProgress,historyWaitSeconds}=row
  if(historySync==='scheduled'){
    const wait=historyWaitSeconds>0?'约 '+Math.ceil(historyWaitSeconds/60)+' 分钟后':'稍后'
    return (historyNumberConflict?'号码对应关系冲突，部分消息未关联，':historyMissingNumbers?'部分号码尚未核实，':historyGap?'历史批次不连续，':'')+wait+'自动补收'+(historyAttempt?'（第 '+historyAttempt+' 次）':'')+'。可继续聊天。'
  }
  if(historyNumberConflict)return '号码对应关系冲突，部分消息未关联。请在手机核对后重试历史。'
  if(historySync==='partial'&&historyMissingNumbers)return '部分号码尚未核实，请在手机核对后重试历史。'
  if(historySync==='receiving'){
    if(historyMissingNumbers)return '部分历史消息正在等待号码核对，可继续聊天。'
    if(historyGap)return '历史批次不连续，正在等待缺少的批次。'
    return '正在接收手机历史'+(historyProgress>0?' '+historyProgress+'%':'')
  }
  if(historyGap||historyMissingNumbers)return (historyMissingNumbers?'部分号码尚未核实。':'历史批次不连续。')+
    (historyStatus[historySync]||'请对照手机核查。')
  if(historySync==='requested'&&historyAttempt)return '正在自动补收历史（第 '+historyAttempt+' 次）'
  return historyStatus[historySync]
}

export function archiveNotice(row){
  if(waitingForArchive(row))return '收发已暂停，核对完成后自动恢复。'
  return ['assistant','third'].includes(row.role)&&row.archiveLimited?'正在后台核对归档，已按授权接收私聊。已标记为归档的会话仍需核实。':''
}

function privateSyncHint(row) {
  if(row.archiveWaiting||row.phase!=='online')return ''
  if(!row.added&&!row.liveReceived&&!row.historyReceived){
    if(row.peer)return '当前仅接收指定联系人的消息，其他号码不会同步。'
    if(row.knownOnly)return row.customerCount===0?'当前接收名单为空，请检查接收范围。':'当前仅接收名单内的号码，新联系人不会同步。'
  }
  if(row.directoryCount||row.added)return row.send?'可打开会话直接回复。':'可在会话中点击「在线发送」授权回复。'
  if(syncingHistory(row))return '会话和新消息会陆续显示，无需等待历史同步完成。'
  return '已连接，尚未收到消息。可从其他号码发来一条新私聊核对接收；旧聊天未出现时，请检查手机历史同步状态。'
}

function PrivateProgress({row}) {
  // These are intake counts for this connection, not the current size of the customer list.
  const counts=[
    !row.knownOnly&&!row.peer&&['已核对会话',row.directoryCount,'个'],
    ['实时新增',row.liveReceived,'条'],
    ['历史补收',row.historyReceived,'条'],
    !row.knownOnly&&['接收时待关联',row.pending,'条']
  ].filter(Boolean)
  const details=[
    row.historyQueued>0&&'历史待处理 '+row.historyQueued+' 批',
    row.duplicate>0&&'已去重 '+row.duplicate+' 条',
    row.skipped>0&&'已跳过 '+row.skipped+' 条',
    row.invalid>0&&'无法核实 '+row.invalid+' 条',
    row.excluded>0&&'已排除 '+row.excluded+' 个会话'
  ].filter(Boolean)
  return <div class="device-progress" role="group" aria-label="本次连接的接收统计">
    <div class="device-metrics">
      {counts.map(([label,value,unit])=><span key={label}>{label} <strong>{value}</strong> {unit}</span>)}
    </div>
    {details.length>0&&<small>{details.join(' · ')}</small>}
  </div>
}

export function ActiveConnections({connections,go,notify,inChat=false,expandScope,compact=false}){
  const [busy,working]=useState(false)
  const [pending,review]=useState(null)
  const {rows,errors}=connections
  async function run(item,action,expand=false){
    if(busy)return
    working(true)
    try{
      const group=item.account===''
      await call((group?'groupSync.':'device.')+action,{account:item.account,ticket:item.ticket,
        ...(action==='autoResume'?{role:item.role,generation:item.generation,enabled:!item.autoResume,confirm:true}:{}),
        ...(action==='enableMessaging'?{sendFiles:!!(item.allRooms&&item.allRoomMedia),role:item.role,generation:item.generation,approval:item.approval,confirm:true}:{}),
        ...(action==='retryArchive'?{role:item.role,approval:item.approval,confirm:true}:{})})
      review(null)
      if(expand)expandScope({account:item.account,role:item.role,generation:item.generation,stoppedTicket:item.ticket})
      else if(action==='stop')notify(group?'已停止监控号同步':'已停止'+label(item)+' 的在线连接',true)
    }catch(e){notify(e.message)}
    finally {changed();working(false)}
  }
  const label=r=>r.account?roleName(r.role)+' '+r.account:'监控号'
  if(!rows.length&&!errors.length)return null
  return <div class="device-list" aria-label="在线连接">
    {rows.map(r=>{
      const direct=r.transport==='device'
      const seat=seatRole(r.role)
      const scope=seat?(r.catalogReady?(r.allRooms?'全部群聊 ':'已选 ')+r.watching.length+' / '+r.discovered+' 个群':'读取群目录中'):
        (r.followCustomers?'跟随客户中心 · '+r.customerCount+' 位':r.knownOnly?'仅本机已有私聊':r.peer||(direct&&!r.includeArchived?'仅未归档私聊':'全部可用私聊'))+
        (r.includeArchived?'':direct&&(r.peer||r.knownOnly)?' · 仅未归档':'')+(r.media?' · 含附件':'')
      const personal=['assistant','third'].includes(r.role)&&direct
      const canResume=direct&&!inChat&&!compact&&r.background&&
        (r.account?r.phase==='online':r.started&&r.phase!=='reconnecting')
      const verifying=waitingForArchive(r)
      const canRetry=canRetryArchive(r)&&!r.knownOnly
      const canExpand=expandScope&&['assistant','third'].includes(r.role)&&(r.knownOnly||r.followCustomers||r.peer)
      const reviewed=pending&&pending.ticket===r.ticket&&pending.approval===r.approval
      const confirming=canRetry&&reviewed&&!pending.expand
      const expanding=canExpand&&reviewed&&pending.expand
      const notice=archiveNotice(r)
      const hint=personal&&privateSyncHint(r)
      const retry=r.phase==='reconnecting'
      const waiting=r.phase==='waiting'
      const push=r.liveStatus==='live'
      const idle=personal&&r.phase==='online'&&!r.added&&!r.liveReceived&&!r.historyReceived&&!r.duplicate
      const state=retry?(direct?'正在重连':r.waitSeconds+' 秒后重连'):verifying?'正在核对归档':r.recovering?'正在补收':push?'实时接收':waiting?'等待下轮':
        personal&&syncingHistory(r)?'同步历史中':idle?'已连接 · 等待消息':r.phase==='online'?'持续接收':'同步中'
      return <div class="device-row" data-private={personal} key={r.ticket}>
        <div class={'device-icon'+(retry?' issue':'')}><Radio/></div>
        <div class="device-id">
          <strong>{label(r)}</strong>　<span class="sync-status" data-live={!retry&&!verifying&&(push||r.phase==='online')}>{state}</span>
          {r.liveStatus&&!push&&<small>{r.liveStatus==='unavailable'?'实时通知不可用':r.liveStatus==='retrying'?'通知重连中':'正在连接通知'}，每 {r.interval} 秒检查一次</small>}
          <small>{direct?deviceName(r):r.engine?'WAHA · '+r.engine:'WAHA'} · {r.account?scope+(r.sendFiles?' · 可发送文字和附件':r.textRooms?.length?' · 已授权 '+r.textRooms.length+' 个群回复文字':r.send?' · 可发送文字':' · 仅接收'):r.members?'群组和名册':'群组目录'}</small>
          {!chromeChat&&!compact&&direct&&r.account&&<small title="仅统计本次接收期间确实改变本机未读的消息。手机上的手工未读标记不计入。">本人已读同步 {r.readSynced||0} 条
            {r.readSubmitted>0&&<span title="设备已提交，手机显示以实际为准"> · 已自动回传 {r.readSubmitted} 条</span>}</small>}
          {r.unresolvedLids>0&&<small role="status" class="sync-issue">本轮有 {r.unresolvedLids} 个会话未核实号码，下一轮将重新检查。</small>}
          {!receiveOnly&&direct&&r.account&&r.phase==='online'&&!r.autoRead&&!backupDevice(r)&&<button class="link" type="button"
            disabled={busy||verifying} onClick={()=>run(r,'enableMessaging')}>启用手动发送{r.allRoomMedia?'（含附件）':''}和手机已读同步（对方可能看到蓝勾）</button>}
          {workbench&&!chromeChat&&!compact&&direct&&r.role==='assistant'&&r.engine==='baileys'&&!r.media&&
            <small>要接收附件，请先停止此连接，在消息工作台「关联设备」选择该助理，核对助理授权后勾选「本次允许媒体附件」并核对身份。</small>}
          {r.autoRead&&<small>已开启{seat?'群聊':'私聊'}已读回传。停止连接可关闭。</small>}
          {seat&&!compact&&<AllRoomAccess row={r} compact/>}
          {!chromeChat&&(r.readIssue||readGuidance(r))&&<small role="status" class="sync-issue">{readGuidance(r)||'部分已读回传未确认，请核对手机。'}</small>}
          {r.followCustomers&&<small>仅接收名单内号码{direct?'，不请求整份历史':''}。</small>}
          {notice&&<small role="status">{notice}</small>}
          {personal&&!verifying&&historyNotice(r)&&<small class={r.canRetryArchive&&r.historySync!=='scheduled'?'sync-issue':''} role="status">{historyNotice(r)}</small>}
          {!compact&&hint&&<small>{hint}</small>}
          {canResume&&<small><label><input type="checkbox" checked={!!r.autoResume} disabled={busy}
            onChange={()=>run(r,'autoResume')}/> 下次解锁自动恢复接收（保持当前范围，不含发送）</label></small>}
          {r.mediaIssues>0&&<small class="sync-issue" role="status">附件接收异常 {r.mediaIssues} 次，请在手机上核对。仅接收支持的格式，单件最多 8 MiB。</small>}
          {r.events&&<small>{eventState[r.eventStatus]||'等待事件'} · 已记录 {r.eventCount} · 待核对 {r.eventPending} · 中断 {r.eventInterruptions} 次</small>}
          {seat&&direct&&!compact&&<small>已接收 {r.liveReceived||0} 条 · 去重 {r.duplicate||0} 条{r.lastLive?' · 最近接收 '+r.lastLive:''}</small>}
          {seat&&!!(r.invalid+r.skipped)&&<small>{direct?'本次':'本轮'}跳过 {r.skipped} 条，无法核实 {r.invalid} 条</small>}
          {r.notice&&<small role="status">{r.notice}</small>}
        </div>
        <div class="device-id">
          <strong>{r.account?'新增 '+(r.added+(direct||waiting?0:r.linked+r.pending))+' 条':'已核对 '+(r.members?r.checkedGroups:r.discovered)+' 个群'}</strong>
          {(personal||seat)&&r.autoResume&&!compact&&<small>已启用自动恢复</small>}
          {r.namesSaved>0&&<small>已补齐 {r.namesSaved} 位客户的显示名</small>}
          {['assistant','third'].includes(r.role)&&r.portraits&&<small>自动采集会话头像 · 已保存 {r.portraitsSaved} 张</small>}
          {personal&&(r.lastLive||r.lastHistory)?<>
            {r.lastLive&&<small>最近新消息　{r.lastLive}</small>}
            {r.lastHistory&&<small>最近历史　{r.lastHistory}</small>}
          </>:<small>{r.lastComplete?'上次同步 '+r.lastComplete:direct?'等待新消息':'首次同步中'}</small>}
        </div>
        <div class="mt-actions">
          {canExpand&&!expanding&&<button class="link" disabled={busy} onClick={()=>review({...r,expand:true})}>切换到全部私聊</button>}
          {personal&&r.role==='assistant'&&<button class="link" onClick={()=>go('enrich',{tab:'coverage',account:r.account})}>归档核对</button>}
          {canRetry&&!confirming&&<button class="link" disabled={busy} onClick={()=>review(r)}>重试历史</button>}
          {(waiting||retry)&&(!direct||!r.account)&&<button class="link" disabled={busy} onClick={()=>run(r,'now')}>立即同步</button>}
          {!inChat&&<button class="link" onClick={()=>r.account?go('chat',{role:r.role||'assistant',account:r.account,synced:['assistant','third'].includes(r.role)}):go('groups',{sync:true})}>{r.account?'查看会话':'同步详情'}</button>}
          <button class="btn" disabled={busy} onClick={()=>run(r,'stop')}>停止连接</button>
        </div>
        {personal&&r.liveReceived!=null&&(compact?<details class="wa-stats">
          <summary>查看接收统计</summary><PrivateProgress row={r}/>
        </details>:<PrivateProgress row={r}/>)}
        {expanding&&<div class="mt-actions sync-confirm">
          <span>将停止{label(r)} 的当前连接，保留历史和配对。重新核对身份并授权后才会接收全部私聊，包括未匹配号码。取消后续授权将保持断开。</span>
          <button class="btn" disabled={busy} onClick={()=>review(null)}>取消</button>
          <button class="btn primary" disabled={busy} onClick={()=>run(r,'stop',true)}>停止并重新核对</button>
        </div>}
        {confirming&&<div class="mt-actions sync-confirm">
          <span>向{label(r)} 的手机重新请求私聊历史{r.includeArchived?'':'，仅未归档私聊'}。最多请求近 90 天、64 MB，实际范围由手机决定。</span>
          <button class="btn" disabled={busy} onClick={()=>review(null)}>取消</button>
          <button class="btn primary" disabled={busy} onClick={()=>run(r,'retryArchive')}>确认重试</button>
        </div>}
      </div>
    })}
    {errors.map(e=><div class="device-row" key={e.account}>
      <div class="device-icon issue"><History/></div>
      <div role="alert" class="device-id"><strong>{label(e)} 已停止</strong><small>{e.error}</small></div>
      <button class="link" disabled={busy} onClick={()=>run(e,'dismiss')}>知道了</button>
    </div>)}
  </div>
}
