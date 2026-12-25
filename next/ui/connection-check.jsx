import {useEffect,useRef,useState} from 'preact/hooks'
import {Modal,downloadFile} from './modules.jsx'
import {call} from './api.js'

const expected=['连接组件与文件摘要','网络代理','WhatsApp 安全长连接']

export function ConnectionCheck({row,label,close}){
  const [data,setData]=useState(null)
  const [error,setError]=useState('')
  const [report,preview]=useState(false)
  const [round,again]=useState(0)
  const ticket=useRef('')
  useEffect(()=>{
    let live=true,timer
    setData(null);setError('');preview(false)
    async function poll(first){
      try{
        const next=await call('connection.'+(first?'start':'poll'),first?{account:row.code,role:row.role,generation:row.generation}:{ticket:ticket.current})
        if(!live){if(first)call('connection.stop',{ticket:next.ticket}).catch(()=>{});return}
        ticket.current=next.ticket
        setData(next)
        if(!next.done)timer=setTimeout(poll,300)
        else ticket.current=''
      }catch(e){if(live)setError(e.message)}
    }
    poll(true)
    return ()=>{
      live=false;clearTimeout(timer)
      if(ticket.current)call('connection.stop',{ticket:ticket.current}).catch(()=>{})
      ticket.current=''
    }
  },[round])
  const steps=data?.steps||[]
  const advice=steps.filter(s=>s.advice)
  return <Modal title={'连接自检 · '+label} close={close}>
    {report?<>
      <p>导出前请逐行核对。报告不含姓名、账号编号、号码、聊天内容、代理地址和密钥。</p>
      <pre class="check-report" tabIndex={0} aria-label="自检报告">{data.report}</pre>
      <div class="form-actions"><button class="btn" onClick={()=>preview(false)}>返回</button>
        <button class="btn primary" onClick={()=>downloadFile('WS-Nexus-连接自检.txt','\uFEFF'+data.report,'text/plain;charset=utf-8')}>导出这份报告</button></div>
    </>:<>
      <p>逐项检查这台电脑到 WhatsApp 的连接。不发送消息，不改变登录。</p>
      {error&&<p class="attention" role="alert">{error}</p>}
      <dl class="check-list" aria-label="自检结果">
        {steps.map(s=><div key={s.key} data-state={s.state}><dt>{s.name}{s.detail&&<small>{s.detail}</small>}</dt><dd>{s.result}</dd></div>)}
        {data&&!data.done&&expected.filter(name=>!steps.some(s=>s.name===name)).map(name=><div key={name}><dt>{name}</dt><dd>正在检查…</dd></div>)}
      </dl>
      {data?.done&&<div role="status"><h3>建议</h3>
        {advice.length?<ul class="check-advice">{advice.map(s=><li key={s.key}><b>{s.name}</b>　{s.advice}</li>)}</ul>:
          <p>未发现本机设置或网络问题。若仍收不到消息，请在手机「已关联设备」中核对这台电脑，必要时重新扫码。</p>}</div>}
      <div class="form-actions"><button class="btn" disabled={!data?.done} onClick={()=>preview(true)}>预览并导出报告</button>
        <button class="btn primary" disabled={!!data&&!data.done} onClick={()=>again(n=>n+1)}>重新检查</button></div>
    </>}
  </Modal>
}
