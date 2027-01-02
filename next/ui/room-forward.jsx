import { useEffect, useRef, useState } from 'preact/hooks'
import { call } from './api.js'
import { Modal } from './modules.jsx'
import { SearchInput } from './search-input.jsx'
import { forwardItem } from './forward-queue.jsx'

// Copy the first message into the empty draft of another group on the same connection. Nothing is sent here.
export function RoomForward({messages,proof,row,close,done,notify,children}){
  const [query,setQuery]=useState('')
  const [page,setPage]=useState(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const alive=useRef(true)
  useEffect(()=>()=>{alive.current=false},[])
  const watching=row.watching.join()
  useEffect(()=>{
    let live=true
    const timer=setTimeout(()=>call('assistant.rooms',{role:row.role,account:row.account,query:query.trim()}).then(result=>{
      if(live)setPage({query,rows:result.rooms.filter(r=>r.id!==proof.id&&r.jid&&row.watching.includes(r.id)),more:result.more})
    }).catch(e=>{if(live)setError(e.message)}),query?140:0)
    return ()=>{live=false;clearTimeout(timer)}
  },[query,watching])
  const ready=page?.query===query
  async function pick(room){
    if(busy||!ready)return
    setBusy(true);setError('')
    try{
      const [first]=messages
      const result=await call('workbench.forward',{...proof,role:row.role,account:row.account,...forwardItem(null,first).message,
        target:{id:room.id,jid:room.jid,title:room.title}})
      if(!alive.current)return
      notify((messages.length>1?'第 1 条已写入「':'已写入「')+room.title+'」的草稿，未发送。请核对后发送。',true)
      close();done(room,result.filename)
    }catch(e){if(alive.current)setError(e.message)}
    finally{if(alive.current)setBusy(false)}
  }
  return <Modal title="转发消息" close={()=>{if(!busy)close()}}>
    <div class="as-form chat-actions">
      {children}
      <small>选择{row.role==='vip'?' VIP ':'客服 '}{row.account} 正在接收的另一个群。{messages.length>1?
        '共 '+messages.length+' 条，逐条发送。第 1 条写入空白草稿并打开该群，发出后自动放入下一条，每条都要核对。':'内容会写入空白草稿并打开该群，核对后再发送。'}</small>
      <SearchInput type="search" placeholder="查找目标群" aria-label="查找目标群" value={query} maxLength={120} onInput={e=>setQuery(e.currentTarget.value)}/>
      {error&&<p role="alert">{error}</p>}
      <div class="chat-results" aria-busy={!ready&&!error} inert={!ready||busy}>
        {page?.rows.map(r=>{
          const note=r.draft?'已有草稿':r.needsReview?'有待核对的发送':''
          return <button key={r.id} disabled={!!note} onClick={()=>pick(r)}>{r.title}<small>{r.jid} {note}</small></button>
        })}
        {ready&&!page.rows.length&&<p>没有可转发的群</p>}
      </div>
      {ready&&page.more&&<small>结果较多，请输入群名缩小范围。</small>}
    </div>
  </Modal>
}
