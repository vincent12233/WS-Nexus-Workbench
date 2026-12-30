import { Component, render } from 'preact'
import { Segmented } from 'antd'
import { Theme } from './library/theme.jsx'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Palette, Groups as GroupsIcon, Device,
  OverviewIcon, Users, Messages, Contacts, Review, Phone, Search,
  PanelLeft, Sun, Moon, Bell, X, ChevronDown, ChevronRight, Settings, Radio,
  ArrowUpRight, Ellipsis, History, Lock, Notebook, CalendarCheck, ChartBars,
  Vault, Robot, Shield, Layout, Files, Undo, Languages, Keyboard, RotateCcw, Check, CircleAlert
} from './icons.js'
import { avatarUrl, localPhoto, moduleTone } from './data.js'
import { call, lockSession, trial, requestsInFlight } from './api.js'
import { Entry, Brand } from './entry.jsx'
import { CustomerForm } from './directory.jsx'
import { Overview, Recent } from './overview.jsx'
import { Chat } from './chat.jsx'
import { useWebSessions } from './web-channel.js'
import { archiveNotice } from './device.jsx'
import { Registry } from './registry.jsx'
import { Kbd, Badge } from './ui.jsx'
import { Modal, moveFocus } from './modules.jsx'
import { Customers, Governance } from './customers.jsx'
import { Assistant, Enrich } from './assistant.jsx'
import { Automation } from './automation.jsx'
import { Groups } from './groups.jsx'
import { Maintenance, Accounts, ResetWorkspace } from './maintenance.jsx'
import { Admin, useWebAdmin } from './admin.jsx'
import Star from '~icons/tabler/star'
import Manage from '~icons/tabler/world'
import { Business, Tasks } from './business.jsx'
import { Analytics } from './analytics.jsx'
import { Launcher, Preferences, Alerts, ReviewQueue, GroupNotices, Dock, Help, defaultLayout } from './desk.jsx'
import './style.css'
import './shell.css'
import './modules.css'
import './desk.css'
import './workspace.css'
import './reception.css'
import './workbench.css'
import './nexus-shell.css'
import {homeCards} from './home-cards.mjs'
import {receptionState,waitingForArchive} from './reception-state.mjs'

const pages = {
  admin:[Manage,'Web 管理',Admin,'管理中心 远程后台 服务器 配对码'],
  home:[OverviewIcon,'运行总览',Overview,'今日待办 近期跟进 今日工作台 工作摘要'],
  chat:[Messages,'消息工作台',Chat,'助理私聊 群聊 普通 WS WhatsApp 私聊记录 会话总览 客服 VIP 三方 在线群目录'],
  phone:[Phone,'手机号登记',Registry,'独立号码台账 批量导入 设备'],
  groups:[GroupsIcon,'群组监控',Groups,'群目录 成员动态 专用 WS 成员名册 进退群 阅读统计 发言 身份核对 群发 开关群'],
  customers:[Contacts,'客户中心',Customers,'客户档案 运营名单 客户运营 主档 VIP 热聊 名单 快速录入 旧项目迁移 知客'],
  tasks:[CalendarCheck,'跟进中心',Tasks,'跟进任务 阶段看板 到期队列 回访记录'],
  business:[Notebook,'业务管理',Business,'业务流水 入金 台账 跟票 报名 开户 业务自述'],
  analytics:[ChartBars,'数据分析',Analytics,'业务走势 转化分析 统计 首次来源 运营日报 进度 群组入金'],
  notices:[Bell,'群组提醒',GroupNotices,'提醒 未确认 监控 跨群登记核对 登记暂停 唯一有效群'],
  review:[Review,'资料核对',ReviewQueue,'待核对 审核历史 人工核对 证据'],
  enrich:[Files,'智能补档',Enrich,'补档建议 待关联 建议审核 身份待关联 采集 导入私聊'],
  assistant:[Languages,'助手与翻译',Assistant,'AI问答 会话翻译 AI GPT 语言 草稿'],
  automation:[Robot,'自动化中心',Automation,'接收诊断 自动规则 AI 自动化 来信助手 多语言补档 接收核对 连续序号 缺号 接收批次 模板 后台任务'],
  governance:[Shield,'数据治理',Governance,'异常处理 重复合并 客户导入 封存 待复核 批次'],
  maintenance:[Vault,'数据中心',Maintenance,'加密备份 恢复 数据维护 换机 日志 清理 健康检查'],
  accounts:[Device,'账号管理',Accounts,'账号授权 排除范围 系统设置 账号与授权 全局排除 接收']
}
const primary=['home','chat','phone']
const panels = {
  more:[Ellipsis,'更多模块',Launcher], settings:[Settings,'工作区设置',Preferences],
  history:[History,'最近动态',Recent], search:[Search,'搜索',Launcher],
  alerts:[Bell,'提醒中心',Alerts], help:[Keyboard,'快捷键',Help],
  edit:[Contacts,'编辑客户',CustomerForm], account:[Radio,'同步记录',Account]
}
const routes={...pages,...panels}
// One menu for every page and layout. Pages that share a menu entry switch
// through the tabs in the top bar.
const navigation=[
  ['工作台','home','chat','customers','groups','tasks'],
  ['业务运营','business','analytics','review','phone'],
  ['管理','admin','accounts','automation','maintenance','more']
]
const families=[['groups','notices'],['review','enrich'],['automation','assistant'],['maintenance','governance']]
const familyOf=page=>families.find(keys=>keys.includes(page))
const short={home:'总览',chat:'消息',groups:'群组',customers:'客户',review:'核对',history:'动态',phone:'号码',more:'更多',analytics:'分析',tasks:'跟进',accounts:'账号',business:'业务',automation:'自动',maintenance:'数据',admin:'Web'}

class ModuleBoundary extends Component {
  // Deliver deactivation once, then keep hidden forms mounted without redrawing them on every navigation.
  shouldComponentUpdate(next,state) {
    return this.props.active||next.active||this.props.revision!==next.revision||state.failed!==this.state.failed
  }
  componentDidCatch() { this.setState({failed:true}) }
  render({children},state) {
    return state.failed ? <div class="empty">页面载入失败。<button class="btn" onClick={()=>this.setState({failed:false})}>重新打开</button></div> : children
  }
}

function Account({accounts, account, contacts, openChat, go, connections}) {
  const connection=connections.rows.find(r=>(r.account?'助理 '+r.account:'监控号')===account)
  const notice=connection&&archiveNotice(connection)
  const verifying=waitingForArchive(connection)
  const state = accounts.find(a=>a.name===account)
  const thread = contacts.find(c=>'助理 '+c.account===account)
  if (!state) return <p>未找到对应的账号。</p>
  return <>
    <h3>{account} · {connection?(connection.phase==='reconnecting'?'正在重连':verifying?'正在核对归档':'后台接收中'):state.online?'示例在线':'未连接'}</h3>
    {notice&&<p>{notice}</p>}
    {!verifying&&<p>{connection?(connection.send?'已授权直接发送。':'本次仅接收。'):state.online?'演示连接，未登录真实账号。':'请在账号管理开启在线连接。'}</p>}
    {state.gapMinutes>0 && <div class="issue">
      <strong>{state.gapStart} – {state.gapEnd}　有 {state.gapMinutes} 分钟记录待补回</strong>
      <p>中断期间的消息尚未取回，无法判断是否有新消息。</p>
    </div>}
    <button class="row" onClick={()=>go('accounts')}>账号管理<ChevronRight/></button>
    <button class="row" onClick={()=>go('automation',{tab:'sync',account:account==='监控号'?'':account.slice(3)})}>核对本机接收记录<ChevronRight/></button>
    {thread && <button class="btn primary" onClick={()=>openChat(thread.threadId)}>查看{account} 的会话<ArrowUpRight/></button>}
  </>
}

const readAlerts=()=>call('desk.alerts',window.nexusWorkbenchMode==='direct'?{inboxSignals:true}:{})

async function snapshot(selected) {
  const [data,alerts] = await Promise.all([call('workspace.snapshot',{limit:60}),readAlerts()])
  const people = data.contacts
  let queue = people.filter(c=>c.reviewId && !c.result)
  if (queue.length < Math.min(3,data.pendingCount)) {
    queue = (await call('workspace.snapshot',{pending:true,limit:3,contactsOnly:true})).contacts
  }
  if (selected && !people.some(c=>c.threadId===selected)) {
    people.push(...(await call('workspace.snapshot',{threadId:selected,contactsOnly:true})).contacts)
  }
  const withPhoto = c=>({...c,avatar:avatarUrl(c.avatar)})
  return {...data,alerts,contacts:people.map(withPhoto),queue:queue.map(withPhoto)}
}

function canSynchronize(){
  return !document.hidden && !requestsInFlight() &&
    !document.activeElement?.matches('input:not([data-screen=chat] input[type=search],[data-screen=customers] input[type=search],[data-screen=groups] input[type=search],[data-screen=groups] input[type=checkbox],[data-screen=accounts] input[type=search],[data-screen=business] input[type=search],.chat-suggest input), textarea:not([data-chat-draft]), select:not([data-screen=chat] select,[data-screen=groups] select,.crm-mainbar select,.crm-pages select), [contenteditable=true]') &&
    !document.querySelector('dialog[open], .screen:not([hidden]) :is([aria-busy=true],[data-hold-refresh],.chat-write)')
}

function Workbench({initial, preferences, dataVersion, demo, empty, lock, appearance, setAppearance}) {
  const directDesk=window.nexusWorkbenchMode==='direct'&&!trial
  const directChat=directDesk&&!demo
  const webAvailable=!directChat&&window.nexusWhatsAppWeb===true&&!demo&&!trial
  // Read only the options captured at unlock. Saving settings (even in
  // another window) must not start browsers or interrupt a running receiver.
  const chromeChat=webAvailable&&window.nexusChromeChat===true
  const legacyWeb=webAvailable&&!chromeChat&&preferences.options.legacyWeb===true
  const webSessions=useWebSessions(chromeChat||legacyWeb,preferences.options,!demo&&!trial)
  const defaults={...defaultLayout,layout:window.innerWidth>=1280?'left':'compact',start:webAvailable||directDesk?'chat':'home'}
  const [data,setData]=useState(initial)
  const [modelAccount,setModelAccount]=useState(null)
  const [storage,setStorage]=useState('')
  const [connections,setConnections]=useState({rows:[],errors:[]})
  const [revision,bump]=useState(0)
  const [peerRevision,peerChanged]=useState(0)
  const [options,setOptions]=useState({...defaults,...preferences.options,cards:homeCards(preferences.options.cards)})
  const initialPage=Object.hasOwn(pages,options.start)?options.start:defaults.start
  const [page,setPage]=useState(initialPage)
  const [focused,focusCustomer]=useState(0)
  const [chatCustomer,onChatCustomer]=useState(0)
  const [targets,setTargets]=useState({home:{},[initialPage]:{}})
  const [tabs,setTabs]=useState(()=>[...new Set([...primary,...(options.pins||[]).filter(k=>Object.hasOwn(pages,k)),initialPage])])
  const [stack,setStack]=useState([])
  const [panel,setPanel]=useState('')
  const [layoutTask,setLayoutTask]=useState('')
  const [settingsTab,setSettingsTab]=useState('')
  const dragKey=useRef(null)
  const [account,setAccount]=useState('')
  const [drawer,setDrawer]=useState(false)
  const [wide,setWide]=useState(window.innerWidth>920)
  const [person,setPerson]=useState(0)
  const [editing,setEditing]=useState(null)
  const [notice,setNotice]=useState(null)
  // Only an explicit true reads as success. Errors and requests stay highlighted.
  const notify=useCallback((text,done)=>setNotice(text?{text,done:done===true}:null),[])
  const [changed,setChanged]=useState(false)
  const selected=useRef(person)
  const sequence=useRef(0)
  const optionsRef=useRef(preferences)
  const saving=useRef(Promise.resolve())
  const pageSwitch=useRef()
  const menuButton=useRef()
  const returnToMenu=useRef(false)
  const actions=useRef({})
  const pollNow=useRef()
  const {dark,berry}=appearance
  const {pendingCount,unreadCount,alerts,factCount}=data
  function applyOptions(settings,theme){
    if(settings.revision<optionsRef.current.revision)return
    if(settings.revision!==optionsRef.current.revision){
      const next={...defaults,...settings.options,cards:homeCards(settings.options.cards)}
      optionsRef.current=settings
      setOptions(next)
      setTabs(old=>[...new Set([...old,...next.pins.filter(k=>Object.hasOwn(pages,k))])])
    }
    setAppearance({...theme,followSystem:settings.options.followSystem??(theme.dark==null)})
  }
  const webAdmin=useWebAdmin(!demo&&!trial,(settings,live)=>{
    // The bridge has committed this revision. Serialize reads with local edits,
    // and never let an old response replace a newer revision or an unlocked session.
    const refresh=saving.current.then(async()=>{
      if(!live())return
      const theme=await call('appearance.load')
      if(live())applyOptions(settings,theme)
    })
    saving.current=refresh.catch(()=>false)
    return refresh
  })
  const managed=webAdmin.state?.connected===true&&!webAdmin.state.graceEnded
  // A hidden window or modal pauses full snapshots. Keep the opt-in Windows
  // notice routes up to date without replacing the editor, or reading a chat.
  useEffect(()=>{
    if(!directChat||!options.notifications)return
    let busy=false
    async function update(){
      if(busy||canSynchronize())return
      busy=true
      try{await readAlerts()}catch{}finally{busy=false}
    }
    const timer=setInterval(update,4000)
    return ()=>clearInterval(timer)
  },[directChat,options.notifications])
  const change=async patch=>{
    const followSystem=patch.followSystem??(patch.dark==null&&appearance.followSystem===true)
    const next={...appearance,...patch,followSystem}
    try{
      if(patch.followSystem!==true)await call('appearance.save',{dark:next.dark,berry:next.berry})
      if(followSystem!==options.followSystem&&!await configure({followSystem}))return
      setAppearance(next)
    }catch(e){notify(e.message)}
  }
  function configure(patch) {
    saving.current=saving.current.then(async()=>{
      const {revision,options}=optionsRef.current
      const next={...defaults,...options,...patch}
      const result=await call('desk.save',{options:next,revision})
      optionsRef.current={options:next,revision:result.revision}
      setOptions(next)
      if(patch.pins) setTabs(old=>[...new Set([...old,...patch.pins.filter(k=>Object.hasOwn(pages,k))])])
      return true
    }).catch(e=>{notify(e.message);return false})
    return saving.current
  }
  function clearChat(){
    selected.current=0
    setPerson(0)
  }
  async function refresh(accept) {
    const index=++sequence.current
    const current=await snapshot(selected.current)
    if(sequence.current!==index || (typeof accept==='function'&&!accept())) return false
    if(selected.current!==0&&!current.contacts.some(c=>c.threadId===selected.current)){
      // An archive or merge in a second window must not move the composer to
      // the first person in a freshly sorted inbox. Zero means reselect explicitly.
      clearChat()
    }
    setData(current);bump(i=>i+1)
    return true
  }
  const go=(key,target,back=false)=>{
    setDrawer(false)
    if(key in panels){
      if(key==='account') setAccount(target)
      if(key==='settings'){
        setLayoutTask(target?.layoutTask||'')
        setSettingsTab(target?.tab||'')
      }
      setPanel(key)
      return
    }
    if(!(key in pages)) return
    setPanel('')
    if(key!==page&&!back) setStack(list=>[...list.slice(-39),page])
    if(!tabs.includes(key)) setTabs(t=>t.includes(key)?t:[...t,key])
    if(key==='chat'&&!target&&!back&&(page!==key||window.nexusWhatsAppWeb)){
      // Navigating to the mailbox does not request the previously opened conversation.
      clearChat()
      target={}
    }
    if(target||!targets[key]) setTargets(all=>({...all,[key]:target||{}}))
    if(target?.customerId) focusCustomer(target.customerId)
    setPage(key)
  }
  function returnToSource(){
    if(!stack.length) return
    setStack(stack.slice(0,-1))
    go(stack.at(-1),undefined,true)
  }
  function closeTab(key){
    const next=page===key?stack.at(-1)||'home':page
    if(page===key)go(next,undefined,true)
    pageSwitch.current?.focus()
    setStack(list=>(page===key?list.slice(0,-1):list).filter(k=>k!==key))
    setTabs(list=>list.filter(k=>k!==key))
    setTargets(({[key]:removed,...others})=>others)
    if(options.pins.includes(key)) configure({pins:options.pins.filter(k=>k!==key)})
  }
  const openChat=(id,reload=false)=>{
    selected.current=id;setPerson(id)
    if(reload||!data.contacts.some(c=>c.threadId===id)) refresh().catch(e=>notify(e.message))
    go('chat',{threadId:id})
  }
  async function startChat(customerId,account='A',version){
    if(chromeChat){go('chat',{account,customerId});return}
    const {threadId}=await call('workspace.start',{customerId,version,account:account||'A'})
    openChat(threadId,true)
  }
  const edit=contact=>{setEditing(contact);go('edit')}
  const fail=e=>notify(e.message)
  actions.current={go,refresh,edit,lock,returnToSource,options,openChat,page,tabs}
  useLayoutEffect(()=>{
    if(!drawer){
      if(!panel&&returnToMenu.current){
        returnToMenu.current=false
        const active=document.activeElement
        if(active===document.body||active.closest('.sidebar'))menuButton.current?.focus()
      }
      return
    }
    returnToMenu.current=true
    const nav=document.querySelector('.sidebar nav')
    const selected=nav.querySelector('[aria-current]')||nav.querySelector('button')
    selected?.focus()
    const dismiss=e=>{
      if(e.key!=='Escape'||document.querySelector('dialog[open]'))return
      e.preventDefault()
      e.stopPropagation()
      setDrawer(false)
    }
    window.addEventListener('keydown',dismiss,true)
    return ()=>window.removeEventListener('keydown',dismiss,true)
  },[drawer,panel])
  useEffect(()=>{
    if(!notice) return
    const timer=setTimeout(()=>notify(''),5000)
    return ()=>clearTimeout(timer)
  },[notice])
  useLayoutEffect(()=>{
    const keydown=e=>{
      if(e.defaultPrevented)return
      const {go,lock,returnToSource,page,tabs}=actions.current
      if((e.ctrlKey||e.metaKey)&&!e.isComposing&&e.key.toLowerCase()==='l'){
        e.preventDefault();lock();return
      }
      if(document.querySelector('dialog[open]')) return
      if(e.altKey&&e.key==='ArrowLeft'){e.preventDefault(); returnToSource();return}
      if(e.key==='F1'){e.preventDefault();go('help');return}
      if(!(e.ctrlKey||e.metaKey)||e.isComposing) return
      if(!e.altKey&&!e.shiftKey&&/^[1-9]$/.test(e.key)&&!document.querySelector('.drawer-on')
        &&!e.target.closest?.('input,textarea,select,[contenteditable=true]')){
        const key=tabs[Number(e.key)-1]
        if(key){e.preventDefault();go(key)}
        return
      }
      if(e.ctrlKey&&!e.altKey&&!e.metaKey&&['Tab','PageUp','PageDown'].includes(e.key)&&!document.querySelector('.drawer-on')){
        e.preventDefault()
        const step=e.key==='PageUp'||e.key==='Tab'&&e.shiftKey?-1:1
        go(tabs[(tabs.indexOf(page)+step+tabs.length)%tabs.length])
        return
      }
      const shortcut={k:()=>go('search'),n:()=>go('customers',{tab:'新建客户'}),b:()=>go('maintenance',{tab:'backups'}),
        o:()=>go('customers',{tab:'文件'}),i:()=>go('customers',{tab:'快速录入'})}[e.key.toLowerCase()]
      if(shortcut){ e.preventDefault();shortcut() }
    }
    window.addEventListener('keydown',keydown)
    return ()=>window.removeEventListener('keydown',keydown)
  },[])
  useEffect(()=>{
    const watch=setInterval(()=>pollNow.current(),['chat','customers','groups','business'].includes(page)?500:2000)
    return ()=>clearInterval(watch)
  },[page])
  useEffect(()=>{
    let version=dataVersion,live=true,idle=Date.now(),working=false
    let background=false,checking=false,interaction=0,automationRevision=0,again=false
    let watchDevices=!demo&&!trial,deviceVersion='0/0',sweepRevision=0,connectionStamp=''
    const devicesChanged=event=>{
      const revoked=event.detail?.revokedAccount
      if(typeof revoked==='string'){
        const keep=row=>row.account!==revoked
        setConnections(({rows,errors})=>({rows:rows.filter(keep),errors:errors.filter(keep)}))
      }
      watchDevices=true
      connectionStamp=''
      if(checking)again=true
      else poll(true)
    }
    const touch=event=>{
      idle=Date.now()
      // Activity in the isolated browser resets idle time but never edits the local snapshot.
      if(event?.type==='nexus-web-activity'||(event?.type==='input'||event?.type==='keydown')&&event.target.matches?.('textarea[data-chat-draft]'))return
      interaction++
    }
    const resize=()=>{setWide(window.innerWidth>920);setDrawer(false)}
    window.addEventListener('resize',resize)
    const tick=async()=>{
      if(working||!live) return
      working=true
      try {
        const auto=await call('automation.tick').catch(e=>{if(live)fail(e);return {}})
        if(!live)return
        const backup=await call('maintenance.tick')
        if(!live)return
        if(auto.created||auto.received||auto.failed||backup.created){
          automationRevision++
          background=true
          if(checking)again=true
        }
      } catch(e) {if(live)fail(e)} finally {working=false;if(live&&background)poll()}
    }
    // A modal or another editor may hold the full snapshot. Keep the counters
    // current without replacing that editor's data or overwriting a newer read.
    let counted=''
    async function counts(stamp){
      if(counted===stamp)return
      const index=sequence.current
      const counters=directChat?await call('chat.unread',{byAccount:true}):{chatUnread:await call('chat.unread')}
      if(live&&sequence.current===index){
        counted=stamp
        setData(old=>({...old,...counters}))
      }
    }
    const poll=async(initial=false)=>{
      const {options,lock}=actions.current
      const minutes=trial?30:demo?0:options.idle
      if(minutes&&Date.now()-idle>=minutes*60000){
        touch();await lock()
        return
      }
      if(!live||checking||initial!==true&&(document.hidden||working||(demo&&!background)))return
      checking=true
      try {
        const tickAtStart=automationRevision
        // data_version only changes for commits from a different connection.
        const watching=watchDevices
        const state=demo&&initial!==true?{version,sweepRevision}:await call('desk.version',
          watching?{watchConnections:true,connectionStamp}:{})
        if(!live)return
        const current=state.version
        if(live)setModelAccount(state.modelAccount||null)
        setStorage(state.storage||'')
        if(state.sweepRevision!==sweepRevision){
          sweepRevision=state.sweepRevision
          background=true
        }
        // One desktop request observes both receivers under the same session lock.
        // A device change during this request queues a fresh poll in finally.
        // Never reinsert a revoked account from the older snapshot.
        if(watching&&state.connections&&!again){
          const {peers,groups}=state.connections
          const next=peers.revision+'/'+groups.revision
          if(next!==deviceVersion)background=true
          deviceVersion=next
          connectionStamp=state.connectionStamp
          const rows=[...peers.rows,...groups.rows]
          setConnections({rows,errors:[...peers.errors,...groups.errors]})
          watchDevices=rows.length>0
        }
        if(!live||(!background&&version===current))return
        const stamp=[current,sweepRevision,deviceVersion,tickAtStart].join('/')
        if(!canSynchronize()){setChanged(true);await counts(stamp);return}
        const start=interaction
        const ready=()=>live&&start===interaction&&canSynchronize()
        const other=version!==current
        const settings=other?await call('desk.options'):null
        const theme=other?await call('appearance.load'):null
        if(!ready()||!await actions.current.refresh(ready)){
          if(live){setChanged(true);await counts(stamp)}
          return
        }
        if(other){
          applyOptions(settings,theme)
          peerChanged(i=>i+1)
        }
        version=current
        background=tickAtStart!==automationRevision
        setChanged(false)
      }catch(e){if(live)fail(e)}
      finally {
        checking=false
        if(live&&again){again=false;queueMicrotask(()=>poll(true))}
      }
    }
    pollNow.current=poll
    const schedule=setInterval(tick,60000)
    // Keep the latest clicked Windows notice while the operator is reviewing a
    // send or editing a dialog. A detached <dialog> need not bubble a close event.
    let pendingNotice,watchDialog
    function cancelNotice(){
      watchDialog?.disconnect()
      pendingNotice=watchDialog=null
    }
    function openNotice(){
      if(!live||!pendingNotice)return
      if(document.querySelector('dialog[open]')){
        if(!watchDialog){
          watchDialog=new MutationObserver(openNotice)
          watchDialog.observe(document.body,{subtree:true,childList:true,attributeFilter:['open']})
        }
        return
      }
      const unreadRole=pendingNotice
      cancelNotice()
      actions.current.go('chat',{unreadRole})
    }
    const activate=({detail})=>{
      if(directChat&&['assistant','third','support','vip'].includes(detail.unreadRole)){
        pendingNotice=detail.unreadRole
        openNotice()
        return
      }
      cancelNotice()
      if(detail.dueDay) actions.current.go('tasks',{tab:'已到期'})
      else if(detail.customerId) actions.current.go('customers',{customerId:detail.customerId})
      else if(detail.threadId) actions.current.openChat(detail.threadId,true)
      else if(detail.eventId) actions.current.go('groups',{...detail,tab:'events'})
    }
    const reloadAvatar=({detail})=>call('desk.avatar',{id:detail.id,reload:true}).catch(fail)
    window.addEventListener('nexus-avatar-reload',reloadAvatar)
    window.addEventListener('nexus-activate',activate)
    window.addEventListener('nexus-lock',cancelNotice)
    window.addEventListener('nexus-devices',devicesChanged)
    window.addEventListener('nexus-group-sync',devicesChanged)
    window.addEventListener('focus',poll)
    document.addEventListener('visibilitychange',poll)
    // Windows and macOS use the first desk.version call as the mounted signal.
    poll(true).then(()=>{if(live)tick()})
    const inputEvents=['keydown','pointerdown','wheel','input','nexus-web-activity']
    for(const event of inputEvents) window.addEventListener(event,touch)
    return ()=>{
      live=false;clearInterval(schedule)
      window.removeEventListener('resize',resize)
      window.removeEventListener('nexus-avatar-reload',reloadAvatar)
      window.removeEventListener('nexus-activate',activate)
      window.removeEventListener('nexus-lock',cancelNotice)
      cancelNotice()
      window.removeEventListener('nexus-devices',devicesChanged)
      window.removeEventListener('nexus-group-sync',devicesChanged)
      window.removeEventListener('focus',poll)
      document.removeEventListener('visibilitychange',poll)
      for(const event of inputEvents) window.removeEventListener(event,touch)
    }
  },[])
  useEffect(()=>{
    const now=new Date()
    const midnight=new Date(now.getFullYear(),now.getMonth(),now.getDate()+1)
    const due=options.deferDue>now?options.deferDue:Infinity
    const timer=setTimeout(()=>actions.current.refresh().catch(fail),Math.min(+midnight,due)-now+200)
    return ()=>clearTimeout(timer)
  },[options.deferDue,data.trend.at(-1).day,alerts.dueDay])
  const reception=['chat','customers','groups'].includes(page)
  const health=receptionState(connections)
  const expanded=drawer||wide&&options.layout==='left'
  const family=familyOf(page)
  const pinned=options.pins.filter(k=>Object.hasOwn(pages,k))
  const groups=[['我的收藏',...pinned],...navigation.map(([label,...items])=>{
    const order=options.navOrder?.[label]
    const first=Array.isArray(order)?order.filter(k=>items.includes(k)):[]
    return [label,...new Set([...first,...items].filter(k=>!pinned.includes(k)))]
  })].filter(group=>group.length>1)
  function reorder(label,items,from,to){
    if(from===to||!items.includes(from)||!items.includes(to))return
    const next=items.slice()
    next.splice(items.indexOf(to),0,...next.splice(items.indexOf(from),1))
    configure(label==='我的收藏'?{pins:next}:{navOrder:{...options.navOrder,[label]:next}})
  }
  const item=(key,group,items)=>{
    const [Icon,label]=routes[key]
    const count=key==='chat'&&chromeChat?0:key==='chat'?(data.chatUnread?Object.values(data.chatUnread).reduce((a,b)=>a+b,0):unreadCount):key==='review'?pendingCount+factCount:0
    const status=count>0?(key==='chat'?count+' 条未读消息':count+' 项待核对'):undefined
    return <button class="nav-item" key={key} data-page={key} data-tone={moduleTone(key)} aria-current={key===page?'page':family?.[0]===key&&!pinned.includes(page)?'true':null}
      draggable={items.length>1} onDragStart={e=>{
        dragKey.current=key
        e.dataTransfer.effectAllowed='move'
        e.dataTransfer.setData('text/plain',label)
      }} onDragEnd={()=>dragKey.current=null}
      onDragOver={e=>{if(items.includes(dragKey.current))e.preventDefault()}}
      onDrop={e=>{e.preventDefault();reorder(group,items,dragKey.current,key);dragKey.current=null}}
      onKeyDown={e=>{
        if(!e.altKey||!e.shiftKey||!['ArrowUp','ArrowDown'].includes(e.key))return
        e.stopPropagation();e.preventDefault()
        reorder(group,items,key,items[items.indexOf(key)+(e.key==='ArrowUp'?-1:1)])
      }}
      title={(status?label+' · '+status:label)+' · 拖动排序或 Alt + Shift + ↑ ↓'} aria-label={short[key]?label:'前往'+label} aria-description={status} onClick={()=>go(key)}>
      <Icon/><span class="full-label">{label}</span><span class="compact-label">{short[key]||label.slice(0,2)}</span>
      {count>0&&<Badge variant="secondary">{count>99&&(key!=='chat'||directChat)?'99+':count}</Badge>}</button>
  }
  const close=()=>setPanel('')
  function toggleDock(){
    configure({dock:options.dock?null:{float:false,width:328}})
  }
  const [PageIcon]=pages[page]
  const tabTitle=key=>key==='customers'&&(!targets.customers?.tab||targets.customers.tab==='主档')?'客户主档':pages[key][1]
  const pageTitle=tabTitle(page)
  const recentPages=[...new Set(stack.slice().reverse())].filter(key=>key!==page&&Object.hasOwn(pages,key)).slice(0,8)
  const context={...data,recentPages,connections,returnToSource,sourcePage:stack.at(-1),focusCustomer,focused,chatCustomer,onChatCustomer,demo,empty,go,openChat,startChat,edit,refresh,notify,account,routes,revision,peerRevision,person,clearChat,lock,close,
    options,configure,pages,tabs,setTabs,page,change,appearance,panel,contact:editing,chromeChat,legacyWeb,webAvailable,webAdmin,initialTab:settingsTab}
  const label=trial?'临时试用':demo?'演示数据':'本机加密'
  const themeLabel=managed?'深浅模式由 Web 管理后台控制':dark?'切换至浅色':'切换至深色'
  const paletteLabel=berry?'换成靛蓝与琥珀橙':'换成桑葚红与杏黄'
  const Panel=panels[panel]?.[2]
  const avatar=options.avatar||(demo?localPhoto:'')
  const toggleTheme=()=>managed?go('admin'):change({dark:!dark})
  function toggleNav(){
    if(window.innerWidth<=920)return setDrawer(!drawer)
    configure({layout:expanded?'compact':'left'})
  }
  return <div data-density={options.density} data-reception={reception||undefined} class={'shell layout-'+options.layout+' tone-'+options.tone+(dark?' dark':'')+(berry?' berry':'')+
    (drawer?' drawer-on':'')+(expanded?' nav-toggle':'')}>
    {drawer&&<button class="scrim" tabIndex={-1} aria-label="收起菜单" onClick={()=>setDrawer(false)}/>}
    <aside class="sidebar">
      <Brand workspace={expanded?options.name:undefined}/>
      <nav aria-label="主导航" onKeyDown={e=>moveFocus(e,'.nav-item',true)}>
        {groups.map(([group,...keys])=><><h4>{group}</h4>{keys.map(key=>item(key,group,keys))}</>)}
      </nav>
      <div class="nav-bottom">
        <button class="rail-health" data-alert={health.alert} onClick={()=>go('accounts',{tab:'accounts'})} title="账号管理 · 连接状态">
          <Radio/><span>{health.alert?'连接需关注':connections.rows.length?connections.rows.length+' 个接收任务':'账号与接收'}</span><ChevronRight/>
        </button>
        <button class="profile" onClick={()=>go('settings')} aria-label="工作区设置" title={options.admin+' · '+label}>
          {avatar?<img src={avatar} alt="" class="avatar"/>:<Lock/>}
          <span>{options.admin}<small>{label}</small></span><Settings/>
        </button>
      </div>
    </aside>
    <main inert={drawer}>
      <header class="bar">
        <button ref={menuButton} class="icon" aria-expanded={expanded} aria-label="切换侧栏" title="切换侧栏" onClick={toggleNav}><PanelLeft/></button>
        {!expanded&&<div class="workspace-name" title={options.name}>{options.name}</div>}
        {stack.length>0 && <button class="icon desk-back" aria-label="返回来源" title={'返回'+routes[stack.at(-1)][1]+' · Alt + ←'} onClick={returnToSource}><Undo/></button>}
        <div class="current-page">
          <label class="page-switch" title={pageTitle+' · Ctrl / ⌘ + 1–9 切换已打开的页面'}>
            <PageIcon/><span>{pageTitle}</span><ChevronDown/>
            <select ref={pageSwitch} value={page} aria-label="切换已打开的页面" onChange={e=>go(e.currentTarget.value)}>
              {tabs.map(key=><option key={key} value={key}>{tabTitle(key)}</option>)}
            </select>
          </label>
          <button class="icon nav-favorite" aria-pressed={pinned.includes(page)} title={pinned.includes(page)?'从我的收藏移除':'加入我的收藏'}
            onClick={()=>configure({pins:pinned.includes(page)?pinned.filter(k=>k!==page):[page,...pinned]})}><Star/></button>
          {!primary.includes(page)&&<button class="icon close-page" title={'关闭'+pageTitle}
            aria-label={'关闭'+pageTitle} onClick={()=>closeTab(page)}><X/></button>}
        </div>
        {family&&<Segmented className="family" aria-label="相关页面" value={page} onChange={go}
          options={family.map(key=>({value:key,label:pages[key][1]}))}/>}
        {page!=='home'&&page!=='phone'&&<button class="icon dock-button" aria-pressed={!!options.dock} title="客户资料分屏" aria-label="客户资料分屏" onClick={toggleDock}><Layout/></button>}
        {modelAccount&&<button class="device-indicator" title="AI 任务运行中 · 查看或暂停" aria-label="查看运行中的 AI 任务"
          onClick={()=>go('automation',{tab:'ai',account:modelAccount})}><Robot/>AI</button>}
        {directChat&&page!=='chat'&&Object.values(data.chatUnread||{}).some(n=>n>0)&&
          <button class="device-indicator" aria-label="查看全部未读" title="查看四类账号的未读会话" onClick={()=>go('chat',{allUnread:true})}>
            <Bell/>{Object.values(data.chatUnread).reduce((n,v)=>n+v,0)} 条未读</button>}
        {(connections.rows.length>0||connections.errors.length>0)&&
          <button class={'device-indicator'+(health.alert?' attention':'')} aria-label="查看在线连接"
            aria-description={health.description||undefined} title={health.description?health.description+' · 查看在线连接':'查看在线连接'}
            onClick={()=>go('accounts')}><Radio/>{health.label||connections.rows.length}{reception&&!health.label&&<span> 个账号已连接</span>}</button>}
        {changed&&<button class="data-refresh" title="有新数据，编辑结束后自动更新" aria-label="有新数据，编辑结束后自动更新"
          onClick={()=>canSynchronize()?pollNow.current():notify('请先完成编辑或取消勾选，系统将自动更新。')}>
          <RotateCcw/><span>有新数据</span>
        </button>}
        <button class="demo-label" title={label+' · 工作区设置'} onClick={()=>go('settings')}>{trial?'试用':demo?'演示':label}</button>
        <button class="quick" aria-label="搜索" title="搜索客户或功能" aria-keyshortcuts="Control+K Meta+K" onClick={()=>go('search')}><Search/><span>搜索客户、号码或功能</span><Kbd>{/Mac/.test(navigator.platform)?'⌘':'Ctrl'} K</Kbd></button>
        {!trial&&!demo&&<button class="icon quick-lock" title="立即锁定 · Ctrl / ⌘ + L" aria-keyshortcuts="Control+L Meta+L" aria-label="立即锁定" onClick={()=>lock()}><Lock/></button>}
        <button class="icon palette" onClick={()=>change({berry:!berry})} aria-label={paletteLabel} title={paletteLabel}>
          <Palette/>
        </button>
        <button class="icon" onClick={toggleTheme} aria-label={themeLabel} title={themeLabel}>{dark?<Sun/>:<Moon/>}</button>
        <button class={'icon '+(pendingCount+factCount+alerts.due+alerts.notices+alerts.failed||alerts.conflictCount?'badge':'')}
          onClick={()=>go('alerts')} aria-label="提醒中心" title="提醒中心"><Bell/></button>
      </header>
      {storage&&<p role="status" aria-label="本机存储状态" class="storage-note">{storage}</p>}
      <div class="stage">
        {Object.entries(targets).map(([key,target])=>{
          const Screen=pages[key][2],active=page===key
          return <div key={key} class="screen" data-screen={key} hidden={!active}>
            <ModuleBoundary active={active} revision={revision}><Screen {...context} active={active} target={target} webSessions={key==='chat'?webSessions:undefined}/></ModuleBoundary>
          </div>
        })}
      </div>
    </main>
    {options.dock&&<Dock {...context} inert={drawer} target={targets[page]}/>}
    {notice&&!panel&&<button inert={drawer} class="notice" role={notice.done?'status':'alert'} data-done={notice.done} onClick={()=>notify('')}>
      {notice.done?<Check/>:<CircleAlert/>}<span>{notice.text}</span><X/></button>}
    {Panel&&<Modal key={panel} wide={['more','search','settings'].includes(panel)}
      title={panels[panel][1]} close={close}>
      {notice&&<p role={notice.done?'status':'alert'} class={notice.done?'success':'attention'}>{notice.text}</p>}
      <Panel {...context} layoutTask={layoutTask} webAvailable={webAvailable}/>
    </Modal>}
  </div>
}

function App() {
  const [maintenance,setMaintenance]=useState(false)
  const [entry,setEntry]=useState(null)
  const [workspace,setWorkspace]=useState(null)
  const [systemDark,setSystemDark]=useState(()=>matchMedia('(prefers-color-scheme: dark)').matches)
  const [chosen,setAppearance]=useState({})
  const appearance={berry:false,...chosen,dark:chosen.followSystem?systemDark:(chosen.dark??systemDark)}
  useEffect(()=>{
    const theme=matchMedia('(prefers-color-scheme: dark)')
    const sync=()=>setSystemDark(theme.matches)
    theme.addEventListener('change',sync)
    return ()=>theme.removeEventListener('change',sync)
  },[])
  async function open({demo,session,empty,dataVersion}) {
    const restoreInbox=window.nexusWorkbenchMode==='direct'&&!demo&&!trial
    const [theme,preferences,initial]=await Promise.all([call('appearance.load'),call('desk.options',{restoreInbox}),snapshot()])
    setAppearance({...theme,followSystem:preferences.options.followSystem??(theme.dark==null)})
    setWorkspace({demo,session,empty,initial,preferences,dataVersion})
  }
  async function lock({flush=true,disconnect=false,maintenance=false}={}) {
    if(flush) window.dispatchEvent(new Event('nexus-lock'))
    // Remove the entire workbench, including modal dialogs, before the bridge replies.
    setWorkspace(null)
    setEntry({pending:true})
    try {
      setEntry(await lockSession(disconnect||maintenance))
      setMaintenance(maintenance)
    } catch {
      setEntry(trial?null:{failed:true})
    }
  }
  if(entry?.pending||entry?.failed)return <main class={'shell entry'+(appearance.dark?' dark':'')}>
    <section class="entry-locking">
      <Lock/>
      {entry.pending?<p role="status">正在锁定工作区…</p>:<>
        <p role="alert">未能确认锁定。请重试或完全退出应用。</p>
        <button class="btn" onClick={()=>lock({flush:false,disconnect:true})}>断开并锁定</button>
      </>}
    </section>
  </main>
  if(maintenance) return <ResetWorkspace dark={appearance.dark} close={()=>setMaintenance(false)}/>
  if(workspace)return <Theme dark={appearance.dark} berry={appearance.berry}>
    {trial&&<div class="trial-bar" title="云端临时处理，刷新、退出或闲置 30 分钟后清空">仅用虚构资料 · 刷新清空<button onClick={()=>lock()}>退出试用</button></div>}
    <Workbench key={workspace.session} {...workspace} lock={lock} appearance={appearance} setAppearance={setAppearance}/>
  </Theme>
  return <Entry initial={entry} open={open} dark={appearance.dark} toggle={()=>setAppearance({...appearance,followSystem:false,dark:!appearance.dark})}/>
}

render(<App/>,document.getElementById('app'))
