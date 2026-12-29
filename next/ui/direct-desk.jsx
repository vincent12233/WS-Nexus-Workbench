import {MoreActions} from './library/more-actions.jsx'
import {useLayoutEffect, useRef, useState} from 'preact/hooks'
import {Messages, Radio, Settings, RotateCcw, FileUp, UserPlus, Partner, Support, Crown, ChevronRight, Plus, Columns} from './icons.js'
import Inbox from '~icons/tabler/inbox'
import NewChat from '~icons/tabler/message-plus'
import Scan from '~icons/tabler/qrcode'
import Lock from '~icons/tabler/lock'
import Devices from '~icons/tabler/devices'
import './direct-desk.css'

// Keep the real inbox and connection state as the sole sources of chat data.
export function DirectHeader({role,directory,connect,add,manage,sync,sends,warning,allUnread,overview,demo}){
  const assistant=role==='assistant'
  return <header class="direct-head">
    <h2>{allUnread?'全部未读':assistant||role==='third'?'聊天':'群聊'}</h2>
    {!demo&&<>
      {!allUnread&&assistant&&<button class="icon" title="通讯录和聊天记录" aria-label="助理通讯录" onClick={directory}><NewChat/></button>}
      <button class="icon" title="关联设备" aria-label="关联设备" onClick={connect}><Scan/></button>
      <button class="icon" data-warning={warning} title="消息设置" aria-label="消息设置" onClick={sync}><Settings/></button>
    </>}
    <MoreActions label="聊天菜单" items={[
      ['overview','四栏总览',Columns,overview],
      ...demo?[]:[['add','添加 WhatsApp',UserPlus,add],['accounts','管理账号',Settings,manage],
        null,['sync','消息设置',Radio,sync],['sends','发送异常',FileUp,sends]]
    ]}/>
  </header>
}

export function DirectWelcome({connections,login,showList,manage,sync,role,account,firstLogin,allUnread,unread,demo}){
  if(demo)return <section class="unified-welcome direct-welcome" aria-label="聊天首页">
    <div class="direct-intro">
      <div class="direct-art" aria-hidden="true"><Messages/></div>
      <h2>选择示例会话</h2>
      <p>可以试写回复。消息只在示例中显示，不会发送给联系人。</p>
      <div class="direct-cta"><button class="btn primary" onClick={showList}>浏览会话</button></div>
    </div>
  </section>
  const linked=connections.rows.filter(row=>row.role===role&&(!account||row.account===account))
  const online=linked.filter(row=>row.phase==='online')
  const error=connections.errors.some(row=>row.role===role&&(!account||row.account===account))
  const connecting=linked.length&&!online.length
  const live=!!online.length
  const first=!live&&!error&&!connecting&&firstLogin
  const privateChat=role==='assistant'||role==='third'
  const heading=live?'选择会话开始聊天':error?'检查设备连接':connecting?'正在连接手机':role==='assistant'?'使用手机登录 WhatsApp':'登录'+names[role]+'账号'
  return <section class="unified-welcome direct-welcome" aria-label="聊天首页">
    <div class="direct-intro">
      <div class="direct-art" aria-hidden="true">
        <Devices strokeWidth="1.15"/>
        <span><Messages/></span>
      </div>
      <h2>{allUnread?unread?'选择一条未读会话':'暂无未读消息':heading}</h2>
      {allUnread?<p>这里汇总助理、三方、客服和 VIP 的未读会话。<br/>选择会话后，回复使用收到消息的账号。</p>:first||<>{live?<p>{online.length} 个账号在线，{privateChat?'联系人和私聊':'群组消息'}会显示在左侧。</p>:
        error||connecting?<p>在消息设置中查看连接状态和需要处理的账号。</p>:
        <ol>
          <li>打开手机上的 WhatsApp。</li>
          <li>进入「设置」或「更多选项」，选择「已关联设备」。</li>
          <li>点「关联设备」，扫描这里生成的二维码。</li>
        </ol>}
      <div class="direct-cta">
        {live?<button class="btn primary" onClick={showList}><Messages/>浏览会话</button>:
         error||connecting?<button class="btn primary" onClick={sync}><RotateCcw/>查看连接</button>:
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

export function AccountTabs({rows,counts=[],role,account,select,unread={},allUnread,channel,showUnread,add}){
  const activeCount=rows.filter(r=>r.phase==='online').length
  const total=unreadTotal(unread)
  const visible=rows.filter(row=>allUnread||row.role===role)
  return <nav class="direct-accounts" aria-label="已连接的聊天账号">
    <div class="direct-channels" role="group" aria-label="切换消息来源">
      {Object.entries(names).map(([key,name])=>{
        const Icon=icons[key],devices=rows.filter(r=>r.role===key)
        const online=devices.filter(r=>r.phase==='online').length
        const count=unread[key]||0
        const status=!devices.length?'未连接':online+' 个账号在线'
        return <button key={key} type="button" data-role={key} aria-label={'查看'+name+'消息'}
          aria-description={status+'，'+count+' 条未读'} title={name+' · '+status+' · '+count+' 条未读'}
          aria-pressed={!allUnread&&role===key} onClick={()=>channel(key)}>
          <Icon/><span>{name}</span><Badge value={count}/>
        </button>
      })}
      <button type="button" class="direct-all" aria-pressed={!!allUnread} aria-label="全部未读" title="查看所有账号的未读会话" onClick={showUnread}>
        <Inbox/><span>全部未读</span><Badge value={total}/>
      </button>
    </div>
    {rows.length>0&&<span class="direct-online" role="status">在线 {activeCount} / {rows.length}</span>}
    {visible.length>0&&<AccountStrip key={allUnread?'all':role} account={allUnread?'':account}>
      {visible.map(row=>{
        const active=!allUnread&&role===row.role&&account===row.account
        const status=row.phase==='online'?'在线':row.phase==='reconnecting'?'正在重新连接':row.phase==='offline'?'离线':'连接中'
        const label=names[row.role]+' '+row.account
        const unread=counts.find(c=>c.role===row.role&&c.account===row.account)?.unread||0
        return <button key={accountViewKey(row)} type="button" aria-pressed={active} aria-label={'切换到'+label}
          title={label+' · '+status+(unread?' · '+unread+' 条未读':'')} onClick={()=>select(row)}>
          <i data-live={row.phase==='online'} aria-label={status}/><bdi>{label}</bdi>
          <Badge value={unread}/>
        </button>
      })}
    </AccountStrip>}
    {!allUnread&&visible.length>0&&<button class="direct-add" type="button" title={'添加'+names[role]+'账号'}
      aria-label={'添加'+names[role]+'账号'} onClick={add}><Plus/></button>}
  </nav>
}
