const current=['waiting','connections','trend','inbox','events','agenda','summary']
const former='trend,connections,inbox,events,agenda,summary'

// Card orders saved before the waiting list existed gain it at the top. An
// untouched former default becomes the current default.
export function homeCards(saved){
  const cards=(saved||[]).filter(key=>current.includes(key))
  if(!cards.length||cards.join()===former)return [...current]
  return cards.includes('waiting')?cards:['waiting',...cards]
}

export const scopeKey=({role,account})=>role+':'+account

// Live counts cover all authorized rows, whereas the home preview is capped.
// The offline demo already has its entire list in memory.
export function queueScopes(counts,demoRows){
  if(!demoRows)return counts.filter(c=>c.count>0)
  const byAccount=new Map()
  for(const {role,account} of demoRows){
    const key=scopeKey({role,account})
    if(!byAccount.has(key))byAccount.set(key,{role,account,count:0})
    byAccount.get(key).count++
  }
  return [...byAccount.values()]
}

export function trendScale(rows,visible){
  const peak=Math.max(1,...rows.flatMap(row=>visible.map(key=>row[key])))
  const step=Math.ceil(peak/3)
  const unit=10**Math.floor(Math.log10(step))
  const sum=key=>rows.reduce((n,row)=>n+row[key],0)
  return {created:sum('created'),enriched:sum('enriched'),tick:Math.ceil(step/unit)*unit}
}
