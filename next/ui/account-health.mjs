import { receptionState } from './reception-state.mjs'

export const accountStatus=row=>row.revision&&!row.binding?'已撤权':!row.enabled?'已停用':row.scope==='none'?'暂停接收':'已启用'

// A locally enabled account is not necessarily receiving messages. During
// rebinding the connection poll can still refer to an older generation.
export function accountHealth(rows,connections,offline=false) {
  const devices=new Map(connections.rows.map(r=>[r.account,r]))
  const failures=new Map((connections.errors||[]).map(r=>[r.account,r]))
  return rows.map(row=>{
    const status=accountStatus(row)
    const enabled=status==='已启用'
    const monitor=row.role==='monitor'
    const matches=r=>r&&(r.role===row.role||monitor&&!r.role&&row.code==='')
    const device=devices.get(row.code),failure=failures.get(row.code)
    const live=!offline&&enabled&&matches(device)&&device.generation===row.generation?device:null
    const failed=!!(!offline&&enabled&&!live&&matches(failure))
    const connected=!!live&&live.phase!=='reconnecting'&&(monitor?!!live.started:['online','waiting','syncing'].includes(live.phase))
    const health=receptionState({rows:live?[live]:[],errors:failed?[failure]:[]})
    const reasons=[health.alert&&health.description,live?.readUnconfirmed>0&&!live.readIssue&&'回执未确认',
      live?.unresolvedLids>0&&'号码待识别'].filter(Boolean)
    return {row,status,enabled,connected,live,failed,issue:reasons.join('，'),attention:reasons.length>0,
      idle:!!(enabled&&row.binding&&row.scope==='all'&&!devices.has(row.code)),hasThreads:row.threads>0}
  })
}
