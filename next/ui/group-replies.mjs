export const reasonLabel={mention:'@我',quote:'引用我',manual:'手动标记'}
export const taskAge=minutes=>minutes>=60?'紧急':minutes>=15?'超时':''
export const taskKey=r=>[r.role,r.account,r.generation,r.id,r.messageId].join('/')

export function groupRow(row){
  return {...row,groupTask:true,name:row.title||row.name,preview:row.text,last:row.time,minutes:row.ageMinutes}
}

export function groupMutation({role,account,id,generation,messageId,version=0},op,owner){
  return {op,role,account,id,generation,messageId,version,...(op==='assign'?{owner:owner.trim()}:{})}
}

// Private rows count conversations within 24 hours. Each unresolved group
// question is its own item, even when another member has spoken since.
export function mergeWaiting(personal,groups={}){
  const tasks=groups.counts||[]
  const counts=[...(personal.counts||[]),...tasks]
  const sum=items=>items.reduce((n,c)=>n+c.count,0)
  const priority=r=>r.minutes>=60?2:r.minutes>=15?1:0
  const rows=[...(personal.rows||[]),...(groups.rows||[]).map(groupRow)]
    .sort((a,b)=>priority(b)-priority(a)||Number(b.role==='vip')-Number(a.role==='vip')||b.minutes-a.minutes)
  return {rows,counts,total:sum(counts),groupTotal:sum(tasks),groupLate:tasks.reduce((n,c)=>n+c.overdue,0)}
}
