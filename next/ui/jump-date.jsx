import { useEffect, useRef, useState } from 'preact/hooks'
import './jump-date.css'

const pad=n=>String(n).padStart(2,'0')
const today=()=>{const now=new Date();return now.getFullYear()+'-'+pad(now.getMonth()+1)+'-'+pad(now.getDate())}
const label=day=>day.slice(0,4)+'年'+Number(day.slice(5,7))+'月'+Number(day.slice(8,10))+'日'

// A typed date passes through other valid dates, so the jump waits for Enter or the button.
export function JumpDate({find,jump,notify,disabled}){
  const [day,setDay]=useState('')
  const [busy,setBusy]=useState(false)
  const alive=useRef(true)
  useEffect(()=>()=>{alive.current=false},[])
  async function submit(e){
    e.preventDefault()
    if(busy||disabled||!day)return
    setBusy(true)
    try{
      const found=await find(day)
      if(!alive.current)return
      if(!found.id)return notify('此会话还没有消息。')
      jump(found)
      if(found.day!==day)notify(label(day)+'没有消息，已跳到'+(found.day>day?'之后最近的':'最后一条消息所在的')+label(found.day)+'。',true)
    }catch(error){if(alive.current)notify(error.message)}
    finally{if(alive.current)setBusy(false)}
  }
  return <form class="jump-date" onSubmit={submit}>
    <input class="control" type="date" aria-label="跳到日期" title="跳到这一天的第一条消息" min="2009-01-01" max={today()} required
      value={day} onInput={e=>setDay(e.currentTarget.value)}/>
    <button class="link" disabled={!day||busy||disabled}>跳到这天</button>
  </form>
}
