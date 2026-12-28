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
    {!!row.group_paused?<button class="btn attention" onClick={()=>review(false)}>{t('登记已暂停，核对跨群记录')}</button>:
      !!row.group_designated&&<button class="link" onClick={()=>review(true)}>{t('重新指定有效群')}</button>}
  </div>
}

// A conflict belongs to a verified number, even before there is a customer
// record. Never preselect a group or carry a choice to a different snapshot.
export function GroupConflicts({customerId,reassign=false,close,refresh}){
  const limit=50
  const [offset,setOffset]=useState(0)
  const [version,reload]=useState(0)
  const [data,setData]=useState(null)
  const [reading,setReading]=useState(true)
  const [phone,setPhone]=useState('')
  const [choice,choose]=useState(null)
  const [busy,setBusy]=useState(false)
  const [error,fail]=useState('')
  const [message,report]=useState('')
  const [reason,setReason]=useState('')
  const [confirmed,confirm]=useState(false)
  const submitting=useRef(false)
  const current=data?.rows.find(r=>r.phone===phone)
  const selected=current?.groups.find(g=>g.groupId===choice&&g.eligible)
  const previous=current?.groups.find(g=>g.groupId===current.currentGroup)
  const reset=()=>{choose(null);setReason('');confirm(false)}
  const change=number=>{setPhone(number);reset()}
  const read=(start=offset)=>{
    setReading(true);reset();fail('');setOffset(start);reload(n=>n+1)
  }
  useEffect(()=>{
    let live=true
    call('groups.conflicts',{offset,limit,customerId,reassign}).then(result=>{
      if(!live)return
      if(offset&&offset>=result.total){read(Math.max(0,offset-limit));return}
      setData(result);setReading(false)
      setPhone(old=>result.rows.some(r=>r.phone===old)?old:result.rows[0]?.phone||'')
    }).catch(e=>{if(live){setData(null);setReading(false);fail(e.message)}})
    return ()=>{live=false}
  },[customerId,reassign,offset,version])
  const ready=!reading&&selected&&(!reassign||previous&&reason.trim()&&confirmed)
  async function designate(){
    if(!ready||submitting.current)return
    submitting.current=true;setBusy(true);report('');fail('')
    try {
      await call('groups.designate',{generation:data.generation,phone:current.phone,customerId,reassign,reason,confirm:confirmed,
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
  return <Modal wide title={reassign?'重新指定有效群':'跨群登记核对'} close={dismiss}>
    <div class="grp-conflict">
      <p>{reassign?'更正后只有新指定群更新登记，保留原来源群和历史记录。':'跨群记录存在冲突，已暂停相关登记。选择唯一有效群后，只恢复该群登记。来源群保持不变，'}WhatsApp 群成员和消息收发不受影响。</p>
      {message&&<p role="status">{message}</p>}
      {error&&<p role="alert" class="attention">{error}</p>}
      {current?<fieldset disabled={busy||reading} aria-busy={reading}>
        <legend>{reassign?current.name+' · '+current.phone:'待核对 '+data.total+' 人'}</legend>
        {!reassign&&<label class="field">待核对客户
          <select value={phone} onChange={e=>{change(e.currentTarget.value);report('')}}>
            {data.rows.map(r=><option key={r.phone} value={r.phone}>{[r.name,r.phone,r.customerId?'客户 #'+r.customerId:'尚未建档'].filter(Boolean).join(' · ')}</option>)}
          </select>
        </label>}
        <div class="grp-candidates" role="radiogroup" aria-label="选择唯一有效群">
          {current.groups.map(g=><label key={g.groupId}>
            <input type="radio" name="effective-group" value={g.groupId} checked={choice===g.groupId}
              disabled={!g.eligible} onChange={()=>{choose(g.groupId);confirm(false)}}/>
            <span><strong>{g.name}</strong> <code>{g.externalId||'本地群 #'+g.groupId}</code>
              <small>原登记　{g.previous||'未登记'}　最新记录　{g.status}　{g.stamp}</small>
            </span>
            {!g.eligible&&<small>{g===previous?'当前有效群':'不可指定'}</small>}
          </label>)}
        </div>
        {!current.groups.some(g=>g.eligible)&&<p class="attention">{reassign?'暂无其他可指定的群，请先核对监测范围和成员记录。':'暂无可指定的群，登记将继续暂停。'}</p>}
        {reassign&&selected&&previous&&<>
          <label class="field">更改原因<input maxLength={160} value={reason} onInput={e=>{setReason(e.currentTarget.value);confirm(false)}}/></label>
          <label><input type="checkbox" checked={confirmed} onChange={e=>confirm(e.currentTarget.checked)}/>
            确认将 {groupLabel(previous.name,previous.externalId)} 改为 {groupLabel(selected.name,selected.externalId)}，登记状态更新为{selected.status}
          </label>
        </>}
        <Pager {...{offset,limit}} total={data.total} onChange={start=>{report('');read(start)}}/>
      </fieldset>:data?<Empty>{reassign?'当前有效群已变化，请刷新档案。':'没有待核对的跨群记录'}</Empty>:!error&&<p role="status">正在读取跨群记录…</p>}
      <footer class="form-actions">
        <button class="btn" disabled={busy} onClick={dismiss}>关闭窗口</button>
        <button class="btn" disabled={busy||reading} onClick={()=>{report('');read()}}>重新读取</button>
        <button class="btn primary" disabled={busy||!ready} onClick={designate}>{reassign?'保存更正':'确认唯一有效群'}</button>
      </footer>
    </div>
  </Modal>
}
