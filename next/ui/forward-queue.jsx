import { useEffect, useState } from 'preact/hooks'
import ArrowUpRight from '~icons/tabler/arrow-up-right'
import X from '~icons/tabler/x'
import './forward-queue.css'

// As many as a phone selects at once.
export const forwardLimit=30
const key=target=>'forwards:'+target
export const forwardItem=(from,{id,text,filename})=>({from,message:{messageId:id,expectedText:text,expectedName:filename||''}})
export const byTime=(a,b)=>a.time<b.time?-1:a.time>b.time?1:a.id-b.id

// The queue holds references only, in this tab and until the workbench is locked. Each message is read
// and checked again when its turn comes, so one that was recalled in the meantime is never passed on.
export function queueForwards(store,target,items){
  if(items.length)store.set(key(target),{left:[...store.get(key(target))?.left||[],...items]})
}
// Only a send that the platform accepted calls for the next message.
export function forwardSent(store,target){
  const queue=store.get(key(target))
  if(queue)store.set(key(target),{...queue,due:true})
}

// take() copies one message into the empty draft of this conversation and returns the draft.
export function useForwardQueue(store,target,{idle,drafted,take,notify}){
  const [,render]=useState(0)
  const [busy,setBusy]=useState(false)
  const [loaded,setLoaded]=useState('')
  const queue=store.get(key(target))
  const left=queue?.left||[]
  function keep(rest,due=false){
    if(rest.length)store.set(key(target),{left:rest,due})
    else store.delete(key(target))
    render(x=>x+1)
  }
  async function next(){
    if(busy||!idle||!left.length)return
    setBusy(true)
    keep(left)
    try{
      const draft=await take(left[0])
      keep(left.slice(1))
      setLoaded(draft)
    }catch(e){notify('下一条未放入草稿。'+e.message)}
    finally{setBusy(false)}
  }
  useEffect(()=>{
    if(!queue?.due||busy)return
    if(idle)next()
    // The operator has started something else, so the next one waits for the button.
    else if(drafted)keep(left)
  },[queue?.due,idle,drafted,busy])
  return {left:left.length,loaded,
    view:!!left.length&&<div class="chat-draft-attachment forward-queue" data-direct="" role="status">
      <span><ArrowUpRight/>还有 {left.length} 条待转发<small>{idle||busy?'':'当前内容发出后自动放入下一条'}</small></span>
      <span>
        {idle&&!queue.due&&<button type="button" class="link" disabled={busy} onClick={next}>放入下一条</button>}
        <button type="button" class="link" disabled={busy} onClick={()=>keep(left.slice(1))}>跳过下一条</button>
        <button type="button" class="icon" aria-label="取消其余转发" title="取消其余转发" disabled={busy} onClick={()=>keep([])}><X/></button>
      </span>
    </div>}
}

export function ForwardSelection({items,ready,forward,cancel,children}){
  const over=items.length>forwardLimit
  return <div class="chat-selection" role="status"><span>已选 {items.length} 条</span>
    <button class="link" disabled={!items.length||!ready||over} onClick={forward}>转发</button>
    {children}
    <button class="link" onClick={cancel}>取消</button>
    {(over||!ready)&&<small>{over?'一次最多转发 '+forwardLimit+' 条':'所选消息中有不能转发的内容'}</small>}
  </div>
}
