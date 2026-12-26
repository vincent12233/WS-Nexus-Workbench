import {useLayoutEffect,useRef,useState} from 'preact/hooks'
import {call} from './api.js'
import {avatarUrl} from './data.js'
import {mergeWaiting,taskAge} from './group-replies.mjs'

export const waitLabel=n=>n>=1440?Math.floor(n/1440)+' 天 '+Math.floor(n%1440/60)+' 小时':n<1?'刚刚':n<60?n+' 分钟':Math.floor(n/60)+' 小时'+(n%60?' '+n%60+' 分钟':'')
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

// All four channels. The queue ages every minute, and follows changes
// at most once per three seconds while history is still arriving.
function useQueue(enabled,stamp,args,idle){
  const [state,save]=useState({})
  const last=useRef(-Infinity)
  useLayoutEffect(()=>{
    if(!enabled){idle?.(save);return}
    let live=true,timer
    async function read(){
      clearTimeout(timer)
      if(!document.hidden){
        last.current=performance.now()
        try{
          const [privateQueue,groups]=await Promise.allSettled([
            call('assistant.replyQueue',{role:'all',...args}),
            call('assistant.groupReplies',{limit:args?4:0})
          ])
          if(!live)return
          if(privateQueue.status==='rejected'&&groups.status==='rejected')throw privateQueue.reason
          save({data:mergeWaiting(privateQueue.value||{},groups.value),
            error:privateQueue.reason?.message||groups.reason?.message})
        }catch(e){
          // Keep the previous figures. Each view decides how to report this.
          if(live)save(old=>({...old,error:e.message}))
        }
      }
      if(live)timer=setTimeout(read,60000)
    }
    const resume=()=>{if(!document.hidden)read()}
    document.addEventListener('visibilitychange',resume)
    timer=setTimeout(read,Math.max(0,last.current+3000-performance.now()))
    return ()=>{live=false;clearTimeout(timer);document.removeEventListener('visibilitychange',resume)}
  },[enabled,stamp])
  return state
}

const clear=save=>save({})
export function useWaitingReplies(enabled,stamp){
  const {data,error}=useQueue(enabled,stamp,null,clear)
  const counts=data?.counts||[]
  return {...data,error,roles:new Set(counts.map(c=>c.role)),oldest:Math.max(0,...counts.map(c=>c.minutes))}
}

export function WaitingTotal({replies,show}){
  if(!replies?.total)return replies?.error?<button class="live-waiting" data-late="true" title={replies.error} onClick={show}>待回复读取异常</button>:null
  const wait=waitLabel(replies.oldest)
  const reminder=replies.groupLate?'群聊超时 '+replies.groupLate:replies.groupTotal&&!replies.oldest?'群聊 '+replies.groupTotal:'最久 '+wait
  return <button class="live-waiting" data-late={overdue(replies.oldest)} title={replies.error||'私聊统计近 24 小时，群聊保留至处理完成'}
    aria-label={'查看待回复 '+replies.total+' 项，最久 '+wait} onClick={show}>
    待回复 <b>{replies.total}</b><span>· {reminder}</span>{replies.error&&'（部分）'}</button>
}

export function WaitingChip({row}){
  if(row.groupTask){
    const level=taskAge(row.minutes)
    return <span class="live-wait" data-late={!row.done&&!!level} title={row.done?'已处理':'已等 '+waitLabel(row.minutes)}>
      {row.done?'已处理':!row.minutes?'刚刚':(level||'已等')+' '+waitLabel(row.minutes)}
    </span>
  }
  return <span class="live-wait" data-late={overdue(row.minutes)||!!row.replyIssue}
    title={(row.messages>1?row.messages+' 条未回复 · ':'')+(row.replyIssue?deliveryIssues[row.replyIssue]+' · ':'')+'已等 '+waitLabel(row.minutes)}>
    {row.replyIssue&&(row.replyIssue==='failed'?'发送失败 · ':'待确认 · ')}已等 {waitLabel(row.minutes)}</span>
}

// The overview also names the customers who have waited longest. It keeps the
// last list while another page is open, so returning does not move the page.
const withRows={details:true,chats:true}
export function useWaitingList(enabled,stamp){
  const {data,error}=useQueue(enabled,stamp,withRows)
  return {error,ready:!!data,total:data?.total||0,groupTotal:data?.groupTotal||0,counts:data?.counts||[],
    oldest:Math.max(0,...(data?.counts||[]).map(c=>c.minutes)),
    rows:(data?.rows||[]).slice(0,4).map(row=>row.groupTask?row:{...row,avatar:avatarUrl(row.avatar)})}
}
