import {useEffect,useState} from 'preact/hooks'
import {call} from './api.js'
import {Modal,downloadFile} from './modules.jsx'

const labels={thread:'私聊',room:'群聊',waiting:'待关联'}
const keyFor=({kind,target,account,peer})=>({kind,target,account,peer})

export function ChromeHistory({initial,close,notify}) {
  const [selection,select]=useState(initial)
  const [query,search]=useState('')
  const [offset,page]=useState(0)
  const [result,show]=useState(null)
  const [error,warn]=useState('')
  function load(next){show(null);select(next);page(0)}
  useEffect(()=>{
    let live=true
    warn('');show(null)
    const timer=setTimeout(()=>call('chrome.history',{...selection,query,offset})
      .then(value=>{if(live)show(value)}).catch(e=>{if(live)warn(e.message)}),query?180:0)
    return ()=>{live=false;clearTimeout(timer)}
  },[query,selection,offset])
  async function download(id){
    try{
      const {data,filename}=await call('chrome.history',{...selection,file:id})
      downloadFile(filename,Uint8Array.from(atob(data),c=>c.charCodeAt(0)),'application/octet-stream')
    }catch(e){notify(e.message)}
  }
  const info=result?.info
  return <Modal wide title="本地历史 · 只读" close={close}>
    <div class="cwx-history">
      <small>这里只显示本机已保存的内容。查看不会回传已读，也不会重新发送草稿。</small>
      {selection?.kind?<button class="link" onClick={()=>load(null)}>← 返回全部会话</button>:
        <input class="control" type="search" placeholder="搜索姓名、号码、群名或账号" maxLength={80} value={query}
          onInput={e=>{search(e.currentTarget.value);page(0)}}/>}
      {error?<p role="alert">{error}</p>:!result?<p role="status">正在读取…</p>:info?<div>
        <strong>{info.title} · {info.account}</strong>
        {info.uncertain&&<p role="alert">存在未确认的历史发送，请先在手机上核对。</p>}
        {(info.draft||info.draftFile)&&<p class="cwx-draft">原草稿　{info.draft} {info.draftFile}</p>}
        {result.messages.map(m=><article key={m.id}>
          <small>{m.outgoing?'我':m.sender||info.title} · {m.stamp}</small>
          {m.change&&<small>{m.change==='revoke'?'消息已撤回':'消息已编辑'}{m.preserved?' · 以下为本机保留的原始记录':''}</small>}
          <p>{m.body}</p>
          {m.filename&&<button class="link" onClick={()=>download(m.id)}>保存附件 · {m.filename}</button>}
        </article>)}
        {!result.messages.length&&<p>没有消息记录</p>}
      </div>:<div>
        {result.rows.map(r=><button class="row" key={JSON.stringify(keyFor(r))} onClick={()=>load(keyFor(r))}>
          <strong>{r.title}</strong><small>{labels[r.kind]} · {r.account}　{r.draft?'有草稿　':''}{r.uncertain?'发送待核对　':''}{r.stamp}</small>
        </button>)}
        {!result.rows.length&&<p>暂无本地记录</p>}
      </div>}
      {(offset>0||result?.more)&&<div class="mt-actions">
        <button class="btn" disabled={!offset} onClick={()=>page(offset-50)}>上一页</button>
        <span>第 {offset/50+1} 页</span>
        <button class="btn" disabled={!result?.more} onClick={()=>page(offset+50)}>{info?'更早的记录':'下一页'}</button>
      </div>}
    </div>
  </Modal>
}
