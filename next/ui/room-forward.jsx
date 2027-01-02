import { useEffect, useRef, useState } from 'preact/hooks'
import Check from '~icons/tabler/check'
import Users from '~icons/tabler/users'
import { call } from './api.js'
import { Modal } from './modules.jsx'
import { SearchInput } from './search-input.jsx'
import { ForwardTargets, forwardEach, forwardItem, forwardNotice, targetLimit, toggleTarget } from './forward-queue.jsx'

// Copy the first message into the empty draft of another group on the same connection. Nothing is sent here.
export function RoomForward({messages,proof,row,store,close,written,open,notify,children}){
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
  // Null until the operator asks for several groups. Otherwise one click is enough.
  const [several,setSeveral]=useState(null)
  const target=room=>({target:'room:'+room.id,id:room.id,name:room.title+' · #'+room.id,room})
  function pick(room){
    if(!ready)return
    if(!several)return forward([target(room)])
    setError('')
    try{setSeveral(toggleTarget(several,target(room)))}catch(e){setError(e.message)}
  }
  async function forward(targets){
    if(busy)return
    setBusy(true);setError('')
    try{
      const [first]=messages
      const result=await forwardEach(store,row.role+'/'+row.account,targets,async({room})=>{
        if(!alive.current)throw Error('连接已变化。')
        const {filename}=await call('workbench.forward',{...proof,role:row.role,account:row.account,...forwardItem(null,first).message,
          target:{id:room.id,jid:room.jid,title:room.title}})
        written(room,filename)
      })
      if(!alive.current)return
      forwardNotice(result,messages.length>1,notify)
      close();open(result.first.id)
    }catch(e){if(alive.current)setError(e.message)}
    finally{if(alive.current)setBusy(false)}
  }
  const seat=(row.role==='vip'?' VIP ':'客服 ')+row.account+' '
  return <Modal title="转发消息" close={()=>{if(!busy)close()}}>
    <div class="as-form chat-actions">
      {children}
      {!several&&<button class="link forward-more" disabled={busy} onClick={()=>setSeveral([])}><Users/>转发给多个群</button>}
      <small>{several?'最多选择 '+targetLimit+' 个由'+seat+'接收的群。'+(messages.length>1?'第 1 条':'内容')+'会写入各自的空白草稿，再逐个打开核对发送。':
        '选择'+seat+'正在接收的另一个群。'+(messages.length>1?
        '共 '+messages.length+' 条，逐条发送。第 1 条写入空白草稿并打开该群，发出后自动放入下一条，每条都要核对。':'内容会写入空白草稿并打开该群，核对后再发送。')}</small>
      <SearchInput type="search" placeholder="查找目标群" aria-label="查找目标群" value={query} maxLength={120} onInput={e=>setQuery(e.currentTarget.value)}/>
      {error&&<p role="alert">{error}</p>}
      <div class="chat-results" aria-busy={!ready&&!error} inert={!ready||busy}>
        {page?.rows.map(r=>{
          const note=r.draft?'已有草稿':r.needsReview?'有待核对的发送':''
          return <button key={r.id} aria-pressed={several?several.some(x=>x.id===r.id):null} disabled={!!note} onClick={()=>pick(r)}>{several?.some(x=>x.id===r.id)&&<Check/>}{r.title}<small>{r.jid} {note}</small></button>
        })}
        {ready&&!page.rows.length&&<p>没有可转发的群</p>}
      </div>
      {several&&<ForwardTargets targets={several} busy={busy} submit={()=>forward(several)}
        remove={t=>{setError('');setSeveral(several.filter(x=>x!==t))}}/>}
      {ready&&page.more&&<small>结果较多，请输入群名缩小范围。</small>}
    </div>
  </Modal>
}
