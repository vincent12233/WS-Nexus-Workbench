import {useState} from 'preact/hooks'
import {Modal} from './modules.jsx'
import {call,trial} from './api.js'
import {typeAtCursor} from './emoji.jsx'
import {formatMessage,textParts,wrapSelection} from './message-format.mjs'
import './message-text.css'

const tags={bold:'strong',italic:'em',strike:'s'}

// Shows where a link really leads first. Opening it is a second click each time, and the core reads
// the address from the saved message again instead of taking it from here.
function LinkDetails({link,source,close,notify}){
  const [copied,setCopied]=useState('')
  const [busy,setBusy]=useState(false)
  const opens=link.opens&&!!source&&!trial
  async function browse(){
    setBusy(true)
    try{await call('message.openLink',{...source,text:link.text,host:link.host,confirm:true});close()}
    catch(e){setCopied(e.message);setBusy(false)}
  }
  async function copy(){
    try{await navigator.clipboard.writeText(link.href);close();notify('已复制链接',true)}
    catch{setCopied('无法访问剪贴板，请选中网址后复制。')}
  }
  return <Modal title="链接" close={close}>
    <div class="as-form link-details">
      <p>网站 <strong dir="ltr">{link.host}</strong></p>
      <div class="as-preview" dir="ltr">{link.href}</div>
      {link.disguised&&<p role="alert">网站名称含有其他文字的字母，可能在仿冒别的网站。</p>}
      <small>{opens?'请先核对网站，再在系统浏览器打开。':link.opens?'请先核对网站，再复制到浏览器打开。':'此网址只能复制，请先核对网站。'}不要在陌生网站填写密码或验证码。</small>
      {copied&&<small role="alert">{copied}</small>}
      <div class="form-actions"><button type="button" class={opens?'btn':'btn primary'} onClick={copy}>复制链接</button>
        {opens&&<button type="button" class="btn primary" disabled={busy} onClick={browse}>在浏览器打开</button>}</div>
    </div>
  </Modal>
}

/** Text of a bubble with the marks of the phone. `mark` draws one piece of plain text, such as a search hit. */
export function MessageText({text,find='',mark=part=>part,source,notify}){
  const [link,open]=useState(null)
  const blocks=formatMessage(text)
  const hit=part=>part.toLowerCase().includes(find.toLowerCase())
  // A search can match the marks themselves. Then the text is shown as it was written.
  if(!blocks||find&&hit(text)&&!blocks.some(b=>textParts(b.nodes).some(hit)))return mark(text)
  const draw=nodes=>nodes.map((node,i)=>{
    if(typeof node==='string')return <span key={i}>{mark(node)}</span>
    if(node.type==='code')return <code key={i}>{mark(node.text)}</code>
    if(node.type==='link')return <button key={i} type="button" class="message-link" title={node.href}
      onClick={e=>{e.stopPropagation();open(node)}}>{mark(node.text)}</button>
    const Tag=tags[node.type]
    return <Tag key={i}>{draw(node.nodes)}</Tag>
  })
  return <>
    {blocks.map((b,i)=>b.type==='text'?blocks.length===1?draw(b.nodes):<div key={i}>{draw(b.nodes)}{!b.nodes.length&&<br/>}</div>:
      b.type==='quote'?<blockquote key={i}>{draw(b.nodes)}</blockquote>:
      <div key={i} class="message-item"><span>{b.mark}</span><div>{draw(b.nodes)}</div></div>)}
    {link&&<LinkDetails link={link} source={source} notify={notify} close={()=>open(null)}/>}
  </>
}

// Ctrl+B, Ctrl+I and Ctrl+Shift+X mark the selected words of a reply. Without a selection
// the keys keep their usual meaning in the workbench.
export function formatDraft(e){
  const field=e.target
  if(e.isComposing||!(e.ctrlKey||e.metaKey)||e.altKey||field.readOnly||field.disabled||!field.matches?.('textarea[data-chat-draft]'))return
  const mark=e.shiftKey?{x:'~'}[e.key.toLowerCase()]:{b:'*',i:'_'}[e.key.toLowerCase()]
  const change=mark&&wrapSelection(field.value,field.selectionStart,field.selectionEnd,mark)
  if(!change||field.value.length-(change.end-change.start)+change.text.length>field.maxLength)return
  e.preventDefault()
  field.setSelectionRange(change.start,change.end)
  typeAtCursor(field,change.text)
  field.setSelectionRange(change.start,change.start+change.text.length)
}
