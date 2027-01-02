import {MoreActions} from './library/more-actions.jsx'
import {boxNames} from './data.js'
import {useLayoutEffect, useRef, useState} from 'preact/hooks'
import {Messages, Radio, Settings, RotateCcw, FileUp, UserPlus, Partner, Support, Crown, ChevronRight, Plus, Columns} from './icons.js'
import Inbox from '~icons/tabler/inbox'
import ArrowLeft from '~icons/tabler/arrow-left'
import NewChat from '~icons/tabler/message-plus'
import AddressBook from '~icons/tabler/address-book'
import Pencil from '~icons/tabler/pencil'
import Scan from '~icons/tabler/qrcode'
import Lock from '~icons/tabler/lock'
import Devices from '~icons/tabler/devices'
import UserCircle from '~icons/tabler/user-circle'
import './direct-desk.css'

// Keep the real inbox and connection state as the sole sources of chat data.
export function DirectHeader({role,directory,newChat,groupDirectory,connect,add,manage,sync,sends,warning,allUnread,overview,demo,showDrafts,draftsOnly,returnLabel,backFromUnread}){
  const assistant=role==='assistant'
  return <header class="direct-head">
    {returnLabel&&<button type="button" class="icon" aria-label={returnLabel} title={returnLabel} onClick={backFromUnread}><ArrowLeft/></button>}
    <h2>{allUnread?'全部未读':assistant||role==='third'?'聊天':'群聊'}</h2>
    {!demo&&<>
      {!allUnread&&assistant&&<button class="icon" title="通讯录和聊天记录" aria-label="助理通讯录" onClick={directory}><AddressBook/></button>}
      {!allUnread&&newChat&&<button type="button" class="icon" title="发起新聊天" aria-label="发起新聊天" onClick={newChat}><NewChat/></button>}
      {!allUnread&&groupDirectory&&<button type="button" class="icon" title="在线群目录" aria-label="在线群目录" onClick={groupDirectory}><NewChat/></button>}
      <button class="icon" title="关联设备" aria-label="关联设备" onClick={connect}><Scan/></button>
      <button class="icon" data-warning={warning} title="消息设置" aria-label="消息设置" onClick={sync}><Settings/></button>
    </>}
    <MoreActions label="聊天菜单" items={[
      ...!allUnread&&showDrafts?[['drafts',draftsOnly?'返回全部会话':'只看草稿',Pencil,showDrafts]]:[],
      ['overview','四栏总览',Columns,overview],
      ...demo?[]:[['add','添加 WhatsApp',UserPlus,add],['accounts','管理账号',Settings,manage],
        null,['sync','消息设置',Radio,sync],['sends','发送异常',FileUp,sends]]
    ]}/>
  </header>
}

export function DirectWelcome({connections,login,showList,manage,sync,role,account,folder,firstLogin,allUnread,noticeRole,unread,demo,remembered,backFromUnread}){
  if(demo)return <section class="unified-welcome direct-welcome" aria-label="聊天首页">
    <div class="direct-intro">
      <div class="direct-art" aria-hidden="true"><Messages/></div>
      <h2>选择示例会话</h2>
      <p>可以试写回复。消息只在示例中显示，不会发送给联系人。</p>
      <div class="direct-cta"><button class="btn primary" onClick={showList}>浏览会话</button></div>
    </div>
  </section>
  const matches=row=>(!account||row.account===account)&&(folder?
    folder.members.some(a=>a.role===row.role&&a.account===row.account&&a.generation===row.generation):row.role===role)
  const linked=connections.rows.filter(matches)
  const online=linked.filter(row=>row.phase==='online')
  const error=connections.errors.some(matches)
  const connecting=linked.length&&!online.length
  const live=!!online.length
  const first=!live&&!error&&!connecting&&firstLogin
  const privateChat=role==='assistant'||role==='third'
  const heading=live?'选择会话开始聊天':error?'检查设备连接':connecting?'正在连接手机':
    remembered?names[role]+' '+account+' 暂未连接':role==='assistant'?'使用手机登录 WhatsApp':'登录'+names[role]+'账号'
  return <section class={'unified-welcome direct-welcome'+(privateChat&&!allUnread?' wa-welcome':'')} aria-label="聊天首页">
    <div class="direct-intro">
      {privateChat&&!allUnread?<svg class="wa-devices" viewBox="0 0 240 154" aria-hidden="true" fill="none" stroke="#132823" strokeWidth="2" strokeLinejoin="round">
        <rect x="28" y="21" width="173" height="109" rx="10" fill="#dbfbcf"/>
        <rect x="41" y="33" width="147" height="84" rx="5" fill="#fff"/>
        <path d="M12 129h207q-2 12-15 12H27q-13 0-15-12Z" fill="#e4ffdd"/>
        <path d="M94 129h39l-4 5H98Z"/>
        <path d="M66 49h61a8 8 0 0 1 8 8v16a8 8 0 0 1-8 8H74l-11 9v-9a7 7 0 0 1-5-7V57a8 8 0 0 1 8-8Z" fill="#25d366"/>
        <path d="M72 61h48m-48 9h29M93 97h43" strokeLinecap="round"/>
        <rect x="151" y="54" width="55" height="89" rx="9" fill="#25d366"/>
        <rect x="157" y="61" width="43" height="74" rx="5" fill="#fff9ee"/>
        <path d="m166 99 8 8 16-19" strokeWidth="4" strokeLinecap="round"/>
        <path d="M216 36l9-10m-6 22h13M11 64H2m15-13-8-8" strokeLinecap="round"/>
      </svg>:<div class="direct-art" aria-hidden="true">
        <Devices strokeWidth="1.15"/>
        <span><Messages/></span>
      </div>}
      <h2>{allUnread||noticeRole?unread?'选择一条未读会话':'暂无未读消息':heading}</h2>
      {(noticeRole||allUnread)&&!unread&&backFromUnread?<div class="direct-cta">
        <button class="btn primary" onClick={backFromUnread}><ArrowLeft/>返回之前的位置</button>
      </div>:noticeRole?<p>这里只显示{names[noticeRole]}账号的未读会话。点列表左上角的箭头返回之前的位置。</p>:
       allUnread?<p>这里汇总助理、三方、客服和 VIP 的未读会话。<br/>选择会话后，回复使用收到消息的账号。</p>:first||<>{live?<p>{online.length} 个账号在线，{privateChat?'联系人和私聊':'群组消息'}会显示在左侧。</p>:
        error||connecting?<p>在消息设置中查看连接状态和需要处理的账号。</p>:
        remembered?<p>可先查看本机记录。恢复接收会核对原来的范围，必要时再请你登录。</p>:
        <ol>
          <li>打开手机上的 WhatsApp。</li>
          <li>进入「设置」或「更多选项」，选择「已关联设备」。</li>
          <li>点「关联设备」，扫描这里生成的二维码。</li>
        </ol>}
      <div class="direct-cta">
        {live?<button class="btn primary" onClick={showList}><Messages/>浏览会话</button>:
         error||connecting?<button class="btn primary" onClick={sync}><RotateCcw/>查看连接</button>:
         remembered?<button class="btn primary" onClick={login}><RotateCcw/>恢复接收</button>:
         <button class="btn primary" aria-label={privateChat?'登录 WhatsApp 并同步私聊':'登录 WhatsApp 并同步群聊'} onClick={login}><Scan/>{role==='assistant'?'扫码登录':'登录'+names[role]+'账号'}</button>}
        <button class="link" onClick={manage}>管理账号</button>
      </div></>
      }
    </div>
    <small><Lock/>聊天记录保存在本机加密工作区</small>
  </section>
}

// An account tab changes only the visible inbox. The workspace owns all
// authenticated device jobs, including those without a mounted conversation.
export const accountViewKey=row=>JSON.stringify([row.role,row.account,row.generation,row.ticket])

const names={assistant:'助理',third:'三方',support:'客服',vip:'VIP'}
const icons={assistant:Messages,third:Partner,support:Support,vip:Crown}
export const unreadTotal=counts=>Object.keys(names).reduce((n,key)=>n+(counts?.[key]||0),0)

function Badge({value}){
  return value>0?<strong aria-label={value+' 条未读'}>{value>99?'99+':value}</strong>:null
}

// Keep the categories fixed. Only the connected account list scrolls.
function AccountStrip({children,account}){
  const host=useRef(),rail=useRef()
  const [edges,setEdges]=useState(0)
  function measure(){
    const el=rail.current
    if(!el)return
    const width=el.firstElementChild.offsetWidth
    setEdges(width<=host.current.clientWidth+1?0:
      (el.scrollLeft>1?1:0)|(el.scrollLeft+el.clientWidth<width-1?2:0))
  }
  useLayoutEffect(()=>{
    const observer=new ResizeObserver(measure)
    for(const el of [host.current,rail.current,rail.current.firstElementChild])observer.observe(el)
    measure()
    return ()=>observer.disconnect()
  },[])
  useLayoutEffect(()=>{
    const el=rail.current
    const active=el.querySelector('[aria-pressed=true]')
    if(active){
      const item=active.getBoundingClientRect(),clip=el.getBoundingClientRect()
      if(item.left<clip.left)el.scrollLeft+=item.left-clip.left
      else if(item.right>clip.right)el.scrollLeft+=item.right-clip.right
    }
    measure()
  },[account,!!edges])
  function move(direction){
    const el=rail.current
    el.scrollBy({left:direction*Math.max(80,el.clientWidth-36)})
  }
  return <div class="direct-strip" ref={host}>
    {!!edges&&<button class="step prev" type="button" aria-label="向左查看账号" disabled={!(edges&1)} onClick={()=>move(-1)}><ChevronRight/></button>}
    <div class="direct-seats" ref={rail} onScroll={measure}>
      <div class="direct-seat-items">{children}</div>
    </div>
    {!!edges&&<button class="step" type="button" aria-label="向右查看账号" disabled={!(edges&2)} onClick={()=>move(1)}><ChevronRight/></button>}
  </div>
}

export function AccountTabs({rows,counts=[],role,account,select,unread={},allUnread,channel,showUnread,add,order={},reorder,groups=[],group,chooseGroup,profile}){
  const onlineScope=group?rows.filter(row=>group.members.some(a=>row.role===a.role&&row.account===a.account&&row.generation===a.generation)):rows
  const activeCount=onlineScope.filter(r=>r.phase==='online').length
  const total=unreadTotal(unread)
  const visible=group?onlineScope:rows.filter(row=>allUnread||row.role===role)
  const sortable=!group&&!allUnread&&visible.length>1&&!!reorder
  const preferred=!allUnread&&Array.isArray(order?.[role])?order[role]:[]
  const ordered=!preferred.length?visible:[...visible].sort((a,b)=>{
    const ai=preferred.indexOf(a.account),bi=preferred.indexOf(b.account)
    return (ai<0?Number.MAX_SAFE_INTEGER:ai)-(bi<0?Number.MAX_SAFE_INTEGER:bi)
  })
  const [drag,setDrag]=useState('')
  const [over,setOver]=useState('')
  useLayoutEffect(()=>{setDrag('');setOver('')},[role,sortable])
  function saveVisibleOrder(codes){
    if(!sortable)return
    // Keep accounts that are offline or temporarily absent from the strip in
    // their original role slots. Only the visible account slots are reordered.
    const visibleCodes=ordered.map(row=>row.account)
    const full=[...new Set([...preferred,...visibleCodes])]
    const shown=new Set(visibleCodes)
    let index=0
    reorder(full.map(code=>shown.has(code)?codes[index++]:code))
  }
  function moveAccount(target){
    if(!sortable||!drag)return
    const codes=ordered.map(row=>row.account)
    const from=codes.indexOf(drag),to=codes.indexOf(target)
    if(from<0||to<0||to>=codes.length||from===to)return
    codes.splice(to,0,codes.splice(from,1)[0])
    saveVisibleOrder(codes)
    setDrag('');setOver('')
  }
  return <nav class="direct-accounts" aria-label="已连接的聊天账号">
    <div class="direct-channels" role="group" aria-label="切换消息来源">
      {Object.entries(names).map(([key,name])=>{
        const Icon=icons[key],devices=rows.filter(r=>r.role===key)
        const online=devices.filter(r=>r.phase==='online').length
        const count=unread[key]||0
        const status=!devices.length?'未连接':online+' 个账号在线'
        const shortcut='Alt+'+(Object.keys(boxNames).indexOf(key)+1)
        return <button key={key} type="button" data-role={key} aria-label={'查看'+name+'消息'}
          aria-keyshortcuts={shortcut} aria-description={status+'，'+count+' 条未读'}
          title={name+' · '+status+' · '+count+' 条未读 · '+shortcut}
          aria-pressed={!group&&!allUnread&&role===key} onClick={()=>channel(key)}>
          <Icon/><span>{name}</span><Badge value={count}/>
        </button>
      })}
      {groups.map(item=>{
        const total=counts.filter(c=>item.members.some(a=>a.role===c.role&&a.account===c.account))
          .reduce((n,c)=>n+c.unread,0)
        return <button type="button" key={item.id} class="private-group-tab" aria-label={'查看分组 '+item.name}
          title={item.name+' · '+item.members.length+' 个账号'} aria-pressed={group?.id===item.id} onClick={()=>chooseGroup(item)}>
          <bdi>{item.name}</bdi><Badge value={total}/>
        </button>
      })}
      <button type="button" class="direct-all" aria-pressed={!!allUnread} aria-label="全部未读" title="查看所有账号的未读会话" onClick={showUnread}>
        <Inbox/><span>全部未读</span><Badge value={total}/>
      </button>
    </div>
    {rows.length>0&&<span class="direct-online" role="status">{group?'组内在线':'在线'} {activeCount} / {group?group.members.length:rows.length}</span>}
    {visible.length>0&&<AccountStrip key={allUnread?'all':role} account={allUnread?'':account}>
      {ordered.map((row,index)=>{
        const active=!allUnread&&role===row.role&&account===row.account
        const status=row.phase==='online'?'在线':row.phase==='reconnecting'?'正在重新连接':row.phase==='offline'?'离线':'连接中'
        const label=names[row.role]+' '+row.account
        const unread=counts.find(c=>c.role===row.role&&c.account===row.account)?.unread||0
        return <button key={accountViewKey(row)} type="button" aria-pressed={active} aria-label={'切换到'+label}
          title={label+' · '+status+(unread?' · '+unread+' 条未读':'')+(sortable?' · 拖动或用 Alt + 左右方向键排序':'')}
          aria-keyshortcuts={sortable?'Alt+ArrowLeft Alt+ArrowRight':undefined}
          draggable={sortable} data-dragging={drag===row.account?'true':undefined}
          data-drop={over===row.account&&drag!==row.account?'true':undefined}
          onContextMenu={profile?event=>{event.preventDefault();profile(row)}:undefined}
          onDragStart={event=>{
            if(!sortable)return
            event.dataTransfer.effectAllowed='move'
            event.dataTransfer.clearData()
            event.dataTransfer.setData('application/x-wsnexus-seat','seat')
            setDrag(row.account);setOver('')
          }}
          onDragOver={event=>{
            if(!sortable||!drag)return
            event.preventDefault();event.dataTransfer.dropEffect='move'
            if(over!==row.account)setOver(row.account)
          }}
          onDrop={event=>{
            if(!sortable||!drag||!event.dataTransfer.types.includes('application/x-wsnexus-seat'))return
            event.preventDefault();moveAccount(row.account)
          }}
          onDragEnd={()=>{setDrag('');setOver('')}}
          onKeyDown={event=>{
            if(profile&&event.shiftKey&&event.key==='F10'){event.preventDefault();profile(row);return}
            if(!sortable||!event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||
              !['ArrowLeft','ArrowRight'].includes(event.key))return
            event.preventDefault()
            const codes=ordered.map(item=>item.account)
            const from=codes.indexOf(row.account),to=from+(event.key==='ArrowRight'?1:-1)
            if(from<0||to<0||to>=codes.length)return
            codes.splice(to,0,codes.splice(from,1)[0])
            saveVisibleOrder(codes)
          }}
          onClick={()=>select(row)}>
          <i data-live={row.phase==='online'} aria-label={status}/><bdi>{label}</bdi>
          <Badge value={unread}/>
        </button>
      })}
    </AccountStrip>}
    {profile&&visible.length>0&&<button class="direct-add own-trigger" type="button" aria-label="账号资料与设置"
      title="账号资料与设置 · 也可右键账号" onClick={()=>profile(visible.find(r=>r.role===role&&r.account===account)||
        (visible.length===1?visible[0]:null))}><UserCircle/></button>}
    {!allUnread&&visible.length>0&&<button class="direct-add" type="button" title={'添加'+names[role]+'账号'}
      aria-label={'添加'+names[role]+'账号'} onClick={add}><Plus/></button>}
  </nav>
}
