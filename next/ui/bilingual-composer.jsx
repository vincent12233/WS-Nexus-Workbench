import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks'
import { createPortal } from 'preact/compat'
import { call } from './api.js'
import { Languages } from './icons.js'
import { Modal } from './modules.jsx'
import { useTranslationCheck } from './inline-translation.jsx'
import { createTranslationQueue, defaultProvider, incomingText, replyLanguages, translationGrant } from './bilingual-jobs.mjs'
import './bilingual-composer.css'

const request=(chat,op,args={})=>call('workbench.translation',{...chat,op,...args})

function LocalOptions({info,contact,save,close,go}){
  const [selection,select]=useState(null)
  const provider=selection||defaultProvider(info)
  const builtin=provider==='builtin'
  const [model,modelName]=useState(info?.provider!=='builtin'&&info?.model||'qwen2.5:3b')
  const [port,portNumber]=useState(String(info?.provider!=='builtin'&&info?.port||11434))
  const [busy,setBusy]=useState(false),[error,warn]=useState('')
  const grant=translationGrant(info,provider,model,port)
  const scope=info?.mode==='只发'?'仅将回复草稿译为所选语言。':
    info?.mode==='只收'?'仅将可见的外语来信译为中文。':
    info?.mode==='手动'?'手动选择要翻译的来信或回复草稿。':
    '将可见的外语来信译为中文，给回复草稿生成外语预览。'
  async function update(enable){
    if(busy||enable&&!grant)return
    setBusy(true);warn('')
    try{await save(enable,enable?grant:{confirm:true});close()}
    catch(e){warn(e.message)}
    finally{setBusy(false)}
  }
  // Keep the dialog outside the draft form but inside the workspace theme.
  return createPortal(<Modal title="本机双语翻译" close={()=>{if(!busy)close()}}>
    <div class="as-form wb-translate-options">
      <p>助理 <bdi>{contact.account}</bdi> · <bdi>{contact.name}</bdi>　仅此会话，本次解锁有效。</p>
      {info?.allowed?<><p>{scope}每次授权最多翻译 100 条，发送前仍需你核对并确认。</p>
        {info.builtinAvailable&&<div class="wb-provider" role="group" aria-label="翻译服务">
          <button type="button" aria-pressed={builtin} disabled={busy}
            onClick={()=>{select('builtin');warn('')}}>内置离线翻译</button>
          <button type="button" aria-pressed={!builtin} disabled={busy}
            onClick={()=>{select('local');warn('')}}>高级 · Ollama</button>
        </div>}
        {builtin?<div class="wb-builtin-note">
          <Languages/><div><strong>无需配置，全程离线</strong>
          <small>首次加载可能稍慢。每次只处理一条原文，不会自动切换到其他服务。</small></div>
        </div>:<>
          <label>本机模型名称<input value={model} maxLength={100} disabled={busy} autoComplete="off" onInput={e=>modelName(e.currentTarget.value)}/></label>
          <label>本机端口<input value={port} type="number" disabled={busy} min="1" max="65535" onInput={e=>portNumber(e.currentTarget.value)}/></label>
          <small>请先启动本机离线模型服务（如 Ollama）。只连接 127.0.0.1，不会自动切换到云端。</small>
        </>}
        {info.enabled&&<small>本次还可翻译 {info.remaining} 条。</small>}
      </>:<p role="status">{info?.issue||'正在读取助理授权…'}</p>}
      {error&&<p role="alert">{error}</p>}
      <div class="form-actions">
        <button type="button" class="btn" onClick={close} disabled={busy}>返回</button>
        {info?.enabled&&<button type="button" class="btn" disabled={busy} onClick={()=>update(false)}>关闭本会话翻译</button>}
        {info?.allowed?<button type="button" class="btn primary" disabled={busy||!grant}
          onClick={()=>update(true)}>{info.enabled?'重新开启':'同意并开启'}</button>:
          go&&<button type="button" class="btn primary" onClick={()=>{close();go('enrich',{tab:'coverage',account:contact.account,authorize:true})}}>查看助理授权</button>}
      </div>
    </div>
  </Modal>,document.querySelector('.shell'))
}

function Incoming({session,row}){
  const ref=useRef(null)
  const key=JSON.stringify([row.id,row.text,row.edited])
  const item=session.items.get(key)
  const manual=session.info.mode==='手动'
  function start(){
    if(session.closed||session.items.has(key))return
    session.items.set(key,{})
    session.queue.add(key,{messageId:row.id,expectedText:row.text,targetLanguage:'中文'})
    session.refresh()
  }
  useEffect(()=>{
    if(manual||item||!ref.current)return
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(e=>e.isIntersecting)){observer.disconnect();start()}
    })
    observer.observe(ref.current)
    return ()=>observer.disconnect()
  },[key,session,item,manual])
  return <section class="wb-bubble-translation" ref={ref} aria-label="中文译文">
    <Languages/>
    {manual&&!item?<button type="button" class="link" onClick={start}>翻译这条来信</button>:
      item?.error?<><span>{item.error}</span><button type="button" class="link" onClick={()=>{session.items.delete(key);start()}}>重试翻译</button></>:
      <span dir="auto">{item?.text||'正在翻译…'}</span>}
  </section>
}

// A new binding, even with an identical phone or draft, always starts with an
// empty view. Nothing from this queue is persisted as a reviewed translation.
export function useBilingualComposer({enabled,identity,contact,draft,flush,quoted,file,disabled,go,pendingReply}){
  const [,refresh]=useReducer(n=>n+1,0)
  const key=enabled?JSON.stringify(identity):''
  const session=useMemo(()=>({key,items:new Map(),refresh,language:'',mode:'original',revision:0}),[key])
  const rpc=(op,args)=>request(identity,op,args)
  function configure(info){
    if(session.closed)return
    session.queue?.close()
    session.items.clear()
    session.info=info
    session.confirmOriginal=false
    session.language=replyLanguages(info).selected
    session.mode=info.enabled&&info.mode!=='只收'?'translated':'original'
    session.revision++
    session.queue=createTranslationQueue(async(op,args)=>{
      const data=await rpc(op,args)
      if(!session.closed&&op==='translate'&&session.info===info)info.remaining=data.remaining
      return data
    },(id,result)=>{
      if(session.closed)return
      if(id==='draft')session.preview=result
      else session.items.set(id,result)
      refresh()
    },info.provider)
    session.preview=null
    refresh()
  }
  function loadState(){
    rpc('state').then(configure,e=>configure({issue:e.message,unavailable:true}))
  }
  useLayoutEffect(()=>{
    if(!enabled)return
    const lock=()=>{
      session.closed=true
      session.queue?.close()
      session.items.clear()
      session.preview=null
    }
    window.addEventListener('nexus-lock',lock)
    loadState()
    return ()=>{window.removeEventListener('nexus-lock',lock);lock()}
  },[session])

  const info=session.info
  const active=!!info?.enabled
  const {language,revision}=session
  const targets=replyLanguages(info)
  const supported=targets.options.includes(language)
  const builtin=info?.provider==='builtin'
  const manual=info?.mode==='手动'
  const translated=active&&session.mode==='translated'&&!pendingReply
  const original=draft||''
  const stamp=JSON.stringify([revision,original,quoted?.id,language,file?.token,pendingReply])
  const needsAction=manual&&session.requested!==stamp
  const preview=stamp===session.stamp?session.preview:null
  const text=preview?.text||''
  const check=useTranslationCheck(original,text)
  useLayoutEffect(()=>{
    if(session.stamp!==stamp){session.preview=null;session.requested=null;session.stamp=stamp}
    if(!translated||session.preview||needsAction||!supported||file||!original.trim())return
    const timer=setTimeout(()=>{
      session.queue.add('draft',{messageId:0,expectedText:original,targetLanguage:language},flush)
    },manual?0:500)
    return ()=>{clearTimeout(timer);session.queue?.drop('draft')}
  },[session,stamp,translated,needsAction,session.retry])
  if(!enabled)return {composer:null,bubble:()=>null,choice:null}

  const choice=translated?{mode:'translated',text:text.trim(),language,ready:supported&&!!text.trim()&&!check.pending}:
    {mode:'original',text:original,ready:!!info&&(!info.unavailable||session.confirmOriginal||!!pendingReply)}
  function bubble(row){
    return active&&info.mode!=='只发'&&incomingText(row)?<Incoming key={row.id+'-'+revision} row={row} session={session}/>:null
  }
  function choose(value){
    if(value==='original'&&!session.preview)session.requested=null
    session.mode=value;refresh()
  }
  function translateDraft(){
    session.requested=stamp
    session.preview=null
    session.retry=(session.retry||0)+1
    refresh()
  }
  function options(open){session.options=open;refresh()}
  async function save(enable,args){
    const result=await rpc(enable?'enable':'disable',args)
    configure(result)
  }
  const composer=<section class="wb-bilingual" aria-label="双语回复">
    <div class="wb-lang-bar">
      {info?.unavailable?<>
        <small role="alert">暂时无法读取翻译授权。{info.issue}</small>
        <button type="button" class="link" disabled={disabled} onClick={loadState}>重试</button>
        {!pendingReply&&<button type="button" class="btn" disabled={disabled||session.confirmOriginal}
          onClick={()=>{session.confirmOriginal=true;refresh()}}>{session.confirmOriginal?'已选择发原文':'仅发原文'}</button>}
      </>:<button type="button" class="link" aria-label="本机双语翻译" disabled={!info||disabled}
        onClick={()=>{if(!info.allowed)loadState();options(true)}}><Languages/>{active?(builtin?'内置离线翻译已开启':'本机翻译已开启'):'开启双语翻译'}</button>}
      {active&&info.mode!=='只收'&&!pendingReply&&<>
        <select aria-label="回复目标语言" value={language} disabled={disabled}
          onChange={e=>{session.language=e.currentTarget.value;choose('translated')}}>
          <option value="">选择回复语言</option>
          {targets.options.map(l=><option key={l}>{l}</option>)}
        </select>
        <div class="wb-lang-toggle">
          <button type="button" disabled={disabled} aria-pressed={translated} onClick={()=>choose('translated')}>发译文</button>
          <button type="button" disabled={disabled} aria-pressed={!translated} onClick={()=>choose('original')}>发原文</button>
        </div>
        {translated&&builtin&&!supported&&!!info.language&&<small class="wb-unsupported" role="status">
          内置翻译暂不支持「{info.language}」，请选择其他回复语言或明确选择发原文。
        </small>}
      </>}
      {active&&pendingReply>0&&<small>请先核对上次外发内容</small>}
    </div>
    {translated&&!!original.trim()&&<div class="wb-lang-preview">
      {preview?.error?<div role="status">{preview.error} <button type="button" class="link" disabled={disabled}
        onClick={translateDraft}>重新翻译</button></div>:
        supported&&needsAction?<button type="button" class="link" disabled={disabled} onClick={translateDraft}>翻译这份草稿</button>:
        !text&&!preview?<small role="status">{supported?'正在准备译文…':'请选择回复语言，或明确选择发原文。'}</small>:
          <><label>将发送 · {language}<textarea aria-label="外发译文" rows={2} value={text} disabled={disabled} maxLength={16000} dir="auto"
            onKeyDown={e=>e.stopPropagation()} onInput={e=>{session.preview={text:e.currentTarget.value};refresh()}}/></label>{check.view}</>}
    </div>}
    {session.options&&<LocalOptions {...{contact,info,save,go}} close={()=>options(false)}/>}
  </section>
  return {composer,bubble,choice}
}
