import {useEffect,useMemo,useState} from 'preact/hooks'
import {call} from './api.js'
import {SearchInput} from './search-input.jsx'
import {RotateCcw,Search} from './icons.js'
import {GroupPicture} from './group-picture.jsx'
import {boxNames} from './data.js'
import './group-info.css'

const roleNames={owner:'群主',admin:'管理员',member:'成员'}
function roleName(role){return roleNames[role]||'未返回'}
function when(epoch){
  if(!epoch)return ''
  return new Date(epoch*1000).toLocaleString('zh-CN',{dateStyle:'medium',timeStyle:'short'})
}
function duration(seconds){
  if(!Number.isInteger(seconds)||seconds<=0)return '关闭'
  const units=[[31536000,'年'],[604800,'周'],[86400,'天'],[3600,'小时'],[60,'分钟'],[1,'秒']]
  for(const [value,label] of units)if(seconds%value===0)return (seconds/value)+' '+label
  return seconds+' 秒'
}
function switchText(value,on,off){return value===null||value===undefined?'未知':value?on:off}

const order={owner:0,admin:1,member:2}
const pageSize=100
function matches(member,term){
  const q=term.normalize('NFKC').trim().toLowerCase().replace(/^@/,'')
  if(!q)return true
  const digits=/^[+\d\s().\p{Pd}]+$/u.test(q)?q.replace(/\D/g,''):''
  return [member.name,member.username].some(v=>v.normalize('NFKC').toLowerCase().includes(q))||
    !!digits&&member.phone.includes(digits)
}
function person(p){
  return p.name||p.phone||(p.username?'@'+p.username:'')
}

function People({members,complete}){
  const [query,search]=useState('')
  const [filter,choose]=useState('')
  const [offset,turn]=useState(0)
  const rows=useMemo(()=>members.filter(m=>
    (!filter||(filter==='admins'?m.role!=='member':m.role==='member'))&&matches(m,query))
    .sort((a,b)=>order[a.role]-order[b.role]||Number(b.self)-Number(a.self)),[members,query,filter])
  const admins=members.filter(m=>m.role!=='member').length
  return <>
    <div class="group-lookup">
      <label class="member-search"><Search/>
        <SearchInput type="search" maxLength={120} aria-label="搜索群成员" placeholder="搜索姓名、号码或用户名"
          value={query} onInput={e=>{search(e.currentTarget.value);turn(0)}}/></label>
      <select class="control" aria-label="按成员角色筛选" value={filter}
        onChange={e=>{choose(e.currentTarget.value);turn(0)}}>
        <option value="">全部成员</option><option value="admins">群主与管理员</option><option value="members">普通成员</option>
      </select>
    </div>
    <div class="group-summary" role="status">{query||filter?'匹配 '+rows.length+' 人':'群主与管理员 '+admins+' 人 · 普通成员 '+(members.length-admins)+' 人'}
      {!complete&&' · 名单不完整'}</div>
    {!rows.length?<p class="empty">{query||filter?'没有符合条件的成员':'设备未返回成员列表'}</p>:
      <ul key={JSON.stringify([query,filter,offset])} class="group-member-list">
        {rows.slice(offset,offset+pageSize).map((m,i)=>{
          const label=person(m)
          const detail=[m.name&&m.phone,m.username&&m.name!==m.username&&label!=='@'+m.username&&'@'+m.username].filter(Boolean)
          return <li key={offset+i} data-role={m.role}>
            <span aria-hidden="true" class="member-monogram">{m.name?Array.from(m.name)[0].toUpperCase():m.self?'我':m.phone.slice(-2)||'·'}</span>
            <div><strong><bdi>{label||'未公开号码'}</bdi>{m.self&&'（你）'}</strong>
              {!!detail.length&&<small><bdi>{detail.join(' · ')}</bdi></small>}</div>
            <em>{roleName(m.role)}</em>
          </li>
        })}
      </ul>}
    {rows.length>pageSize&&<div class="group-member-pages">
      <button type="button" class="link" disabled={!offset} onClick={()=>turn(offset-pageSize)}>上一页</button>
      <span>{offset+1}–{Math.min(offset+pageSize,rows.length)} / {rows.length}</span>
      <button type="button" class="link" disabled={offset+pageSize>=rows.length} onClick={()=>turn(offset+pageSize)}>下一页</button>
    </div>}
  </>
}

function Permissions({data}){
  const s=data.settings
  const fields=[
    ['谁能发言',switchText(s.announce,'仅管理员','所有成员')],
    ['谁能编辑群资料',switchText(s.restrict,'仅管理员','所有成员')],
    ['谁能添加成员',switchText(s.memberAdd,'所有成员','仅管理员')],
    ['入群审批',switchText(s.joinApproval,'需要管理员批准','不需要')],
    ['限时消息',s.ephemeral==null?'未提供':duration(s.ephemeral)],
    ['群创建者',person(data.owner)||'未提供'],
    ['创建时间',when(s.created)||'未提供']
  ]
  if(s.community)fields.push(['关联社区','已关联'])
  return <>
    <dl class="group-perms">{fields.map(([key,value])=>
      <div key={key}><dt>{key}</dt><dd><bdi>{value}</bdi></dd></div>)}</dl>
    <p>这里显示当前账号能查看的群设置。修改请在手机上操作，然后刷新。</p>
  </>
}

// The reply belongs only to this open panel. A different ticket, room,
// membership grant or connection state remounts it without the previous result.
export function GroupInfo({page,role,account,id,row}){
  const [data,show]=useState(null)
  const [attempt,reload]=useState(0)
  const [permissions,view]=useState(false)
  const {ticket,generation,approval}=row||{}
  const jid=page.jid
  const reason=!jid?'这个本机会话尚未关联在线群。':
    !row||row.phase!=='online'?'该账号上线后可查看群成员和群权限。':
    row.engine!=='baileys'?'当前连接方式不支持读取群成员。':
    !row.catalogReady?'正在核对群目录…':
    !row.watching?.includes(id)?'当前账号没有接收这个群的消息。':''
  useEffect(()=>{
    if(reason)return
    let live=true,timer,request
    function cancel(){
      live=false
      clearTimeout(timer)
      if(request)call('workbench.groupInfo',{request,cancel:true}).catch(()=>{})
      request=null
    }
    async function read(){
      try{
        const result=await call('workbench.groupInfo',{ticket,generation,approval,role,account,id,jid,request})
        request=result.request
        if(!live)return cancel()
        if(request)timer=setTimeout(read,220)
        else show(result)
      }catch{if(live)show({failed:true})}
    }
    timer=setTimeout(read,50)
    return cancel
  },[attempt,ticket,generation,approval,role,account,id,jid,reason])
  const ready=!reason&&data&&!data.failed
  return <section class="group-info">
    <div class="group-identity">
      <GroupPicture group={page} className=""/>
        <div><h3 dir="auto">{ready&&data.title||page.title||page.name}</h3>
        <span>{boxNames[role]} · {account}{ready&&' · '+data.memberCount+' 人'}{ready&&data.myRole&&' · 我是'+roleName(data.myRole)}</span></div>
      {!reason&&<button type="button" class="icon" disabled={!data} aria-label="刷新群资料" title="刷新群资料"
        onClick={()=>{show(null);reload(n=>n+1)}}><RotateCcw/></button>}
    </div>
    {reason?<p role="status">{reason}</p>:!data?<p role="status">正在读取群资料…</p>:
      data.failed?<p role="alert">无法确认群资料，请检查连接和群成员身份后刷新。</p>:<>
        {data.title&&data.title!==page.title&&page.title&&<small>会话列表群名　<bdi>{page.title}</bdi></small>}
        {data.description&&<div dir="auto" class="group-about">{data.description}</div>}
        <div class="group-sections" role="group" aria-label="查看群资料">
          <button type="button" aria-pressed={!permissions} onClick={()=>view(false)}>群成员</button>
          <button type="button" aria-pressed={permissions} onClick={()=>view(true)}>群权限</button>
        </div>
        <div hidden={!permissions}><Permissions data={data}/></div>
        <div hidden={permissions} class="member-pane"><People members={data.members} complete={data.complete}/></div>
      </>}
    <small>群标识　<bdi>{jid||'#'+id}</bdi></small>
  </section>
}
