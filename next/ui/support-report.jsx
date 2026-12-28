import {useEffect,useState} from 'preact/hooks'
import {call} from './api.js'
import {Modal,downloadFile} from './modules.jsx'

// Both entry points use the same native allowlist. Never serialize the active
// account, search results or the conversation currently visible in the shell.
export function SupportReportButton(){
  const [open,show]=useState(false)
  const [text,preview]=useState('')
  const [error,warn]=useState('')
  useEffect(()=>{
    if(!open)return
    let current=true
    call('maintenance.supportReport').then(result=>{
      if(current)preview(result.text)
    }).catch(e=>{if(current)warn(e.message)})
    return ()=>{current=false}
  },[open])
  function close(){show(false);preview('');warn('')}
  return <>
    <button type="button" class="btn" onClick={()=>show(true)}>生成售后报告</button>
    {open&&<Modal title="售后报告预览" close={close} wide>
      <p class="mt-hint">报告包含系统版本、资源占用和所有已启用账号的匿名连接统计。仅在本机生成，保存后由你决定是否提供给售后。</p>
      {error?<p class="mt-error" role="alert">{error}</p>:text?
        <pre style={{whiteSpace:'pre-wrap',overflow:'auto',maxHeight:'45vh',lineHeight:1.7}}>{text}</pre>:
        <p role="status">正在读取本机状态…</p>}
      <div class="form-actions">
        <button type="button" class="btn" onClick={close}>返回</button>
        <button type="button" class="btn primary" disabled={!text} onClick={()=>
          downloadFile('WS-Nexus-售后诊断.txt','\uFEFF'+text,'text/plain;charset=utf-8')}>保存报告</button>
      </div>
    </Modal>}
  </>
}
