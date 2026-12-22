const gap=r=>r.historyGap||r.historyMissingNumbers||r.historyNumberConflict
export const syncingHistory=r=>r.historyQueued>0||['requested','accepted','receiving','retrying'].includes(r.historySync)
const reviewHistory=r=>r.historySync!=='scheduled'&&!gap(r)&&(r.canRetryArchive||r.historySync==='unsupported')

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
    ['群消息待核对',rows.filter(r=>r.groupGap).length],
    ['群接收待核对',rows.filter(r=>!r.groupGap&&r.notice&&['support','vip'].includes(r.role)).length],
    ['未选群',rows.filter(r=>r.catalogReady&&r.watching?.length===0&&!r.notice&&!r.groupGap).length],
    ['名册不全',rows.filter(r=>r.failedRosters>0||r.partialRosters>0).length],
    ['历史缺口',rows.filter(gap).length],
    ['历史需核对',rows.filter(reviewHistory).length],
    ['回执待查',rows.filter(r=>r.readIssue).length],
    ['附件待查',rows.filter(r=>r.mediaIssues>0).length]
  ]
  const issues=reasons.filter(([,count])=>count>0)
  const describe=([label,count])=>total===1?label:count+' 个'+label
  if(issues.length)return {alert:true,label:describe(issues[0]),description:issues.map(describe).join('，')}
  if(rows.some(r=>r.recovering))return {alert:false,label:'补收中',description:'正在断线补收'}
  if(rows.some(syncingHistory))return {alert:false,label:'同步历史中',description:'正在接收手机历史，新消息可同时到达'}
  if(rows.some(r=>r.historySync==='scheduled'))return {alert:false,label:'历史待补收',description:'已安排自动补收手机历史'}
  return {alert:false,label:'',description:''}
}
