import {useEffect,useLayoutEffect,useRef,useState} from 'preact/hooks'
import {call} from './api.js'
import {typeAtCursor} from './emoji.jsx'
import {matchMembers,mentionParts,typedMention} from './room-timeline.mjs'

export const Mentioned=({text,mentions,children=part=>part})=>mentionParts(text,mentions).map((part,i)=>
  typeof part==='string'?<span key={i}>{children(part)}</span>:
    <strong key={i} class="room-mention" data-me={part.me?'':null} title={part.title||null}>{part.label}</strong>)

// "@" lists the members of this group. The list is read when it is first needed, kept
// for this connection only, and never saved. Choosing writes "@number" into the draft.
export function useMentionPicker({scope,recent,enabled,editor}){
  const key=scope?JSON.stringify(scope):''
  const [typed,track]=useState(null)
  const [dismissed,dismiss]=useState(-1)
  const [cursor,move]=useState({query:'',index:0})
  const [loaded,load]=useState({key:''})
  const list=useRef()
  const open=enabled&&!!key&&!!typed&&typed.start!==dismissed
  const ready=loaded.key===key
  useEffect(()=>{
    if(!open||ready)return
    let live=true,timer,request
    async function read(){
      try{
        const result=await call('workbench.groupInfo',{...scope,request})
        request=result.request
        if(!live)return
        if(request)timer=setTimeout(read,220)
        else load({key,members:result.members.filter(m=>m.phone&&!m.self)})
      }catch{if(live)load({key,failed:true})}
    }
    read()
    return ()=>{
      live=false
      clearTimeout(timer)
      if(request)call('workbench.groupInfo',{request,cancel:true}).catch(()=>{})
    }
  },[open,ready,key])
  // People who wrote here can be addressed even if the list can't be read.
  const names=new Map(recent.map(m=>[m.phone,m]))
  const members=ready&&loaded.members?
    loaded.members.map(m=>({phone:m.phone,name:names.get(m.phone)?.name||m.name})):recent
  const matches=open?matchMembers(members,typed.query):[]
  const index=cursor.query===typed?.query?Math.min(cursor.index,matches.length-1):0
  useLayoutEffect(()=>{list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'})},[index,open])
  function follow(){
    const field=editor.current
    const next=field&&field.selectionStart===field.selectionEnd?typedMention(field.value,field.selectionStart):null
    if(!next)dismiss(-1)
    track(old=>old?.start===next?.start&&old?.query===next?.query?old:next)
  }
  function choose(person){
    const field=editor.current
    field.focus()
    field.setSelectionRange(typed.start,typed.start+1+typed.query.length)
    typeAtCursor(field,'@'+person.phone.slice(1)+' ')
    follow()
  }
  function keyDown(e){
    if(!open||e.isComposing||e.keyCode===229||e.altKey||e.shiftKey||e.ctrlKey||e.metaKey)return
    if(e.key==='Escape')dismiss(typed.start)
    else if((e.key==='Enter'||e.key==='Tab')&&matches.length){if(!e.repeat)choose(matches[index])}
    else if(matches.length&&(e.key==='ArrowDown'||e.key==='ArrowUp'))
      move({query:typed.query,index:(index+(e.key==='ArrowDown'?1:-1)+matches.length)%matches.length})
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  const view=open&&(matches.length>0||!ready)&&<div class="reply-picker">
    <div ref={list} role="listbox" id="mention-picker" aria-label="选择要提醒的成员">
      {matches.map((m,i)=><button type="button" role="option" tabIndex={-1} id={'mention-'+m.phone.slice(1)} key={m.phone}
        aria-selected={i===index} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(m)}>
        <bdi>{m.name||m.phone}</bdi>{m.name&&m.name!==m.phone&&<small>{m.phone}</small>}</button>)}
    </div>
    <small role="status">{!ready?'正在读取群成员…':(loaded.failed?'暂时无法读取群成员，仅列出本页发言人 · ':'')+'↑ ↓ 选择 · 回车填入 · Esc 关闭'}</small>
  </div>
  const draft=editor.current?.value||''
  return {view,keyDown,follow,nameOf:phone=>members.find(m=>m.phone===phone)?.name||'',
    addressed:members.filter(m=>new RegExp('(?<![A-Za-z0-9_@.])@'+m.phone.slice(1)+'(?!\\d)').test(draft)).map(m=>m.name||m.phone),
    field:view?{'aria-controls':'mention-picker','aria-activedescendant':matches[index]?'mention-'+matches[index].phone.slice(1):undefined}:{}}
}
