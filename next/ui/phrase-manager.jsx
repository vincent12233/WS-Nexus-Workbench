import {useEffect,useMemo,useRef,useState} from 'preact/hooks'
import {Modal} from './modules.jsx'
import {SearchInput} from './search-input.jsx'
import {call} from './api.js'
import {fields,phraseLimit,readPhrases,segments,unfilled} from './phrases.js'

export const PhraseText=({body})=>segments(body).map((part,i)=>fields.includes(part)?<mark class="phrase-field" key={i}>{part}</mark>:part)

// A field left in the draft is completed or removed by a person. The core rejects it as well.
export function PhraseGap({draft,editor}){
  const [field]=unfilled(draft)
  if(!field)return null
  function find(){
    const at=editor.current.value.indexOf(field)
    editor.current.focus()
    if(at>=0)editor.current.setSelectionRange(at,at+field.length)
  }
  return <div class="seat-warning phrase-gap" role="status">草稿中的 {field} 没有可用的名称。请填写或删去后再发送。
    <button type="button" class="link" onClick={find}>定位</button></div>
}

const states={new:'将添加',repeat:'重复，跳过',long:'超过 '+phraseLimit+' 字，跳过',over:'超出单次 200 条，跳过'}

// Every change is limited to the opened account. Copying lists its targets and needs a confirmation.
export function PhraseManager({account,role='assistant',close,changed}){
  const [data,setData]=useState(null)
  const [error,setError]=useState('')
  const [note,setNote]=useState('')
  const [busy,setBusy]=useState(false)
  const [query,search]=useState('')
  const [view,setView]=useState('list')
  const [text,setText]=useState('')
  const [editing,edit]=useState(null)
  const [removing,remove]=useState(0)
  const [picked,pick]=useState(new Set())
  const [targets,target]=useState(new Set())
  const alive=useRef(true),field=useRef()
  const label=(role==='third'?'三方 ':'助理 ')+account
  async function run(args,done){
    if(busy)return
    setBusy(true);setError('')
    try{
      const next=await call('assistant.phrases',{account,...(args&&{generation:data.generation,...args})})
      if(!alive.current)return
      setData(next)
      if(args)changed?.(next)
      done?.(next)
    }catch(e){if(alive.current)setError(e.message)}
    finally{if(alive.current)setBusy(false)}
  }
  useEffect(()=>{run();return ()=>{alive.current=false}},[])
  const phrases=data?.phrases||[]
  const matches=phrases.filter(p=>p.body.toLowerCase().includes(query.trim().toLowerCase()))
  const rows=useMemo(()=>view==='paste'?readPhrases(text,phrases):[],[view,text,phrases])
  const fresh=rows.filter(r=>r.state==='new')
  function show(next){setView(next);setText('');setError('');setNote('');edit(null);remove(0)}
  function toggle(set,update,key){const next=new Set(set);if(!next.delete(key))next.add(key);update(next)}
  function put(value,update){
    const box=field.current,start=box.selectionStart??0,end=box.selectionEnd??start
    update(box.value.slice(0,start)+value+box.value.slice(end))
    requestAnimationFrame(()=>{box.focus();box.setSelectionRange(start+value.length,start+value.length)})
  }
  const inserts=update=><div class="phrase-inserts">{fields.map(f=><button type="button" class="link" key={f} disabled={busy}
    onClick={()=>put(f,update)}>插入 {f}</button>)}</div>
  const outcome=r=>'已添加 '+r.added+' 条'+(r.skipped?'，跳过 '+r.skipped+' 条重复':'')+'。'
  return <Modal wide title={'常用语 · '+label} close={()=>{if(!busy)close()}}>
    {error&&<p class="attention" role="alert">{error}</p>}
    {note&&<p class="phrase-note" role="status">{note}</p>}
    {!data?!error&&<p>正在读取…</p>:view==='add'?<form onSubmit={e=>{e.preventDefault();run({operation:'add',items:[text]},r=>{
        if(r.added){show('list');setNote(outcome(r))}else setError('已有相同的常用语。')})}}>
      <label class="field">新常用语<textarea ref={field} autoFocus rows={4} maxLength={phraseLimit} value={text} onInput={e=>setText(e.currentTarget.value)}/></label>
      {inserts(setText)}
      <div class="form-actions"><button type="button" class="btn" disabled={busy} onClick={()=>show('list')}>取消</button>
        <button class="btn primary" disabled={busy||!text.trim()}>保存</button></div>
    </form>:view==='paste'?<>
      <label class="field">每行一条<textarea autoFocus rows={5} value={text} onInput={e=>setText(e.currentTarget.value)}/></label>
      {!!rows.length&&<div class="phrase-list" role="list" aria-label="粘贴预览">{rows.slice(0,300).map((r,i)=>
        <div role="listitem" key={i} data-skip={r.state!=='new'}><p dir="auto"><PhraseText body={r.body}/></p><small>{states[r.state]}</small></div>)}
        {rows.length>300&&<small>其余 {rows.length-300} 行未显示</small>}</div>}
      <div class="form-actions"><small role="status">{rows.length?'将添加 '+fresh.length+' 条，跳过 '+(rows.length-fresh.length)+' 条':''}</small>
        <button class="btn" disabled={busy} onClick={()=>show('list')}>取消</button>
        <button class="btn primary" disabled={busy||!fresh.length} onClick={()=>run({operation:'add',items:fresh.map(r=>r.body)},r=>{show('list');setNote(outcome(r))})}>
          添加 {fresh.length} 条</button></div>
    </>:view==='copy'?<>
      <h3>选择常用语</h3>
      <div class="phrase-list" role="group" aria-label="要复制的常用语">{phrases.map(p=><label key={p.id}>
        <input type="checkbox" checked={picked.has(p.id)} disabled={busy} onChange={()=>toggle(picked,pick,p.id)}/><span dir="auto"><PhraseText body={p.body}/></span></label>)}</div>
      <h3>复制到</h3>
      <div class="phrase-targets" role="group" aria-label="目标账号">{data.targets.map(t=><label key={t.code}>
        <input type="checkbox" checked={targets.has(t.code)} disabled={busy} onChange={()=>toggle(targets,target,t.code)}/>
        {role==='third'?'三方':'助理'} {t.code}{t.name&&' · '+t.name}</label>)}</div>
      <small class="phrase-hint">目标账号已有的相同常用语会跳过。复制后各账号分别维护。</small>
      <div class="form-actions"><button class="btn" disabled={busy} onClick={()=>show('list')}>取消</button>
        <button class="btn primary" disabled={busy||!picked.size||!targets.size||picked.size>200} onClick={()=>run({operation:'copy',confirm:true,ids:[...picked],
          targets:data.targets.filter(t=>targets.has(t.code)).map(({code,generation})=>({code,generation}))},
          r=>{show('list');setNote('已复制到 '+targets.size+' 个账号。'+outcome(r))})}>确认复制 {picked.size} 条到 {targets.size} 个账号</button></div>
    </>:<>
      <div class="phrase-bar"><SearchInput type="search" class="control" aria-label="查找常用语" placeholder="查找常用语" value={query} onInput={e=>search(e.currentTarget.value)}/>
        <button class="btn" disabled={busy} onClick={()=>show('paste')}>批量粘贴</button>
        <button class="btn primary" disabled={busy} onClick={()=>show('add')}>新增</button></div>
      {!matches.length&&<p>{phrases.length?'没有匹配的常用语':'还没有常用语。可新增一条，或一次粘贴多行。'}</p>}
      <div class="phrase-list" role="list" aria-label="常用语">{matches.map(p=><div role="listitem" key={p.id}>
        {editing?.id===p.id?<form onSubmit={e=>{e.preventDefault();run({operation:'edit',id:p.id,original:p.body,body:editing.body},()=>{edit(null);setNote('已保存修改。')})}}>
          <textarea ref={field} autoFocus aria-label="修改常用语" rows={3} maxLength={phraseLimit} value={editing.body} disabled={busy}
            onInput={e=>edit({...editing,body:e.currentTarget.value})}/>
          {inserts(body=>edit({...editing,body}))}
          <div class="mt-actions"><button type="button" class="btn" disabled={busy} onClick={()=>edit(null)}>取消</button>
            <button class="btn primary" disabled={busy||!editing.body.trim()||editing.body.trim()===p.body}>保存</button></div>
        </form>:<><p dir="auto"><PhraseText body={p.body}/></p>
          {removing===p.id?<div class="mt-actions"><button class="link" disabled={busy} onClick={()=>remove(0)}>保留</button>
            <button class="link attention" disabled={busy} onClick={()=>run({operation:'remove',id:p.id,original:p.body},()=>{remove(0);setNote('已移除。')})}>确认移除</button></div>:
          <div class="mt-actions"><button class="link" disabled={busy} onClick={()=>{setNote('');setError('');remove(0);edit(p)}}>编辑</button>
            <button class="link" disabled={busy} onClick={()=>{setNote('');remove(p.id)}}>移除</button></div>}</>}
      </div>)}</div>
      <small class="phrase-hint">填入草稿时替换客户姓名和助理名称{data.name?'（'+data.name+'）':'。此账号尚未设置昵称'}。没有名称时保留空位并提示，不会自动发送。</small>
      <div class="form-actions">
        <button class="btn" disabled={busy||!phrases.length||!data.targets.length} title={data.targets.length?'':'没有其他可用账号'}
          onClick={()=>{pick(new Set());target(new Set());show('copy')}}>复制到其他{role==='third'?'三方':'助理'}…</button>
        <button class="btn primary" disabled={busy} onClick={close}>完成</button></div>
    </>}
  </Modal>
}
