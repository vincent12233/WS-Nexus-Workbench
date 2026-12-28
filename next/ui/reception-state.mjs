const gap=r=>r.historyGap||r.historyMissingNumbers||r.historyNumberConflict
export const seatRole=role=>role==='support'||role==='vip'
// Older connection snapshots can still contain private archive flags on
// room accounts. Only the verified directory and selected rooms apply there.
export const waitingForArchive=row=>!!row?.archiveWaiting&&!seatRole(row.role)
export const canRetryArchive=row=>!!row?.canRetryArchive&&!seatRole(row.role)
export const syncingHistory=r=>r.historyQueued>0||['requested','accepted','receiving','retrying'].includes(r.historySync)
const pausedRead=r=>r?.readPause==='reconnect'||r?.readPause==='locked'
const readFailure=r=>!!(r?.readIssue||r?.readFailure)
const readProblem=r=>readFailure(r)||r?.readUnconfirmed>0
const pendingWindow=r=>!!(r?.gap?.enabled&&r.gap.marker&&!r.gap.reviewed)
const fallbackPolling=r=>r?.transport==='waha'&&['unavailable','retrying'].includes(r.liveStatus)
const eventProblem=r=>r.events&&['unavailable','retrying'].includes(r.eventStatus)
const reviewHistory=r=>r.historySync!=='scheduled'&&!gap(r)&&(canRetryArchive(r)||r.historySync==='unsupported')

export function recoveryStatus(item){
  const r=item.device,window=r?.gap?.enabled?r.gap:null
  // A successful interval check only covers that interval's text. It
  // cannot clear an independent SDK gap, even while a retry is scheduled.
  if(r&&(r.groupGap||gap(r)))return '存在缺口'
  if(item.gapCount&&item.gapId!==window?.marker)return '断线记录待核对'
  if(!r)return '—'
  if(!item.connected)return '等待重连'
  if(r.recovering)return '正在补收'
  if(window?.checking)return '正在核对断线文字'
  if(!window?.reviewed&&(window?.review||window?.limited))return '断线记录待核对'
  if(window?.waiting)return '等待新来信'
  if(window?.started&&!window.checked&&!window.reviewed)return '断线范围未核实'
  if(r.historySync==='scheduled')return '已安排补收'
  if(r.historyQueued>0)return '待入库 '+r.historyQueued
  if(canRetryArchive(r)||r.notice)return '请核对记录'
  if(waitingForArchive(r))return '等待归档核对'
  if(window?.reviewed)return '已人工核对断线记录'
  if(window?.checked)return '已核对文字边界'
  if(item.room&&!item.ready)return r.catalogReady?'暂无接收范围':'群目录加载中'
  return '未报告缺口'
}

export function readGuidance(device){
  if(!device)return ''
  const pause={reconnect:'连接已更换，已读回传暂停。',locked:'锁定后已暂停发送和回传。'}[device.readPause]
  const reason={identity:'部分消息标识未核实，已跳过回传。',queue:'回传队列已满。',
    changed:'回传时连接或授权已改变。',cancelled:'回传中途被取消。',unconfirmed:'设备未确认回传。'}[device.readFailure]
  return [pause,pause&&device.phase==='online'&&'可在连接详情重新授权，授权后仅回传新阅读的消息。',
    reason,reason&&'请对照手机核查，不会自动重试。'].filter(Boolean).join('')
}

// No account numbers or exception text in the global bar. A channel summary
// should never report another channel's interrupted session as its own.
export function receptionState(connections,role){
  const matches=row=>!role||role===row.role
  const rows=(connections?.rows||[]).filter(matches)
  const stopped=(connections?.errors||[]).filter(matches).length
  const total=rows.length+stopped
  const reasons=[
    ['已停止',stopped],
    ['重连中',rows.filter(r=>r.phase==='reconnecting').length],
    ['事件中断',rows.filter(eventProblem).length],
    ['实时通知中断',rows.filter(fallbackPolling).length],
    ['核对归档',rows.filter(waitingForArchive).length],
    ['群消息待核对',rows.filter(r=>r.groupGap).length],
    ['群接收待核对',rows.filter(r=>!r.groupGap&&r.notice&&seatRole(r.role)).length],
    ['断线待核对',rows.filter(r=>pendingWindow(r)&&(r.gap.review>0||r.gap.limited)).length],
    ['未选群',rows.filter(r=>!r.allRooms&&r.catalogReady&&r.watching?.length===0&&!r.notice&&!r.groupGap).length],
    ['名册不全',rows.filter(r=>r.failedRosters>0||r.partialRosters>0).length],
    ['历史缺口',rows.filter(gap).length],
    ['历史需核对',rows.filter(reviewHistory).length],
    ['回执待查',rows.filter(readFailure).length],
    ['回执未确认',rows.filter(r=>!readFailure(r)&&r.readUnconfirmed>0).length],
    ['回传暂停',rows.filter(r=>pausedRead(r)&&!readProblem(r)).length],
    ['附件待查',rows.filter(r=>r.mediaIssues>0).length]
  ]
  const issues=reasons.filter(([,count])=>count>0)
  const describe=([label,count])=>total===1?label:count+' 个'+label
  if(issues.length)return {alert:true,label:describe(issues[0]),description:issues.map(describe).join('，')}
  if(rows.some(r=>r.recovering))return {alert:false,label:'补收中',description:'正在断线补收'}
  if(rows.some(syncingHistory))return {alert:false,label:'同步历史中',description:'正在接收手机历史，新消息可同时到达'}
  if(rows.some(r=>r.historySync==='scheduled'))return {alert:false,label:'历史待补收',description:'已安排自动补收手机历史'}
  return {alert:false,label:'',description:''}
}

// Account bindings can change between a desktop poll and the outbox snapshot.
// A socket from the previous generation is never a usable route for this one.
export function syncAccounts(accounts,connections){
  const live=new Map(connections.rows.filter(r=>r.account).map(r=>[r.account,r]))
  const failures=new Map(connections.errors.filter(e=>e.account).map(e=>[e.account,e]))
  return accounts.map(a=>{
    const row=live.get(a.account),error=failures.get(a.account)
    const device=row?.role===a.role&&row.generation===a.generation?row:null
    const stopped=!device&&error?.role===a.role?error:null
    const room=seatRole(a.role)
    const verifying=waitingForArchive(device)
    const connected=!!device&&['online','syncing','waiting'].includes(device.phase)
    const ready=!!(connected&&!verifying&&(!room||device.catalogReady&&device.watching?.length>0))
    const canSend=!!(ready&&device.send)
    const health=receptionState({rows:device?[device]:[],errors:stopped?[stopped]:[]})
    const status=stopped?'已停止':!device?'未连接':device.phase==='reconnecting'?'重连中':
      !connected?'正在连接':verifying?'核对归档':room&&!device.catalogReady?'读取群目录':
      room&&!ready?(device.allRooms?'暂无可接收群':'未选群'):
      device.recovering?'补收中':device.phase==='waiting'?'轮询中':device.phase==='syncing'?'同步中':'已连接'
    const outgoing=[a.unconfirmed>0&&a.unconfirmed+' 条待核对',a.sending>0&&a.sending+' 条发送中'].filter(Boolean).join(' · ')
    const receipts=[device?.readSubmitted>0&&'已提交 '+device.readSubmitted,device?.readPending>0&&'处理中 '+device.readPending,
      device?.readUnconfirmed>0?'未确认 '+device.readUnconfirmed:readProblem(device)&&'待核对'].filter(Boolean).join(' · ')
    // Missing or empty receive scopes are worth finding without declaring a
    // message gap. A deliberately local-only reader needs no corrective action.
    const readReview=pausedRead(device)||readProblem(device)
    const outstanding=a.gapCount>0||pendingWindow(device)||device?.unresolvedLids>0
    const receiveReview=!ready||outstanding||!!(eventProblem(device)||fallbackPolling(device)||device.groupGap||gap(device)||
      reviewHistory(device)||device.notice||device.mediaIssues>0)
    const pollingHint=connected&&fallbackPolling(device)&&device.interval>0?
      '暂时每 '+device.interval+' 秒检查一次新消息，接收可能有延迟。':''
    return {...a,device,room,stopped,status,connected,ready,canSend,outgoing,receipts,health,receiveReview,readReview,pollingHint,
      alert:health.alert||a.unconfirmed>0||outstanding||readReview}
  })
}

export function matchesSyncFilter(item,filter){
  switch(filter){
    case 'all': return true
    case 'alert': return item.alert
    case 'receive': return item.receiveReview
    case 'reads': return item.readReview
    case 'sends': return item.unconfirmed>0||item.failed>0
    default: return item.role===filter
  }
}
