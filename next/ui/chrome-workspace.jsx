import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'preact/hooks'
import {call} from './api.js'
import {Modal} from './modules.jsx'
import {ChromeLayout} from './chrome-layout.jsx'
import {customerFields,shortcuts} from './chrome-layout-model.js'
import {ChromeHistory} from './chrome-history.jsx'
import {hideWeb,useWebChannel,useWebUpdates} from './web-channel.js'
import {cards,chromeRoles,chromeEligible,validOwner} from './web-sessions.js'
import {AccountAvatar,AccountOptions,AddAccount,binding} from './web-accounts.jsx'
import {AccountForm} from './maintenance.jsx'
import {ActiveConnections,DeviceImport} from './device.jsx'
import {RowPortrait} from './chat-portrait.jsx'
import {InlineTranslation} from './inline-translation.jsx'
import {Ellipsis,Plus,Monitor,Pin,Search,Settings,Copy,History,Radio} from './icons.js'
import './chrome-workspace.css'

const label=r=>r.alias||r.nickname||chromeRoles[r.role]+' '+r.code
const same=(a,b)=>a&&b&&a.code===b.code&&a.generation===b.generation
const windowState=p=>({ready:'窗口已打开',failed:'启动失败',slow:'启动较慢',loading:'正在打开'})[p?.state]||'未打开'

function Accounts({rows,selected,sessions,choose,add,edit,move,manage,connections}){
  const [filter,search]=useState('')
  const [folded,toggle]=useState({})
  const drag=useRef(null)
  const query=filter.trim().toLowerCase()
  const visible=rows.filter(r=>[label(r),r.code,r.phoneTail,chromeRoles[r.role]].some(s=>s?.toLowerCase().includes(query)))
  return <div class="cwx-list">
    <header><strong>账号 · {rows.length}</strong><button class="icon" title="管理账号" aria-label="管理账号" onClick={manage}><Settings/></button></header>
    <button class="btn primary" onClick={add}><Plus/>添加账号</button>
    <label class="cwx-find"><Search/><input type="search" placeholder="搜索账号" aria-label="搜索账号" value={filter} onInput={e=>search(e.currentTarget.value)}/></label>
    <div class="cwx-scroll">{Object.entries(chromeRoles).map(([role,name])=>{
      const list=visible.filter(r=>r.role===role)
      if(!list.length&&query)return null
      return <section key={role}>
        <button class="cwx-group" aria-expanded={!folded[role]} onClick={()=>toggle({...folded,[role]:!folded[role]})}>
          {folded[role]?'▸':'▾'}　{name} <small>{list.length}</small></button>
        {!folded[role]&&list.map(r=>{
          const capture=connections.rows.find(c=>c.account===r.code&&c.role===role)
          return <div key={r.code} class="cwx-card" draggable onDragStart={e=>{drag.current=r;e.dataTransfer.setData('text/plain',r.code)}}
            onDragEnd={()=>drag.current=null} onDragOver={e=>{if(drag.current?.role===role)e.preventDefault()}}
            onDrop={e=>{e.preventDefault();if(drag.current?.role===role)move(drag.current.code,r.code);drag.current=null}}
            onContextMenu={e=>{e.preventDefault();edit(r)}}>
            <button class="cwx-account" aria-pressed={same(selected,r)||false} aria-label={'打开'+name+' '+r.code}
              title={label(r)+' · '+r.code+(r.phoneTail?' · 采集尾号 '+r.phoneTail:'')} onClick={()=>choose(r)}>
              <AccountAvatar row={r}/><span><strong>{r.pinned&&<Pin/>}{label(r)}</strong>
              <small>{windowState(sessions.get(r))}{capture?(capture.phase==='online'?' · 采集中':' · 采集连接中'):''}</small></span>
            </button>
            <button class="icon" title="账号设置" aria-label={'账号设置 '+r.code} onClick={()=>edit(r)}><Ellipsis/></button>
          </div>
        })}
      </section>
    })}{!visible.length&&query&&<p>没有匹配的账号</p>}</div>
  </div>
}

function Anchor({entry,mode,editing,choose,row,add}){
  const host=useRef()
  const identity=useMemo(()=>!editing&&entry?.state==='ready'?{...entry.identity,mode}:null,[entry?.identity,entry?.state,mode,editing])
  const error=useWebChannel(host,identity)
  return <div ref={host} class="cwx-center">
    <div><Monitor/><h2>{row?label(row):'选择一个 WhatsApp 账号'}</h2>
    {row?<><p role={error||entry?.error?'alert':'status'}>{error||entry?.error||(identity?'聊天已交给 Google Chrome，登录与消息状态请在官方窗口核对。':windowState(entry))}</p>
      {(!entry?.identity||error)&&<button class="btn primary" onClick={()=>choose(row,true)}>重新打开</button>}</>:
      <><p>点击左侧账号打开独立的 Chrome 窗口。<br/>右侧可自由组合客户资料、跟进和话术工具。</p>
        <button class="btn" onClick={add}><Plus/>添加账号</button></>}
    </div>
  </div>
}

function Phrases({row,notify}){
  const [list,show]=useState([])
  const [body,edit]=useState('')
  const [busy,wait]=useState(false)
  async function update(operation='',id=0){
    wait(true)
    try{
      show(await call('web.phrases',{...binding(row),operation,id,body:body.trim()}))
      if(operation==='add')edit('')
    }catch(e){notify(e.message)}finally{wait(false)}
  }
  useEffect(()=>{update()},[])
  return <div class="cwx-tool">
    {list.map(p=><div class="cwx-phrase" key={p.id}>
      <button title="复制到剪贴板" onClick={async()=>{
        try{await navigator.clipboard.writeText(p.body);notify('已复制，请在 Chrome 核对后发送。',true)}
        catch{notify('无法访问剪贴板，请手动复制。')}
      }}><Copy/>{p.body}</button>
      <button class="link" disabled={busy} onClick={()=>update('remove',p.id)}>移除</button></div>)}
    <form onSubmit={e=>{e.preventDefault();if(!busy&&body.trim())update('add')}}>
      <input class="control" placeholder="添加常用语" value={body} maxLength={500} onInput={e=>edit(e.currentTarget.value)}/>
      <button class="btn" disabled={busy||!body.trim()} aria-label="添加常用语"><Plus/></button>
    </form>
  </div>
}

function useCustomer(row,view,revision){
  const [input,edit]=useState('')
  const manual=useRef(false)
  const [query,search]=useState(null)
  const [data,show]=useState(null)
  const [error,warn]=useState('')
  function set(phone,explicit=false){
    manual.current=explicit
    show(null);warn('');edit(phone)
    search(phone?{view,phone,manual:explicit}:null)
  }
  useLayoutEffect(()=>{
    set('')
    if(!view)return
    const context=({detail})=>{
      if(detail?.view!==view)return
      if(detail.suspended){
        if(!manual.current)set('')
        return
      }
      const phone=validOwner(detail.phone)?detail.phone:''
      set(phone)
    }
    window.addEventListener('nexus-chrome-context',context)
    return ()=>window.removeEventListener('nexus-chrome-context',context)
  },[view])
  useEffect(()=>{
    if(!row||!query||view!==query.view)return
    let live=true
    async function check(){
      const peer=await call('web.peer',{...binding(row),phone:query.phone,details:true})
      if(!live)return
      if(peer.status!=='matched')return show({query,peer})
      const detail=await call('customers.detail',{id:peer.customerId})
      if(detail.row.phone!==query.phone||detail.row.version!==peer.version)throw Error('客户资料已变化，请重新核对。')
      if(live)show({query,peer,detail})
    }
    check().catch(e=>{if(live){show(null);warn(e.message)}})
    return ()=>{live=false}
  },[query,revision,view])
  const match=view&&data?.query===query&&query?.view===view?data:null
  const form=<div class="cwx-tool">
    <form onSubmit={e=>{
      e.preventDefault()
      const phone=input.replace(/[ ().-]/g,'')
      if(!validOwner(phone))return warn('请输入带 + 和国家区号的完整号码。')
      set(phone,true)
    }}>
      <input class="control" value={input} aria-label="客户国际号码" placeholder="+ 国家区号和号码" type="tel" maxLength={32}
        onInput={e=>{set('',true);edit(e.currentTarget.value)}}/>
      <button class="btn" disabled={!input.trim()}>查询</button>
    </form>
    {error?<small role="alert">{error}</small>:<small>{match?.peer.status==='blocked'?'归属不明确或不可关联':match?.peer.status==='waiting'?'待关联，未自动建档':query?(query.manual?'已手动查询':'按当前聊天号码查询，请核对客户和账号'):'可手动查询，或启用客户联动。'}</small>}
  </div>
  return {form,match,query}
}

export function ChromeWorkspace(props){
  const {webSessions:sessions,options,configure,notify,refresh,revision,go,connections,target,trend}=props
  useWebUpdates(sessions)
  const [records,update]=useState([])
  const [selection,select]=useState(null)
  const [modal,dialog]=useState('')
  const [editing,edit]=useState(null)
  const [history,inspect]=useState(null)
  const [item,setItem]=useState(null)
  const [error,warn]=useState('')
  const [extension,setExtension]=useState(null)
  const [added,created]=useState('')
  const rows=cards(records.filter(chromeEligible),options)
  const row=rows.find(r=>same(r,selection))
  const account=rows.find(r=>same(r,editing))
  const entry=sessions.get(row)
  const view=entry?.identity?.view
  const {form,match,query}=useCustomer(row,view,revision)
  const current=useRef()
  current.current=query
  const peer=match?.peer
  const detail=match?.detail
  const c=detail?.row
  const connection=row&&connections.rows.find(r=>r.role===row.role&&r.account===row.code)
  const close=()=>dialog('')
  function open(name){hideWeb();dialog(name)}
  function localHistory(initial=null){inspect(initial);open('history')}
  function choose(r,reload=false){
    if(!same(row,r)||reload)hideWeb()
    close();select(bindingRow(r));sessions.open(r,reload)
  }
  function bindingRow(r){return {code:r.code,generation:r.generation}}
  useLayoutEffect(()=>{
    hideWeb();select(null);close()
    if(target?.threadId)localHistory({kind:'thread',target:target.threadId})
    else if(target?.roomId)localHistory({kind:'room',target:target.roomId,account:target.account})
    else if(target?.waitingReply?.phone)localHistory({kind:'waiting',target:0,account:target.account,peer:target.waitingReply.phone})
    else if(target?.syncCenter)open('collection')
    else if(target?.addChrome)open('add')
    else if(target?.openChrome)created(target.openChrome)
    return hideWeb
  },[target])
  useEffect(()=>{
    let live=true
    call('maintenance.accounts').then(({rows:list})=>{
      if(!live)return
      sessions.reconcile(list)
      update(list);warn('')
      if(added){
        const next=list.find(r=>r.code===added&&chromeEligible(r))
        created('')
        if(next)choose(next)
        else warn('此账号暂不可用，请在账号管理中核对绑定和权限。')
      }
    }).catch(e=>{if(live){hideWeb();update([]);warn(e.message)}})
    return ()=>{live=false}
  },[revision,added])
  useEffect(()=>{
    if(item&&item.query.view!==view){setItem(null);if(modal==='translation')close()}
  },[view])
  useEffect(()=>{
    if(modal!=='extension')return
    let live=true
    call('web.extension',{operation:'status'}).then(value=>{if(live)setExtension(value)})
      .catch(e=>{if(live)notify(e.message)})
    return ()=>{live=false;setExtension(null)}
  },[modal])
  function persist(list){
    const hidden=(Array.isArray(options.webCards)?options.webCards:[]).filter(x=>x&&!rows.some(r=>x.account===r.code))
    return configure({webCards:[...list.map(r=>({...binding(r),alias:r.alias,pinned:r.pinned,photo:r.photo})),...hidden]})
  }
  function move(code,to){
    const a=rows.find(r=>r.code===code),b=rows.find(r=>r.code===to)
    if(!a||!b||a.role!==b.role||a===b)return
    const next=rows.filter(r=>r!==a)
    next.splice(rows.indexOf(b),0,{...a,pinned:b.pinned})
    return persist(next)
  }
  async function translate(){
    try{
      const {messages}=await call('workspace.thread',{threadId:peer.threadId})
      if(current.current!==query)return
      const m=messages.findLast(m=>m.text&&!m.filename&&!m.preserved&&m.change!=='revoke')
      if(!m)throw Error('最近采集记录中没有可翻译的文字。')
      setItem({query,messageId:m.id,original:m.text,contact:{...peer,role:row.role,id:peer.customerId,account:row.code}})
      open('translation')
    }catch(e){notify(e.message)}
  }
  const actions={customers:()=>go('customers',c?{customerId:c.id}:{}),tasks:()=>go('tasks',c?{customerId:c.id}:{}),
    history:()=>localHistory(peer?.threadId?{kind:'thread',target:peer.threadId}:null),collection:()=>open('collection'),groups:()=>go('groups')}
  function widget(id,{fields,actions:visible}){
    if(id==='shortcuts')return <div class="cwx-buttons">{visible.map(k=><button key={k} class="link" onClick={actions[k]}>{shortcuts[k]}</button>)}</div>
    if(id==='stats'){
      const today=trend?.at(-1)??{day:'今日'}
      return <div class="cwx-tool"><b>{today.day}</b><span>新建档案 {today.created||0} · 确认补档 {today.enriched||0}</span><span>后台采集 {connections.rows.filter(x=>x.account&&x.phase==='online').length} 路</span>
        <span>本次实时新增 {connections.rows.reduce((n,r)=>n+(r.liveReceived||0),0)} 条</span><button class="link" onClick={()=>go('analytics')}>查看统计</button></div>
    }
    if(!row)return <small>请选择账号</small>
    if(id==='status')return <div class="cwx-tool"><span>Chrome · {windowState(entry)}</span>
      <span>本机采集{row.phoneTail?' · 尾号 '+row.phoneTail:''} · {connection?connection.phase==='online'?'运行中':'连接中':'未连接'}</span>
      <button class="link" onClick={actions.collection}>管理采集</button></div>
    if(id==='phrases')return <Phrases key={row.code+':'+row.generation} {...{row,notify}}/>
    if(id==='ai')return <button class="link" onClick={()=>go('automation',{tab:'ai',account:row.code})}>查看 AI 分析与回复建议</button>
    if(id==='customer'){
      const values=c&&{...c,groupName:c.group_name,validGroup:c.effective_group}
      return <div class="cwx-tool">{form}{c&&<>
        {fields.includes('avatar')&&<RowPortrait member contact={{...c,hasPhoto:peer.hasPhoto}}/>}
        <dl>{fields.filter(k=>k!=='avatar'&&values[k]).map(k=><div key={k}><dt>{customerFields[k]}</dt><dd>{values[k]}</dd></div>)}</dl>
        <button class="btn" onClick={actions.customers}>打开客户档案</button>
      </>}</div>
    }
    if(id==='followup')return c?<div class="cwx-tool"><strong>{c.phase||'暂无销售阶段'}</strong>
      {detail.tasks.slice(0,3).map(t=><button class="link" onClick={()=>go('tasks',{taskId:t.id,customerId:c.id})}>{t.title||t.content||t.status}　{t.due}</button>)}
      <button class="link" onClick={actions.tasks}>安排跟进</button></div>:<small>关联客户后查看跟进记录</small>
    if(id==='translate')return peer?.threadId?<div class="cwx-tool">
      <small>{row.phoneTail?'采集尾号 '+row.phoneTail+'。':''}请先确认 Chrome 与采集使用同一账号，系统无法自动核实。</small>
      <button class="link" onClick={translate}>翻译最近采集的文字</button></div>:<small>需要已关联的私聊采集记录</small>
  }
  const add=()=>open('add')
  const manage=()=>go('accounts',{tab:'accounts'})
  const lead=<div class="cwx-buttons">
    {row&&<button class="btn" onClick={()=>{hideWeb();select(null)}} title={label(row)}>切换账号</button>}
    <button class="btn" onClick={()=>localHistory()}><History/>本地历史</button>
    <button class="btn" onClick={actions.collection}><Radio/>采集中心</button>
    <button class="link" onClick={()=>open('extension')}>客户联动</button>
  </div>
  return <>
    {error&&<p role="alert">{error}</p>}
    <ChromeLayout role={row?.role||'assistant'} selected={row} {...{options,configure,lead}}
      accounts={<Accounts {...{rows,selected:row,sessions,choose,add,manage,move,connections}} edit={r=>{edit(bindingRow(r));open('settings')}}/>}
      renderCenter={({mode,editing})=><Anchor {...{entry,mode,row,choose,add}} editing={editing||!!modal}/>}
      renderWidget={widget}/>
    {modal==='history'&&<ChromeHistory initial={history} {...{close,notify}}/>}
    {modal==='add'&&<AddAccount roles={chromeRoles} close={close} created={code=>{close();created(code);refresh().catch(e=>notify(e.message))}}/>}
    {modal==='settings'&&account&&<AccountOptions row={account} rows={rows.filter(r=>r.role===account.role)} {...{close,move}} session={sessions.get(account)}
      save={async patch=>{if(await persist(rows.map(r=>r===account?{...r,...patch}:r)))close()}}
      reload={()=>choose(account,true)} stop={()=>{sessions.close(account);if(row===account)select(null);close()}}
      forget={()=>open('forget')} remove={()=>open('delete')}/>}
    {modal==='forget'&&account&&<Modal title="清除 Chrome 登录" close={close}>
      <p>仅清除 {label(account)} 的专用浏览器数据。下次需重新扫码，网页草稿可能丢失。已授权的后台采集独立保留。</p>
      <button class="btn primary" onClick={async()=>{
        const identity=sessions.get(account)?.identity||{...binding(account),view:crypto.randomUUID()}
        try{await call('web.forget',{...identity,confirm:true});sessions.close(account);if(row===account)select(null);close();notify('已清除本机 Chrome 登录，请在手机上核对关联设备。',true)}
        catch(e){notify(e.message)}
      }}>确认清除</button></Modal>}
    {modal==='delete'&&account&&<AccountForm row={account} operation="delete" {...{notify,close}} pairingLeft={()=>notify('请在手机上解除设备关联。')}
      refresh={async()=>{sessions.close(account);await persist(rows.filter(r=>r!==account));await refresh()}}/>}
    {modal==='collection'&&<Modal wide title="采集中心" close={close}>
      <p>仅保存已授权的本地记录，不发送消息或回传已读。首次采集可能需要独立扫码，请核对账号。</p>
      <ActiveConnections {...{connections,go,notify}}/>
      <div class="form-actions"><button class="btn" onClick={manage}>账号管理</button>
        {row&&!connection&&<button class="btn primary" onClick={()=>open('capture')}>配置采集 · {label(row)}</button>}</div>
    </Modal>}
    {modal==='capture'&&row&&<DeviceImport row={row} {...{close,notify,refresh,go}} fromChat stayOnBoard/>}
    {modal==='translation'&&item&&item.query.view===view&&<InlineTranslation {...{item,close,go,notify}} saved={()=>{close();refresh().catch(e=>notify(e.message))}}/>}
    {modal==='extension'&&<Modal title="Chrome 客户联动" close={close}>
      <div class="mt-stack"><p>选择启用后，在当前 Windows 用户下注册本机通信。每个专用 Chrome 配置需另行安装 WS Nexus 客户联动扩展。</p>
      <p>系统无法自动核实 Chrome 和采集是否使用同一账号。扩展只向本机提供当前聊天标题中可见的完整国际号码，不传输聊天内容。群聊、昵称或号码不明确时请手动查询。</p>
      {extension&&<>
        <p role="status">{extension.registered?'本机通信已注册。关闭会让当前 Windows 用户下的所有专用账号停止自动联动。':'本机通信尚未注册。手动查询可正常使用。'}</p>
        <button class="btn primary" onClick={async()=>{
          try{setExtension(await call('web.extension',{operation:extension.registered?'disable':'enable',confirm:true}))}catch(e){notify(e.message)}
        }}>{extension.registered?'关闭本机通信':'注册本机通信'}</button>
        <details><summary>查看扩展安装方式</summary>
          <p>在专用 Chrome 窗口中按 Ctrl + N，核对当前配置后打开 chrome://extensions。开发验收时可启用开发者模式，选择「加载已解压的扩展程序」，选中下方目录，随后刷新聊天页。请勿装入日常浏览配置。</p>
          <input class="control" readOnly aria-label="扩展目录" value={extension.folder} onFocus={e=>e.currentTarget.select()}/>
        </details>
      </>}</div>
    </Modal>}
  </>
}
