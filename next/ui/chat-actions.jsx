import {useEffect,useState} from 'preact/hooks'
import {call} from './api.js'
import {Modal} from './modules.jsx'
import {boxNames} from './data.js'
import {Pin} from './icons.js'
import Chevron from '~icons/tabler/chevron-down'
import Muted from '~icons/tabler/bell-off'
import Bell from '~icons/tabler/bell'
import Mail from '~icons/tabler/mail'
import Mobile from '~icons/tabler/device-mobile'
import './chat-actions.css'

export async function applyChatAction(row,op){
  const {account,phone,role,chatGeneration:generation,threadId,lastPendingId,directoryGeneration}=row
  await call('workspace.manageChat',{account,phone,role,generation,op,
    ...(row.unlinked?{lastPendingId,directoryGeneration}:{threadId,customerId:row.id})})
  window.dispatchEvent(new CustomEvent('nexus-inbox-draft'))
}

function useMuted(until){
  const [now,tick]=useState(()=>Date.now())
  useEffect(()=>{
    if(!(until>0))return
    const left=until*1000-Date.now()
    if(left<=0)return
    const timer=setTimeout(()=>tick(Date.now()),Math.min(2147483647,left+20))
    return ()=>clearTimeout(timer)
  },[until,now])
  return until===-1||until*1000>Math.max(now,Date.now())
}

export function ChatIndicators({row}){
  const muted=useMuted(row.muteUntil)
  if(!row.pinned&&!row.marked&&!muted)return null
  return <span class="private-indicators">
    {row.pinned&&<span role="img" aria-label="已置顶"><Pin/></span>}
    {muted&&<span role="img" aria-label="已静音"><Muted/></span>}
    {row.marked&&<span role="img" class="private-dot" aria-label="已标为未读"/>}
  </span>
}

export function PrivateRow({item,title,notify,children}){
  const [target,open]=useState(null)
  const [duration,choose]=useState(false)
  const [saving,busy]=useState(false)
  const muted=useMuted(item.muteUntil)
  const close=()=>{if(!saving)open(null)}
  function menu(event){
    event.preventDefault()
    event.stopPropagation()
    choose(false)
    open(item)
  }
  async function act(op){
    if(saving||!target)return
    busy(true)
    try{await applyChatAction(target,op)}
    catch(e){notify(e.message)}
    finally{busy(false);open(null)}
  }
  const current=target&&target.chatGeneration===item.chatGeneration&&target.phone===item.phone
  return <div class="private-row" onContextMenu={event=>{if(!target)menu(event)}}
    onKeyDown={event=>{if(!target&&(event.key==='ContextMenu'||event.key==='F10'&&event.shiftKey))menu(event)}}>
    {children}
    <button class="private-more" title="会话操作" aria-label={'会话操作 · '+item.account+' · '+title}
      aria-haspopup="dialog" onClick={menu}><Chevron/></button>
    {current&&<Modal title={duration?'静音时长':'会话操作'} close={close}>
      <div class="private-actions" aria-busy={saving}>
        <strong><bdi>{title}</bdi></strong>
        <small>{boxNames[item.role]} · <bdi>{item.account}</bdi> · 仅本机生效</small>
        {duration?<>{[['mute8h','8 小时'],['mute7d','1 周'],['mute','始终静音']].map(([op,name])=>
          <button disabled={saving} key={op} onClick={()=>act(op)}><Muted/>{name}</button>)}
          <button disabled={saving} onClick={()=>choose(false)}>返回</button></>:<>
          <button disabled={saving} onClick={()=>act(item.pinned?'unpin':'pin')}><Pin/>{item.pinned?'取消置顶':'置顶会话'}</button>
          <button disabled={saving} onClick={()=>muted?act('unmute'):choose(true)}>
            {muted?<Bell/>:<Muted/>}{muted?'取消静音':'静音通知'}
            {muted&&item.muteUntil>0&&<small>至 {new Date(item.muteUntil*1000).toLocaleString()}</small>}
          </button>
          <button disabled={saving} onClick={()=>act(item.marked?'unmark':'mark')}><Mail/>{item.marked?'取消未读标记':'标为未读'}</button>
          {item.overrides&&<button disabled={saving} onClick={()=>act('follow')}><Mobile/>置顶和静音跟随手机</button>}
        </>}
      </div>
    </Modal>}
  </div>
}
