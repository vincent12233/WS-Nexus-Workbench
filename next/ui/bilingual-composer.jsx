import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks'
import { createPortal } from 'preact/compat'
import { call } from './api.js'
import { Languages } from './icons.js'
import { Modal } from './modules.jsx'
import { useTranslationCheck } from './inline-translation.jsx'
import { createTranslationQueue, incomingText } from './bilingual-jobs.mjs'
import './bilingual-composer.css'

const languages=['英语','西班牙语','葡萄牙语','法语','德语','意大利语','阿拉伯语','印地语','印尼语','越南语','泰语','俄语','日语','韩语']
const request=(chat,op,args={})=>call('workbench.translation',{...chat,op,...args})

function LocalOptions({info,contact,save,close,go}){
  const [model,modelName]=useState(info?.model||'qwen2.5:3b')
  const [port,portNumber]=useState(String(info?.port||11434))
  const [busy,setBusy]=useState(false),[error,warn]=useState('')
  async function update(enable){
    setBusy(true);warn('')
    try{await save(enable,{model:model.trim(),port:Number(port),confirm:true});close()}
    catch(e){warn(e.message)}
    finally{setBusy(false)}
  }
  return createPortal(<Modal title="本机双语翻译" close={()=>{if(!busy)close()}}>
    <div class="as-form wb-translate-options">
      <p>助理 {contact.account} · {contact.name}　仅此会话，本次解锁有效。</p>
      {info?.allowed?<><p>把可见的外语来信译为中文，中文草稿生成外语预览。单次授权最多翻译 100 条，逐条交给本机模型。发送仍需你确认。</p>
        <label>本机模型名称<input value={model} maxLength={100} autoComplete="off" onInput={e=>modelName(e.currentTarget.value)}/></label>
        <label>本机端口<input value={port} type="number" min="1" max="65535" onInput={e=>portNumber(e.currentTarget.value)}/></label>
        <small>请先启动本机离线模型服务（如 Ollama）。只连接 127.0.0.1，不会自动切换到云端。{info.enabled&&'本次还可翻译 '+info.remaining+' 条。'}</small>
      </>:<p role="status">{info?.issue||'正在读取助理授权…'}</p>}
      {error&&<p role="alert">{error}</p>}
      <div class="form-actions">
        <button type="button" class="btn" onClick={close} disabled={busy}>返回</button>
        {info?.enabled&&<button type="button" class="btn" disabled={busy} onClick={()=>update(false)}>关闭本会话翻译</button>}
        {info?.allowed?<button type="button" class="btn primary" disabled={busy||!model.trim()||!Number.isInteger(+port)||+port<1||+port>65535}
          onClick={()=>update(true)}>{info.enabled?'重新开启':'同意并开启'}</button>:
          go&&<button type="button" class="btn primary" onClick={()=>{close();go('enrich',{tab:'coverage',account:contact.account,authorize:true})}}>查看助理授权</button>}
      </div>
    </div>
  </Modal>,document.body)
}

function Incoming({session,row}){
  const ref=useRef(null)
  const key=JSON.stringify([row.id,row.text,row.edited])
  const item=session.items.get(key)
  function start(){
    if(session.closed||session.items.has(key))return
    session.items.set(key,{})
    session.queue.add(key,{messageId:row.id,expectedText:row.text,targetLanguage:'中文'})
    session.refresh()
  }
  useEffect(()=>{
    if(item||!ref.current)return
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(e=>e.isIntersecting)){observer.disconnect();start()}
    })
    observer.observe(ref.current)
    return ()=>observer.disconnect()
  },[key,session,item])
  return <section class="wb-bubble-translation" ref={ref} aria-label="中文译文">
    <Languages/>
    {item?.error?<><span>{item.error}</span><button type="button" class="link" onClick={()=>{session.items.delete(key);start()}}>重试翻译</button></>:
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
    session.language=info.language||''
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
    })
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
  const translated=active&&session.mode==='translated'&&!pendingReply
  const original=draft||''
  const stamp=JSON.stringify([revision,original,quoted?.id,language,file?.token,pendingReply])
  const preview=stamp===session.stamp?session.preview:null
  const text=preview?.text||''
  const check=useTranslationCheck(original,text)
  useLayoutEffect(()=>{
    if(session.stamp!==stamp){session.preview=null;session.stamp=stamp}
    if(!translated||session.preview||!language||file||!original.trim())return
    const timer=setTimeout(()=>{
      session.queue.add('draft',{messageId:0,expectedText:original,targetLanguage:language},flush)
    },500)
    return ()=>{clearTimeout(timer);session.queue?.drop('draft')}
  },[session,stamp,translated])
  if(!enabled)return {composer:null,bubble:()=>null,choice:null}

  const choice=translated?{mode:'translated',text:text.trim(),language,ready:!!text.trim()&&!check.pending}:
    {mode:'original',text:original,ready:!!info&&(!info.unavailable||session.confirmOriginal||!!pendingReply)}
  function bubble(row){
    return active&&info.mode!=='只发'&&incomingText(row)?<Incoming key={row.id+'-'+revision} row={row} session={session}/>:null
  }
  function choose(value){session.mode=value;refresh()}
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
        onClick={()=>{if(!info.allowed)loadState();options(true)}}><Languages/>{active?'本机翻译已开启':'开启双语翻译'}</button>}
      {active&&info.mode!=='只收'&&!pendingReply&&<>
        <select aria-label="回复目标语言" value={language} disabled={disabled}
          onChange={e=>{session.language=e.currentTarget.value;choose('translated')}}>
          <option value="">选择回复语言</option>
          {[...new Set([...languages,...(language?[language]:[])])].map(l=><option key={l}>{l}</option>)}
        </select>
        <div class="wb-lang-toggle">
          <button type="button" disabled={disabled} aria-pressed={translated} onClick={()=>choose('translated')}>发译文</button>
          <button type="button" disabled={disabled} aria-pressed={!translated} onClick={()=>choose('original')}>发原文</button>
        </div>
      </>}
      {active&&pendingReply>0&&<small>请先核对上次外发内容</small>}
    </div>
    {translated&&!!original.trim()&&<div class="wb-lang-preview">
      {preview?.error?<div role="status">{preview.error} <button type="button" class="link" disabled={disabled}
        onClick={()=>{session.revision++;refresh()}}>重新翻译</button></div>:
        !text&&!preview?<small role="status">{language?'正在准备译文…':'请选择回复语言，或明确选择发原文。'}</small>:
          <><label>将发送 · {language}<textarea aria-label="外发译文" rows={2} value={text} disabled={disabled} maxLength={16000} dir="auto"
            onKeyDown={e=>e.stopPropagation()} onInput={e=>{session.preview={text:e.currentTarget.value};refresh()}}/></label>{check.view}</>}
    </div>}
    {session.options&&<LocalOptions {...{contact,info,save,go}} close={()=>options(false)}/>}
  </section>
  return {composer,bubble,choice}
}
