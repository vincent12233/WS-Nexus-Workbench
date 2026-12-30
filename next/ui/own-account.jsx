import {useEffect,useRef,useState} from 'preact/hooks'
import {call} from './api.js'
import {Modal} from './modules.jsx'
import {boxNames} from './data.js'
import {accountViewKey} from './direct-desk.jsx'
import {ReceiverOptions} from './sync-center.jsx'
import UserCircle from '~icons/tabler/user-circle'
import Pencil from '~icons/tabler/pencil'
import {RotateCcw,Lock,Radio,Settings} from './icons.js'
import './own-account.css'

const audience={all:'所有人',contacts:'我的联系人',contact_blacklist:'我的联系人（有例外）',none:'无人'}
const fields=[
  ['last','最后上线时间',audience],
  ['online','在线状态',{all:'所有人',match_last_seen:'同最后上线时间'}],
  ['profile','头像可见范围',audience],['status','简介可见范围',audience],
  ['groupadd','谁能把我加入群组',audience],['readreceipts','已读回执',{all:'开启',none:'关闭'}]
]
const editLimits={name:25,about:139}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const editLabels={name:'名称',about:'简介',profile:'头像可见范围',status:'简介可见范围'}
const visibility=key=>key==='profile'||key==='status'
const choices=['all','contacts','none']
const invalidInput=/[\u0000-\u001f\u007f-\u009f\u2028\u2029\ufeff\ud800-\udfff]/u
const unknown='提交结果不明或超时。请刷新并核对当前资料，不会自动重试。'
const issues={
  unconfirmed:'已提交，但重新读取尚未确认到新值。请刷新并核对当前资料，不会自动重试。',
  stale:'账号或资料已变化，本次未提交。请刷新后重新预览并确认。',
  unavailable:'未能核对当前资料，本次未提交。请刷新后重试。',
  invalid:'输入无效，本次未提交。请检查后重新预览。',
  busy:'上次修改还在处理中。请稍后刷新并核对当前资料。'
}

function Profile({device}){
  const [state,show]=useState(null)
  const [nickname,remark]=useState('')
  const [attempt,reload]=useState(0)
  const [edit,update]=useState(null)
  const [busy,setBusy]=useState('')
  const [notice,notify]=useState(null)
  const operation=useRef(null),input=useRef(null),confirm=useRef(null)
  const {generation,account,role,ticket:connection,approval,engine,phase}=device
  const ready=phase==='online'&&engine==='baileys'
  const identity={role,account,generation,connection,approval}
  const field=edit?.field,preview=edit?.preview
  const privacy=visibility(field)
  const displayed=key=>visibility(key)?state.privacy?.[key]:state[key]
  const remember=actual=>show(prev=>privacy?
    {...prev,privacy:{...prev.privacy,[field]:actual}}:{...prev,[field]:actual})
  const value=edit?.raw.trim()??''
  const count=[...value].length
  const invalid=edit&&(invalidInput.test(edit.raw)?'不能包含换行或控制字符':
    field==='name'&&!count?'名称不能为空':count>editLimits[field]?'最多 '+editLimits[field]+' 个字符':'')
  const locked=!!busy||!!notice?.blocked
  function discard(){
    const task=operation.current
    operation.current=null
    if(task?.op==='preview'&&task.request)
      call('workbench.selfEdit',{request:task.request,cancel:true}).catch(()=>{})
    if(task?.token&&task.op!=='commit')
      call('workbench.selfEdit',{token:task.token,cancel:true}).catch(()=>{})
  }
  useEffect(()=>{
    if(!ready)return
    let live=true,timer,request
    function cancel(){
      live=false
      clearTimeout(timer)
      if(request)call('workbench.self',{request,cancel:true}).catch(()=>{})
      request=null
      discard()
    }
    async function fetch(){
      try{
        const result=await call('workbench.self',{...identity,request})
        request=result.request
        if(!live)return cancel()
        if(result.nickname!=null)remark(result.nickname)
        if(request)timer=setTimeout(fetch,240)
        else show(result)
      }catch{if(live)show({failed:true})}
    }
    window.addEventListener('nexus-lock',cancel)
    timer=setTimeout(fetch,100)
    return ()=>{cancel();window.removeEventListener('nexus-lock',cancel)}
  },[attempt,ready,role,account,generation,connection,approval])
  useEffect(()=>{
    if(preview)confirm.current?.scrollIntoView({block:'nearest'})
    else input.current?.focus()
  },[field,preview])
  function refresh(){
    if(busy)return
    discard()
    show(null)
    update(null)
    notify(null)
    reload(n=>n+1)
  }
  function begin(key){
    if(locked||edit)return
    notify(null)
    update({field:key,raw:displayed(key)})
  }
  function cancelEdit(){
    if(busy)return
    discard()
    notify(null)
    update(null)
  }
  // The panel is keyed by account, grant and connection. Discard late work
  // on close/switch, but never resubmit a commit whose result is missing.
  async function run(op){
    if(locked||!edit||operation.current?.running)return
    const commit=op==='commit'
    if(commit?(!preview||preview.token!==operation.current?.token):(preview||invalid||displayed(field)===value))return
    const task=operation.current={op,running:true}
    setBusy(op)
    notify(null)
    try{
      let result
      while(true){
        const args=task.request?{request:task.request}:commit?{token:preview.token,confirm:true}:{field,value}
        result=await call('workbench.selfEdit',{...identity,op,...args})
        if(operation.current!==task){
          if(!commit&&result?.request)call('workbench.selfEdit',{cancel:true,request:result.request,token:result.token}).catch(()=>{})
          return
        }
        if(result?.done)break
        if(!result?.request)throw Error('无法读取修改结果。')
        task.request=result.request
        await sleep(180)
        if(operation.current!==task)return
      }
      if(result.field!==field||result.phone!==device.phone)throw Error('账号已变化，请刷新后再操作。')
      if(!commit){
        if(!result.token||result.value!==value||typeof result.before!=='string')throw Error('请重新预览。')
        task.token=result.token
        task.request=''
        if(privacy&&result.before!==displayed(field)){
          discard()
          update(null)
          notify({text:issues.stale,blocked:true})
          return
        }
        remember(result.before)
        update({...edit,preview:result})
        return
      }
      const actual=privacy?result.audience:result[field]
      if(typeof actual==='string')remember(actual)
      update(null)
      if(result.result==='verified'&&actual===value&&result.after===value)
        notify({text:(field==='name'?'公开名称':editLabels[field])+'已更新，并已重新读取核对。'})
      else notify({text:issues[result.result]||unknown,blocked:true})
    }catch(error){
      if(operation.current!==task)return
      if(commit)update(null)
      notify(commit?{text:unknown,blocked:true}:{text:error?.message||'无法预览，请刷新后再试。',error:true})
    }finally{
      if(operation.current===task){
        task.running=false
        if(!task.token)discard()
        setBusy('')
      }
    }
  }
  const loading=ready&&!state
  const photo=/^data:image\/(jpeg|png|webp);base64,/.test(state?.photo)?state.photo:''
  const name=state?.name||boxNames[role]+' '+account
  const available=ready&&state&&!state.failed
  const pencil=key=>available&&!edit&&typeof displayed(key)==='string'&&
    (visibility(key)?choices.includes(displayed(key)):key==='about'||state[key])?
    <button type="button" class="icon" aria-label={'修改'+editLabels[key]} title={'修改 WhatsApp '+editLabels[key]}
      disabled={locked} onClick={()=>begin(key)}><Pencil/></button>:null
  return <>
    <div class="own-identity">
      {photo?<img alt="我的 WhatsApp 头像" src={photo}/>:<UserCircle/>}
      <div><div class="own-line"><h3 dir="auto">{name}</h3>{pencil('name')}</div><bdi>{device.phone}</bdi>
        {nickname&&<small>本机备注 · <bdi>{nickname}</bdi></small>}
      </div>
      {ready&&<button class="icon" type="button" disabled={loading||!!busy} aria-label="刷新本人资料" title="刷新本人资料"
        onClick={refresh}><RotateCcw/></button>}
    </div>
    {loading?<p role="status">正在读取本人的 WhatsApp 资料…</p>:
      !ready?<p role="status">{phase==='online'?'当前连接方式无法读取个人资料。':'连接恢复后可查看个人资料。'}</p>:
      state?.failed?<p role="alert">暂时无法确认个人资料，请检查连接后刷新。</p>:<>
        {!state.name&&<p>设备未提供公开名称，当前显示本机账号编号。</p>}
        <div class="own-line"><p class="own-about">简介　<bdi>{state.about==null?'设备未提供':state.about||'未填写'}</bdi></p>{pencil('about')}</div>
        {edit&&<section class="own-edit">
          {preview?<div ref={confirm} class="own-preview" role="group" aria-label="修改预览">
            <strong>确认修改 WhatsApp {editLabels[field]}</strong>
            <p>{boxNames[role]} · {account} · <bdi>{preview.phone}</bdi></p>
            <dl>
              <div><dt>当前{editLabels[field]}</dt><dd><bdi>{privacy?audience[preview.before]:preview.before||'未填写'}</bdi></dd></div>
              <div><dt>新{editLabels[field]}</dt><dd><bdi>{privacy?audience[preview.value]:preview.value||'清空简介'}</bdi></dd></div>
            </dl>
            <p>{privacy?'修改会同步到该 WhatsApp 账号的所有设备。'+
              (value==='all'?'所有人都将可以看到你的'+(field==='profile'?'头像。':'简介。'):''):
              '改动会同步到该 WhatsApp 账号，本机备注保持不变。'}</p>
            <div class="own-actions">
              <button type="button" class="btn" disabled={!!busy} onClick={cancelEdit}>取消修改</button>
              <button type="button" class="btn primary" disabled={!!busy} onClick={()=>run('commit')}>确认提交</button>
            </div>
          </div>:<>
            {privacy?<label class="own-field"><span>谁可以看到我的{field==='profile'?'头像':'简介'}</span>
              <select class="control" ref={input} value={value} disabled={!!busy}
                aria-label={'新的'+editLabels[field]} onChange={e=>{notify(null);update({field,raw:e.currentTarget.value})}}>
                {choices.map(key=><option key={key} value={key}>{audience[key]}</option>)}
              </select>
            </label>:<>
            <label class="own-field"><span>新的 WhatsApp {editLabels[field]}</span>
              <input ref={input} class="control" dir="auto" aria-label={'新的 WhatsApp '+editLabels[field]}
                aria-invalid={!!invalid} aria-describedby="own-hint" value={edit.raw} disabled={!!busy}
                onInput={e=>{notify(null);update({field,raw:e.currentTarget.value})}}/>
            </label>
            <small id="own-hint">{invalid||(field==='about'&&!value?'将清空简介':'对外显示的'+editLabels[field])} · {count}/{editLimits[field]}</small>
            </>}
            <div class="own-actions">
              <button type="button" class="btn" disabled={!!busy} onClick={cancelEdit}>取消修改</button>
              <button type="button" class="btn primary" aria-label={'预览'+editLabels[field]+'修改'}
                disabled={locked||!!invalid||value===displayed(field)} onClick={()=>run('preview')}>预览修改</button>
            </div>
          </>}
          {busy&&<p role="status">{busy==='preview'?'正在核对当前资料…':'正在提交并核对结果…'}</p>}
        </section>}
        {notice&&<div class={'own-notice'+(notice.blocked||notice.error?' warn':'')} role={notice.blocked||notice.error?'alert':'status'}>
          {notice.text}{notice.blocked&&<button type="button" class="link" onClick={refresh}>刷新核对</button>}
        </div>}
        <section><h4><Lock/>WhatsApp 隐私</h4>
          <dl>{fields.map(([key,label,map])=>{
            const val=state.privacy?.[key]
            return <div key={key}><dt>{label}</dt><dd class="own-line">{Object.hasOwn(map,val)?map[val]:'未提供'}
              {visibility(key)&&pencil(key)}</dd></div>
          })}</dl>
          <p>联系人例外及其他隐私选项请在手机「设置」里的「隐私」调整，然后在这里刷新。</p>
        </section>
      </>}
  </>
}

export function OwnAccount({rows,selected,select,close,settings,manage}){
  const device=rows.find(row=>accountViewKey(row)===selected)
  useEffect(()=>{
    window.addEventListener('nexus-lock',close)
    return ()=>window.removeEventListener('nexus-lock',close)
  },[close])
  return <Modal title="账号资料与设置" side="right" close={close}>
    <div class="own-panel">
      <select class="control" aria-label="查看账号资料" value={device?selected:''} onChange={e=>select(e.currentTarget.value)}>
        {!device&&<option value="" disabled>{selected?'原连接已变化，请重新选择':'选择要查看的账号'}</option>}
        {rows.map(row=><option key={accountViewKey(row)} value={accountViewKey(row)}>{boxNames[row.role]} · {row.account}</option>)}
      </select>
      {device&&<>
        <Profile key={JSON.stringify([selected,device.phase,device.engine,device.approval])} device={device}/>
        <section>
          <h4><Radio/>此设备<span>{device.phase==='online'?'已连接':device.phase==='reconnecting'?'正在重连':'未连接'}</span></h4>
          <ReceiverOptions key={selected} device={device}/>
          <p>自动恢复仅用于接收。要退出此设备，请在手机「已关联设备」中选择这台电脑并退出。</p>
          <button type="button" class="link" onClick={()=>manage(device)}>本机备注、接收范围与停用</button>
        </section>
      </>}
      <button type="button" class="own-settings" onClick={settings}><Settings/>消息设置 <span>通知、中文拦截与已读同步 · 所有账号</span></button>
    </div>
  </Modal>
}
