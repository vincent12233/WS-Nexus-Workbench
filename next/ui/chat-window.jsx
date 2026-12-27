import {useLayoutEffect,useRef,useState} from 'preact/hooks'
import Float from '~icons/tabler/window-maximize'
import Dock from '~icons/tabler/window-minimize'

// Keep the live DOM, editor and receipt observer mounted while moving a
// conversation. A second session could send twice or outlive a lock event.
export function useChatWindow(){
  const ref=useRef(),drag=useRef()
  const [floating,toggle]=useState(false)
  const label=floating?'停靠会话':'在工作台内浮动会话'
  function place(x,y){
    const el=ref.current
    const parent=el.parentElement
    el.style.setProperty('--room-x',Math.min(Math.max(0,x),Math.max(0,parent.clientWidth-el.offsetWidth))+'px')
    el.style.setProperty('--room-y',Math.min(Math.max(0,y),Math.max(0,parent.clientHeight-el.offsetHeight))+'px')
  }
  useLayoutEffect(()=>{
    if(!floating)return
    const el=ref.current,parent=el.parentElement
    const clamp=()=>{
      if(parent.clientWidth<720||parent.clientHeight<400){toggle(false);return}
      place(el.offsetLeft,el.offsetTop)
    }
    place(parent.clientWidth-el.offsetWidth-16,12)
    const resize=new ResizeObserver(clamp)
    resize.observe(parent);resize.observe(el)
    return ()=>{
      resize.disconnect()
      drag.current=null
      for(const prop of ['--room-x','--room-y','width','height'])el.style.removeProperty(prop)
    }
  },[floating])
  function start(e){
    if(e.button!==0||e.target.closest('button'))return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current={x:e.clientX-ref.current.offsetLeft,y:e.clientY-ref.current.offsetTop}
  }
  function move(e){
    if(drag.current&&e.currentTarget.hasPointerCapture(e.pointerId))place(e.clientX-drag.current.x,e.clientY-drag.current.y)
  }
  function keys(e){
    const delta={ArrowLeft:[-24,0],ArrowRight:[24,0],ArrowUp:[0,-24],ArrowDown:[0,24]}[e.key]
    if(!delta)return
    e.preventDefault();e.stopPropagation()
    place(ref.current.offsetLeft+delta[0],ref.current.offsetTop+delta[1])
  }
  const control=<button type="button" class="icon float-control" aria-label={label} title={label} aria-pressed={floating}
    onClick={()=>toggle(!floating)}>{floating?<Dock/>:<Float/>}</button>
  return {
    attrs:{ref,'data-floating':floating||undefined,onKeyDownCapture:e=>{
      if(floating&&e.key==='Escape'&&!e.isComposing&&!document.querySelector('dialog[open]')&&!e.target.closest('input,textarea,[contenteditable]')){
        e.stopPropagation();e.preventDefault();toggle(false)
      }
    }},
    control:!floating&&control,
    grip:floating&&<div class="float-grip" tabIndex={0} onKeyDown={keys} onPointerDown={start} onPointerMove={move}
      onLostPointerCapture={()=>drag.current=null} onDoubleClick={()=>toggle(false)}>
      <span>会话浮窗</span><small>拖动或按方向键移动</small>{control}
    </div>
  }
}
