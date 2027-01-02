import { useEffect, useState } from 'preact/hooks'
import { Modal } from './modules.jsx'
import './room-receipts.css'

const moment=time=>Number(time.slice(5,7))+'月'+Number(time.slice(8,10))+'日 '+time.slice(11,16)

function People({title,rows,empty}){
  return <section class="receipt-people" aria-label={title}>
    <h3>{title} <span>{rows.length}</span></h3>
    {rows.length?<ul>{rows.map((p,i)=><li key={p.phone||i}>
      <span><strong>{p.name||p.phone||'未核实成员'}</strong>{p.name&&<small>{p.phone}</small>}</span>
      <span class="receipt-times">
        {p.read&&<time title={p.read}>已读 {moment(p.read)}</time>}
        {p.delivered&&<time title={p.delivered}>送达 {moment(p.delivered)}</time>}
      </span>
    </li>)}</ul>:<p>{empty}</p>}
  </section>
}

// A local record of the receipts that reached this computer. Opening it asks the phone for nothing.
export function RoomReceipts({request,message,close,children}){
  const [data,show]=useState(null)
  const [error,setError]=useState('')
  useEffect(()=>{
    let live=true,timer
    async function load(){
      try{
        const next=await request({op:'receipts',messageId:message.id})
        if(!live)return
        show(next);setError('')
      }catch(e){
        if(!live)return
        // The message can be recalled while its details are open.
        show(null);setError(e.message)
      }
      timer=setTimeout(load,3000)
    }
    load()
    return ()=>{live=false;clearTimeout(timer)}
  },[message.id])
  return <Modal title="消息详情" close={close}>
    <div class="as-form chat-actions receipt-details">
      {children}
      <small>发送于 {moment(message.time)}{data&&!data.read.length&&!data.delivered.length&&message.delivery&&' · '+message.delivery}</small>
      {error&&<p role="alert">{error}</p>}
      {!data&&!error&&<p role="status">正在读取…</p>}
      {data&&<>
        <People title="已读" rows={data.read} empty="还没有收到已读回执"/>
        <People title="已送达" rows={data.delivered} empty={data.read.length?'没有仅送达的成员':'还没有收到送达回执'}/>
        <small>只列出本机已收到回执的成员。其他成员状态未知，不代表未收到或未读。</small>
      </>}
    </div>
  </Modal>
}
