import {useEffect,useState} from 'preact/hooks'
import {call} from './api.js'
import {cardKey} from './chat-card.jsx'
import {presenceLabel} from './peer-presence.mjs'

// Reading a contact's state shows this account as online, so only the chat the
// person is looking at asks for it. The core drops a request that is not renewed.
const inFront=()=>document.visibilityState==='visible'&&document.hasFocus()
function useInFront(){
  const [front,update]=useState(inFront)
  useEffect(()=>{
    const check=()=>update(inFront())
    window.addEventListener('focus',check)
    window.addEventListener('blur',check)
    document.addEventListener('visibilitychange',check)
    return ()=>{
      window.removeEventListener('focus',check)
      window.removeEventListener('blur',check)
      document.removeEventListener('visibilitychange',check)
    }
  },[])
  return front
}

export function PeerPresence({device,contact}){
  const front=useInFront()
  const key=device?.peerStatus&&front?cardKey(device,contact):''
  const [seen,show]=useState(null)
  useEffect(()=>{
    if(!key)return
    let live=true,request='',timer
    const args={account:contact.account,role:contact.role,generation:contact.generation,phone:contact.phone,
      threadId:contact.threadId||0,customerId:contact.threadId?contact.id:0,
      connection:device.ticket,approval:device.approval}
    const release=()=>{if(request)call('workbench.presence',{request,cancel:true}).catch(()=>{})}
    function cancel(){
      if(!live)return
      live=false
      clearTimeout(timer)
      release()
      show(null)
    }
    async function poll(){
      let wait=1200
      try{
        const row=await call('workbench.presence',args)
        request=row.request
        if(!live)return release()
        show({key,state:row.state,lastSeen:row.lastSeen})
      }catch{
        if(!live)return
        show(null)
        wait=10000
      }
      timer=setTimeout(poll,wait)
    }
    window.addEventListener('nexus-lock',cancel)
    timer=setTimeout(poll,350)
    return ()=>{window.removeEventListener('nexus-lock',cancel);cancel()}
  },[key])
  const row=key&&seen?.key===key?seen:null
  const label=presenceLabel(row)
  if(!label)return null
  return <span class="chat-presence" data-state={row.state}
    title={row.state==='unnamed'?'本账号的显示名尚未同步，无法读取对方状态。':label}>{label}</span>
}
