import {useEffect,useState} from 'preact/hooks'
import {call} from './api.js'
import {Modal} from './modules.jsx'
import {boxNames} from './data.js'
import {accountViewKey} from './direct-desk.jsx'
import {ReceiverOptions} from './sync-center.jsx'
import UserCircle from '~icons/tabler/user-circle'
import {RotateCcw,Lock,Radio,Settings} from './icons.js'
import './own-account.css'

const audience={all:'所有人',contacts:'我的联系人',contact_blacklist:'我的联系人（有例外）',none:'无人'}
const fields=[
  ['last','最后上线时间',audience],
  ['online','在线状态',{all:'所有人',match_last_seen:'同最后上线时间'}],
  ['profile','头像可见范围',audience],['status','简介可见范围',audience],
  ['groupadd','谁能把我加入群组',audience],['readreceipts','已读回执',{all:'开启',none:'关闭'}]
]

function Profile({device}){
  const [state,show]=useState(null)
  const [nickname,remark]=useState('')
  const [attempt,reload]=useState(0)
  const {generation,account,role,ticket:connection,approval,engine,phase}=device
  const ready=phase==='online'&&engine==='baileys'
  useEffect(()=>{
    if(!ready)return
    let live=true,timer,request
    function cancel(){
      live=false
      clearTimeout(timer)
      if(request)call('workbench.self',{request,cancel:true}).catch(()=>{})
      request=null
    }
    async function fetch(){
      try{
        const result=await call('workbench.self',{role,account,generation,connection,approval,request})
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
  const loading=ready&&!state
  const photo=/^data:image\/(jpeg|png|webp);base64,/.test(state?.photo)?state.photo:''
  const name=state?.name||boxNames[role]+' '+account
  return <>
    <div class="own-identity">
      {photo?<img alt="我的 WhatsApp 头像" src={photo}/>:<UserCircle/>}
      <div><h3 dir="auto">{name}</h3><bdi>{device.phone}</bdi>
        {nickname&&<small>本机备注 · <bdi>{nickname}</bdi></small>}
      </div>
      {ready&&<button class="icon" type="button" disabled={loading} aria-label="刷新本人资料" title="刷新本人资料"
        onClick={()=>{show(null);reload(n=>n+1)}}><RotateCcw/></button>}
    </div>
    {loading?<p role="status">正在读取本人的 WhatsApp 资料…</p>:
      !ready?<p role="status">{phase==='online'?'当前连接方式无法读取个人资料。':'连接恢复后可查看个人资料。'}</p>:
      state?.failed?<p role="alert">暂时无法确认个人资料，请检查连接后刷新。</p>:<>
        {!state.name&&<p>设备未提供公开名称，当前显示本机账号编号。</p>}
        <p class="own-about">简介　<bdi>{state.about||'设备未提供'}</bdi></p>
        <section><h4><Lock/>WhatsApp 隐私</h4>
          <dl>{fields.map(([key,label,map])=>{
            const val=state.privacy?.[key]
            return <div key={key}><dt>{label}</dt><dd>{Object.hasOwn(map,val)?map[val]:'未提供'}</dd></div>
          })}</dl>
          <p>在手机 WhatsApp 的「设置」里点头像修改资料，或进入「隐私」调整可见范围。修改后可在这里刷新。</p>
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
