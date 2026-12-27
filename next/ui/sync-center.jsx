import {useEffect,useState} from 'preact/hooks'
import {call} from './api.js'
import {boxNames} from './data.js'
import {ActiveConnections} from './device.jsx'
import {Modal} from './modules.jsx'
import {syncAccounts} from './reception-state.mjs'
import {CircleAlert,RotateCcw,Radio,Send,Search,X} from './icons.js'
import {SearchInput} from './search-input.jsx'
import './sync-center.css'

function SyncRow({item,go,notify,inspect}){
  const {device:r,role,account,health,room}=item
  const [details,expand]=useState(false)
  const recent=r?.lastLive||r?.lastComplete
  const receiving=!r?'未接收':room?'已选 '+(r.watching?.length||0)+' 个群':
    r.peer?'指定私聊':r.knownOnly?'指定范围':r.includeArchived?'含归档私聊':'当前授权范围'
  const readMode=!item.connected?'未连接':r.autoRead?'回传已开启':'仅本地阅读'
  const recovery=!r?'—':!item.connected?'等待重连':r.recovering?'正在补收':
    r.historySync==='scheduled'?'已安排补收':r.historyQueued>0?'待入库 '+r.historyQueued:
    r.groupGap||r.historyGap||r.historyMissingNumbers||r.historyNumberConflict?'存在缺口':
    r.canRetryArchive||r.notice?'请核对记录':r.archiveWaiting?'等待归档核对':'未报告缺口'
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
      <div><dt>发送</dt><dd>{item.canSend?'已授权发送':item.connected?'仅接收':'不可发送'}</dd>
        {item.outgoing&&<small class={item.unconfirmed?'sync-warn':''}>{item.outgoing}</small>}</div>
      <div><dt>手机已读</dt><dd>{readMode}</dd>{item.receipts&&<small>{item.receipts}</small>}
        {r?.readSynced>0&&<small>其他设备读过 {r.readSynced} 条</small>}</div>
    </dl>
    {health.description&&<p class={health.alert?'sync-warn':''}>{health.description}</p>}
    {r?.unresolvedLids>0&&<p class="sync-warn">{r.unresolvedLids} 个会话的号码待核实。</p>}
    {item.unconfirmed>0&&<p class="sync-warn">最近一次待处理发送 {item.lastAttempt}。请对照发件手机，在原会话核对后再决定是否重发。</p>}
    {room&&r?.catalogReady&&!r.watching?.length&&<p>请进入会话列表，在「在线群目录」选择要接收的群。</p>}
    {details&&actions&&<ActiveConnections inChat connections={{rows:r?[r]:[],errors:item.stopped?[item.stopped]:[]}} go={go} notify={notify}/>}
  </article>
}

export function SyncCenter({connections,close,go,notify,inspect,connect}){
  const [accounts,update]=useState(null)
  const [filter,choose]=useState('all')
  const [query,search]=useState('')
  const [error,warn]=useState('')
  const [refresh,reload]=useState(0)
  useEffect(()=>{
    let live=true,timer
    // Reuse the shell's receiver poll. The low-frequency outbox snapshot only
    // runs in an open dialog and never invokes a read, send or retry action.
    async function load(){
      try{
        const {rows}=await call('device.syncOverview')
        if(live){update(rows);warn('')}
      }catch(e){if(live){update(null);warn(e.message)}}
      if(live)timer=setTimeout(load,3000)
    }
    load()
    return ()=>{live=false;clearTimeout(timer)}
  },[refresh])
  const all=syncAccounts(accounts||[],connections)
  const attention=all.filter(a=>a.alert).length
  const term=query.trim().toLowerCase()
  const rows=all.filter(a=>(filter==='all'||(filter==='alert'?a.alert:a.role===filter))&&
    (!term||(boxNames[a.role]+' '+a.account).toLowerCase().includes(term)))
  return <Modal title="消息同步中心" wide close={close}>
    <section class="sync-hub">
      <div class="sync-head">
        {accounts&&<><strong><Radio/>{all.filter(a=>a.connected).length} / {all.length} 已连接</strong>
          <span><Send/>{all.filter(a=>a.canSend).length} 个可发送</span>
          <span class={attention?'sync-warn':''}><CircleAlert/>{attention} 个需留意</span></>}
        <button class="link" onClick={()=>reload(n=>n+1)}><RotateCcw/>刷新状态</button>
      </div>
      <div class="sync-tabs" role="group" aria-label="筛选同步状态">
        {Object.entries({all:'全部',alert:'需留意',...boxNames}).map(([key,title])=>
          <button type="button" key={key} aria-pressed={filter===key} onClick={()=>choose(key)}>{title}</button>)}
        <div class="sync-find">
          <Search/><SearchInput type="search" aria-label="搜索同步账号" value={query} maxLength={120} placeholder="搜索账号或渠道"
            onInput={e=>search(e.currentTarget.value)}/>
          {query&&<button type="button" aria-label="清空账号搜索" onClick={()=>search('')}><X/></button>}
        </div>
      </div>
      {error?<p class="sync-warn" role="alert">{error}</p>:!accounts?<p role="status">正在读取同步状态…</p>:
        !rows.length?<p role="status">{!all.length?'暂无已启用接收的账号。':term?'当前筛选下没有匹配的账号。':filter==='alert'?'暂无需要核对的异常。':'该渠道暂无已启用接收的账号。'}</p>:
        rows.map(item=><SyncRow key={JSON.stringify([item.role,item.account,item.generation,item.device?.ticket])}
          {...{item,go,notify,inspect}}/>)}
      <p class="sync-help">接收和已读统计仅限本次连接。已提交表示设备已发出同步请求，手机上的未读数请以手机为准。待核对的发送记录在断线后保留。</p>
      <div class="form-actions">
        <button class="btn" onClick={()=>go('accounts',{tab:'accounts'})}>账号管理</button>
        <button class="btn primary" onClick={connect}>关联设备</button>
      </div>
    </section>
  </Modal>
}
