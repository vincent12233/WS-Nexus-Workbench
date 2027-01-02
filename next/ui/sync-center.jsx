import {useEffect,useLayoutEffect,useRef,useState} from 'preact/hooks'
import {call} from './api.js'
import {restoreInboxReceiver} from './receiver-sessions.js'
import {boxNames} from './data.js'
import {ActiveConnections} from './device.jsx'
import {Modal} from './modules.jsx'
import {SupportReportButton} from './support-report.jsx'
import {readGuidance,recoveryStatus,syncAccounts,matchesSyncFilter} from './reception-state.mjs'
import {CircleAlert,RotateCcw,Radio,Send,Search,X} from './icons.js'
import {SearchInput} from './search-input.jsx'
import './sync-center.css'

function PendingSends({item,go,openThread,failures=false,compact=false}){
  const {role,account,generation,unconfirmed,lastAttempt}=item
  const includeSending=compact&&!failures
  const [offset,page]=useState(0)
  const [list,update]=useState(null)
  const [error,warn]=useState('')
  const [pending,open]=useState('')
  const [reload,refresh]=useState(0)
  useEffect(()=>{
    let live=true
    update(null);warn('')
    call('device.syncDetails',{role,account,generation,offset,failures,includeSending}).then(data=>{
      if(!live)return
      if(!data.rows.length&&offset)page(0)
      else update(data)
    }).catch(e=>{if(live)warn(e.message)})
    return ()=>{live=false}
  },[role,account,generation,offset,unconfirmed,lastAttempt,reload,failures,item.failed,includeSending,item.sending])
  useEffect(()=>{
    if(!pending)return
    let live=true
    // Revalidate the account generation and the unresolved operation on click.
    call('device.syncDetails',{role,account,generation,offset,failures,includeSending,locate:true,key:pending}).then(target=>{
      if(!live)return
      if(target.kind==='thread')openThread(target.threadId,target.messageId,target.customerId,account)
      else if(target.kind==='room')go('chat',{role,account,roomId:target.roomId,roomAnchor:target.roomAnchor,syncAttempt:true})
      else if(target.kind==='waiting')go('chat',{role,account,synced:true,waitingReply:{role,account,phone:target.phone,generation,unlinked:true}})
    }).catch(e=>{if(live){open('');warn(e.message)}})
    return ()=>{live=false}
  },[pending,role,account,generation,offset,includeSending,failures])
  return <div class="sync-issues">
    {!compact&&<small>查看明细不会标记已读或重新发送。主动打开原会话时会应用当前已读设置。</small>}
    {error&&<p class="sync-warn" role="alert">{error} <button class="link" onClick={()=>refresh(n=>n+1)}>刷新明细</button></p>}
    {!error&&!list&&<small role="status">正在核对发送记录…</small>}
    {list&&!list.rows.length&&<small role="status">当前没有待核对的发送。</small>}
    {list?.rows.map(row=><div key={row.key} class="sync-issue-row">
      <div><strong>{row.label}</strong>
        <small>{row.stamp} · {row.edited?'消息变更':row.kind==='room'?'群聊发送':'私聊发送'} · {failures?'发送失败':'结果未确认'}</small></div>
      {row.available&&<button type="button" class="link" disabled={!!pending} onClick={()=>open(row.key)}>打开原会话</button>}
    </div>)}
    {list&&(offset>0||list.more)&&<div class="sync-issue-row">
      <button class="link" disabled={!offset||!!pending} onClick={()=>page(offset-20)}>上一页</button>
      <small>第 {1+offset/20} 页</small>
      <button class="link" disabled={!list.more||!!pending} onClick={()=>page(offset+20)}>下一页</button>
    </div>}
  </div>
}

function SendReview({items,openThread,go,loading,error,reload,back,close}){
  // Keep diagnoses and connection controls out of the direct chat shortcut.
  // Open just one account at a time, without fetching other recipients.
  const [selected,select]=useState(null)
  const keyOf=item=>JSON.stringify([item.role,item.account,item.generation])
  const first=items.length?keyOf(items[0]):null
  // New snapshots must not switch an expanded recipient list to another account.
  useLayoutEffect(()=>{if(first)select(previous=>previous??first)},[first])
  return <Modal title="发送异常" close={close}>
    <section class="wa-settings send-review">
      <div class="wa-setting-row">
        {back?<button class="link" onClick={back}>返回消息设置</button>:<small>所有账号</small>}
        <button class="link" onClick={reload}>刷新记录</button>
      </div>
      {error?<p role="alert">{error}</p>:loading?<p role="status">正在核对发送记录…</p>:
        !items.length?<p role="status">没有待确认的消息，近 7 天也没有发送失败记录。</p>:<>
          <p>{items.some(item=>item.sending>0)?'部分消息可能仍在发送，请先对照发件手机。':
            items.some(item=>item.unconfirmed>0)?'结果未确认时，请先对照发件手机。':''}查看清单不会标记已读或自动重发。</p>
          {items.map(item=>{
            const key=keyOf(item),expanded=selected===key,count=item.unconfirmed+item.sending
            return <article key={key} data-sync-account={item.account}>
              <button type="button" class="send-owner" aria-expanded={expanded} onClick={()=>select(expanded?'':key)}>
                <strong>{boxNames[item.role]} · <bdi>{item.account}</bdi></strong>
                <span>{[count>0&&count+' 条待确认',item.failed>0&&'近 7 天失败 '+item.failed+' 条'].filter(Boolean).join(' · ')}</span>
              </button>
              {expanded&&count>0&&<PendingSends compact {...{item,go,openThread}}/>}
              {expanded&&item.failed>0&&<PendingSends compact failures {...{item,go,openThread}}/>}
            </article>
          })}
          <small>打开原会话后，沿用该账号的已读设置。</small>
        </>}
    </section>
  </Modal>
}

const gapStates={waiting:'等待新来信',queued:'待核对',checking:'核对中',checked:'文字边界已核对',review:'需对照手机'}
const gapReasons={timeout:'手机未及时响应',unavailable:'手机暂未提供记录',interrupted:'请求中断',identity:'部分消息的联系人尚未核实',
  expired:'超过 30 分钟',partial:'仅核实部分记录',limit:'已达请求上限',boundary:'未找到开始边界',unverified:'未能核实范围或记录'}

function GapDetails({item,notify}){
  const {account,role,generation,device:{ticket,approval,gap}}=item
  const [rows,update]=useState(null)
  const [error,warn]=useState('')
  const [busy,wait]=useState(false)
  const [refresh,reload]=useState(0)
  const scope={account,role,generation,ticket,approval,gapId:gap.marker}
  useEffect(()=>{
    let live=true
    call('device.gapDetails',scope).then(data=>{
      if(live){update(data.rows);warn('')}
    }).catch(e=>{if(live){update(null);warn(e.message)}})
    return ()=>{live=false}
  },[account,role,generation,ticket,approval,gap.marker,gap.waiting,gap.checking,gap.review,gap.checked,gap.added,refresh])
  async function retry(key){
    wait(true)
    try{
      await call('device.gapRetry',{...scope,key,confirm:true})
      notify('已请求重新核对本次断线文字',true)
    }catch(e){notify(e.message)}
    finally{wait(false);reload(n=>n+1)}
  }
  if(error)return <small role="alert">{error} <button class="link" onClick={()=>reload(n=>n+1)}>刷新明细</button></small>
  if(!rows)return <small role="status">正在读取核对进度…</small>
  return <div class="sync-issues">
    {rows.map(row=><div class="sync-issue-row" key={row.key}>
      <div><strong>{row.label}</strong><small>{gapStates[row.state]}{row.reason?' · '+gapReasons[row.reason]:''}
        {row.requests>0?' · 已请求 '+row.requests+'/4 次 · 新增 '+row.added+' 条':''}</small></div>
      {row.retryable&&<button type="button" class="link" disabled={busy} onClick={()=>retry(row.key)}>重新请求本页文字</button>}
    </div>)}
    {rows.some(row=>row.retryable)&&<small>重试计入原有的 4 次请求上限，不会发送聊天消息或标记已读。</small>}
  </div>
}

function GapControl({item,notify}){
  const {device:r,role,account,generation,room}=item
  const [asking,ask]=useState(false)
  const [details,expand]=useState(false)
  const [busy,wait]=useState(false)
  const gap=r?.gap
  if(!gap?.supported)return null
  const eligible=r.phase==='online'&&(!room||r.catalogReady&&r.watching?.length>0)
  async function change(enabled){
    wait(true)
    try{
      await call('device.gapControl',{role,account,generation,ticket:r.ticket,approval:r.approval,enabled,confirm:true})
      ask(false)
      notify(enabled?'已开启本次接收的断线文字核对':'已停止断线文字核对',true)
    }catch(e){notify(e.message)}
    finally{wait(false)}
  }
  return <div class="sync-gap">
    <div class="sync-issue-row"><strong>断线文字核对 · {gap.enabled?'已授权':'未授权'}</strong>
      {gap.enabled?<button class="link" disabled={busy} onClick={()=>change(false)}>停止核对</button>:
        <button class="link" disabled={!eligible||busy} aria-expanded={asking} onClick={()=>ask(!asking)}>{asking?'取消':'设置自动核对'}</button>}
    </div>
    {!eligible&&!gap.enabled&&<small>{room?'请先连接并选择接收群。':'请等待账号恢复在线。'}</small>}
    {asking&&!gap.enabled&&<div class="sync-actions">
      <small>允许本次接收任务在重连后 30 分钟内，向手机请求{room?'已选群':'已关联且在接收范围内的私聊'}断线前后两条新来信之间的文字。最多核对 32 个会话，每个会话最多 4 页。仅限开启后收到的消息，锁定、停收或重启即终止授权。</small>
      <button class="btn" disabled={!eligible||busy} onClick={()=>change(true)}>同意并开启核对</button>
    </div>}
    {gap.enabled&&gap.started&&<div class="sync-window">
      <small>最近断线 {gap.started} 至 {gap.ended||'尚未重连'}</small>
      {gap.enabled&&<small>已核对边界 {gap.checked} 个会话 · 核对中 {gap.checking} · 待新来信 {gap.waiting} · 需人工核对 {gap.review} · 新增 {gap.added} 条</small>}
      {gap.ended&&!gap.reviewed&&gap.waiting>0&&<small>已恢复连接。还有 {gap.waiting} 个会话在等待新来信，若一直没有新来信，请在手机上核对断线期间的消息。</small>}
      <small>仅核对手机返回的文字。{gap.limited?'已达会话上限。':''}缺少前后来信、附件及未返回的消息请对照手机。</small>
      {!gap.reviewed&&gap.waiting+gap.checking+gap.review+gap.checked>0&&<>
        <button type="button" class="link" aria-expanded={details} onClick={()=>expand(!details)}>{details?'收起核对明细':'查看逐会话进度'}</button>
        {details&&<GapDetails key={gap.marker+'-'+r.approval} {...{item,notify}}/>}
      </>}
    </div>}
  </div>
}

function GapReminder({item,notify,reload}){
  const {role,account,generation,gapCount,gapId,gapSince}=item
  const [confirm,ask]=useState(false)
  const [busy,wait]=useState(false)
  const gap=item.device?.gap
  const active=gap?.marker===gapId&&gap.enabled&&(!gap.ended||gap.waiting||gap.checking)
  async function complete(){
    wait(true)
    try{
      await call('device.gapReviewed',{role,account,generation,gapId,confirm:true})
      notify('已记录本次人工核对',true)
      ask(false)
      reload()
    }catch(e){notify(e.message)}
    finally{wait(false)}
  }
  if(active)return null
  return <div class="sync-gap">
    <div class="sync-issue-row"><strong>待核对的断线窗口 · {gapCount}</strong>
      <button class="link" disabled={busy} aria-expanded={confirm} onClick={()=>ask(!confirm)}>{confirm?'取消':'记录人工核对'}</button>
    </div>
    <small>请对照手机，先核对 {gapSince} 起的断线记录。重启后自动核对授权不会继续。</small>
    {confirm&&<div class="sync-actions">
      <small>仅关闭这次断线提醒，不会修改未读、发送记录或请求历史消息。</small>
      <button class="btn" disabled={busy} onClick={complete}>我已核对本次断线记录</button>
    </div>}
  </div>
}

function SyncRow({item,go,notify,inspect,openThread,reload}){
  const {device:r,role,account,health,room}=item
  const [details,expand]=useState(false)
  const [review,show]=useState(false)
  const [failed,showFailures]=useState(false)
  const gap=r?.gap
  const recent=r?.lastLive||r?.lastComplete
  const receiving=!r?'未接收':room&&!r.catalogReady?'正在读取群目录':room?(r.allRooms?'全部群聊 · ':'已选 ')+(r.watching?.length||0)+' 个群':
    r.peer?'指定私聊':r.knownOnly?'指定范围':r.includeArchived?'含归档私聊':'当前授权范围'
  const readMode=!item.connected?'未连接':r.autoRead||r.phoneRead?'回传已开启':
    r.readPause==='locked'||r.readPause==='reconnect'?'回传已暂停':'仅本地阅读'
  const recovery=recoveryStatus(item)
  const readHint=readGuidance(r)
  const actions=r||item.stopped
  return <article data-sync-account={account} data-role={role} class="sync-account" data-alert={item.alert}>
    <div class="sync-title">
      <strong>{boxNames[role]} · {account}</strong>
      <span data-connected={item.connected}>{item.status}</span>
      {actions&&<button type="button" class="link" aria-expanded={details} onClick={()=>expand(!details)}>{details?'收起详情':'连接详情'}</button>}
      <button type="button" class="link" onClick={()=>inspect(role,account)}>会话列表</button>
    </div>
    <dl>
      <div><dt>接收范围</dt><dd>{receiving}</dd>
        {r&&<small>{recent?(r.lastLive?'最近新消息 ':'上次同步 ')+recent:'等待首次接收'}</small>}</div>
      <div><dt>断线与补收</dt><dd>{recovery}</dd>
        {r&&<small>{r.transport==='device'?'实时 '+r.liveReceived+' · 历史 '+r.historyReceived:'新增 '+r.added} · 去重 {r.duplicate}</small>}
        {(r?.replayed>0||r?.replayDuplicates>0)&&<small>其中暂存恢复 {r.replayed} · 已去重 {r.replayDuplicates}</small>}</div>
      <div><dt>发送</dt><dd>{item.canSend?'已授权发送':item.ready?'仅接收':'暂不可发送'}</dd>
        {item.outgoing&&<small class={item.unconfirmed?'sync-warn':''}>{item.outgoing}</small>}</div>
      <div><dt>手机已读</dt><dd>{readMode}</dd>{item.receipts&&<small>{item.receipts}</small>}
        {r?.readSynced>0&&<small>其他设备读过 {r.readSynced} 条</small>}</div>
    </dl>
    {health.description&&<p class={health.alert?'sync-warn':''}>{health.description}{item.pollingHint&&'。'+item.pollingHint}</p>}
    {readHint&&!details&&<p class="sync-warn">{readHint}{item.connected&&!r.autoRead&&<button type="button"
      class="link" onClick={()=>expand(true)}>查看已读设置</button>}</p>}
    {r?.unresolvedLids>0&&<p class="sync-warn">{r.unresolvedLids} 个会话的号码待核实。</p>}
    {item.unconfirmed>0&&<><p class="sync-warn">最近一次待处理发送 {item.lastAttempt}。请对照发件手机，在原会话核对后再决定是否重发。
      <button type="button" class="link" aria-expanded={review} onClick={()=>show(!review)}>{review?'收起明细':'查看待核对明细'}</button></p>
      {review&&<PendingSends {...{item,go,openThread}}/>}</>}
    {item.failed>0&&<><p class="sync-warn">近 7 天 · {item.failed} 条发送失败
      <button type="button" class="link" aria-expanded={failed} onClick={()=>showFailures(!failed)}>{failed?'收起失败记录':'查看失败记录'}</button></p>
      {failed&&<PendingSends failures {...{item,go,openThread}}/>}</>}
    <GapControl {...{item,notify}}/>
    {item.gapCount>0&&<GapReminder key={item.gapId} {...{item,notify,reload}}/>}
    {r&&!gap?.supported&&<small>当前连接不支持按断线区间请求文字，请对照手机核对。</small>}
    {!r&&!item.stopped&&<p>未检测到当前账号的接收任务。请到账号管理核对登录和接收设置。</p>}
    {room&&item.connected&&r.catalogReady&&r.allRooms&&!r.watching?.length&&
      <p>已启用全部群聊接收，目前目录中没有可接收的群。若手机上已入群，请在会话列表核对在线群目录。</p>}
    {room&&item.connected&&r.catalogReady&&!r.allRooms&&!r.watching?.length&&<p>请进入会话列表，在「在线群目录」选择要接收的群。</p>}
    {details&&actions&&<ActiveConnections inChat connections={{rows:r?[r]:[],errors:item.stopped?[item.stopped]:[]}} go={go} notify={notify}/>}
  </article>
}

function AccountSetting({item,setup,inspect,details}){
  const {device,account,generation,role,status,connected,outgoing,alert}=item
  const [error,warn]=useState('')
  const attempt=useRef(null)
  const [restoring,restore]=useState(false)
  const [manual,review]=useState(false)
  useLayoutEffect(()=>()=>{attempt.current=null},[])
  const login=()=>setup({role,account,generation,accountRevision:item.revision})
  async function reconnect(){
    if(attempt.current||device)return
    const request=attempt.current={}
    restore(true);warn('')
    try{
      if(await restoreInboxReceiver(call,item))return
      if(attempt.current===request)login()
    }catch(e){
      if(attempt.current===request){warn(e.message);review(true)}
    }finally{
      if(attempt.current===request){attempt.current=null;restore(false)}
    }
  }
  return <article class="wa-setting" data-sync-account={account}>
    <div class="wa-setting-row">
      <strong><bdi>{boxNames[role]} · {account}</bdi></strong>
      <span data-online={connected}>{status}</span>
      {device?<button class="link" onClick={()=>inspect(role,account)}>查看聊天</button>:
        item.savedPlan&&!manual?<button class="link" disabled={restoring} onClick={reconnect}
          title="沿用上次接收范围，已读跟随消息设置">{restoring?'正在恢复…':'恢复接收'}</button>:
        <button class="link" onClick={login}>继续登录</button>}
    </div>
    {device&&<ReceiverOptions device={device}/>}
    {(alert||outgoing||item.failed>0)&&<button type="button" class="link" onClick={details}>
      {outgoing&&!device?(item.unconfirmed+item.sending)+' 条待确认':outgoing||item.health.description||(item.failed>0?'近 7 天有发送失败':'有消息需要核对')} · 查看详情</button>}
    {error&&<small role="alert">{error}</small>}
  </article>
}

export function ReceiverOptions({device}){
  const {account,role,generation}=device
  const [saving,save]=useState(false)
  const [error,warn]=useState('')
  const resume=device.transport==='device'&&device.background&&device.phase==='online'
  const room=role==='support'||role==='vip'
  const range=room?device.allRooms?'全部群聊':'指定群聊':
    device.peer?'指定号码':device.followCustomers?'客户中心':device.knownOnly?'已有会话':
      device.includeArchived?'全部私聊':'未归档私聊'
  async function change(enabled){
    if(!resume||saving||enabled===!!device.autoResume)return
    save(true);warn('')
    try{
      await call('device.autoResume',{account,role,generation,ticket:device.ticket,enabled,confirm:true})
      window.dispatchEvent(new Event('nexus-devices'))
    }catch(e){warn(e.message)}
    finally{save(false)}
  }
  return <div class="wa-setting-row">
    <small>{range}{!room&&(device.media?' · 含附件':' · 仅文字')}</small>
    {resume&&<label>自动恢复接收<Switch aria-label={account+' 自动恢复接收'}
      checked={!!device.autoResume} busy={saving} onChange={e=>change(e.currentTarget.checked)}/></label>}
    {error&&<small role="alert">{error}</small>}
  </div>
}

// A disabled field loses the focus, and the browser then drops the next Escape.
// While its change is being saved, a switch only ignores further clicks.
function Switch({busy,...props}){
  return <input type="checkbox" role="switch" {...props} aria-busy={busy||undefined} onClick={e=>{if(busy)e.preventDefault()}}/>
}

function MessagePreferences(){
  const [prefs,setPrefs]=useState(null)
  const [busy,save]=useState(false)
  const [error,warn]=useState('')
  async function load(){
    warn('')
    try{setPrefs(await call('workbench.preferences',{}))}
    catch(e){warn(e.message)}
  }
  useEffect(()=>{load()},[])
  async function set(field,enabled){
    if(busy||!prefs)return
    save(true)
    try{
      setPrefs(await call('workbench.preferences',{field,enabled,confirm:true,revision:prefs.revision}))
      window.dispatchEvent(new Event('nexus-devices'))
    }catch(e){setPrefs(null);warn(e.message)}
    finally{save(false)}
  }
  if(error)return <p role="alert">{error} <button class="link" onClick={load}>刷新设置</button></p>
  return [['block','拦截中文回复','所有账号 · 含文字、引用、文件名和说明'],
          ['sync','同步已读到手机','所有账号 · 读完新消息后对方可能看到已读'],
          ['presence','显示对方在线状态','私聊和群聊 · 含正在输入，自己也显示在线']].map(([field,label,note])=>
    <div key={field} class="wa-setting-row wa-policy">
      <small id={'wa-'+field}>{note}</small>
      <label>{label}<Switch aria-describedby={'wa-'+field}
        disabled={!prefs} busy={busy} checked={!!prefs?.[field]} onChange={e=>set(field,e.currentTarget.checked)}/></label>
    </div>)
}

export function SyncCenter({connections,close,go,notify,inspect,connect,openThread,sends=false,setup,desktopAlerts,setDesktopAlerts,enterSends,setEnterSends}){
  const [advanced,expand]=useState(sends||!setup)
  const [reviewAccount,review]=useState(null)
  const [savingAlerts,saveAlerts]=useState(false)
  const [savingEnter,saveEnter]=useState(false)
  const [snapshot,update]=useState(null)
  const [filter,choose]=useState(sends?'sends':'all')
  const withFailures=filter==='sends'
  const [query,search]=useState('')
  const [error,warn]=useState('')
  const [refresh,reload]=useState(0)
  useEffect(()=>{
    let live=true,timer
    // Reuse the shell's receiver poll. The low-frequency outbox snapshot only
    // runs in an open dialog and never invokes a read, send or retry action.
    async function load(){
      try{
        const {rows}=await call('device.syncOverview',{withFailures,forSettings:!advanced})
        if(live){update({rows,withFailures});warn('')}
      }catch(e){if(live){update(null);warn(e.message)}}
      if(live)timer=setTimeout(load,withFailures?15000:3000)
    }
    load()
    return ()=>{live=false;clearTimeout(timer)}
  },[refresh,withFailures,advanced])
  // Failure history is intentionally loaded only on the sends tab. A
  // lightweight snapshot can't prove that there were no failures.
  const accounts=snapshot?.rows
  const loading=!accounts||(withFailures&&!snapshot.withFailures)
  const all=syncAccounts(accounts||[],connections)
  const attention=all.filter(a=>a.alert).length
  const term=query.trim().toLowerCase()
  const empty={
    sends:'暂无待核对的发送记录。',alert:'暂无需要核对的异常。',
    receive:'暂无需要排查的接收账号。',reads:'暂无需要核查的已读回传。'
  }
  const rows=all.filter(a=>matchesSyncFilter(a,filter)&&
    (!term||(boxNames[a.role]+' '+a.account).toLowerCase().includes(term)))
  if(setup&&(sends||reviewAccount)){
    const items=all.filter(a=>(a.outgoing||a.failed>0)&&(!reviewAccount||
      a.account===reviewAccount.account&&a.generation===reviewAccount.generation&&a.role===reviewAccount.role))
    items.sort((a,b)=>Number(!!b.outgoing)-Number(!!a.outgoing))
    const back=reviewAccount?()=>{choose('all');review(null);expand(false)}:null
    const stale=reviewAccount&&!loading&&!all.some(a=>a.account===reviewAccount.account&&
      a.role===reviewAccount.role&&a.generation===reviewAccount.generation)
    return <SendReview {...{items,openThread,go,loading,back,close}}
      error={error||(stale?'账号已变更，请返回消息设置重新核对。':'')} reload={()=>{update(null);reload(n=>n+1)}}/>
  }
  if(!advanced){
    const needsReview=item=>!item.connected||item.alert||item.outgoing||item.failed>0
    const normal=all.filter(item=>!needsReview(item))
    const visible=normal.filter(a=>normal.length<=5||!term||(boxNames[a.role]+' '+a.account).toLowerCase().includes(term))
    const accountRow=item=><AccountSetting key={JSON.stringify([item.role,item.account,item.generation,item.revision,item.device?.ticket])}
      {...{item,setup,inspect}} details={()=>{
        if(item.failed>0||item.outgoing){
          review({account:item.account,role:item.role,generation:item.generation})
          choose('sends');search('')
        }else{choose('all');search(item.account)}
        expand(true)
      }}/>
    return <Modal title="消息设置" close={close}>
    <section class="wa-settings">
      {window.nexusWorkbenchMode==='direct'&&<MessagePreferences/>}
      {window.nexusWorkbenchMode==='direct'&&<div class="wa-setting-row">
        <small id="wa-enter">仅助理私聊文字 · 发出前不再核对</small>
        <label>回车直接发送<Switch aria-describedby="wa-enter" checked={enterSends} busy={savingEnter}
          onChange={async e=>{
            const input=e.currentTarget
            saveEnter(true)
            try{if(!await setEnterSends(input.checked))input.checked=enterSends}
            finally{saveEnter(false)}
          }}/></label>
      </div>}
      <div class="wa-setting-row">
        <small>{setDesktopAlerts?'提醒新消息和跟进，隐藏聊天内容':'由管理后台统一设置'}</small>
        <label>桌面通知<Switch checked={desktopAlerts} disabled={!setDesktopAlerts} busy={savingAlerts}
          onChange={async e=>{
            const enabled=e.currentTarget.checked
            saveAlerts(true)
            try{
              if(await setDesktopAlerts(enabled))await call('desk.alerts',{inboxSignals:true})
            }catch(error){notify(error.message)}
            finally{saveAlerts(false)}
          }}/></label>
      </div>
      {error?<p role="alert">{error} <button class="link" onClick={()=>reload(n=>n+1)}>重试</button></p>:
        loading?<p role="status">正在读取账号…</p>:
        !all.length?<p>添加账号后，扫码即可接收消息。</p>:<>
          {all.filter(needsReview).map(accountRow)}
          {normal.length>0&&<details class="wa-auto">
            <summary>已连接 {normal.length} 个账号 · {normal.filter(a=>a.device.autoResume).length} 个自动恢复</summary>
            <p>解锁后按原范围恢复接收。发送仍需你确认。</p>
            {normal.length>5&&<label class="find"><Search/><SearchInput type="search" aria-label="搜索账号"
              placeholder="搜索账号" value={query} onInput={e=>search(e.currentTarget.value)}/></label>}
            {visible.map(accountRow)}
            {!visible.length&&<p role="status">未找到匹配账号</p>}
          </details>}
        </>}
      <div class="wa-setting-row">
        <button class="link" onClick={()=>{choose('all');search('');expand(true)}}>同步详情与排查</button>
        <button class="btn primary" onClick={()=>setup('new')}>添加账号</button>
      </div>
    </section>
  </Modal>
  }
  return <Modal title="消息同步中心" wide close={close}>
    <section class="sync-hub">
      {setup&&<button class="link" onClick={()=>{choose('all');search('');expand(false)}}>返回消息设置</button>}
      <div class="sync-head">
        {accounts&&<><strong><Radio/>{all.filter(a=>a.connected).length} / {all.length} 已连接</strong>
          <span>{all.filter(a=>a.ready).length} 个接收就绪</span>
          <span><Send/>{all.filter(a=>a.canSend).length} 个可发送</span>
          <span class={attention?'sync-warn':''}><CircleAlert/>{attention} 个需留意</span></>}
        <button class="link" onClick={()=>reload(n=>n+1)}><RotateCcw/>刷新状态</button>
      </div>
      <div class="sync-tabs" role="group" aria-label="筛选同步状态">
        {Object.entries({all:'全部',alert:'需留意',receive:'接收排查',sends:'发送异常',reads:'已读待查',...boxNames}).map(([key,title])=>
          <button type="button" key={key} aria-pressed={filter===key} onClick={()=>choose(key)}>{title}</button>)}
        <div class="sync-find">
          <Search/><SearchInput type="search" aria-label="搜索同步账号" value={query} maxLength={120} placeholder="搜索账号或渠道"
            onInput={e=>search(e.currentTarget.value)}/>
          {query&&<button type="button" aria-label="清空账号搜索" onClick={()=>search('')}><X/></button>}
        </div>
      </div>
      {filter==='receive'&&<p class="sync-help">显示未连接、接收范围尚未就绪、补收和附件待核对的账号。没有新来信本身不会触发提醒。</p>}
      {filter==='reads'&&<p class="sync-help">显示因锁定或重连暂停回传，以及有回传异常的账号。主动选择仅本地阅读的账号无需处理。</p>}
      {error?<p class="sync-warn" role="alert">{error}</p>:loading?<p role="status">{withFailures?'正在核对最近 7 天的发送记录…':'正在读取同步状态…'}</p>:
        !rows.length?<p role="status">{!all.length?'暂无已启用接收的账号。':term?'当前筛选下没有匹配的账号。':empty[filter]||'该渠道暂无已启用接收的账号。'}</p>:
        rows.map(item=><SyncRow key={JSON.stringify([item.role,item.account,item.generation,item.device?.ticket])}
          {...{item,go,notify,inspect,openThread}} reload={()=>reload(n=>n+1)}/>)}
      <p class="sync-help">接收和已读统计仅限本次连接。已提交表示设备已发出同步请求，手机上的未读数请以手机为准。待核对的发送记录在断线后保留。</p>
      <div class="form-actions">
        <SupportReportButton/>
        <button class="btn" onClick={()=>go('accounts',{tab:'accounts'})}>账号管理</button>
        <button class="btn primary" onClick={connect}>关联设备</button>
      </div>
    </section>
  </Modal>
}
