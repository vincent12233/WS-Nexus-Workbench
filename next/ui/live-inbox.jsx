import {useEffect,useLayoutEffect,useRef,useState} from 'preact/hooks'
import {Messages,Users,Contacts,Settings,Search,ChevronRight,Pin} from './icons.js'
import Crown from '~icons/lucide/crown'
import Columns from '~icons/lucide/columns-4'
import {call} from './api.js'
import './groups-art.css'
import {boxNames} from './data.js'
import {receptionState} from './reception-state.mjs'
import {Avatar} from './overview.jsx'
import {portraitKey,RowPortrait,waitingInitials} from './chat-portrait.jsx'

const channels=Object.entries(boxNames)
const icons={assistant:Messages,support:Users,vip:Crown,third:Contacts}
const labels={assistant:'助理',support:'客服',vip:'VIP',third:'三方'}

function Count({n}){
  return n>0?<span class="live-count" title={n+' 条未读'} aria-label={'未读 '+n}>{n}</span>:null
}

export function InboxBar({overview,toggle,role,switchTo,localThird,switchThird,chatUnread={},connections,go,webSwitch}){
  const total=Object.values(chatUnread).reduce((a,b)=>a+b,0)
  return <>
    <header class="live-tools">
      <div class="live-mode">
        <button aria-pressed={overview} onClick={()=>toggle(true)}><Columns/>四栏总览</button>
        <button aria-pressed={!overview} class="live-focus" onClick={()=>toggle(false)}><Messages/>会话</button>
      </div>
      <span class="live-total">未读 <b>{total}</b> 条</span>
      {!overview&&role==='third'&&<button class="link" onClick={switchThird}>{localThird?'在线私聊':'本机记录'}<ChevronRight/></button>}
      {webSwitch}
      <button class="link" title="管理账号" onClick={()=>go('accounts',{role,tab:'accounts'})}><Settings/><span>管理账号</span></button>
    </header>
    <div class="inbox-bar live-channels" role="group" aria-label="收件箱快捷切换">
      {channels.map(([key,name],i)=>{
        const Icon=icons[key]
        const devices=connections?.rows.filter(row=>row.role===key)||[]
        const health=receptionState(connections,key)
        const status=health.label||(devices.length?devices.length+' 个连接':'')
        const detail=health.description?' · '+health.description:''
        return <button key={key} data-role={key} data-issue={health.alert} aria-label={'切换到'+name} aria-description={(chatUnread[key]||0)+' 条未读'+detail}
          title={name+detail+' · Alt + '+(i+1)} aria-pressed={!overview&&role===key} onClick={()=>{if(overview||role!==key)switchTo(key)}}>
          <span class="live-icon"><Icon/></span><strong>{name}</strong><Count n={chatUnread[key]}/>
          {overview&&<span class="live-enter">{status}<ChevronRight/></span>}
        </button>
      })}
    </div>
  </>
}

// Wait for the filtered page before acting on keys pressed during the debounce.
export function useInboxKeys(ready,container='.people',item='.person'){
  const input=useRef(),pending=useRef()
  function navigate(key,from){
    const rows=[...input.current.closest(container).querySelectorAll(item)]
    if(!rows.length)return
    const index=rows.indexOf(from)
    if(key==='Enter'){rows[0].focus();rows[0].click();return}
    if(key==='ArrowUp'&&index===0)return input.current.focus()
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
    else pending.current=e.key
  }
  useLayoutEffect(()=>{
    if(ready&&pending.current&&document.activeElement===input.current)navigate(pending.current,input.current)
    pending.current=null
  },[ready])
  const clear=()=>{pending.current=null}
  return {move,field:{ref:input,onBlur:clear,onInputCapture:clear,title:'↑ ↓ 选择会话，回车打开，Esc 清空'}}
}

export function LiveBoard(props){
  return <div class="live-board">
    {channels.map(([role,name])=><Column key={role} {...props} role={role} name={name}/>)}
  </div>
}

const rowKey=row=>[row.account,row.local?'local':row.unlinked?'waiting':'thread',row.unlinked?row.phone:row.threadId||row.id].join('/')
const defaults={account:'',query:'',unreadOnly:false,pages:[[0,0]]}

function Column({role,name,accounts,contacts,total,waitingCount,directoryOnlyCount,revision,chatUnread,loadPrivate,Preview,InboxTime,onSelect,memory}){
  const personal=role==='assistant'||role==='third',group=role==='vip'||role==='support'
  const [params,setParams]=useState(()=>memory.current[role]?.params||defaults)
  const {query,account,unreadOnly,pages}=params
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
  snapshot.current={contacts,total,waitingCount,directoryOnlyCount}
  function patch(change){
    setFresh(false)
    anchor.current=head.current=null
    restore.current=0
    setParams({...params,pages:defaults.pages,...change})
  }
  // Serialize revisions for this exact filter. A slow page may finish, but an
  // obsolete search/account can never replace the current account's rows.
  useEffect(()=>{
    let live=true,busy=false,again=false
    async function run(){
      if(busy){again=true;return}
      busy=true
      do{
        again=false
        try{
          const data=personal?await loadPrivate({account,role,recentFirst:true,includeLocal:role==='third',unreadOnly,query:/^\+?[\d ().-]+$/.test(query.trim())?query.trim().replace(/[ ().-]/g,''):query.trim(),category:''},snapshot.current,cursor):
            await call('assistant.rooms',{role,account,allAccounts:!account,query:query.trim(),filter:unreadOnly?'unread':'',offset:cursor[0]})
          if(!live)return
          const rows=personal?data.rows:data.rooms
          if(!rows.length&&pages.length>1){patch({});return}
          // Anchor to the first visible conversation when background deliveries
          // reorder this column. At the top show new messages immediately.
          const pane=list.current
          const first=rows[0]
          const nextHead=first&&JSON.stringify([rowKey(first),first.last,first.sourceId||first.lastPendingId||first.lastId,first.preview])
          const scrolled=pane?.scrollTop>8
          if(scrolled&&head.current&&nextHead&&head.current!==nextHead)setFresh(true)
          head.current=nextHead
          if(scrolled){
            const top=pane.getBoundingClientRect().top
            const row=Array.from(pane.children).find(node=>node.dataset.key&&node.getBoundingClientRect().bottom>top)
            if(row)anchor.current={key:row.dataset.key,y:row.getBoundingClientRect().top-top,scroll:pane.scrollTop}
          }
          setError('')
          setResult({params,rows,accounts:data.accounts,next:personal?data.next:[cursor[0]+rows.length,0],more:data.more})
        }catch(e){if(live)setError(e.message)}
      }while(live&&again)
      busy=false
    }
    setError('')
    const timer=setTimeout(run,query?140:0)
    refresh.current=()=>{clearTimeout(timer);run()}
    return ()=>{live=false;clearTimeout(timer)}
  },[params,retry])
  const update=revision+'/'+(chatUnread?.[role]||0)
  const last=useRef(update)
  useEffect(()=>{
    if(last.current!==update){last.current=update;refresh.current()}
  },[update])
  useLayoutEffect(()=>{
    const pane=list.current, saved=anchor.current
    anchor.current=null
    if(!pane||!saved||pane.scrollTop!==saved.scroll)return
    const row=Array.from(pane.children).find(node=>node.dataset.key===saved.key)
    if(row)pane.scrollTop+=row.getBoundingClientRect().top-pane.getBoundingClientRect().top-saved.y
  },[result])
  const ready=result?.params===params
  const {field,move}=useInboxKeys(ready&&!error,'.live-column','.live-row')
  useLayoutEffect(()=>{
    if(ready&&list.current){
      list.current.scrollTop=restore.current
      return ()=>{if(list.current)memory.current[role]={params,scroll:list.current.scrollTop}}
    }
  },[ready])
  const options=role==='assistant'?accounts.filter(a=>a.name.startsWith('助理 ')).map(a=>({code:a.name.slice(3)})):result?.accounts||[]
  const Icon=icons[role]
  return <section class="live-column" onKeyDown={move} data-role={role} aria-label={name}>
    <label class="live-search"><Search/><input {...field} type="search" maxLength={120} value={query} aria-label={'搜索'+name}
      placeholder={group?'搜索群名或 #编号':'搜索姓名或号码'} onInput={e=>patch({query:e.currentTarget.value})}/></label>
    <div class="live-filter">
      {[false,true].map(value=><button key={String(value)} aria-pressed={value===unreadOnly} onClick={()=>patch({unreadOnly:value})}>{value?'未读':'全部'}</button>)}
      {ready&&(fresh||pages.length>1)&&<button class="live-new" onClick={()=>{
        if(pages.length>1)patch({})
        else {list.current.scrollTop=0;setFresh(false)}
      }}>{pages.length>1?'↑ 返回最新':'↑ 有新消息'}</button>}
      <select value={account} aria-label={name+'账号'} onChange={e=>patch({account:e.currentTarget.value})}>
        <option value="">全部账号</option>
        {account&&!options.some(a=>a.code===account)&&<option value={account}>{account}（不可用）</option>}
        {options.map(a=><option key={a.code} value={a.code}>{a.nickname||labels[role]} {a.code}</option>)}
      </select>
    </div>
    <div class="live-rows" ref={list} onScroll={e=>{
      const scroll=e.currentTarget.scrollTop
      if(scroll<=8)setFresh(false)
      if(ready)memory.current[role]={params,scroll}
    }}>
      {error&&<div class="live-empty" role="alert">{error}<button class="link" onClick={()=>setRetry(i=>i+1)}>重新加载</button></div>}
      {!ready&&!error&&<p class="empty">正在加载…</p>}
      {ready&&!error&&!result.rows.length&&<div class="live-empty">
        <span class="live-icon"><Icon/></span>
        {query?'没有匹配的会话':unreadOnly?'暂无未读消息':'暂无会话'}
        <button class="link" onClick={()=>onSelect(role,null,account)}>打开{name}<ChevronRight/></button>
      </div>}
      {ready&&result.rows.map(c=>{
        const count=personal&&!c.local?c.unreadMessages||Number(!!c.unread):c.unread
        const title=c.title||c.name
        return <button class="live-row" data-unread={count>0} data-key={rowKey(c)} key={rowKey(c)} onClick={()=>onSelect(role,c,account)}>
          {personal&&!c.local?((c.unlinked?c.portraitId>0:c.hasPhoto)?<RowPortrait key={portraitKey(c)} contact={c}/>:c.unlinked?waitingInitials(c.phone):<Avatar contact={c}/>):
            group?<span class={'live-group-art grp-art-'+(1+(c.id-1)%6)} aria-hidden="true"/>:
            <span class="live-icon">{Array.from(title)[0]||<Icon/>}</span>}
          <span class="live-row-text">
            <span class="live-title">{c.pinned&&<Pin/>}<strong title={title}>{title}</strong>
              <b title={labels[role]+' '+c.account}>{c.account}</b><InboxTime stamp={c.last}/></span>
            <span class="live-meta">
              {(c.unlinked||c.local)&&<span>{c.local?'本地':'待关联'}</span>}
              <Preview row={c} draft={c.draft||c.hasDraft} peer={group?c.sender||'群成员':'对方'}/>
              <Count n={count}/>
            </span>
          </span>
        </button>
      })}
    </div>
    {ready&&(pages.length>1||result.more)&&<footer>
      <button disabled={pages.length===1} onClick={()=>patch({pages:pages.slice(0,-1)})}>上一页</button>
      <span>第 {pages.length} 页</span>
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
      for(const row of pane.querySelectorAll('[data-live-id]')){
        const rect=row.getBoundingClientRect()
        if(rect.bottom<=top)continue
        // The bridge accepts numeric anchors. Pending chats use a page boundary
        // instead of an anchor, so retain the corresponding snapshot id too.
        store.set(key,{id:Number(row.dataset.liveId),offset:rect.top-top,through})
        if(store.size>128)store.delete(store.keys().next().value)
        break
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
