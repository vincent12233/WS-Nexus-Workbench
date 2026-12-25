import {useLayoutEffect,useRef,useState} from 'preact/hooks'
import {call} from './api.js'
import {avatarUrl} from './data.js'

export const waitLabel=n=>n<1?'刚刚':n<60?n+' 分钟':Math.floor(n/60)+' 小时'+(n%60?' '+n%60+' 分钟':'')
export const overdue=minutes=>minutes>=15
export const deliveryIssues={unconfirmed:'发送待确认，请先核对手机',failed:'发送失败'}

// One page of an inbox column, longest wait first.
export async function loadWaiting({role,account,query},offset){
  const data=await call('assistant.replyQueue',{role,account,query,offset,details:true,chats:true})
  return {rows:data.rows.map(row=>({...row,avatar:avatarUrl(row.avatar)})),counts:data.counts,
    more:offset+data.rows.length<data.total}
}

// Messages can stop while the phone has already replied. Name the accounts
// whose list may be behind instead of hiding customers who still wait.
export function disconnected(counts,connections,role,account){
  const live=new Set((connections?.rows||[]).filter(r=>r.role===role&&['online','syncing','waiting'].includes(r.phase)).map(r=>r.account))
  return counts.filter(c=>c.role===role&&(!account||c.account===account)&&!live.has(c.account)).map(c=>c.account)
}

// Total for both private channels. It ages every minute, and follows changes
// at most once per three seconds while history is still arriving.
export function useWaitingReplies(enabled,stamp){
  const [counts,save]=useState([])
  const last=useRef(-Infinity)
  useLayoutEffect(()=>{
    if(!enabled){save([]);return}
    let live=true,timer
    async function read(){
      clearTimeout(timer)
      if(!document.hidden){
        last.current=performance.now()
        try{
          const data=await call('assistant.replyQueue',{role:'all'})
          if(live)save(data.counts)
        }catch{ /* Keep the previous total. The column reports a failed read. */ }
      }
      if(live)timer=setTimeout(read,60000)
    }
    const resume=()=>{if(!document.hidden)read()}
    document.addEventListener('visibilitychange',resume)
    timer=setTimeout(read,Math.max(0,last.current+3000-performance.now()))
    return ()=>{live=false;clearTimeout(timer);document.removeEventListener('visibilitychange',resume)}
  },[enabled,stamp])
  return {roles:new Set(counts.map(c=>c.role)),total:counts.reduce((n,c)=>n+c.count,0),oldest:Math.max(0,...counts.map(c=>c.minutes))}
}

export function WaitingTotal({replies,show}){
  if(!replies?.total)return null
  const wait=waitLabel(replies.oldest)
  return <button class="live-waiting" data-late={overdue(replies.oldest)} title="助理与三方私聊 · 近 24 小时"
    aria-label={'查看待回复 '+replies.total+' 个会话，最久 '+wait} onClick={show}>
    待回复 <b>{replies.total}</b><span>· 最久 {wait}</span></button>
}

export function WaitingChip({row}){
  return <span class="live-wait" data-late={overdue(row.minutes)||!!row.replyIssue}
    title={(row.messages>1?row.messages+' 条未回复 · ':'')+(row.replyIssue?deliveryIssues[row.replyIssue]+' · ':'')+'已等 '+waitLabel(row.minutes)}>
    {row.replyIssue&&(row.replyIssue==='failed'?'发送失败 · ':'待确认 · ')}已等 {waitLabel(row.minutes)}</span>
}
