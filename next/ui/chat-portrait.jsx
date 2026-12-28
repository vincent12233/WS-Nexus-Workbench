import {useLayoutEffect,useRef,useState} from 'preact/hooks'
import {call} from './api.js'
import {Avatar} from './overview.jsx'
import {portraitThumbnail} from './device-portraits.jsx'
import {observeThumbnail} from './portrait-pool.mjs'

export async function portraitOf({id:customerId,threadId,account,version,unlinked,phone,portraitId}) {
  const {photo}=unlinked
    ? await call('workspace.waitingPortrait',{account,phone,portraitId})
    : await call('workspace.portrait',{threadId,customerId,account,version})
  return /^data:image\/(png|jpeg|webp|gif);base64,/.test(photo)?photo:''
}

export const portraitKey=c=>c.unlinked?[c.account,c.phone,c.portraitId].join('/'):[c.account,c.threadId,c.id,c.version].join('/')
export const waitingInitials=phone=><span class="avatar initials" aria-hidden="true">{phone.slice(-2)}</span>

export function RowPortrait({contact,member=false}) {
  const host=useRef()
  const [url,setUrl]=useState('')
  const key=member?'member/'+contact.id+'/'+contact.version:'chat/'+portraitKey(contact)
  useLayoutEffect(()=>{
    setUrl('')
    return observeThumbnail(host.current,key,async()=>{
      const photo=member?(await call('customers.portrait',{id:contact.id,version:contact.version})).photo:await portraitOf(contact)
      return /^data:image\/(png|jpeg|webp|gif);base64,/.test(photo)?portraitThumbnail(photo):''
    },setUrl)
  },[key])
  return <div class="chat-thumbnail" ref={host}>{contact.unlinked&&!url?waitingInitials(contact.phone):<Avatar contact={{...contact,avatar:url}}/>}</div>
}
