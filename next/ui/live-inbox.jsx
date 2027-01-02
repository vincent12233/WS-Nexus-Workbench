import {PrivateRow,ChatIndicators} from './chat-actions.jsx'
import Archive from '~icons/tabler/archive'
import {DirectHeader} from './direct-desk.jsx'
import NewChat from '~icons/tabler/message-plus'
import {canStartChat} from './new-chat.jsx'
import {searchedNumber} from './new-chat.mjs'
import { SearchInput } from './search-input.jsx'
import {Component} from 'preact'
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'preact/hooks'
import {Messages,Settings,Radio,Search,ChevronRight,Pin,Crown,Columns,Support,Partner,RotateCcw,X} from './icons.js'
import {call,trial} from './api.js'
import {groupRow,reasonLabel} from './group-replies.mjs'
import {unifiedFeed,feedKey,rowKey,privateSearchTerm} from './unified-feed.mjs'
import {GroupPicture} from './group-picture.jsx'
import {useInboxCard} from './chat-card.jsx'
import {boxNames} from './data.js'
import {receptionState,syncingHistory} from './reception-state.mjs'
import {Avatar} from './overview.jsx'
import {portraitKey,RowPortrait,waitingInitials} from './chat-portrait.jsx'
import {disconnected,loadWaiting,WaitingChip,WaitingTotal} from './waiting-replies.jsx'

const channels=Object.entries(boxNames)
const icons={assistant:Messages,support:Support,vip:Crown,third:Partner}
const labels={assistant:'助理',support:'客服',vip:'VIP',third:'三方'}

function Count({n}){
  return n>0?<span class="live-count" title={n+' 条未读'} aria-label={'未读 '+n}>{n}</span>:null
}

function BoardSearch({value,change}){
  const input=useRef()
  function clear(){
    change('')
    input.current.focus()
  }
  function keys(e){
    if(e.isComposing||e.keyCode===229||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return
    if(e.key==='Escape'&&value){e.preventDefault();clear()}
    if(e.key==='ArrowDown'){
      e.preventDefault()
      input.current.closest('.live-overview').querySelector('.live-rows[aria-busy=false] .live-row')?.focus()
    }
    // A broad search never implicitly opens the first conversation.
    if(e.key==='Enter')e.preventDefault()
  }
  return <div class="live-find" role="search" data-active={!!value}>
    <Search/><SearchInput type="search" inputRef={input} value={value} maxLength={120} onKeyDown={keys}
      aria-label="搜索四栏会话" placeholder="搜索四栏会话" aria-keyshortcuts="Control+F Meta+F"
      title="跨四栏搜索姓名、号码、群名或群编号。按 ↓ 聚焦结果，Esc 恢复各栏筛选。"
      onInput={e=>change(e.currentTarget.value)}/>
    {value?<button type="button" title="清空搜索并恢复各栏筛选" aria-label="清空搜索并恢复各栏筛选" onClick={clear}><X/></button>:
      <kbd aria-hidden="true">Ctrl F</kbd>}
  </div>
}

export function InboxBar({direct,overview,unified,filterRole,toggle,role,switchTo,localThird,switchThird,chatUnread={},connections,go,webSwitch,connect,replies,showWaiting,openSync,boardQuery,searchBoard}){
  const total=Object.values(chatUnread).reduce((a,b)=>a+b,0)
  const warning=channels.some(([key])=>receptionState(connections,key).alert)
  return <>
    {direct?<header class="live-tools">
      <div class="live-mode"><button class="unified-toggle" onClick={()=>toggle('unified')}><Messages/>返回聊天</button></div>
      <strong>四栏总览</strong>
      <span class="live-total">未读 <b>{total}</b> 条</span>
      <BoardSearch value={boardQuery} change={searchBoard}/>
    </header>:<header class="live-tools">
      <div class="live-mode">
        <button aria-pressed={unified} class="unified-toggle" onClick={()=>toggle('unified')}>统一收件箱</button>
        <button aria-pressed={overview} onClick={()=>toggle(true)}><Columns/>四栏总览</button>
        <button aria-pressed={!overview&&!unified} class="live-focus" onClick={()=>toggle(false)}><Messages/>会话</button>
      </div>
      <span class="live-total">未读 <b>{total}</b> 条</span>
      <WaitingTotal replies={replies} show={showWaiting}/>
      {overview&&<BoardSearch value={boardQuery} change={searchBoard}/>}
      {!overview&&!unified&&role==='third'&&<button class="link" onClick={switchThird}>{localThird?'在线私聊':'本机记录'}<ChevronRight/></button>}
      {connect&&<button class="link sync-launch" data-alert={warning} title="消息同步中心" aria-label="消息同步中心" onClick={openSync}><RotateCcw/><span>同步中心</span></button>}
      {connect&&<button class="link" title="关联设备" aria-label="关联设备" onClick={connect}><Radio/><span>关联设备</span></button>}
      {webSwitch}
      <button class="link" title="管理账号" onClick={()=>go('accounts',{role,tab:'accounts'})}><Settings/><span>管理账号</span></button>
    </header>}
    <div class="inbox-bar live-channels" role="group" aria-label="收件箱快捷切换">
      {channels.map(([key,name],i)=>{
        const Icon=icons[key]
        const mentions=replies?.counts?.reduce((n,r)=>n+(r.role===key?r.mentions||0:0),0)||0
        const devices=connections?.rows.filter(row=>row.role===key)||[]
        const health=receptionState(connections,key)
        const status=health.label||(devices.length?devices.length+' 个连接':'')
        const detail=health.description?' · '+health.description:''
        return <button key={key} data-role={key} data-issue={health.alert} aria-label={'切换到'+name} aria-description={(chatUnread[key]||0)+' 条未读'+(mentions?' · '+mentions+' 条 @我待回复':'')+detail}
          title={name+detail+' · Alt + '+(i+1)} aria-pressed={unified?filterRole===key:!overview&&role===key} onClick={()=>{if(unified||overview||role!==key)switchTo(key)}}>
          <span class="live-icon"><Icon/></span><strong>{name}</strong><Count n={chatUnread[key]}/>
          {mentions>0&&<span class="live-mentions" title={mentions+' 条 @我待回复'}>@{mentions}</span>}
          {overview&&<span class="live-enter">{status||<kbd aria-hidden="true">Alt {i+1}</kbd>}<ChevronRight/></span>}
        </button>
      })}
    </div>
  </>
}

// Wait for the filtered page before acting on keys pressed during the debounce.
export function useInboxKeys(ready,scope,container='.people',item='.person'){
  const input=useRef(),pending=useRef()
  function navigate(key,from){
    const rows=[...(input.current||from).closest(container).querySelectorAll(item)]
    if(!rows.length)return
    const index=rows.indexOf(from)
    if(key==='Enter'){rows[0].focus();rows[0].click();return}
    if(key==='ArrowUp'&&index===0)return (input.current||from.closest('.live-overview')?.querySelector('.live-find input'))?.focus()
    const next=key==='Home'?0:key==='End'?-1:key==='ArrowDown'?index+1:index<0?-1:index-1
    rows.at(next)?.focus()
  }
  function move(e){
    if(e.isComposing||e.keyCode===229||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return
    const field=e.target===input.current
    if(!field&&!e.target.matches(item))return
    if(!['ArrowDown','ArrowUp'].includes(e.key)&&!(field?e.key==='Enter':['Home','End'].includes(e.key)))return
    e.preventDefault()
    if(ready)navigate(e.key,e.target)
    else pending.current={key:e.key,scope}
  }
  useLayoutEffect(()=>{
    const action=pending.current
    pending.current=null
    if(ready&&action&&action.scope===scope&&document.activeElement===input.current)navigate(action.key,input.current)
  },[ready,scope])
  const clear=()=>{pending.current=null}
  return {move,field:{inputRef:input,onBlur:clear,onCompositionStart:clear,onInputCapture:clear,title:'↑ ↓ 选择会话，回车打开，Esc 清空'}}
}

export function LiveBoard(props){
  // A cross-channel lookup is temporary. Its filters and scroll positions
  // must never overwrite the independent queues, including waiting tasks.
  const temporary=useRef({})
  const finding=!!props.lookup
  useLayoutEffect(()=>{if(!finding)temporary.current={}},[finding])
  return <div class="live-board">
    {channels.map(([role,name])=><Column key={role+finding} {...props} role={role} name={name}
      memory={finding?temporary:props.memory}/>)}
  </div>
}

const defaults={account:'',query:'',unreadOnly:false,waitingOnly:false,taskFilter:'open',pages:[[0,0]]}

// A background delivery often changes just one of hundreds of previews.
// The bridge returns fresh DTOs, including a short answer array on contacts.
function sameRow(left,right){
  if(!left)return false
  const keys=Object.keys(right)
  return keys.length===Object.keys(left).length&&keys.every(key=>{
    const a=left[key],b=right[key]
    return a===b||Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>v===b[i])
  })
}

// Rows run from oldest to newest in the thread and newest to oldest in
// the inbox. Both are vertically ordered, even with mixed attachment heights.
function firstVisible(rows,top){
  let low=0,high=rows.length
  while(low<high){
    const mid=(low+high)>>1
    if(rows[mid].getBoundingClientRect().bottom<=top)low=mid+1
    else high=mid
  }
  return rows[low]
}

class Conversation extends Component {
  shouldComponentUpdate(next){
    return next.c!==this.props.c||next.day!==this.props.day||next.account!==this.props.account||next.current!==this.props.current||next.card!==this.props.card
  }
  render({c,role,account,Preview,InboxTime,select,mixed,current,card}){
    const personal=role==='assistant'||role==='third',group=!personal,Icon=icons[role]
    const count=personal&&!c.local?c.unreadMessages||Number(!!c.unread):c.unread
    const title=c.unlinked&&card?.name||c.title||c.name
    const row=<button class="live-row" data-role={mixed?role:undefined} aria-current={current?'true':undefined} data-unread={count>0} title={mixed?title+' · '+labels[role]+' '+c.account:null} data-key={mixed?feedKey(c):rowKey(c)} onClick={()=>select.current(role,c,account)}>
      {card?.photo?<Avatar contact={{name:title,avatar:card.photo}}/>:personal&&!c.local?((c.unlinked?c.portraitId>0:c.hasPhoto)?<RowPortrait key={portraitKey(c)} contact={c}/>:c.unlinked?waitingInitials(c.phone):<Avatar contact={c}/>):
        group?<GroupPicture group={c} className="live-group-art"/>:
        <span class="live-icon">{Array.from(title)[0]||<Icon/>}</span>}
      <span class="live-row-text">
        <span class="live-title"><ChatIndicators row={c}/><strong title={c.unlinked&&card?.name?title+' · '+c.phone:title}>
          <bdi>{title}</bdi>{c.unlinked&&card?.name&&<bdi class="wa-card-number"> {c.phone}</bdi>}</strong>
          <b title={labels[role]+' '+c.account}>{mixed?labels[role]+' ':''}{c.account}</b><InboxTime stamp={c.last}/></span>
        {c.groupTask&&<span class="live-task-info"><strong>{reasonLabel[c.reason]}</strong><span>{c.sender||'群成员'}</span>
          <span>{c.owner?'负责 · '+c.owner:'未认领'}</span></span>}
        <span class="live-meta">
          {(c.unlinked||c.local)&&<span>{c.local?'本地':'待关联'}</span>}
          {c.groupTask?<small dir="auto">{c.preview||'附件或其他内容'}</small>:<Preview row={c} draft={c.draft||c.hasDraft} peer={group?c.sender||'群成员':'对方'}/>}
          {c.minutes!=null?<WaitingChip row={c}/>:<Count n={count}/>}
        </span>
      </span>
    </button>
    return mixed&&personal&&!c.local&&this.props.manage&&c.chatGeneration!=null&&
      (c.threadId>0||c.lastPendingId>0||c.directoryOnly&&c.directoryGeneration===c.chatGeneration)?
      <PrivateRow item={c} title={title} notify={this.props.manage}>{row}</PrivateRow>:row
  }
}

// History, outgoing messages from a linked phone and a first directory
// batch can all arrive without changing the unread badge.
export function intakeStamp(connections,role,account){
  return JSON.stringify((connections?.rows||[]).filter(r=>r.role===role&&(!account||r.account===account))
    .map(r=>[r.account,r.ticket,r.archiveRevision,r.directoryCount,r.liveReceived,r.historyReceived,r.added]))
}

export function UnifiedInbox({params,patch,memory,revision,peerRevision,chatUnread,accounts,thirdAccounts,connections,
  loadPrivate,Preview,InboxTime,onSelect,isCurrent,openSync,directory,directTools,notify}){
  const {role,account,query,filter,limit,allUnread}=params
  const lookupCard=useInboxCard(connections)
  const [result,setResult]=useState(null)
  const [options,setOptions]=useState([])
  const select=useRef(),list=useRef(),refresh=useRef(),anchor=useRef()
  const ready=result?.params===params
  const folder=params.folder
  const visible=result&&result.params.folder===folder&&result.params.allUnread===allUnread&&result.params.role===role&&result.params.account===account&&result.params.query===query&&result.params.filter===filter?result:null
  const waiting=filter==='waiting',unreadOnly=filter==='unread',pinnedOnly=filter==='pinned'
  const draftOnly=filter==='draft',draftPreview=!!directTools
  const showArchive=!!directTools?.rail,archived=showArchive&&filter==='archived'
  const phoneArchive=archived?'archived':showArchive&&filter==='all'&&!query.trim()?'active':''
  // A private group has a separate paging cursor for each bound account.
  const pinFirst=showArchive&&!query.trim()&&['all','archived','unread','draft'].includes(filter)
  const personalChannel=role==='assistant'||role==='third'
  const scope=allUnread?Object.keys(boxNames):folder?['assistant','third']:[role]
  const stamp=[revision,peerRevision,JSON.stringify(chatUnread),...scope.map(key=>intakeStamp(connections,key,account))].join('/')
  select.current=ready?onSelect:()=>{}
  useLayoutEffect(()=>{
    let live=true,busy=false,again=false,timer
    const term=privateSearchTerm(query)
    async function read(key,cursor,source){
      const personal=key==='assistant'||key==='third'
      const args={role:key,account:source||account,query:personal?term:query.trim()}
      if(waiting&&personal)return loadWaiting(args,cursor[0])
      if(personal)return loadPrivate({...args,recentFirst:true,phoneArchive,
        privateFlags:showArchive,pinFirst,markedToo:showArchive&&unreadOnly,includeLocal:key==='third'&&!pinnedOnly&&!folder&&!archived,unreadOnly,pinnedOnly,draftOnly,draftPreview,category:''},{},cursor)
      if(waiting){
        const data=await call('assistant.groupReplies',{...args,offset:cursor[0],filter:'open'})
        return {...data,rows:data.rows.map(groupRow)}
      }
      const data=await call('assistant.rooms',{...args,allAccounts:!account,filter:draftOnly?'draft':unreadOnly?'unread':'',draftPreview,offset:cursor[0]})
      return {...data,rows:data.rooms}
    }
    async function run(){
      timer=undefined
      if(!live)return
      if(busy){again=true;return}
      busy=true
      do{
        again=false
        const sources=folder?folder.members.filter(a=>!account||a.account===account&&a.role===role):scope
        const data=await unifiedFeed(sources,read,limit,waiting,()=>live,pinFirst)
        if(!live)return
        const pane=list.current
        if(pane?.scrollTop>5){
          const top=pane.getBoundingClientRect().top
          const row=firstVisible(pane.querySelectorAll('.live-row'),top)
          if(row)anchor.current={key:row.dataset.key,offset:row.getBoundingClientRect().top-top,scroll:pane.scrollTop}
        }
        setOptions(old=>[...old.filter(a=>!scope.includes(a.role)||data.errors.some(e=>e.role===a.role)),...data.accounts])
        setResult({...data,params})
      }while(again)
      busy=false
    }
    timer=setTimeout(run,query?160:0)
    refresh.current=()=>{if(!timer)timer=setTimeout(run,50)}
    const interval=waiting&&setInterval(()=>{if(!document.hidden)refresh.current()},60000)
    const saved=refresh.current
    if(draftPreview)window.addEventListener('nexus-inbox-draft',saved)
    return ()=>{
      window.removeEventListener('nexus-inbox-draft',saved)
      live=false;clearTimeout(timer);clearInterval(interval)
    }
  },[params,draftPreview])
  useEffect(()=>refresh.current(),[stamp])
  useLayoutEffect(()=>{
    const pane=list.current,saved=anchor.current
    anchor.current=null
    if(!pane||!ready)return
    if(saved&&pane.scrollTop===saved.scroll){
      const index=result.rows.findIndex(row=>feedKey(row)===saved.key)
      if(index>=0)pane.scrollTop+=pane.children[index].getBoundingClientRect().top-pane.getBoundingClientRect().top-saved.offset
    }else if(!saved)pane.scrollTop=memory.current
  },[result])
  const {field,move}=useInboxKeys(ready,params,'.unified-list','.live-row')
  const codes=new Map()
  function add(key,code){if(code&&role===key)codes.set(key+'/'+code,[key,code])}
  for(const a of accounts)if(a.name.startsWith('助理 '))add('assistant',a.name.slice(3))
  for(const a of thirdAccounts||[])add('third',a.code)
  for(const a of options)add(a.role,a.code)
  for(const a of connections?.rows||[])if(boxNames[a.role])add(a.role,a.account)
  if(role&&account)add(role,account)
  const day=new Date().toDateString()
  // In a folder the account comes first, so the check never leaves the folder.
  const offer=ready&&personalChannel&&(!folder||account)&&directTools?.chatWith&&connections?.rows.some(r=>r.role===role&&(!account||r.account===account)&&canStartChat(r))?
    searchedNumber(query,result.rows):{}
  return <aside class="people unified-list" data-private-rail={!!directTools?.rail} aria-label="统一收件箱" onKeyDown={e=>{
    if(e.target.type==='search'&&!e.isComposing){
      if(e.key==='Enter'){e.preventDefault();return}
      if(e.key==='Escape'&&query){e.preventDefault();patch({query:''});return}
    }
    move(e)
  }}>
    {directTools?.rail}
    {directTools&&<DirectHeader {...directTools} role={role} directory={directory} sends={openSync}
      draftsOnly={draftOnly} showDrafts={()=>patch({filter:draftOnly?'all':'draft'})}
      warning={receptionState(connections,allUnread?undefined:role).alert}/>}
    <div class="unified-head">
      <div class="find"><Search/><SearchInput {...field} class="chat-find" type="search" value={query} maxLength={120}
        title="按 ↓ 聚焦结果，再按回车打开" placeholder={directTools?'搜索聊天或电话号码':'搜索姓名、号码或群名'} aria-label="搜索全部会话" onInput={e=>patch({query:e.currentTarget.value})}/>
        {!directTools&&role==='assistant'&&<button class="icon" aria-label="助理通讯录" title="助理通讯录" onClick={directory}><Messages/></button>}
      </div>
      {!allUnread&&<>{folder?<div class="unified-scope">
        <button class="link" disabled={folder.missing} onClick={directTools.editFolder}>{folder.name}</button>
        <select aria-label="收件箱账号" value={account||''} onChange={e=>directTools.member(e.currentTarget.value)}>
          <option value="">组内全部账号</option>
          {folder.members.map(a=><option key={a.account} value={a.account}>{labels[a.role]} {a.account}</option>)}
        </select>
      </div>:<div class="unified-scope">
        {directTools?<span class="direct-scope">{boxNames[role]}</span>:<select aria-label="会话来源" value={role} onChange={e=>patch({role:e.currentTarget.value,account:''})}>
          {channels.map(([key,name])=><option key={key} value={key}>{name}</option>)}
        </select>}
        <select aria-label="收件箱账号" value={account?role+'/'+account:''} onChange={e=>{
          const selected=codes.get(e.currentTarget.value)
          // Keep the selector in sync with the visible conversation while a
          // pending draft is saved. A failed write cancels the switch.
          if(directTools)e.currentTarget.value=account?role+'/'+account:''
          patch({account:selected?.[1]||''})
        }}>
          <option value="">全部账号</option>{[...codes].map(([key,[kind,code]])=><option key={key} value={key}>{labels[kind]} {code}</option>)}
        </select>
      </div>}
      <div class="unified-tabs" role="group" aria-label="筛选会话">
        {draftOnly&&<button aria-pressed="true" aria-label="退出草稿筛选" onClick={()=>patch({filter:'all'})}>草稿 ×</button>}
        {Object.entries({all:'全部',unread:'未读',waiting:'待回复',...(personalChannel?{pinned:'置顶'}:{})}).map(([key,label])=>
          <button key={key} aria-pressed={key===filter} title={key==='pinned'?'置顶私聊':label} onClick={()=>patch({filter:key})}>{label}</button>)}
        {!directTools&&openSync&&<button onClick={openSync} title="查看同步中心的发送异常">发送异常</button>}
      </div>
      {showArchive&&<button class="private-archive" aria-label="已归档" aria-pressed={archived} onClick={()=>patch({filter:archived?'all':'archived'})}>
        <Archive/>已归档{archived&&<small>返回聊天</small>}
      </button>}</>}
    </div>
    {visible?.errors.map(e=><div class="unified-error" role="alert" key={e.role}>{labels[e.role]} · {e.error}
      <button class="link" onClick={()=>refresh.current()}>重试</button></div>)}
    <div class="live-rows" ref={list} aria-busy={!ready} inert={!ready} onScroll={e=>{if(ready)memory.current=e.currentTarget.scrollTop}}>
      {visible?.rows.map(c=><Conversation key={feedKey(c)} manage={showArchive?notify:null} card={lookupCard(c,c.role)} mixed current={isCurrent(c)} role={c.role} account={c.account} {...{day,c,select,Preview,InboxTime}}/>)}
      {ready&&!visible.rows.length&&!visible.errors.length&&<p class="empty">{draftOnly?(query?'没有匹配的草稿':'当前范围没有草稿'):pinnedOnly?'没有符合条件的置顶私聊':query?'没有匹配的会话':allUnread?'暂无未读消息':archived?'暂无从手机同步的已归档会话':'暂无符合条件的会话'}
        {folder&&!folder.missing&&!folder.members.length?<button class="link" onClick={directTools.add}>扫码加入分组</button>:
          personalChannel&&!folder&&!query&&filter==='all'&&<ReceptionHint {...{role,account,connections}}/>}</p>}
      {offer.phone&&<button class="live-row chat-with" aria-label={'与 '+offer.phone+' 聊天'} onClick={()=>directTools.chatWith(offer.phone)}>
        <span class="live-icon"><NewChat/></span>
        <span class="live-row-text"><span class="live-title"><strong>与 <bdi dir="ltr">{offer.phone}</bdi> 聊天</strong></span>
          <span class="live-meta"><small>先向 WhatsApp 核实号码，不会发送消息</small></span></span>
      </button>}
      {offer.incomplete&&<p class="empty">要发起新聊天，请在号码前加上 + 和国家区号。</p>}
      {visible?.more&&<button class="btn unified-more" disabled={!ready} onClick={()=>patch({limit:limit+60})}>加载更多会话</button>}
    </div>
  </aside>
}

function ReceptionHint({role,account,connections}){
  const matches=r=>r.role===role&&(!account||r.account===account)
  const rows=(connections?.rows||[]).filter(matches)
  const errors=(connections?.errors||[]).filter(matches)
  if(!rows.length&&!errors.length)return null
  const health=receptionState({rows,errors},role)
  const scoped=rows.length>0&&rows.every(r=>r.knownOnly||r.followCustomers||r.peer)
  const pending=rows.some(syncingHistory)
  const empty=rows.some(r=>r.historySync==='empty')
  return <small class="live-hint" role="status">{health.alert?health.description+'，请在「账号管理」查看详情。':
    scoped?'当前连接仅接收指定范围的私聊。':
    pending?'正在等待手机回传历史消息。':
    empty?'手机未返回可用私聊消息。':'尚未收到可展示的私聊消息。'}</small>
}

function Column({role,name,demo,accounts,thirdAccounts,connections,contacts,total,waitingCount,directoryOnlyCount,revision,chatUnread,loadPrivate,Preview,InboxTime,onSelect,memory,waitingFirst,lookup}){
  const lookupCard=useInboxCard(connections)
  const personal=role==='assistant'||role==='third',group=role==='vip'||role==='support'
  // The toolbar total opens these columns once on their waiting list.
  const [local,setParams]=useState(()=>{
    if(!waitingFirst.current.delete(role))return memory.current[role]?.params||defaults
    delete memory.current[role]
    return {...defaults,waitingOnly:true}
  })
  const params=useMemo(()=>lookup&&lookup!==local.query?{...local,query:lookup,pages:defaults.pages}:local,[lookup,local])
  const {query,account,unreadOnly,waitingOnly,taskFilter,pages}=params
  const tasks=group&&waitingOnly
  const cursor=pages.at(-1)
  const [result,setResult]=useState(null)
  const [error,setError]=useState('')
  const [retry,setRetry]=useState(0)
  const list=useRef()
  const [fresh,setFresh]=useState(false)
  const anchor=useRef()
  const head=useRef()
  const restore=useRef(memory.current[role]?.scroll||0)
  const refresh=useRef()
  const snapshot=useRef()
  const ready=result?.params===params
  const visible=result&&(!lookup||ready)&&result.params.account===account&&result.params.unreadOnly===unreadOnly&&result.params.waitingOnly===waitingOnly&&result.params.taskFilter===taskFilter?result:null
  const select=useRef()
  select.current=ready?onSelect:()=>{}
  const day=new Date().toDateString()
  snapshot.current={contacts,total,waitingCount,directoryOnlyCount}
  function patch(change){
    setFresh(false)
    anchor.current=head.current=null
    restore.current=0
    const next={...params,pages:defaults.pages,...change}
    memory.current[role]={params:next,scroll:0}
    setParams(next)
  }
  // Serialize revisions for this exact filter. A slow page may finish, but an
  // obsolete search/account can never replace the current account's rows.
  useLayoutEffect(()=>{
    let live=true,busy=false,again=false,previous=[]
    async function run(){
      if(busy){again=true;return}
      busy=true
      do{
        again=false
        try{
          const term=privateSearchTerm(query)
          const data=tasks?await call('assistant.groupReplies',{role,account,query:query.trim(),offset:cursor[0],filter:taskFilter}):
            waitingOnly?await loadWaiting({role,account,query:term},cursor[0]):
            personal?await loadPrivate({account,role,recentFirst:true,includeLocal:role==='third',unreadOnly,query:term,category:''},snapshot.current,cursor):
            await call('assistant.rooms',{role,account,allAccounts:!account,query:query.trim(),filter:unreadOnly?'unread':'',offset:cursor[0]})
          if(!live)return
          const old=new Map(previous.map(row=>[rowKey(row),row]))
          const rows=(tasks?data.rows.map(groupRow):personal?data.rows:data.rooms).map(row=>{
            const prior=old.get(rowKey(row))
            return sameRow(prior,row)?prior:row
          })
          const moved=rows.length!==previous.length||rows.some((row,i)=>row!==previous[i])
          previous=rows
          if(!rows.length&&pages.length>1){patch({});return}
          // Anchor to the first visible conversation when background deliveries
          // reorder this column. At the top show new messages immediately.
          const pane=list.current
          const first=rows[0]
          const nextHead=first&&JSON.stringify([rowKey(first),first.last,first.sourceId||first.lastPendingId||first.lastId,first.preview])
          const scrolled=head.current!=null&&pane?.scrollTop>8
          // The oldest wait comes first here, so a new head is not a new message.
          if(scrolled&&!waitingOnly&&head.current&&nextHead&&head.current!==nextHead)setFresh(true)
          head.current=nextHead
          if(scrolled&&moved){
            const top=pane.getBoundingClientRect().top
            const row=firstVisible(pane.children,top)
            if(row)anchor.current={key:row.dataset.key,y:row.getBoundingClientRect().top-top,scroll:pane.scrollTop}
          }
          setError('')
          setResult({params,rows,accounts:data.accounts,counts:data.counts,open:data.open,overdue:data.overdue,done:data.done,next:data.next?data.next:[cursor[0]+rows.length,0],more:data.more})
        }catch(e){if(live){setError(e.message);setResult(null)}}
      }while(live&&again)
      busy=false
    }
    setError('')
    let timer
    function schedule(delay){
      if(timer!=null)return
      timer=setTimeout(()=>{timer=null;run()},delay)
    }
    schedule(query?140:0)
    refresh.current=()=>schedule(50)
    return ()=>{live=false;clearTimeout(timer)}
  },[params,retry])
  const update=revision+'/'+(chatUnread?.[role]||0)+'/'+intakeStamp(connections,role,account)
  const last=useRef({update,params})
  useEffect(()=>{
    const prior=last.current
    last.current={update,params}
    // Merge the device update, badge and workspace revision from one poll.
    // Never let subsequent batches postpone an already scheduled refresh.
    if(prior.params===params&&prior.update!==update)refresh.current()
  },[params,update])
  useEffect(()=>{
    if(!waitingOnly)return
    const timer=setInterval(()=>{if(!document.hidden)refresh.current()},60000)
    return ()=>clearInterval(timer)
  },[waitingOnly])
  useLayoutEffect(()=>{
    const pane=list.current, saved=anchor.current
    anchor.current=null
    if(!pane||!result||!saved||pane.scrollTop!==saved.scroll)return
    const row=pane.children[result.rows.findIndex(c=>rowKey(c)===saved.key)]
    if(row)pane.scrollTop+=row.getBoundingClientRect().top-pane.getBoundingClientRect().top-saved.y
  },[result])
  const {field,move}=useInboxKeys(ready&&!error,params,'.live-column','.live-row')
  useLayoutEffect(()=>{
    if(ready&&list.current){
      list.current.scrollTop=restore.current
      return ()=>{if(list.current&&(!memory.current[role]||memory.current[role].params===params))memory.current[role]={params,scroll:list.current.scrollTop}}
    }
  },[ready])
  const options=role==='assistant'?accounts.filter(a=>a.name.startsWith('助理 ')).map(a=>({code:a.name.slice(3)})):result?.accounts||(waitingOnly&&role==='third'&&thirdAccounts)||[]
  const behind=personal&&waitingOnly&&visible?.counts?disconnected(visible.counts,connections,role,account):[]
  const Icon=icons[role]
  return <section class="live-column" onKeyDown={move} data-role={role} aria-label={name}>
    <div class="live-column-search">
      {lookup?<div class="live-match" role="status"><Search/><b>四栏搜索</b><span>{error?'加载失败':ready?'本页 '+result.rows.length+' 项':'搜索中…'}</span></div>:
        <label class="live-search"><Search/><SearchInput {...field} type="search" maxLength={120} value={query} aria-label={'搜索'+name}
          placeholder={tasks?'搜索群名、发言人或负责人':group?'搜索群名或 #编号':'搜索姓名或号码'} onInput={e=>patch({query:e.currentTarget.value})}/></label>}
      {ready&&(fresh||pages.length>1)&&<button class="live-new" onClick={()=>{
        if(pages.length>1)patch({})
        else {list.current.scrollTop=0;setFresh(false)}
      }}>{pages.length>1?'↑ 返回最新':'↑ 有新消息'}</button>}
    </div>
    <div class="live-filter">
      {['全部','未读',...(personal||!demo&&!trial?['待回复']:[])].map((label,i)=><button key={label} aria-pressed={i===(waitingOnly?2:Number(unreadOnly))}
        title={i===2?group?'@我、引用我和手动标记的来信，保留至处理完成':'尚未回复的来信，跨天保留，等待最久的排在前面':null} onClick={()=>patch({unreadOnly:i===1,waitingOnly:i===2,taskFilter:'open'})}>{label}</button>)}
      <select value={account} aria-label={name+'账号'} onChange={e=>patch({account:e.currentTarget.value})}>
        <option value="">全部账号</option>
        {account&&!options.some(a=>a.code===account)&&<option value={account}>{account}（不可用）</option>}
        {options.map(a=><option key={a.code} value={a.code}>{a.nickname||labels[role]} {a.code}</option>)}
      </select>
    </div>
    {tasks&&<div class="live-task-filter">
      <select aria-label={name+'待回复筛选'} value={taskFilter} onChange={e=>patch({taskFilter:e.currentTarget.value})}>
        <option value="open">待处理 {visible?.open??''}</option>
        <option value="mention">@我</option><option value="quote">引用我</option><option value="manual">手动标记</option>
        <option value="overdue">已超时 {visible?.overdue??''}</option><option value="done">已处理 {visible?.done??''}</option>
      </select>
      <button class="link" aria-pressed={taskFilter==='overdue'} title="等待 15 分钟超时，满 1 小时标记紧急"
        data-late={visible?.overdue>0} onClick={()=>patch({taskFilter:taskFilter==='overdue'?'open':'overdue'})}>超时 {visible?.overdue??'—'}</button>
    </div>}
    {behind.length>0&&<p class="live-behind" role="status">{labels[role]} {behind.join('、')} 未连接，按已收到的消息计算，请核对手机。</p>}
    <div class="live-rows" ref={list} aria-busy={!ready&&!error} inert={!ready&&!error} onScroll={e=>{
      const scroll=e.currentTarget.scrollTop
      if(scroll<=8)setFresh(false)
      if(ready)memory.current[role]={params,scroll}
    }}>
      {error&&<div class="live-empty" role="alert">{error}<button class="link" onClick={()=>setRetry(i=>i+1)}>重新加载</button></div>}
      {!visible&&!error&&<p class="empty">正在加载…</p>}
      {visible&&!error&&!visible.rows.length&&<div class="live-empty">
        <span class="live-icon"><Icon/></span>
        {visible.params.query?'没有匹配的会话':tasks?taskFilter==='open'?'暂无群聊待回复':'暂无符合条件的群消息':waitingOnly?'暂无待回复':unreadOnly?'暂无未读消息':account?'此账号暂无会话':'暂无会话'}
        {personal&&!visible.params.query&&!unreadOnly&&!waitingOnly&&<ReceptionHint {...{role,account,connections}}/>}
        {lookup&&!account&&!unreadOnly&&!waitingOnly?null:
          account||visible.params.query||unreadOnly||waitingOnly?<button class="link" onClick={()=>patch(defaults)}>{lookup?'清除此栏筛选':'清除筛选并显示全部'}</button>:
          <button class="link" onClick={()=>patch({})}>刷新会话</button>}
        <button class="link" onClick={()=>onSelect(role,null,account)}>打开{name}<ChevronRight/></button>
      </div>}
      {visible?.rows.map(c=><Conversation key={rowKey(c)} card={lookupCard(c,role)} {...{c,role,account,Preview,InboxTime,select,day}}/>)}
    </div>
    {visible&&(visible.params.pages.length>1||visible.more)&&<footer inert={!ready}>
      <button disabled={pages.length===1} onClick={()=>patch({pages:pages.slice(0,-1)})}>上一页</button>
      <span>第 {visible.params.pages.length} 页</span>
      <button disabled={!result.more} onClick={()=>patch({pages:[...pages,result.next]})}>下一页</button>
    </footer>}
  </section>
}

// Keep only numeric message positions in this unlocked tab. Never restore
// a different account's position or mark a restored, scrolled-up view as read.
export function useReadingPosition(positions,key,ref,ready,bottom,through=0){
  const initial=useRef(true)
  useLayoutEffect(()=>{
    if(!ready)return
    const pane=ref.current
    const saved=positions.current.get(key)
    if(initial.current&&saved){
      const row=pane.querySelector('[data-live-id="'+saved.id+'"]')
      if(row){
        pane.scrollTop+=row.getBoundingClientRect().top-pane.getBoundingClientRect().top-saved.offset
        bottom.current=pane.scrollHeight-pane.clientHeight-pane.scrollTop<=4
      }
    }
    initial.current=false
    function remember(){
      const store=positions.current
      store.delete(key)
      if(pane.scrollHeight-pane.clientHeight-pane.scrollTop<=4)return
      const top=pane.getBoundingClientRect().top
      const row=firstVisible(pane.querySelectorAll('[data-live-id]'),top)
      if(row){
        const rect=row.getBoundingClientRect()
        // The bridge accepts numeric anchors. Pending chats use a page boundary
        // instead of an anchor, so retain the corresponding snapshot id too.
        store.set(key,{id:Number(row.dataset.liveId),offset:rect.top-top,through})
        if(store.size>128)store.delete(store.keys().next().value)
      }
    }
    pane.addEventListener('scroll',remember)
    return ()=>pane.removeEventListener('scroll',remember)
  },[key,ready,through])
}

export function SendingBubble({account,body,file}){
  return <div class="live-outbox" role="status">
    <span class="live-author">我 · {account}</span>
    {file&&<b>{file}</b>}
    <span dir="auto">{body}</span>
    <small>发送中…</small>
  </div>
}
