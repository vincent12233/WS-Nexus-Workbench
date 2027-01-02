import {useEffect,useLayoutEffect,useRef,useState} from 'preact/hooks'
import {call} from './api.js'
import {Modal} from './modules.jsx'
import {typedNumber} from './new-chat.mjs'
import './new-chat.css'

const label=role=>role==='third'?'三方':'助理'
export const canStartChat=row=>!!row&&row.background===true&&!row.autoRead&&!row.knownOnly&&!row.peer&&row.transport==='device'&&
  row.engine==='baileys'&&row.phase==='online'&&!row.archiveWaiting&&!!row.ticket&&!!row.phone

// WhatsApp is asked once about the one number, after an explicit click. Opening the chat sends nothing.
export function NewChat({role,rows,account:initial='',phone:given='',start,directory,opened,close}){
  const accounts=rows.filter(row=>row.role===role&&canStartChat(row))
  const [chosen,choose]=useState(initial)
  const [text,setText]=useState(given)
  const [busy,setBusy]=useState(false)
  const [note,setNote]=useState('')
  const row=accounts.find(a=>a.account===chosen)||(!chosen&&accounts.length===1?accounts[0]:null)
  const phone=typedNumber(text)
  const task=useRef(null),input=useRef(null)
  const ready=accounts.length>0
  // The field can appear after the dialog, once the account has finished its checks.
  useLayoutEffect(()=>{if(ready)input.current?.focus()},[ready])
  function stop(){
    const current=task.current
    task.current=null
    if(!current)return
    clearTimeout(current.timer)
    if(current.request)call('workbench.newChat',{request:current.request,cancel:true}).catch(()=>{})
  }
  function leave(){stop();close()}
  const leaving=useRef()
  leaving.current=leave
  useEffect(()=>{
    const lock=()=>leaving.current()
    window.addEventListener('nexus-lock',lock)
    return ()=>{window.removeEventListener('nexus-lock',lock);stop()}
  },[])
  // A reconnected account or a changed grant needs a new check.
  useLayoutEffect(()=>{
    if(!task.current)return
    stop();setBusy(false);setNote('账号连接已变化，请重新核实。')
  },[row?.ticket,row?.approval])
  function edit(change){
    stop();setBusy(false);setNote('');change()
  }
  async function ask(current){
    try{
      const result=await call('workbench.newChat',{...current.args,request:current.request})
      if(task.current!==current){
        if(result.request)call('workbench.newChat',{request:result.request,cancel:true}).catch(()=>{})
        return
      }
      if(result.request){
        current.request=result.request
        current.timer=setTimeout(()=>ask(current),220)
        return
      }
      task.current=null
      setBusy(false)
      if(result.missing)return setNote('此号码没有使用 WhatsApp，请核对号码和国家区号。')
      if(result.number){
        setText(result.number)
        return setNote('WhatsApp 登记的号码写法是 '+result.number+'，已替换。请核对后再点一次。')
      }
      close()
      opened({role,account:current.args.account,...result})
    }catch(e){
      if(task.current!==current)return
      task.current=null
      setBusy(false);setNote(e.message)
    }
  }
  // The click on a searched number already asked for the check, when only one account can make it.
  useEffect(()=>{if(start)submit()},[])
  function submit(e){
    e?.preventDefault()
    if(busy||!row)return
    if(!phone)return setNote('请输入 + 和国家区号，再输入完整号码。')
    setBusy(true);setNote('')
    const current=task.current={args:{role,account:row.account,phone,generation:row.generation,connection:row.ticket,approval:row.approval}}
    ask(current)
  }
  return <Modal title="发起新聊天" close={leave}>
    <form class="new-chat" onSubmit={submit}>
      {!ready?<p role="status">请先连接{label(role)}账号，等待归档核对完成后再发起聊天。</p>:<>
        {accounts.length>1||chosen&&!row?<label class="field">使用账号<select value={row?.account||''} disabled={busy}
          onChange={e=>{const code=e.currentTarget.value;edit(()=>choose(code))}}>
          <option value="">请选择{label(role)}</option>
          {accounts.map(a=><option key={a.account} value={a.account}>{label(role)} {a.account} · {a.phone}</option>)}
        </select></label>:<div>使用{label(role)} {row.account}（<bdi dir="ltr">{row.phone}</bdi>）</div>}
        <label class="field">对方号码<input type="tel" dir="ltr" ref={input} autoComplete="off" maxLength={40} placeholder="+44 7700 900123" value={text}
          onInput={e=>{const value=e.currentTarget.value;edit(()=>setText(value))}}/></label>
        <small>请输入国家区号。点击后会向 WhatsApp 核实这一个号码，不会发送消息，也不会建立客户档案。请只联系同意接收消息的人。</small>
        {note&&<p role="alert">{note}</p>}
      </>}
      <div class="form-actions">
        {directory&&<button type="button" class="btn" onClick={()=>{leave();directory()}}>从通讯录选择</button>}
        <button class="btn primary" disabled={busy||!row||!text.trim()}>{busy?'正在核实…':'核实并打开聊天'}</button>
      </div>
    </form>
  </Modal>
}
