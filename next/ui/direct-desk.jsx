import {MoreActions} from './library/more-actions.jsx'
import {Messages, Radio, Settings, RotateCcw, FileUp, UserPlus} from './icons.js'
import NewChat from '~icons/tabler/message-plus'
import Scan from '~icons/tabler/qrcode'
import Lock from '~icons/tabler/lock'
import Devices from '~icons/tabler/devices'
import './direct-desk.css'

// Keep the real inbox and connection state as the sole sources of chat data.
export function DirectHeader({role,directory,connect,add,manage,sync,sends,warning}){
  const assistant=role==='assistant'
  return <header class="direct-head">
    <h2>{assistant||role==='third'?'聊天':'群聊'}</h2>
    {assistant&&<button class="icon" title="通讯录和聊天记录" aria-label="助理通讯录" onClick={directory}><NewChat/></button>}
    <button class="icon" title="关联设备" aria-label="关联设备" onClick={connect}><Scan/></button>
    <button class="icon" data-warning={warning} title="消息设置" aria-label="消息设置" onClick={sync}><Settings/></button>
    <MoreActions label="聊天菜单" items={[
      ['add','添加 WhatsApp',UserPlus,add],['accounts','管理账号',Settings,manage],
      null,['sync','消息设置',Radio,sync],['sends','发送异常',FileUp,sends]
    ]}/>
  </header>
}

export function DirectWelcome({connections,login,showList,manage,sync,role,account,firstLogin}){
  const linked=connections.rows.filter(row=>row.role===role&&(!account||row.account===account))
  const online=linked.filter(row=>row.phase==='online')
  const error=connections.errors.some(row=>row.role===role&&(!account||row.account===account))
  const connecting=linked.length&&!online.length
  const live=!!online.length
  const first=!live&&!error&&!connecting&&firstLogin
  const privateChat=role==='assistant'||role==='third'
  const heading=live?'选择会话开始聊天':error?'检查设备连接':connecting?'正在连接手机':'使用手机登录 WhatsApp'
  return <section class="unified-welcome direct-welcome" aria-label="聊天首页">
    <div class="direct-intro">
      <div class="direct-art" aria-hidden="true">
        <Devices strokeWidth="1.15"/>
        <span><Messages/></span>
      </div>
      <h2>{heading}</h2>
      {first||<>{live?<p>{online.length} 个账号在线，{privateChat?'联系人和私聊':'群组消息'}会显示在左侧。</p>:
        error||connecting?<p>在同步中心查看连接状态和需要处理的账号。</p>:
        <ol>
          <li>打开手机上的 WhatsApp。</li>
          <li>进入「设置」或「更多选项」，选择「已关联设备」。</li>
          <li>点「关联设备」，扫描这里生成的二维码。</li>
        </ol>}
      <div class="direct-cta">
        {live?<button class="btn primary" onClick={showList}><Messages/>浏览会话</button>:
         error||connecting?<button class="btn primary" onClick={sync}><RotateCcw/>查看连接</button>:
         <button class="btn primary" aria-label={privateChat?'登录 WhatsApp 并同步私聊':'登录 WhatsApp 并同步群聊'} onClick={login}><Scan/>扫码登录</button>}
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

export function AccountTabs({rows,counts=[],role,account,select}){
  if(rows.length<2)return null
  const names={assistant:'助理',support:'客服',vip:'VIP',third:'三方'}
  const activeCount=rows.filter(r=>r.phase==='online').length
  return <nav class="direct-accounts" aria-label="已连接的聊天账号">
    <span class="direct-online" role="status">在线 {activeCount} / {rows.length}</span>
    <div>
      {rows.map(row=>{
        const active=role===row.role&&account===row.account
        const status=row.phase==='online'?'在线':row.phase==='reconnecting'?'正在重新连接':row.phase==='offline'?'离线':'连接中'
        const label=names[row.role]+' '+row.account
        const unread=counts.find(c=>c.role===row.role&&c.account===row.account)?.unread||0
        return <button key={accountViewKey(row)} type="button" aria-pressed={active} aria-label={'切换到'+label}
          title={label+' · '+status+(unread?' · '+unread+' 条未读':'')} onClick={()=>select(row)}>
          <i data-live={row.phase==='online'} aria-label={status}/><bdi>{label}</bdi>
          {unread>0&&<strong aria-label={unread+' 条未读'}>{unread>99?'99+':unread}</strong>}
        </button>
      })}
    </div>
  </nav>
}
