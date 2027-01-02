import { useState } from 'preact/hooks'
import { ArrowRight, Pin, X } from './icons.js'
import './pinned-messages.css'

export const sharedPin=(pins,id)=>!!pins?.some(pin=>pin.shared&&pin.id===id)
const origin=(pin,name)=>{
  if(!pin.shared)return ''
  const who=pin.peer?name:pin.by
  return (pin.mine?'我':who&&who+' ')+'在手机上为所有人置顶'
}
// What was pinned for everyone on a phone, then the pins of this workspace. Each click opens one and then
// shows the next, as on the phone. Only a mark of this workspace can be taken off here.
export function PinnedMessages({pins,name,locate,remove,disabled,children}){
  const [shown,show]=useState({})
  if(!pins.length)return null
  // A change to the list starts again at the newest pin.
  const list=pins.map(p=>p.id).join()
  const index=shown.list===list?shown.index:0,pin=pins[index]
  return <div class="pinned-messages" role="region" aria-label="置顶消息">
    <button type="button" class="pinned-open" title={'查看置顶消息 · '+(origin(pin,name)||'仅本机可见')+(pins.length>1?' · 再次点击看下一条':'')} onClick={()=>{show({list,index:(index+1)%pins.length});locate(pin.id)}}>
      <Pin/>
      <span><strong>{pin.outgoing?'我':name||pin.name||pin.sender||'未核实成员'}</strong><span>{children(pin)}</span></span>
      {pin.shared&&<small class="pinned-origin">{origin(pin,name)}</small>}
      {pins.length>1&&<small aria-label={`第 ${index+1} 条，共 ${pins.length} 条`}>{index+1}/{pins.length}</small>}
      <ArrowRight/>
    </button>
    {remove&&pin.local&&<button type="button" class="icon" title="取消置顶" aria-label="取消当前置顶" disabled={disabled} onClick={()=>remove(pin)}><X/></button>}
  </div>
}
