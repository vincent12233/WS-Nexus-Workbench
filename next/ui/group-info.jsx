import {useEffect,useMemo,useRef,useState} from 'preact/hooks'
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
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const failure=error=>error?.message||'暂时无法完成操作，请刷新后重试。'
const permissionFields=[['announce','谁能发言'],['restrict','谁能编辑群资料']]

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

function discard(request,token){
  if(request||token)call('workbench.groupEdit',{op:'preview',request,token,cancel:true}).catch(()=>{})
}
const access=value=>switchText(value,'仅管理员','所有成员')
const outcomes={
  stale:'账号、群或权限已变化，本次未提交。请刷新群资料后重新预览并确认。',
  unconfirmed:'已提交，但还未核实新权限。请刷新群资料核对，不会自动重试。',
  uncertain:'提交结果不明或超时。请刷新群资料并核对，不会自动重试。',
  unavailable:'未能核对当前群资料或角色，本次未提交。请刷新后重试。',
  invalid:'群权限未改变。请刷新群资料核对。',
  busy:'已有群权限修改正在处理中，请稍后刷新核对。'
}

function Permissions({data,role,account,id,jid,ticket,generation,approval,onUpdate,onWriting}){
  const s=data.settings
  const [preview,setPreview]=useState(null)
  const [busy,setBusy]=useState('')
  const [notice,setNotice]=useState(null)
  const alive=useRef(true),working=useRef(false),pending=useRef(''),token=useRef('')
  const privileged=data.myRole==='owner'||data.myRole==='admin'
  const blocked=!!busy||!!preview||notice?.kind==='warn'
  useEffect(()=>{
    alive.current=true
    return ()=>{
      alive.current=false
      discard(pending.current,token.current)
      pending.current=token.current=''
    }
  },[])
  function dismiss(){
    if(working.current)return
    discard('',token.current)
    token.current=''
    setPreview(null)
  }
  async function edit(field,target){
    const committing=!!target
    if(!alive.current||working.current||!privileged||typeof s[field]!=='boolean')return
    if(committing?(!token.current||target.token!==token.current):blocked)return
    const op=committing?'commit':'preview'
    const command=committing?{confirm:true,token:target.token}:{field,value:!s[field]}
    const label=permissionFields.find(([key])=>key===field)[1]
    working.current=true
    if(committing){token.current='';onWriting(true)}
    setBusy(op)
    setNotice(null)
    let request=''
    try{
      let result
      while(alive.current){
        result=await call('workbench.groupEdit',{ticket,generation,approval,role,account,id,jid,op,request,...command})
        request=result?.request||''
        if(!alive.current){
          if(!committing)discard(request,result?.token)
          return
        }
        if(result?.done||!request)break
        if(!committing)pending.current=request
        await sleep(180)
      }
      if(!alive.current)return
      if(!committing){
        pending.current=''
        if(!result?.done||!result.token||result.field!==field||result.jid!==jid||
          result.before!==s[field]||result.value!==command.value||result.role!==data.myRole||result.title!==data.title){
          discard(request,result?.token)
          setNotice({kind:'warn',text:outcomes.stale})
          return
        }
        token.current=result.token
        setPreview(result)
        return
      }
      setPreview(null)
      const outcome=result?.done&&result.result
      if(['verified','stale','unconfirmed'].includes(outcome))onUpdate(result)
      if(outcome==='verified'){
        setNotice({kind:'ok',text:label+'已更新，并已重新读取核对。'})
      }else{
        setNotice({kind:'warn',text:outcomes[outcome]||outcomes.uncertain})
      }
    }catch(error){
      if(!committing){discard(pending.current);pending.current=''}
      if(alive.current){
        setPreview(null)
        setNotice({kind:'warn',text:committing?outcomes.uncertain:failure(error)})
      }
    }finally{
      working.current=false
      if(alive.current){setBusy('');if(committing)onWriting(false)}
    }
  }
  const fields=[
    ['谁能添加成员',switchText(s.memberAdd,'所有成员','仅管理员')],
    ['入群审批',switchText(s.joinApproval,'需要管理员批准','不需要')],
    ['限时消息',s.ephemeral==null?'未提供':duration(s.ephemeral)],
    ['群创建者',person(data.owner)||'未提供'],
    ['创建时间',when(s.created)||'未提供']
  ]
  if(s.community)fields.push(['关联社区','已关联'])
  return <>
    <dl class="group-perms">{permissionFields.map(([field,label])=>
      <div key={field}><dt>{label}</dt><dd>{access(s[field])}
        {privileged&&typeof s[field]==='boolean'&&
          <button type="button" class="link" aria-label={'修改'+label} disabled={blocked}
            title={'预览改为'+access(!s[field])} onClick={()=>edit(field)}>修改</button>}
      </dd></div>)}</dl>
    {busy==='preview'&&<p role="status">正在核对群权限…</p>}
    {preview&&<div class="group-edit-preview" role="group" aria-label="群权限修改预览">
      <strong>{preview.field==='announce'?'谁能发言':'谁能编辑群资料'}</strong>
      <div class="group-change"><span>{access(preview.before)}</span> → <b>{access(preview.value)}</b></div>
      <p><bdi>{preview.title||'未命名群'}</bdi> · <bdi>{preview.jid}</bdi></p>
      <p>{boxNames[role]} · {account} · <bdi>{preview.phone}</bdi> · {roleName(preview.role)}</p>
      <p>此修改会同步到 WhatsApp，影响全群成员。</p>
      <div class="group-edit-actions">
        <button type="button" class="btn" disabled={!!busy} onClick={dismiss}>取消修改</button>
        <button type="button" class="btn primary" disabled={!!busy} onClick={()=>edit(preview.field,preview)}>确认提交</button>
      </div>
    </div>}
    {busy==='commit'&&<p role="status">正在提交并重新读取核对…</p>}
    {notice&&<p class={'group-edit-notice '+notice.kind} role={notice.kind==='ok'?'status':'alert'}>{notice.text}</p>}
    {!privileged&&<p>只有当前群管理员或群主可以修改群权限。</p>}
    <dl class="group-perms group-facts">{fields.map(([key,value])=>
      <div key={key}><dt>{key}</dt><dd><bdi>{value}</bdi></dd></div>)}</dl>
  </>
}

// The reply belongs only to this open panel. A different ticket, room,
// membership grant or connection state remounts it without the previous result.
export function GroupInfo({page,role,account,id,row}){
  const [data,show]=useState(null)
  const [attempt,reload]=useState(0)
  const [permissions,view]=useState(false)
  const [writing,onWriting]=useState(false)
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
  function update(next){
    show(previous=>{
      if(!previous||previous.failed)return previous
      const settings={...previous.settings}
      if(typeof next.announce==='boolean')settings.announce=next.announce
      if(typeof next.restrict==='boolean')settings.restrict=next.restrict
      return {...previous,title:next.title||previous.title,myRole:next.role??previous.myRole,
        members:next.role?previous.members.map(m=>m.self?{...m,role:next.role}:m):previous.members,settings}
    })
  }
  return <section class="group-info">
    <div class="group-identity">
      <GroupPicture group={page} className=""/>
        <div><h3 dir="auto">{ready&&data.title||page.title||page.name}</h3>
        <span>{boxNames[role]} · {account}{ready&&' · '+data.memberCount+' 人'}{ready&&data.myRole&&' · 我是'+roleName(data.myRole)}</span></div>
      {!reason&&<button type="button" class="icon" disabled={!data||writing} aria-label="刷新群资料" title="刷新群资料"
        onClick={()=>{show(null);reload(n=>n+1)}}><RotateCcw/></button>}
    </div>
    {reason?<p role="status">{reason}</p>:!data?<p role="status">正在读取群资料…</p>:
      data.failed?<p role="alert">无法确认群资料，请检查连接和群成员身份后刷新。</p>:<>
        {data.title&&data.title!==page.title&&page.title&&<small>会话列表群名　<bdi>{page.title}</bdi></small>}
        {data.description&&<div dir="auto" class="group-about">{data.description}</div>}
        <div class="group-sections" role="group" aria-label="查看群资料">
          <button type="button" disabled={writing} aria-pressed={!permissions} onClick={()=>view(false)}>群成员</button>
          <button type="button" aria-pressed={permissions} onClick={()=>view(true)}>群权限</button>
        </div>
        {permissions&&<Permissions data={data} {...{role,account,id,jid,ticket,generation,approval,onWriting}} onUpdate={update}/>}
        <div hidden={permissions} class="member-pane"><People members={data.members} complete={data.complete}/></div>
      </>}
    <small>群标识　<bdi>{jid||'#'+id}</bdi></small>
  </section>
}
