import { useEffect, useRef, useState } from 'preact/hooks'
import { call } from './api.js'
import { Modal } from './modules.jsx'
import { ArrowUpRight, Check, ChevronRight, Contacts, Copy, Message, RotateCcw, X } from './icons.js'
import Crown from '~icons/tabler/crown'
import Image from '~icons/tabler/photo'
import Link from '~icons/tabler/link'
import './groups-art.css'

import {GroupPicture} from './group-picture.jsx'
import { membershipLabel, Registration } from './groups-registration.jsx'
export {GroupPicture}
export function groupTime(value,dateOnly=false) {
  if(!value)return '—'
  const d=new Date(value.replace(' ','T'))
  if(Number.isNaN(d.valueOf()))return value
  const today=new Date()
  const date=(d.getFullYear()!==today.getFullYear()?d.getFullYear()+'/':'')+(d.getMonth()+1)+'/'+d.getDate()
  return dateOnly?date:date+' '+value.slice(11,16)
}
export function mask(number) {
  return number.length<8?'••• '+number.slice(-2):number.replace(/^(\+?\d{2})(\d{1,2})\d+(\d{4})$/,'$1 $2•• •• $3')
}
export function GroupCoverage({group,t,profile,filter,disabled}) {
  const ring=(key,label,Icon)=>{
    const ratio=group.members?Math.round(group[key]*1000/group.members)/10:null
    const value=key==='named'?'name':'photo'
    const action=t(value==='name'?'筛选姓名待补充的成员':'筛选头像待补充的成员')
    const content=<>
      <span class={'grp-ring '+key} style={{'--ratio':(ratio??0)+'%'}}><Icon/></span>
      <span>{t(label)}<b>{ratio==null?'—':<>{ratio}<em>%</em></>}</b></span>
    </>
    return <div title={group[key]+' / '+group.members}>
      {filter?<button class="grp-coverage-filter" aria-pressed={profile===value} disabled={disabled}
        aria-label={action} title={action+' · '+group[key]+' / '+group.members}
        onClick={()=>filter({profile:profile===value?'':value})}>{content}</button>:content}
    </div>
  }
  return <div class="grp-facts">
    <div><span>{t('在群成员')} <b>{group.members}</b></span></div>
    <div><span>{t('今日进群 / 退群')}<b><strong>{group.joined}</strong> <i>/</i> {group.departed}</b></span></div>
    {ring('named','姓名覆盖率',Contacts)}{ring('pictured','头像覆盖率',Image)}
  </div>
}
export function GroupPager({total,offset=0,limit,onChange,resize,t}) {
  const current=Math.floor(offset/limit)+1
  const end=Math.ceil(total/limit)
  const pages=Array.from(new Set([1,current-1,current,current+1,3,end])).filter(n=>n>0&&n<=end).sort((a,b)=>a-b)
  return <div class="grp-pager">
    <span>{resize?t('成员总数')+' '+total:(total?offset+1:0)+' – '+Math.min(total,offset+limit)+' / '+total}</span>
    {resize&&<select aria-label={t('每页条数')} value={limit} onChange={e=>resize(Number(e.currentTarget.value))}>
      {[10,20,50,100].map(n=><option value={n}>{n} {t('条 / 页')}</option>)}</select>}
    <button aria-label={t('上一页')} disabled={!offset} onClick={()=>onChange(Math.max(0,offset-limit))}><ChevronRight style={{transform:'rotate(180deg)'}}/></button>
    {resize&&pages.map((n,i)=><>{n>pages[i-1]+1&&'…'}<button onClick={()=>onChange((n-1)*limit)} aria-current={n===current?'page':null}>{n}</button></>)}
    <button aria-label={t('下一页')} disabled={offset+limit>=total} onClick={()=>onChange(offset+limit)}><ChevronRight/></button>
  </div>
}

export function MemberCells({row:r,groupId,t,roles,portrait,show,actions,retry,disabled}) {
  const ready=r.hasAvatar||r.avatar!=null
  const needs=r.linked&&r.active&&!r.locked&&(!r.named||!ready)
  const nickname=!r.named&&r.nickname&&r.nickname!==r.phone&&r.nickname!==r.identity?r.nickname:''
  const registration=r.paused?'暂停登记':r.effectiveGroupId&&r.effectiveGroupId!==groupId?'非有效群':''
  return <>
    <td><button class="grp-member" onClick={show} aria-label={r.named?r.name:mask(r.phone)}
      aria-description={nickname?t('群昵称')+' · '+nickname:undefined}>
      {portrait(r)}
      <span><strong>{r.named?r.name:mask(r.phone)}{!!r.vip&&<Crown/>}</strong>
        <small title={nickname||undefined}>{r.named?mask(r.phone):nickname?t('群昵称')+' · '+nickname:t(r.linked?'姓名待补充':'待核实')}</small>
        {(!r.active||registration)&&<small class="grp-compact-state">{[!r.active&&t(membershipLabel(r)),registration&&t(registration)].filter(Boolean).join(' · ')}</small>}
      </span>
    </button></td>
    <td><span class={r.role==='member'?'':'grp-role'}>{t(roles[r.role])}</span>{!r.active&&<small>{t(membershipLabel(r))}</small>}
      {registration&&<small class="attention">{t(registration)}</small>}</td>
    <td>{r.linked?<span class="grp-linked"><Link/>{t('已关联')}</span>:<span class="grp-warn">{t('待核实')}</span>}</td>
    <td>{!r.linked?t('待核实'):r.named&&ready?<span class="grp-complete"><Check/>{t('已补齐')}</span>:
      <span class={needs?'grp-warn':''}>{t(r.locked?'已锁定':!r.named?'姓名待补充':'头像待补充')}</span>}</td>
    <td title={r.joined||t('最近记录')+' '+r.stamp}>{r.joined&&t('进群日期')==='进群日期'?Number(r.joined.slice(5,7))+' 月 '+Number(r.joined.slice(8,10))+' 日':groupTime(r.joined,true)}</td>
    <td>{needs?<button class="link" onClick={retry} disabled={disabled}>{t('补查')}</button>:
      <button class="link" aria-label={t('成员操作')} onClick={actions}>•••</button>}</td></>
}

export function MemberPanel({row,groupId,generation,revision,portrait,roles,t,go,notify,close,select,openChat,startChat,retry,busy,actions,steps,review}) {
  const [data,setData]=useState()
  const [choosing,choose]=useState(false)
  const [error,warn]=useState('')
  const sending=useRef(false)
  const {id,customer,version,stamp}=row
  const load=()=>call('groups.member',{groupId,generation,id,customer,version,stamp})
  useEffect(()=>{
    // Refresh other memberships and account choices without resetting the
    // panel scroll on unrelated writes. An identity change remounts the panel.
    let live=true
    load().then(result=>{
      if(live){setData(result);warn('')}
    }).catch(e=>{if(live){setData(null);warn(e.message)}})
    return ()=>{live=false}
  },[revision])
  const verified=!!data?.available
  const info=data?.detail
  const photo=row.hasAvatar||row.avatar!=null
  async function chat(account){
    if(!account){choose(true);return}
    if(sending.current)return
    sending.current=true
    try{
      const fresh=await load()
      const choice=fresh.accounts?.find(a=>a.code===account.code&&a.threadId===account.threadId)
      if(!choice)throw Error(t('成员或授权已变化，请刷新后重试'))
      choose(false)
      if(choice.threadId)openChat(choice.threadId,true)
      else await startChat(customer,choice.code,version)
    }catch(e){notify(e.message)}finally{sending.current=false}
  }
  function value(label,content,cls=''){
    return <div><dt>{t(label)}</dt><dd class={cls} title={typeof content==='string'?content:null}>{content||'—'}</dd></div>
  }
  const copy=async()=>{
    try{await navigator.clipboard.writeText(row.phone);notify(t('号码已复制'),true)}
    catch{notify(t('无法访问剪贴板'))}
  }
  return <aside class="grp-side" aria-label={t('成员详情')}>
    <div class="grp-side-title"><h2>{t('成员详情')}</h2>{steps}<button class="icon" aria-label={t('关闭成员详情')} onClick={close}><X/></button></div>
    <div class="grp-person-head">
      {portrait(row)}
      <div>
        <h3 title={row.named?row.name:undefined}><strong>{row.named?row.name:t(row.linked?'姓名待补充':'待核实')}</strong>{verified&&<Check/>}{!!row.vip&&<span><Crown/>VIP</span>}</h3>
        <button class="grp-phone" aria-label={t('复制号码')} disabled={!verified} onClick={copy}>{mask(row.phone)}<Copy/></button>
      </div>
    </div>
    <div class="grp-side-acts">
      <button class="btn primary" title={verified&&!data.accounts.length?t('请先绑定普通助理'):undefined} disabled={!data?.accounts?.length} onClick={()=>chat(data.accounts.find(a=>a.code===info.assistant))}><Message/>{t('发起私聊')}</button>
      <button class="btn" disabled={!verified} onClick={()=>go('customers',{customerId:customer})}><Contacts/>{t('查看档案')}</button>
    </div>
    {error&&<p role="alert">{error}</p>}
    <section>
      <h3>{t('身份资料')}<small>{verified?<><Check/>{t('已关联')}</>:t(data||error?'待核实':'读取中')}</small></h3>
      <dl>
        {value('关联客户',verified&&<button class="link" onClick={()=>go('customers',{customerId:customer})}>C-{customer}<ArrowUpRight/></button>)}
        {value('群内昵称',row.nickname!==row.phone&&row.nickname)}
        {value('姓名来源',verified&&row.named&&(info.nameSource||t('客户档案')))}
        {value('头像来源',verified&&photo&&(info.photoSource||t('客户档案')))}
        {value('最近记录',groupTime(stamp))}
      </dl>
    </section>
    <section>
      <h3>{t('本群信息')}<button class="link" onClick={actions}>{t('成员操作')}</button></h3>
      <dl>
        {value('成员角色',t(roles[row.role])+' · '+t(membershipLabel(row)))}
        {value('加入时间',groupTime(row.joined))}
        {value('最近发言',groupTime(info?.lastSpeech))}
        {value('建档渠道',row.channel,'grp-channel')}
      </dl>
      {verified&&<Registration row={info} {...{review,t}}/>}
    </section>
    {verified&&<section class="grp-memberships">
      <h3>{t('群关系')} <span>{data.memberships.length}</span></h3>
      {data.memberships.map(g=><button key={g.id} disabled={g.id===groupId} onClick={()=>select(g.id,row.customer,g)} title={g.externalId}>
        <GroupPicture group={g}/><span>{g.alias||g.name} · {t(membershipLabel(g))}{g.externalId&&<code>{g.externalId}</code>}</span>
        {g.id===groupId?<small>{t('当前群')}</small>:<ChevronRight/>}
      </button>)}
    </section>}
    <button class="btn grp-again" disabled={busy||!verified||!row.active||!!row.locked} onClick={retry}><RotateCcw/>{t('重新查询姓名和头像')}</button>
    {choosing&&data?.accounts?.length>0&&<Modal title={t('选择私聊助理')} close={()=>choose(false)}>
      <div class="grp-form">{data.accounts.map(a=><button key={a.code} class="btn" onClick={()=>chat(a)}>
        {t('助理')} {a.code} · {t(a.threadId?'打开已有会话':'创建本地会话')}</button>)}</div>
    </Modal>}
  </aside>
}
