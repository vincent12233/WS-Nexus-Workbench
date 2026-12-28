export const eligible=r=>r.role==='assistant'&&r.enabled&&r.binding&&r.scope==='all'&&!r.deleted
export const chromeRoles={assistant:'助理',third:'三方',support:'客服',vip:'VIP'}
export const chromeEligible=r=>Object.hasOwn(chromeRoles,r.role)&&r.enabled&&!!r.binding&&r.scope==='all'&&!r.deleted&&r.generation>0
// Background capture authorization is separate from the browser session.
const receiverOnly=r=>['third','support','vip','monitor'].includes(r.role)&&r.enabled&&r.binding&&
  r.scope==='all'&&!r.deleted&&r.phoneTail&&(r.transport==='device'||r.role!=='third')
export async function resumeReceiver(send,row,engine){
  const monitor=row.role==='monitor'
  const {started}=await send(monitor?'groupSync.resume':'device.resume',{
    account:row.code,generation:row.generation,...(row.role==='assistant'?{}:{role:row.role}),
    ...(engine?{engine}:{})
  })
  return started
}
const key=r=>JSON.stringify([r.code,r.generation])

// Honor pinned and manually ordered accounts during startup as well as display.
export function cards(rows,options={}) {
  const saved=new Map()
  if(Array.isArray(options.webCards))options.webCards.forEach((card,order)=>{
    if(card&&typeof card.account==='string')saved.set(key({code:card.account,generation:card.generation}),{card,order})
  })
  return rows.map(r=>{
    const {card,order}=saved.get(key(r))||{}
    return {...r,order:order??Number.MAX_SAFE_INTEGER,pinned:!!card?.pinned,
      alias:typeof card?.alias==='string'?card.alias:'',
      photo:typeof card?.photo==='string'&&card.photo.startsWith('data:image/jpeg;base64,')?card.photo:''}
  }).sort((a,b)=>b.pinned-a.pinned||a.order-b.order)
}

export const validOwner=phone=>typeof phone==='string' && /^\+[1-9][0-9]{6,14}$/.test(phone)

export function captureStatus(page,receiver,error) {
  const signed=page?.presence==='signed'
  const phone=page?.owner||page?.declared
  const pending=page?.check==='checking'||page?.check==='failed'
  const mismatch=page?.check==='conflict'||!!(phone && receiver?.phone && phone!==receiver.phone)
  const checked=!pending&&!mismatch&&!!(signed && phone && receiver?.phone===phone)
  const limited=receiver&&(receiver.archiveLimited||receiver.knownOnly||receiver.peer||receiver.followCustomers)
  const historyIssue=receiver?.historySync==='scheduled'?'历史待补收':
    ['partial','timeout','phone-offline','error','expired','declined','unsupported'].includes(receiver?.historySync)?'历史待核对':''
  const backfill=receiver?.recovering||receiver?.historySync==='receiving'||
    receiver?.historyAttempt>0&&['requested','accepted'].includes(receiver.historySync)
  let label=!receiver?error?'重新连接采集':'开启采集':
    receiver.phase==='reconnecting'?'正在重连':receiver.archiveWaiting?'核对归档中':
    limited?'部分采集':historyIssue||(backfill?'正在补收':'采集中')
  if(mismatch)label='号码不一致'
  const issue=mismatch?label:error?'采集已停':receiver?.archiveWaiting?'核对归档中':
    receiver?.archiveLimited?'部分采集':receiver?.phase==='reconnecting'?'采集重连中':historyIssue
  return {label,issue,checked,mismatch,signed,limited,
    linked:!pending && !mismatch && (!receiver || checked),
    healthy:checked && !issue && !limited}
}

// One registry per unlocked workspace. Placement is independent of the lifetime
// of each browser, including when the user closes the chat module itself.
export function createWebSessions(send,render,options,chrome=false) {
  const canBrowse=chrome?chromeEligible:eligible
  const pages=new Map(),views=new Map()
  const recovery=new Map(),pendingReceivers=new Set()
  let inFlight=0
  const closed=new Set()
  const receivers=new Map(),resuming=new Set()
  let restoring,authorized,firstOpen
  const opened=new Promise(resolve=>{firstOpen=resolve})
  const current=row=>!locked&&(!authorized||(receiverOnly(row)?receivers:authorized).has(key(row)))
  const delays=[3000,10000,30000]
  let locked=false,disconnected=false

  function get(row) {
    const entry=pages.get(row?.code)
    return entry && row.generation===entry.generation ? entry : null
  }
  function drop(entry,manual=false) {
    if(!entry || pages.get(entry.code)!==entry)return
    pages.delete(entry.code)
    recovery.delete(entry)
    if(entry.identity)views.delete(entry.identity.view)
    clearTimeout(entry.timer)
    if(entry.identity)send('web.close',{view:entry.identity.view,...(chrome&&manual?{manual:true}:{})}).catch(()=>{})
  }
  function close(row) {
    closed.add(key(row))
    drop(get(row),true)
    render()
  }
  function closeAll() {
    for(const entry of pages.values())drop(entry)
    if(!locked)render()
  }
  function fail(entry,message,retry) {
    if(pages.get(entry.code)!==entry || !entry.identity)return
    clearTimeout(entry.timer)
    const delay=retry && delays[entry.attempt]
    views.delete(entry.identity.view)
    entry.identity=null
    entry.check=entry.owner=entry.declared=undefined
    entry.retryable=retry
    entry.presence=entry.unread=undefined
    entry.error=message
    entry.state=retry&&disconnected?'waiting':delay?'reconnecting':'failed'
    if(entry.state==='reconnecting')entry.timer=setTimeout(()=>{
      queuePage(entry,entry.attempt+1)
      pump()
    },delay)
    // A page that crashes after loading stops here. One that could not load at all
    // waits for the network, which a VPN or proxy outage never reports as offline.
    else if(retry&&!disconnected&&!entry.loaded)entry.timer=setTimeout(()=>{
      queuePage(entry,entry.attempt)
      pump()
    },60000)
    render()
  }
  function start({code,generation},attempt=0,background=false) {
    if(!current({code,generation}))return
    drop(pages.get(code))
    const identity={account:code,generation,view:crypto.randomUUID()}
    const entry={code,generation,identity,attempt,state:'loading',login:0}
    pages.set(code,entry)
    views.set(identity.view,entry)
    entry.timer=setTimeout(()=>{
      if(pages.get(code)===entry && entry.state==='loading'){entry.state='slow';render()}
    },30000)
    const opening=send('web.open',chrome?{...identity,background}:identity).catch(e=>fail(entry,e.message,false))
    firstOpen()
    render()
    return opening
  }
  function open(row,reload=false) {
    if(row.role&&!(chrome?chromeEligible(row):row.role==='assistant'))return
    closed.delete(key(row))
    const previous=get(row)
    if(reload || !previous || previous.state==='failed')start(row)
    else if(recovery.has(previous))start(row,previous.nextAttempt)
  }
  async function checkOwner(entry){
    const {identity,login,owner}=entry
    if(!identity || !validOwner(owner) || get(entry)!==entry)return
    entry.check='checking'
    render()
    let next='failed'
    try{
      const result=await send('web.checkOwner',{account:entry.code,generation:entry.generation,phone:owner})
      if(typeof result?.conflict==='boolean')next=result.conflict?'conflict':'ok'
    }catch{/* Keep cross-channel actions disabled until a successful retry. */}
    if(get(entry)===entry&&entry.identity===identity&&entry.login===login&&entry.owner===owner){
      entry.check=next
      render()
    }
  }
  function status({view,state,phone}) {
    const entry=views.get(view)
    if(!entry)return
    if(state==='navigation'||state==='pair'&&entry.presence!=='pair'){
      entry.login++
      entry.check=entry.owner=entry.declared=entry.chatOnly=undefined
      if(state==='navigation'){
        entry.presence=entry.unread=undefined
        render()
        return
      }
    }
    if(state==='owner'){
      if(entry.presence==='signed'&&validOwner(phone)&&entry.owner!==phone){
        entry.owner=phone
        entry.declared=undefined
        return checkOwner(entry)
      }
      return
    }
    const counter=/^signed-([0-9]{1,6})$/.exec(state)
    const presence=counter?'signed':state
    const unread=counter?Number(counter[1]):undefined
    if(['signed','pair','unknown','offline'].includes(presence)&&(entry.presence!==presence||entry.unread!==unread)){
      entry.presence=presence
      entry.unread=unread
      render()
    }
    if(state==='ready'&&entry.state!=='ready') {
      entry.loaded=true
      clearTimeout(entry.timer)
      entry.state='ready'
      // A renderer can crash just after navigation. Only a sustained run earns
      // a fresh retry budget. A subsequent navigation is still the same view.
      if(entry.attempt)entry.timer=setTimeout(()=>{entry.attempt=0},60000)
      render()
    }
    if(chrome&&state==='closed'){
      closed.add(key(entry))
      views.delete(view);entry.identity=null;drop(entry);render()
      return
    }
    if(chrome&&state==='failed')return fail(entry,'Google Chrome 窗口启动失败，请检查安装及账号隔离设置。',false)
    if(state==='failed')fail(entry,'网页版无法加载，请检查网络和 WebView2 运行环境。后台采集独立运行。',true)
    if(state==='closed')fail(entry,'助理授权已变化，请重新核对账号。',false)
  }
  function confirmOwner(row,identity,login,phone){
    const page=get(row)
    if(!identity || page?.identity!==identity || page.login!==login ||
       page.presence!=='signed' || !validOwner(phone) || page.owner && (page.check!=='ok' || page.owner!==phone))return false
    if(!page.owner)page.declared=phone
    render()
    return true
  }
  function chatOnly(row){
    const page=get(row)
    if(page){page.chatOnly=true;render()}
  }
  // Only the encrypted, still-valid local plan can authorize resumption.
  // Offline unlock defers the attempt. An online event never starts a new grant.
  async function resume(row){
    const id=key(row)
    if(!current(row)||disconnected||resuming.has(id))return
    resuming.add(id)
    try{
      const started=await resumeReceiver(send,row)
      if(started&&current(row))window.dispatchEvent(new Event('nexus-devices'))
    }finally{
      resuming.delete(id)
      pump()
    }
  }
  function ensure(row) {
    if(current(row)&&!closed.has(key(row))&&!get(row))return chrome?start(row,0,true):open(row)
  }
  // WinUI handles calls in order. Limit outstanding probes so the selected page
  // can open and accept input while the rest of the profiles are being restored.
  async function discover(openWeb){
    const {rows}=await send('maintenance.accounts')
    const queue=cards(rows.filter(r=>canBrowse(r)||receiverOnly(r)),options)
    let index=0
    async function worker(){
      while(!locked&&index<queue.length){
        const row=queue[index++]
        if(!current(row))continue
        const args={account:row.code,generation:row.generation}
        const profile=openWeb&&canBrowse(row)&&send('web.saved',{...args,view:crypto.randomUUID()}).then(({saved,paused})=>{
          if(saved&&!paused)return ensure(row)
        })
        if(receiverOnly(row)||row.transport==='device'&&row.phoneTail)receivers.set(key(row),row)
        const receiver=receivers.has(key(row))?resume(row):null
        await Promise.allSettled([profile,receiver])
      }
    }
    await Promise.all([worker(),worker()])
  }
  function restore(openWeb=true) {
    return restoring??=discover(openWeb).catch(error=>{restoring=null;throw error})
  }
  function foreground(){
    return Promise.race([opened,restore()])
  }
  function offline(){
    disconnected=true
    recovery.clear()
    pendingReceivers.clear()
    let changed=false
    for(const entry of pages.values()){
      if(entry.state!=='reconnecting')continue
      clearTimeout(entry.timer)
      entry.state='waiting'
      changed=true
    }
    if(changed)render()
  }
  // The desktop command pipe is serial. Never put the entire account list
  // ahead of a click, a lock, or a live receipt when connectivity returns.
  function queuePage(entry,attempt){
    if(get(entry)!==entry||entry.identity||disconnected)return
    entry.nextAttempt=attempt
    recovery.set(entry,()=>get(entry)===entry&&start(entry,attempt))
  }
  // Keep one slot for sealed plans while web opens are slow. If no web
  // page is waiting, both slots can serve different accounts.
  let opening=0
  function pump(){
    while(!locked&&!disconnected&&inFlight<2){
      let id
      for(const key of pendingReceivers)if(!resuming.has(key)){id=key;break}
      if(recovery.size && (!opening || id===undefined)){
        const [entry,run]=recovery.entries().next().value
        recovery.delete(entry)
        opening++
        inFlight++
        Promise.resolve(run()).catch(()=>{}).finally(()=>{opening--;inFlight--;pump()})
      }else if(id!==undefined){
        pendingReceivers.delete(id)
        const row=receivers.get(id)
        if(!row)continue
        inFlight++
        resume(row).catch(()=>{}).finally(()=>{inFlight--;pump()})
      }else break
    }
  }
  function online(){
    if(locked)return
    const recovered=disconnected
    disconnected=false
    for(const entry of pages.values()){
      if(!entry.retryable||entry.identity)continue
      clearTimeout(entry.timer)
      entry.state='reconnecting'
      queuePage(entry,0)
    }
    if(recovered)for(const id of receivers.keys())pendingReceivers.add(id)
    pump()
  }
  function reconcile(rows) {
    authorized=new Set(rows.filter(r=>!r.role||canBrowse(r)).map(key))
    receivers.clear()
    for(const row of rows)if(receiverOnly(row)||eligible(row)&&row.transport==='device'&&row.phoneTail)receivers.set(key(row),row)
    for(const id of pendingReceivers)if(!receivers.has(id))pendingReceivers.delete(id)
    for(const entry of pages.values())if(!current(entry))drop(entry)
  }
  function lock() {
    locked=true
    recovery.clear()
    pendingReceivers.clear()
    receivers.clear()
    closeAll()
  }
  return {get,open,checkOwner,confirmOwner,chatOnly,ensure,restore,foreground,offline,online,close,closeAll,status,reconcile,lock,
    get count(){return views.size}}
}
