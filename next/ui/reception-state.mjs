// No account numbers or exception text in the global bar. A channel summary
// should never report another channel's interrupted session as its own.
export function receptionState(connections,role){
  const matches=row=>!role||role===row.role
  const rows=(connections?.rows||[]).filter(matches)
  const stopped=(connections?.errors||[]).filter(matches).length
  const total=rows.length+stopped
  const reasons=[
    ['已停止',stopped],
    ['重连中',rows.filter(r=>r.phase==='reconnecting').length],
    ['事件中断',rows.filter(r=>r.events&&['unavailable','retrying'].includes(r.eventStatus)).length],
    ['核对归档',rows.filter(r=>r.archiveWaiting).length],
    ['名册不全',rows.filter(r=>r.failedRosters>0||r.partialRosters>0).length],
    ['历史缺口',rows.filter(r=>r.historyGap||r.historyMissingNumbers||r.historyNumberConflict).length],
    ['回执待查',rows.filter(r=>r.readIssue).length],
    ['附件待查',rows.filter(r=>r.mediaIssues>0).length]
  ]
  const issues=reasons.filter(([,count])=>count>0)
  const describe=([label,count])=>total===1?label:count+' 个'+label
  if(issues.length)return {alert:true,label:describe(issues[0]),description:issues.map(describe).join('，')}
  if(rows.some(r=>r.recovering))return {alert:false,label:'补收中',description:'正在断线补收'}
  return {alert:false,label:'',description:''}
}
