import {taskKey} from './group-replies.mjs'

// Phone numbers pasted from address books can contain full-width digits,
// non-breaking spaces and typographic dashes. Keep literal name searches intact.
export function privateSearchTerm(input){
  const text=input.trim()
  const number=text.replace(/[＋０-９]/g,c=>c.normalize('NFKC')).replace(/[\s().（）．－\u2010-\u2015\u2212-]/g,'')
  return /^\+?\d+$/.test(number)?number:text
}

export const rowKey=row=>row.groupTask?taskKey(row):[row.account,row.local?'local':row.unlinked?'waiting':'thread',row.unlinked?row.phone:row.threadId||row.id].join('/')
export const feedKey=row=>row.role+'/'+rowKey(row)

// Merge pages in deterministic channel order. Fetch another page only when
// that source has actually been consumed. Offsets belong to one refresh only.
export async function unifiedFeed(roles,read,limit,waiting,live,pinFirst=false){
  const sources=roles.map(scope=>({...(typeof scope==='string'?{role:scope}:scope),
    cursor:[0,0,0],rows:[],index:0,more:true}))
  const rows=[],seen=new Set()
  async function refill(s){
    try{
      const page=await read(s.role,s.cursor,s.account)
      if(s.account&&page.rows.some(row=>row.account!==s.account||row.role&&row.role!==s.role))
        throw Error('账号范围已变化，请重新打开分组。')
      s.rows=page.rows
      s.index=0
      s.more=!!page.more&&!!s.rows.length
      s.cursor=page.next||[s.cursor[0]+s.rows.length,0]
      if(page.accounts)s.accounts=page.accounts
    }catch(error){
      s.error=error.message||'暂时无法更新'
      s.more=false
    }
  }
  function precedes(a,b){
    if(pinFirst&&!!a.pinned!==!!b.pinned)return !!a.pinned
    if(waiting&&a.minutes!==b.minutes)return (a.minutes||0)>(b.minutes||0)
    return (a.last||'')>(b.last||'')
  }
  while(rows.length<limit&&live()){
    const empty=sources.filter(s=>s.more&&s.index===s.rows.length)
    if(empty.length)await Promise.all(empty.map(refill))
    let head
    for(const s of sources){
      if(s.index<s.rows.length&&(!head||precedes(s.rows[s.index],head.rows[head.index])))head=s
    }
    if(!head)break
    const item={...head.rows[head.index++],role:head.role}
    const key=feedKey(item)
    if(!seen.has(key)){seen.add(key);rows.push(item)}
  }
  return {rows,more:sources.some(s=>s.more||s.index<s.rows.length),
    errors:sources.filter(s=>s.error).map(({role,error})=>({role,error})),
    accounts:sources.flatMap(s=>(s.accounts||[]).map(a=>({role:s.role,code:a.code})))}
}
