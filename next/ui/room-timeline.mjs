// Group events sit between messages by time. They are lines, never messages.
export function roomTimeline(messages,notices=[]){
  const rest=notices.map(n=>({...n,notice:true})),rows=[]
  for(const m of messages){
    while(rest.length&&rest[0].time<=m.time)rows.push(rest.shift())
    rows.push(m)
  }
  return rows.concat(rest)
}

export const memberLabel=person=>person.me?'你':person.name||person.phone||'未核实成员'

const settings={
  description:'修改了群简介',announcement:'设为仅管理员可发言',not_announcement:'允许所有成员发言',
  locked:'设为仅管理员可修改群资料',unlocked:'允许所有成员修改群资料'
}

export function noticeText({kind,actor,people=[],total=0,text=''}){
  const who=actor?memberLabel(actor):''
  const names=people.slice(0,5).map(memberLabel).join('、')
  const list=names+(total>Math.min(people.length,5)?' 等 '+total+' 人':'')
  switch(kind){
    case 'add':return who?who+' 添加了 '+list:list+' 加入了群聊'
    case 'join':return list+' 加入了群聊'
    case 'leave':return list+' 退出了群聊'
    case 'remove':return who?who+' 移除了 '+list:list+' 已被移出群聊'
    case 'promote':return who?who+' 将 '+list+' 设为管理员':list+' 已成为管理员'
    case 'demote':return who?who+' 取消了 '+list+' 的管理员身份':list+' 不再是管理员'
    case 'subject':return (who||'管理员')+' 将群名改为「'+text+'」'
    default:return (who||'管理员')+' '+settings[kind]
  }
}

// Split a text at the numbers it really addresses. Other "@1234" stays as written.
export function mentionParts(text,mentions){
  if(!mentions?.length)return [text]
  const known=new Map(mentions.map(m=>[m.token,m])),parts=[]
  let from=0
  for(const match of text.matchAll(/(?<![A-Za-z0-9_@.])@(\d{1,22})(?!\d)/g)){
    const person=known.get(match[1])
    if(!person)continue
    if(match.index>from)parts.push(text.slice(from,match.index))
    parts.push({label:'@'+(person.me?'我':memberLabel(person)),me:!!person.me,title:person.phone||''})
    from=match.index+match[0].length
  }
  if(from<text.length)parts.push(text.slice(from))
  return parts
}

// The "@word" that the cursor is in. Chinese text needs no space before it, but an
// address such as a@b does not start one.
export function typedMention(text,cursor){
  const match=/(^|[^A-Za-z0-9_@.])@([^\s@]{0,30})$/.exec(text.slice(0,cursor))
  return match?{start:cursor-match[2].length-1,query:match[2]}:null
}

export function matchMembers(members,query){
  const term=query.toLowerCase(),digits=query.replace(/^\+/,'')
  return members.filter(m=>!term||(m.name||'').toLowerCase().includes(term)||
    /^\d+$/.test(digits)&&m.phone.includes(digits)).slice(0,50)
}
