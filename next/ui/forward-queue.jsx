import { useEffect, useState } from 'preact/hooks'
import ArrowUpRight from '~icons/tabler/arrow-up-right'
import X from '~icons/tabler/x'
import './forward-queue.css'

// As many as a phone selects at once.
export const forwardLimit=30
// As many conversations as a phone accepts in one go.
export const targetLimit=5
const key=target=>'forwards:'+target
export const forwardItem=(from,{id,text,filename})=>({from,message:{messageId:id,expectedText:text,expectedName:filename||''}})
export const byTime=(a,b)=>a.time<b.time?-1:a.time>b.time?1:a.id-b.id

// The queue holds references only, in this tab and until the workbench is locked. Each message is read
// and checked again when its turn comes, so one that was recalled in the meantime is never passed on.
export function queueForwards(store,target,items){
  if(items.length)store.set(key(target),{left:[...store.get(key(target))?.left||[],...items]})
}
// Only a send that the platform accepted calls for the next message.
export function forwardSent(store,target,scope){
  const queue=store.get(key(target))
  if(queue)store.set(key(target),{...queue,due:true})
  else leaveRound(store,scope,target)
}

// Conversations that received the same messages. Each one is still opened, reviewed and sent by hand.
const roundKey=scope=>'round:'+scope
const roundOf=(store,scope)=>store.get(roundKey(scope))||[]
function leaveRound(store,scope,target){
  const rest=roundOf(store,scope).filter(x=>x.target!==target)
  if(rest.length)store.set(roundKey(scope),rest)
  else store.delete(roundKey(scope))
}
// Write the first message to one target after the other. A target that refuses it leaves the others alone.
export async function forwardEach(store,scope,targets,write){
  const done=[],failed=[]
  for(const target of targets){
    try{await write(target);done.push(target)}
    catch(e){if(targets.length===1)throw e;failed.push(target.name+'：'+e.message)}
  }
  if(!done.length)throw Error(failed.join(' '))
  if(done.length>1){
    const old=roundOf(store,scope).filter(x=>!done.some(d=>d.target===x.target))
    const from=Math.max(0,...old.map(x=>x.order))
    store.set(roundKey(scope),[...old,...done.map(({target,id,name},i)=>({target,id,name,order:from+i+1}))])
  }
  return {first:done[0],count:done.length,failed}
}
export function forwardNotice({first,count,failed},many,notify){
  const what=many?'第 1 条已写入':'已写入',where=count>1?' '+count+' 个会话':'「'+first.name+'」'
  notify(what+where+'的草稿，未发送。'+(failed.length?'未写入 '+failed.join(' '):'请核对后发送。'),!failed.length)
}

// take() copies one message into the empty draft of this conversation and returns the draft.
export function useForwardQueue(store,target,{scope,open,idle,drafted,take,notify}){
  const [,render]=useState(0)
  const [busy,setBusy]=useState(false)
  const [loaded,setLoaded]=useState('')
  const queue=store.get(key(target))
  const left=queue?.left||[]
  const round=roundOf(store,scope)
  const [place]=useState(()=>round.find(x=>x.target===target)?.order)
  const others=round.filter(x=>x.target!==target).sort((a,b)=>a.order-b.order)
  const following=others.find(x=>x.order>place)||others[0]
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
  // Nothing is left here, whether it was sent or the operator removed it.
  const finished=idle&&!left.length&&round.length>others.length
  useEffect(()=>{if(finished){leaveRound(store,scope,target);render(x=>x+1)}},[finished])
  return {loaded,
    view:!left.length?!!place&&!!following&&<div class="chat-draft-attachment forward-queue" data-direct="" role="status">
      <span><ArrowUpRight/>还有 {others.length} 个会话待核对<small>{idle?'':'先发出当前内容，再打开下一个'}</small></span>
      <span>
        <button type="button" class="link" disabled={busy} onClick={()=>open(following.id)}>打开「{following.name}」</button>
        <button type="button" class="icon" aria-label="不再提示其余会话" title="不再提示，草稿保留" onClick={()=>{store.delete(roundKey(scope));render(x=>x+1)}}><X/></button>
      </span>
    </div>:<div class="chat-draft-attachment forward-queue" data-direct="" role="status">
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

export function ForwardTargets({targets,busy,remove,submit}){
  return <div class="forward-targets">
    {targets.map(t=><button key={t.target} type="button" class="link" disabled={busy} aria-label={'移除 '+t.name} title="移除" onClick={()=>remove(t)}>{t.name}<X/></button>)}
    <button type="button" class="btn primary" disabled={busy||!targets.length} onClick={submit}>写入 {targets.length} 个会话的草稿</button>
  </div>
}
export function toggleTarget(list,item){
  if(list.some(x=>x.target===item.target))return list.filter(x=>x.target!==item.target)
  if(list.length>=targetLimit)throw Error('一次最多转发给 '+targetLimit+' 个会话。')
  return [...list,item]
}
