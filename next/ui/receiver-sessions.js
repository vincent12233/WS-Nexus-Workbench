// Background capture authorization is separate from the browser session.
export const receiverOnly=r=>['third','support','vip','monitor'].includes(r.role)&&r.enabled&&r.binding&&
  r.scope==='all'&&!r.deleted&&r.phoneTail&&(r.transport==='device'||r.role!=='third')
export async function resumeReceiver(send,row,engine){
  const monitor=row.role==='monitor'
  const {started}=await send(monitor?'groupSync.resume':'device.resume',{
    account:row.code,generation:row.generation,...(row.role==='assistant'?{}:{role:row.role}),
    ...(engine?{engine}:{})
  })
  return started
}
