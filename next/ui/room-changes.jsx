import { useEffect, useRef, useState } from 'preact/hooks'
import { call } from './api.js'
import { ArrowRight } from './icons.js'
import { Modal } from './modules.jsx'
import { Destination } from './seat-online.jsx'
import { reactionGroups } from './room-reactions.mjs'
import { PinLength, defaultPin, unpinNote } from './pin-length.jsx'

// One chip per emoji, as on the phone. Names stay in the tooltip.
export function RoomReactions({message,account}){
  const groups=reactionGroups(message.reactions,account)
  return !!groups.length&&<small class="chat-markers">
    {groups.map(({emoji,names,mine})=><span key={emoji} class={'chat-react'+(mine?' mine':'')} role="img"
      aria-label={emoji+' '+names.length+' 人回应：'+names.join('、')} title={names.join('、')}>
      {emoji}{names.length>1&&' '+names.length}</span>)}
  </small>
}

const labels={react:'回应',edit:'编辑',revoke:'撤回',pin:'为全群置顶',unpin:'为全群取消置顶'}

// The same steps as a private change: preview the verified original, confirm
// once, then wait for the platform. An unconfirmed result is never repeated here.
export function RoomChange({target,proof,row,close,changed,notify}){
  const {message,change}=target
  const pinning=change==='pin'
  const [text,setText]=useState(change==='edit'?message.text:pinning?defaultPin:target.text)
  const [review,setReview]=useState(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [finished,finish]=useState(false)
  const alive=useRef(true),turn=useRef(0)
  useEffect(()=>()=>{alive.current=false},[])
  // A new connection or grant needs a new preview, even for the same words.
  const scope=proof&&[proof.ticket,proof.approval,proof.title].join('/')
  const expired=review&&review.scope!==scope
  async function run(action){
    if(busy)return
    setBusy(true);setError('')
    try{await action()}catch(e){if(alive.current)setError(e.message)}
    finally{if(alive.current)setBusy(false)}
  }
  async function preview(text){
    if(!proof)throw Error('连接暂不可用，请恢复后再核对。')
    const args={...proof,role:row.role,account:row.account,messageId:message.id,expectedText:message.text,change,text}
    return {args,preview:await call('seat.changePrepare',args),scope}
  }
  const prepare=()=>run(async()=>{
    const next=await preview(text.trim())
    if(alive.current)setReview(next)
  })
  // Each length is previewed again, and only the latest preview can be confirmed.
  async function choose(length){
    const at=++turn.current,latest=()=>alive.current&&at===turn.current
    setText(length);setReview(null);setError('')
    try{
      const next=await preview(length)
      if(latest())setReview(next)
    }catch(e){if(latest())setError(e.message)}
  }
  useEffect(()=>{if(pinning)choose(text);else if(change!=='edit')prepare()},[])
  const confirm=()=>run(async()=>{
    const {operation}=review.preview
    let result=await call('seat.changeStart',{...review.args,operation,confirm:true})
    while(result.phase==='sending'){
      await new Promise(resolve=>setTimeout(resolve,250))
      result=await call('seat.poll',{role:row.role,account:row.account,operation})
    }
    changed()
    if(!alive.current)return
    if(result.phase==='sent'){
      notify('平台已确认'+action+'。',true)
      return close()
    }
    finish(true)
    setError(result.phase==='unknown'?'结果尚未确认。请先在手机核对，仍未生效时可再操作一次。':result.error||'平台未接受本次变更。')
  })
  const action=change==='react'&&!target.text?'移除回应':labels[change]
  const editing=change==='edit'&&!review
  return <Modal title={editing?'编辑消息':change==='edit'?'核对修改':action} close={()=>{if(!busy)close()}}>
    <div class="as-form chat-handoff chat-change-panel">
      <Destination row={row} room={review?.preview||proof||{}}/>
      {editing?<>
        <label>修改后的消息<textarea autoFocus rows={4} maxLength={16000} value={text} onInput={e=>setText(e.currentTarget.value)}/></label>
        <small>发出后 15 分钟内可编辑，修改后全群能看到编辑标记。</small>
      </>:<>
        <div><small>{message.outgoing?'我的消息':message.sender}</small><div class="as-preview">{message.text}</div></div>
        {change==='react'?<div class="chat-reaction-review">
          <small>{!target.text?'移除我在这条消息上的回应':target.previous?'替换我的回应，全群可见':'回应这条消息，全群可见'}</small>
          <span>{target.previous}{target.previous&&target.text&&<ArrowRight/>}{target.text}</span>
        </div>:pinning?<PinLength group value={text} disabled={busy||finished} choose={choose} replaces={review?.preview.replaces}/>:
          change==='unpin'?<p>{unpinNote(true)}</p>:change==='edit'?<div><small>修改后</small><div class="as-preview revised">{review.preview.text}</div></div>:
          <p>将向平台申请为全群撤回这条消息。成员可能已经看过，撤回后无法恢复。</p>}
        {expired&&!busy&&!finished&&<small role="status">连接已变化，请取消后重新操作。</small>}
      </>}
      {error&&<p role="alert">{error}</p>}
      <div class="form-actions">
        {finished?<button class="btn" onClick={close}>返回会话</button>:<>
          <button class="btn" disabled={busy} onClick={close}>取消</button>
          {change==='edit'&&review&&<button class="btn" disabled={busy} onClick={()=>{setReview(null);setError('')}}>返回修改</button>}
          {editing?<button class="btn primary" disabled={busy||!proof||!text.trim()||text.trim()===message.text} onClick={prepare}>核对修改</button>:
            <button class={'btn '+(change==='revoke'||!target.text&&change==='react'?'attention':'primary')}
              disabled={busy||!review||expired} onClick={confirm}>{busy?'正在核对…':'确认'+action}</button>}
        </>}
      </div>
    </div>
  </Modal>
}
