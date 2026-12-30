import {useEffect,useState} from 'preact/hooks'
import {call} from './api.js'
import {Modal} from './modules.jsx'
import {Avatar} from './overview.jsx'
import {GroupPicture} from './group-picture.jsx'
import {portraitOf,RowPortrait,waitingInitials} from './chat-portrait.jsx'
import {boxNames} from './data.js'
import './chat-card.css'

// Only an opened conversation starts a lookup. Lists may reuse that preview,
// but never initiate requests during scrolling, searches or account switches.
const cards=new Map(),listeners=new Set()
function changed(){for(const update of listeners)update()}
window.addEventListener('nexus-lock',()=>{cards.clear();changed()})
function cardKey(device,c){
  if(!device?.ticket||device.engine!=='baileys'||device.phase!=='online'||device.archiveWaiting||device.archiveLimited||
    !c?.phone||device.account!==c.account||device.role!==c.role||device.generation!==c.generation)return ''
  return JSON.stringify([device.ticket,device.approval,c.account,c.role,c.generation,c.phone,c.threadId||0,c.threadId?c.id:0])
}
function cached(key){
  const card=cards.get(key)
  return card&&card.until>Date.now()?card:null
}
export function useInboxCard(connections){
  const [,refresh]=useState(0)
  useEffect(()=>{
    const redraw=()=>refresh(n=>n+1)
    listeners.add(redraw)
    return ()=>listeners.delete(redraw)
  },[])
  return (c,role)=>{
    if(!c.phone||c.local)return null
    const device=connections?.rows.find(r=>r.role===role&&r.account===c.account)
    return cached(cardKey(device,{...c,role,generation:c.generation??device?.generation}))
  }
}

export function useChatCard(device,contact){
  const [state,update]=useState(null)
  const [retry,reload]=useState(0)
  const key=cardKey(device,contact)
  useEffect(()=>{
    if(!key||cached(key))return
    let live=true,request,timer
    const args={account:contact.account,role:contact.role,generation:contact.generation,phone:contact.phone,
      threadId:contact.threadId||0,customerId:contact.threadId?contact.id:0,
      connection:device.ticket,approval:device.approval}
    function cancel(){
      live=false
      clearTimeout(timer)
      if(request)call('workbench.card',{request,cancel:true}).catch(()=>{})
      request=null
    }
    async function fetchCard(){
      try{
        const result=await call('workbench.card',{...args,request})
        request=result.request
        if(!live)return cancel()
        if(request){timer=setTimeout(fetchCard,220);return}
        const photo=/^data:image\/(jpeg|png|webp);base64,/.test(result.photo)?result.photo:''
        if(cards.size>=40)cards.delete(cards.keys().next().value)
        cards.set(key,{name:result.name,photo,until:Date.now()+300000})
        update({key});changed()
      }catch{
        if(live)update({key,failed:true})
      }
    }
    window.addEventListener('nexus-lock',cancel)
    timer=setTimeout(fetchCard,350)
    return ()=>{window.removeEventListener('nexus-lock',cancel);cancel()}
  },[key,retry])
  // Expiry triggers a fresh lookup on the next visit. A long conversation
  // shouldn't lose its avatar until the account or grant actually changes.
  const card=cards.get(key)
  return {card,available:!!key,loading:!!key&&!card&&state?.key!==key,
    refresh(){cards.delete(key);changed();update(null);reload(n=>n+1)}}
}

export function ChatCard({contact,info}){
  const [opened,open]=useState(false)
  const [saved,show]=useState(null)
  const {card,available,loading,refresh}=info
  const stored=contact.unlinked?!!contact.portraitId:contact.hasPhoto
  const title=contact.unlinked?(card?.name||contact.phone):contact.name
  useEffect(()=>{
    let live=true
    show(null)
    if(opened&&stored)portraitOf(contact).then(photo=>{if(live)show(photo)}).catch(()=>{})
    return ()=>{live=false}
  },[opened,contact.account,contact.phone,contact.version,contact.portraitId,stored])
  const avatar=card?.photo?<Avatar contact={{name:title,avatar:card.photo}}/>:
    stored?<RowPortrait contact={contact}/>:contact.unlinked&&!card?.name?waitingInitials(contact.phone):
    <Avatar contact={{...contact,name:title}}/>
  return <>
    <button type="button" class="chat-portrait" aria-label="联系人资料" title="查看联系人资料" onClick={()=>open(true)}>{avatar}</button>
    {opened&&<Modal title="联系人资料" close={()=>open(false)}>
      <section class="wa-card">
        {card?.photo||saved?<img class="avatar" src={card?.photo||saved} alt="联系人头像"/>:avatar}
        <h3 dir="auto">{title}</h3>
        <bdi>{contact.phone}</bdi>
        <dl>
          <dt>WhatsApp 显示名</dt><dd dir="auto">{card?.name||(loading?'正在读取…':'暂不可用')}</dd>
          <dt>聊天账号</dt><dd>{boxNames[contact.role]} · {contact.account}</dd>
          <dt>客户档案</dt><dd>{contact.unlinked?'未建档，可直接聊天':'已关联'}</dd>
        </dl>
        {available?<button type="button" class="link" disabled={loading} onClick={refresh}>刷新资料</button>:
          <small>设备直连在线后可更新资料。</small>}
        <small>只展示当前账号可见的头像和显示名，不修改客户档案。</small>
      </section>
    </Modal>}
  </>
}

export function RoomCard({page,role,account,id}){
  const [opened,open]=useState(false)
  const people=new Set(page.messages.filter(m=>!m.outgoing&&m.sender).map(m=>m.sender))
  return <>
    <button type="button" class="chat-portrait" aria-label="群资料" title="查看群资料" onClick={()=>open(true)}>
      <GroupPicture group={page} className="avatar"/>
    </button>
    {opened&&<Modal title="群资料" close={()=>open(false)}>
      <section class="wa-card">
        <GroupPicture group={page} className="avatar"/>
        <h3 dir="auto">{page.title||page.name}</h3>
        <div>{boxNames[role]} · {account}</div>
        <dl>
          <dt>本机群名</dt><dd dir="auto">{page.name}</dd>
          <dt>群标识</dt><dd><bdi>{page.jid||'#'+id}</bdi></dd>
          <dt>本页发言人</dt><dd>{[...people].map(name=><div key={name} dir="auto">{name}</div>)}{!people.size&&'暂无'}</dd>
        </dl>
      </section>
    </Modal>}
  </>
}
