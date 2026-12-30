import {useEffect,useMemo,useState} from 'preact/hooks'
import {call} from './api.js'
import {Modal} from './modules.jsx'
import {boxNames} from './data.js'
import FolderPlus from '~icons/tabler/folder-plus'
import FolderEdit from '~icons/tabler/folder-cog'
import Scan from '~icons/tabler/qrcode'
import './private-folders.css'

export const privateRole=role=>role==='assistant'||role==='third'
const identity=({role,account,generation})=>JSON.stringify([role,account,generation])
const onlyKey=({role,account,generation})=>({role,account,generation})
const member=(rows,row)=>rows.some(item=>identity(item)===identity(row))
const valid=row=>privateRole(row?.role)&&typeof row.account==='string'&&row.account&&Number.isInteger(row.generation)
const empty=[]

// This is a local view over account bindings. Never persist phone numbers,
// login tickets or permissions, or follow an account code after a rebind.
export function usePrivateFolders({active,options,connections,configure,notify}){
  const [known,setKnown]=useState(empty)
  const [dialog,edit]=useState(null)
  const [issue,warn]=useState('')
  const raw=options?.privateFolders
  const folders=useMemo(()=>Array.isArray(raw)?raw.filter(f=>typeof f?.id==='string'&&f.id&&
      typeof f.name==='string'&&Array.isArray(f.members)).map(f=>({id:f.id,name:f.name,members:f.members.filter(valid)})):empty,[raw])
  const rows=(connections?.rows||empty).filter(row=>row.background&&valid(row))
  const stamp=rows.map(identity).join('|')
  useEffect(()=>{
    if(!active){edit(null);setKnown(empty);return}
    let live=true
    call('maintenance.accounts').then(({rows})=>{
      if(!live)return
      setKnown(rows.filter(row=>privateRole(row.role)&&row.enabled&&row.binding&&row.scope==='all')
        .map(({code:account,role,generation})=>({account,role,generation})).filter(valid))
      warn('')
    }).catch(e=>{if(live){setKnown(empty);warn(e.message)}})
    return ()=>{live=false}
  },[active,stamp,!!dialog])
  const available=useMemo(()=>known.filter(a=>!rows.some(r=>r.account===a.account)||member(rows,a))
    .concat(rows.filter(r=>!member(known,r)).map(onlyKey)),[known,stamp])
  const views=useMemo(()=>folders.map(f=>({...f,members:available.filter(a=>member(f.members,a))})),[available,folders])
  function save(next){return configure({privateFolders:next})}
  async function assign(id,row){
    const target=folders.find(f=>f.id===id)
    if(!target||!valid(row)){notify('账号已连接，请在分组中核对账号。');return}
    if(member(target.members,row))return
    const members=[...target.members,onlyKey(row)]
    if(await save(folders.map(f=>f===target?{...f,members}:f)))notify('已加入「'+target.name+'」',true)
  }
  return {views,rows,available,folders,assign,issue,dialog,edit,save}
}

export function FolderEditor({model,done}){
  const {dialog,edit,save,folders,available,issue}=model
  const [name,rename]=useState(dialog.name||'')
  const [selection,select]=useState(dialog.members||[])
  const [busy,wait]=useState(false)
  const [removing,remove]=useState(false)
  const label=name.trim()
  const duplicate=folders.some(f=>f.id!==dialog.id&&f.name.toLowerCase()===label.toLowerCase())
  async function commit(drop){
    if(busy||!drop&&(!label||duplicate||issue))return
    wait(true)
    const folder={id:dialog.id||crypto.randomUUID(),name:label,members:available.filter(a=>member(selection,a)).map(onlyKey)}
    const next=drop?folders.filter(f=>f.id!==dialog.id):dialog.id?
      folders.map(f=>f.id===dialog.id?folder:f):[...folders,folder]
    if(await save(next)){
      edit(null)
      done(drop?null:folder)
    }else wait(false)
  }
  return <Modal title={dialog.id?'编辑分组':'新建分组'} close={()=>!busy&&edit(null)}>
    <form class="private-groups" onSubmit={e=>{e.preventDefault();if(!removing)commit(false)}}>
      <label>分组名称<input class="control" autoFocus maxLength={24} value={name} placeholder="例如 欧洲客户"
        onInput={e=>rename(e.currentTarget.value)} disabled={busy}/></label>
      {duplicate&&<small role="alert">已有同名分组。</small>}
      <div>选择账号 <small>也可以先建空组，再扫码登录。</small></div>
      {issue&&<p role="alert">{issue}</p>}
      {!!available.length&&<div class="private-choices">{available.map(a=>{
        const chosen=member(selection,a)
        return <label key={identity(a)}>
          <input type="checkbox" checked={chosen} disabled={busy}
            onChange={()=>select(chosen?selection.filter(b=>identity(b)!==identity(a)):[...selection,a])}/>
          {boxNames[a.role]} · {a.account}
        </label>
      })}</div>}
      {removing?<><p>删除分组会保留账号、消息和草稿。</p>
        <div class="form-actions"><button type="button" class="link" onClick={()=>remove(false)}>取消</button>
          <button type="button" class="btn" disabled={busy} onClick={()=>commit(true)}>确认删除分组</button></div></>:
        <div class="form-actions">{dialog.id&&<button class="link" type="button" disabled={busy} onClick={()=>remove(true)}>删除分组</button>}
          <button type="submit" class="btn primary" disabled={busy||!label||duplicate||!!issue}>保存分组</button>
        </div>}
    </form>
  </Modal>
}

export function FolderRail({model,folder,role,account,choose,scan,counts=[]}){
  const members=folder?folder.members:model.available.filter(a=>a.role===role)
  return <nav class="private-rail" aria-label="私聊账号与分组">
    <button aria-label="扫码添加私聊账号" title={folder?'扫码加入「'+folder.name+'」':'扫码添加私聊账号'} onClick={scan}><Scan/></button>
    <button aria-label="新建分组" title="新建分组" onClick={()=>model.edit({})}><FolderPlus/></button>
    {folder&&<button aria-label="编辑分组" title={'编辑「'+folder.name+'」'} onClick={()=>model.edit(folder)}><FolderEdit/></button>}
    {members.map(a=>{
      const live=model.rows.find(r=>identity(a)===identity(r))
      const label=boxNames[a.role]+' '+a.account
      const state=live?.phase==='online'?'在线':live?'连接中':'离线'
      const count=counts.find(r=>r.role===a.role&&r.account===a.account)?.unread||0
      return <button key={identity(a)} aria-label={'选择'+label} aria-pressed={account===a.account&&role===a.role}
        title={label+' · '+state+' · '+count+' 条未读'} onClick={()=>choose(a)}>
        <bdi>{a.account}</bdi><i data-state={state}/>{count>0&&<strong>{count>99?'99+':count}</strong>}
      </button>
    })}
  </nav>
}
