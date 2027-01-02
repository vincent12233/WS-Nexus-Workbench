import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { FileUp, Send } from './icons.js'
import { Modal } from './modules.jsx'
import { call } from './api.js'
import { fillPhrase } from './phrases.js'
import {createSendCoordinator} from './send-coordinator.mjs'
import {checkReceipt} from './workbench-state.mjs'
import {translationIssues} from './translation-check.js'
import { forwardSent } from './forward-queue.jsx'

// Only offer shortcuts on an empty draft. A selection still goes through
// the regular editor, draft conflict handling and send action.
export function ReplyShortcuts({phrases,names,editor,insert,manage}){
  if(!phrases?.length&&!manage)return null
  return <aside class="reply-shortcuts" aria-label="快捷回复">
    {phrases?.slice(0,3).map(p=><button type="button" key={p.id} title={p.body} dir="auto"
      onClick={()=>{insert(fillPhrase(p.body,names));editor.current?.focus()}}>{p.body}</button>)}
    {phrases?.length>3&&<button type="button" title="输入 / 查找常用语" onClick={()=>{insert('/');editor.current?.focus()}}>全部 {phrases.length} 条 /</button>}
    {manage&&<button type="button" onClick={manage}>{phrases?.length?'管理常用语':'添加常用语'}</button>}
  </aside>
}

// A draft that only holds "/关键词" searches the account's own phrases. While the list is open,
// Enter never reaches the send action. Escape keeps the typed text as an ordinary draft.
export function usePhrasePicker({draft,phrases,names,enabled,insert,editor}){
  const typed=/^\/[^\n]*$/.test(draft)
  const [dismissed,dismiss]=useState(false)
  const [cursor,move]=useState({draft:'',index:0})
  const list=useRef()
  useLayoutEffect(()=>{if(!typed)dismiss(false)},[typed])
  const open=enabled&&typed&&!dismissed&&!!phrases?.length
  const query=draft.slice(1).trim().toLowerCase()
  const matches=useMemo(()=>open?phrases.filter(p=>p.body.toLowerCase().includes(query)):[],[open,phrases,query])
  const index=cursor.draft===draft?Math.min(cursor.index,matches.length-1):0
  useLayoutEffect(()=>{list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'})},[index,matches])
  function choose(phrase){
    dismiss(true)
    insert(fillPhrase(phrase.body,names))
    editor.current?.focus()
  }
  function keyDown(e){
    if(!open||e.isComposing||e.keyCode===229||e.altKey||e.shiftKey)return
    if(e.key==='Escape')dismiss(true)
    else if(e.key==='Enter'||e.key==='Tab'&&matches.length){
      if(matches[index]&&!e.repeat)choose(matches[index])
    }else if(matches.length&&(e.key==='ArrowDown'||e.key==='ArrowUp'))
      move({draft,index:(index+(e.key==='ArrowDown'?1:-1)+matches.length)%matches.length})
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  const view=open&&<div class="reply-picker">
    <div ref={list} role="listbox" id="reply-picker" aria-label="匹配的常用语">
      {matches.map((p,i)=><button type="button" role="option" tabIndex={-1} id={'reply-picker-'+p.id} key={p.id} dir="auto"
        aria-selected={i===index} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(p)}>{p.body}</button>)}
    </div>
    <small role="status">{matches.length?'↑ ↓ 选择 · 回车填入草稿，不会发送 · Esc 关闭':'没有匹配的常用语 · 按 Esc 后可发送原文'}</small>
  </div>
  return {view,keyDown,field:open?{'aria-controls':'reply-picker','aria-activedescendant':matches[index]?'reply-picker-'+matches[index].id:undefined}:{}}
}

// A platform edit can keep the same message ID. Bind the original shown in
// the composer to the preview, before the bridge seals it for submission.
export function checkPreparedQuote(preview,quoted){
  if(preview.unconfirmedAt)return // Reconciling an earlier send never sends a quote.
  const quote=preview.quote
  if(!quote&&!quoted)return
  if(!quote||!quoted||quote.text!==(quoted.text??quoted.body)||quote.outgoing!==quoted.outgoing||quote.sender!==quoted.sender)
    throw Error('引用原文已变化，未发送。请重新选择引用。')
}

export async function prepareReply(proof,sender,quoted){
  if(!sender)throw Error('请重新核对发件账号。')
  const preview=await call('send.prepare',{...proof,expectedSender:sender,allowReview:true})
  if(preview.sender!==sender||preview.account!==proof.account||preview.generation!==proof.generation||
    preview.phone!==proof.phone||preview.threadId!==(proof.threadId||0))
    throw Error('发件账号或收件人已变化，请重新核对。')
  checkPreparedQuote(preview,quoted)
  return preview
}

// Only a send action issues send.start. A poll can never submit another message.
async function begin({proof,preview},verified,confirmRepeat=false) {
  const args={...proof,operation:preview.operation,confirm:true}
  if(!preview.change)args.expectedSender=preview.sender
  if(preview.unconfirmedAt)return call('send.resolve',{...args,verified})
  if(preview.repeatAt)args.confirmRepeat=confirmRepeat
  return call(preview.change?'send.changeStart':'send.start',args)
}

async function follow({account,role},start,watch) {
  let status=start
  while(status.phase==='sending'){
    await new Promise(resolve=>setTimeout(resolve,220))
    if(watch&&!watch())return {phase:'unknown'}
    status=await call('send.poll',{account,role,ticket:start.ticket})
    if(watch)checkReceipt({account,role},start.ticket,status)
  }
  return status
}

export async function sendOnce(item,verified) {
  return follow(item.proof,await begin(item,verified))
}

// Keep the receipt watcher in the inbox, independent of the selected conversation.
// Only routing identifiers survive a switch. The bridge owns delivery and draft clearing.
export function useReplyTransfers({refresh,notify,direct},quotes) {
  const [pending,setPending]=useState([])
  const [coordinator]=useState(()=>direct?createSendCoordinator():null)
  const alive=useRef(true)
  useLayoutEffect(()=>{
    const stop=()=>{alive.current=false;coordinator?.lock()}
    if(direct)window.addEventListener('nexus-lock',stop)
    return ()=>{
      if(direct)window.removeEventListener('nexus-lock',stop)
      stop()
    }
  },[])
  async function submit(item,confirmRepeat) {
    const {threadId,account,customerId}=item.proof
    const name=item.proof.waiting?'待关联号码 · 尾号 '+item.proof.phone.slice(-4):item.preview.name
    const start=await begin(item,undefined,confirmRepeat)
    if(direct)checkReceipt(item.proof,item.preview.operation,start)
    const transfer={threadId,account,customerId,role:item.proof.role,phone:item.proof.phone,translated:!!item.proof.outgoingText}
    if(!alive.current)return
    setPending(list=>[...list,transfer])
    follow(item.proof,start,direct?()=>alive.current:null).catch(e=>({error:e.message})).then(result=>{
      if(!alive.current)return
      const sent=result.phase==='sent'
      if(sent&&threadId){quotes.delete(threadId);forwardSent(quotes,threadId,item.proof.role+'/'+account)}
      setPending(list=>list.filter(t=>t!==transfer))
      const outcome=sent?'已提交给平台，送达和已读以回执为准。':
        result.phase==='failed'?'未发出，草稿已保留。':'发送结果未确认，请先在手机核对，勿重复发送。'
      notify((item.proof.role==='third'?'三方 ':'助理 ')+account+' · '+name+'，'+outcome+(result.error||''),sent)
      refresh().catch(e=>notify(e.message))
    })
  }
  return {pending,submit,coordinator}
}

export function EnableReplies({connection,busy,close,submit,direct=false,media=false,upgrade=false,requireFiles=false,previewText=false,enterSends=false,error}) {
  const [checked,setChecked]=useState(false)
  const [files,setFiles]=useState(false)
  const title=upgrade?'开启附件发送':'开启在线回复'
  const textOnly=direct&&!requireFiles&&!upgrade&&!files
  const quick=textOnly&&previewText
  return <Modal title={title} close={()=>{if(!busy)close()}}>
    <div class="as-form chat-handoff">
      <p>{connection.role==='third'?'三方':'助理'} {connection.account} · <bdi>{connection.phone}</bdi> 会继续接收消息。{direct?
        connection.role==='third'?'本次连接仅可向接收范围内的已关联客户及有来信的待关联号码回复文字，并可回应、编辑和撤回已关联会话的消息，已读跟随消息设置。':'可回复本次接收范围内的客户和有来信的号码，不会自动建档。已读跟随消息设置。':
        '授权适用于本次连接范围内的私聊，包括待关联号码，'}锁定或断开后失效。</p>
      <p>{quick?'开启本次文字回复后会预览当前草稿。'+(enterSends?'已打开「回车直接发送」，之后按回车会立即发出。':'每条消息都要你确认才会发出。'):
        direct?'授权不会发送现有草稿。点击发送或按回车先预览，核对后再发送。':
        '授权不会发送现有草稿。点击发送或按回车直接发出，Shift + 回车换行。'}</p>
      {upgrade?<small>文字回复已开启。</small>:!textOnly&&<label><input type="checkbox" checked={checked} disabled={busy}
        onChange={e=>setChecked(e.currentTarget.checked)}/>允许本次连接逐条发送</label>}
      {direct&&media&&<>
        <label><input type="checkbox" checked={files} disabled={busy}
          onChange={e=>setFiles(e.currentTarget.checked)}/>允许本次连接发送附件</label>
        <small>{requireFiles?'开启后可选择、粘贴或拖入附件。':'不勾选则只开启文字回复。'}每条限 1 个附件，最大 8 MiB。说明仅发送原文。</small>
      </>}
      {error&&<small role="alert">{error}</small>}
      <div class="form-actions">
        <button class="btn" disabled={busy} onClick={close}>返回会话</button>
        <button class="btn primary" disabled={busy||!textOnly&&!upgrade&&!checked||requireFiles&&!files}
          onClick={()=>submit(direct&&media&&files)}>{quick?'开启本次回复并预览':textOnly?'确认开启本次文字回复':title}</button>
      </div>
    </div>
  </Modal>
}

export function OnlineSend({item,busy,close,manage,submit,children}) {
  const [checked,setChecked]=useState(false)
  const [verified,setVerified]=useState('')
  const [repeat,setRepeat]=useState(false)
  const {proof,preview,reason,outcome}=item
  const label=proof.role==='third'?'三方账号':'助理'
  const previous=preview?.unconfirmedAt
  // Only an ordinary direct text preview can use its final action as the
  // acknowledgment. A warning, repeat, file or phone reconciliation stays explicit.
  const simple=item.directText&&item.approval&&preview&&!previous&&!preview.repeatAt&&
    !preview.change&&!preview.filename&&!proof.expectedFile&&
    (!proof.outgoingText||!translationIssues(proof.expectedDraft,proof.outgoingText).length)
  return <Modal title={previous?'核对上次发送':'在线发送一条回复'} close={()=>{if(!busy)close()}}>
    <div class="as-form chat-handoff">
      {!preview?<><p role="status">{reason}</p>
        {item.approval?<small>请核对{label} {proof.account} 的登录状态和接收范围。再次预览前会保留草稿。</small>:
          <small>在「账号管理」为{label} {proof.account} 开启「在线连接」，核对账号和接收范围，勾选「允许逐条发送」。草稿会保留。</small>}
        <div class="form-actions">
          <button class="btn" onClick={close}>返回会话</button>
          <button class="btn primary" onClick={manage}>管理{label}</button>
        </div>
      </>:<>
        <dl class="chat-routing">
          <dt>发件人</dt><dd><span>{label} <bdi>{preview.account}</bdi></span> <bdi dir="ltr">{preview.sender}</bdi></dd>
          <dt>收件人</dt><dd><strong dir="auto">{preview.name}</strong> <bdi dir="ltr">{preview.phone}</bdi></dd>
        </dl>
        {preview.quote&&<div class="chat-quote" aria-label="引用原消息">
          <strong>{preview.quote.outgoing?'我':preview.name}</strong>{'\n'}{preview.quote.text}
        </div>}
        {item.approval&&<div class="direct-confirm">
          {proof.outgoingText&&<details><summary>核对原稿</summary><p dir="auto">{proof.expectedDraft}</p></details>}
          <strong>{previous?'上次提交内容':preview.filename?(preview.text?'发送附件和原文说明':'仅发送附件'):
            proof.outgoingText?'仅发送译文'+(item.language?' · '+item.language:''):'仅发送原文'}</strong>
        </div>}
        {preview.text&&<textarea rows="5" dir="auto" readOnly aria-label="待发送内容" value={preview.text}/>}
        {preview.filename&&<span class="chat-send-filename"><FileUp/> <bdi dir="auto">{preview.filename}</bdi> · {Math.ceil(preview.size/1024)} KiB</span>}
        {children}
        {preview.text&&/\.(wav|mp3|ogg)$/i.test(preview.filename)&&<small>附有文字的音频将按文件发送。</small>}
        {outcome?<p role="alert">{outcome}</p>:<>
          {previous&&<>
            <p>{previous} 的发送结果未知。请先查看发件手机上的这段对话，核对后仅登记结果。</p>
            <label><input type="radio" name="verified" disabled={busy} onChange={()=>{setVerified('sent');setChecked(false)}}/>
              手机显示已发出，清空这份草稿</label>
            <label><input type="radio" name="verified" disabled={busy} onChange={()=>{setVerified('failed');setChecked(false)}}/>
              手机确认未发出，保留草稿并解除重发限制</label>
          </>}
          {preview.repeatAt&&<div class="reply-repeat">
            <p role="alert">该{label}在 {preview.repeatAt.slice(11)} 已向这个号码发过相同内容。</p>
            <label><input type="checkbox" disabled={busy} checked={repeat}
              onChange={e=>setRepeat(e.currentTarget.checked)}/>我已核对聊天记录，仍需重复发送</label>
          </div>}
          {!simple&&<label><input type="checkbox" disabled={busy||previous&&!verified} checked={checked}
            onChange={e=>setChecked(e.currentTarget.checked)}/>我已核对发件账号、收件号码和内容</label>}
          <small role="status">{previous?'不确定时请保留草稿，稍后再核对。':busy?'正在向平台提交，请勿重复操作。':'确认后，这条回复将发给对方。送达及已读状态以平台回执为准。'}</small>
        </>}
        <div class="form-actions">
          <button class="btn" disabled={busy} onClick={close}>{outcome?'返回会话':'保留草稿'}</button>
          {!outcome&&<button class="btn primary" disabled={busy||!simple&&!checked||!!preview.repeatAt&&!repeat} onClick={()=>submit(verified,repeat)}>
            {!previous&&<Send/>}{previous?'登记结果':busy?'发送中…':'确认发送这一条'}
          </button>}
        </div>
      </>}
    </div>
  </Modal>
}
