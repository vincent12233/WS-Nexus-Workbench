// Wording for the line under a contact's name. A hidden or unknown state shows
// nothing: it is never presented as "offline".
const two=n=>String(n).padStart(2,'0')
export function seenLabel(seconds,now=new Date()){
  if(!Number.isSafeInteger(seconds)||seconds<=0)return ''
  const at=new Date(seconds*1000)
  const midnight=new Date(now.getFullYear(),now.getMonth(),now.getDate())
  const day=new Date(at.getFullYear(),at.getMonth(),at.getDate())
  const days=Math.round((midnight-day)/86400000)
  const time=two(at.getHours())+':'+two(at.getMinutes())
  const date=days<=0?'今天':days===1?'昨天':
    (at.getFullYear()===now.getFullYear()?'':at.getFullYear()+'年')+(at.getMonth()+1)+'月'+at.getDate()+'日'
  return '最后上线 '+date+' '+time
}

export function presenceLabel(row,now){
  if(row?.state==='typing')return '正在输入…'
  if(row?.state==='recording')return '正在录音…'
  if(row?.state==='online')return '在线'
  if(row?.state==='offline')return seenLabel(row.lastSeen,now)
  if(row?.state==='unnamed')return '对方状态暂不可用'
  return ''
}

// Names up to two people, like the phone does. Nobody is guessed: a member
// without a number is only counted.
export function roomLabel(row){
  if(row?.state==='unnamed')return '群成员状态暂不可用'
  const people=row?.state==='typing'&&Array.isArray(row.people)?row.people:[]
  if(!people.length)return ''
  const act=people.every(p=>p.voice)&&people.length===row.total?'正在录音…':'正在输入…'
  const names=people.map(p=>p.name||p.phone)
  return (row.total<=2&&names.every(Boolean)?names.join('、')+' ':row.total+' 位成员')+act
}
