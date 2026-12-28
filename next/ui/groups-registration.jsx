import { useEffect, useRef, useState } from 'preact/hooks'
import { call } from './api.js'
import { Empty, Modal, Pager } from './modules.jsx'

export function membershipLabel(row) {
  if(row.active)return '在群'
  return row.kind==='remove'?'已移除':row.kind==='leave'?'已退群':'已离群（原因未知）'
}

export function groupLabel(name,code){
  return [name,code].filter(Boolean).join(' · ')
}

const identity=text=>text
export function Registration({row,review,t=identity}){
  const source=groupLabel(row.group_name,row.group_code)
  const effective=groupLabel(row.effective_group,row.effective_group_code)
  return <div class="grp-registration">
    <dl>
      <div><dt>{t('来源群')}</dt><dd title={source}>{source||'—'}</dd></div>
      <div><dt>{t('唯一有效群')}</dt><dd title={effective}>{effective||t('未指定')}</dd></div>
    </dl>
    {!!row.group_paused&&<button class="btn attention" onClick={review}>{t('登记已暂停，核对跨群记录')}</button>}
  </div>
}

// A conflict belongs to a verified number, even before there is a customer
// record. Never preselect a group or carry a choice to a different snapshot.
export function GroupConflicts({customerId,close,refresh}){
  const limit=50
  const [offset,setOffset]=useState(0)
  const [version,reload]=useState(0)
  const [data,setData]=useState(null)
  const [phone,setPhone]=useState('')
  const [choice,choose]=useState(null)
  const [busy,setBusy]=useState(false)
  const [error,fail]=useState('')
  const [message,report]=useState('')
  const submitting=useRef(false)
  const current=data?.rows.find(r=>r.phone===phone)
  const selected=current?.groups.find(g=>g.groupId===choice&&g.eligible)
  const change=number=>{setPhone(number);choose(null)}
  const read=(start=offset)=>{
    setData(null);choose(null);fail('');setOffset(start);reload(n=>n+1)
  }
  useEffect(()=>{
    let live=true
    call('groups.conflicts',{offset,limit,customerId}).then(result=>{
      if(!live)return
      if(offset&&offset>=result.total){read(Math.max(0,offset-limit));return}
      setData(result)
      setPhone(old=>result.rows.some(r=>r.phone===old)?old:result.rows[0]?.phone||'')
    }).catch(e=>{if(live)fail(e.message)})
    return ()=>{live=false}
  },[customerId,offset,version])
  async function designate(){
    if(!selected||submitting.current)return
    submitting.current=true;setBusy(true);report('');fail('')
    try {
      await call('groups.designate',{generation:data.generation,phone:current.phone,
        revision:current.revision,groupId:selected.groupId})
      report('已将 '+groupLabel(selected.name,selected.externalId)+' 指定为唯一有效群。')
    }catch(e){
      report(e.message+' 请核对最新记录后重新选择。')
    }finally{
      read()
      try{await refresh()}catch(e){fail(e.message)}
      submitting.current=false;setBusy(false)
    }
  }
  const dismiss=()=>{if(!submitting.current)close()}
  return <Modal wide title="跨群登记核对" close={dismiss}>
    <div class="grp-conflict">
      <p>跨群记录存在冲突，已暂停相关登记。选择唯一有效群后，只恢复该群登记。来源群保持不变，WhatsApp 群成员和消息收发不受影响。</p>
      {message&&<p role="status">{message}</p>}
      {error&&<p role="alert" class="attention">{error}</p>}
      {current?<fieldset disabled={busy}>
        <legend>待核对 {data.total} 人</legend>
        <label class="field">待核对客户
          <select value={phone} onChange={e=>{change(e.currentTarget.value);report('')}}>
            {data.rows.map(r=><option key={r.phone} value={r.phone}>{[r.name,r.phone,r.customerId?'客户 #'+r.customerId:'尚未建档'].filter(Boolean).join(' · ')}</option>)}
          </select>
        </label>
        <div class="grp-candidates" role="radiogroup" aria-label="选择唯一有效群">
          {current.groups.map(g=><label key={g.groupId}>
            <input type="radio" name="effective-group" value={g.groupId} checked={choice===g.groupId}
              disabled={!g.eligible} onChange={()=>choose(g.groupId)}/>
            <span><strong>{g.name}</strong> <code>{g.externalId||'本地群 #'+g.groupId}</code>
              <small>原登记　{g.previous||'未登记'}　最新记录　{g.status}　{g.stamp}</small>
            </span>
            {!g.eligible&&<small>不可指定</small>}
          </label>)}
        </div>
        {!current.groups.some(g=>g.eligible)&&<p class="attention">暂无可指定的群，登记将继续暂停。</p>}
        <Pager {...{offset,limit}} total={data.total} onChange={start=>{report('');read(start)}}/>
      </fieldset>:data?<Empty>没有待核对的跨群记录</Empty>:!error&&<p role="status">正在读取跨群记录…</p>}
      <footer class="form-actions">
        <button class="btn" disabled={busy} onClick={dismiss}>关闭窗口</button>
        <button class="btn" disabled={busy} onClick={()=>{report('');read()}}>重新读取</button>
        <button class="btn primary" disabled={busy||!selected} onClick={designate}>确认唯一有效群</button>
      </footer>
    </div>
  </Modal>
}
