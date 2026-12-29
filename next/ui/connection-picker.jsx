import { useLayoutEffect } from 'preact/hooks'

// Both linked-device engines share the transport, never their pairing or grants.
export const backupDevice=row=>row?.transport==='device'&&row.engine==='whatsmeow'
export const deviceName=row=>backupDevice(row)?'内置备用 · Whatsmeow':'设备直连'
export const deviceEngine=row=>backupDevice(row)?'whatsmeow':'baileys'

// The checkbox lives only in the current setup form. A new phone or engine
// remounts it. Once submitted, permission belongs to this probe alone.
export function PairOnProbe(){
  return <label><input type="checkbox" name="pairOnProbe" autoComplete="off" aria-label="核对时直接显示二维码"/> 核对时直接显示二维码
    <br/><span class="mt-hint">仅限本次在前台显示。请用自己的手机扫码，关联这台电脑。</span>
  </label>
}

export const pairingVisible=()=>!document.hidden&&document.hasFocus()

export function usePairOnProbe(task){
  useLayoutEffect(()=>{
    const revoke=()=>{if(task.current)task.current.showPairing=false}
    window.addEventListener('blur',revoke)
    document.addEventListener('visibilitychange',revoke)
    return ()=>{
      window.removeEventListener('blur',revoke)
      document.removeEventListener('visibilitychange',revoke)
    }
  },[task])
  return (form,approved=false)=>pairingVisible()&&(approved||!!form.elements.namedItem('pairOnProbe')?.checked)
}

export function consumePairing(task){
  const accepted=task.showPairing
  task.showPairing=false
  return accepted&&pairingVisible()
}

export function ConnectionPicker({config,choose,binding=false}){
  const external=config.transport==='waha'
  const value=external?'waha':!binding&&backupDevice(config)?'whatsmeow':'device'
  const controls=<div class="connection-picker">
    <label class="field">{binding?'接入偏好':'接入方式'}
      <select value={value} onChange={e=>choose(e.currentTarget.value)}>
        <option value="device">{binding?'内置扫码 · 登录时选择连接方式':'设备直连'}</option>
        {!binding&&<option value="whatsmeow">内置备用 · Whatsmeow</option>}
        {external&&<option value="waha">本机 WAHA · 高级选项</option>}
      </select>
    </label>
    {!external&&<details>
      <summary>高级选项</summary>
      <button type="button" class="link" onClick={()=>choose('waha')}>使用本机 WAHA</button>
    </details>}
  </div>
  if(window.nexusWorkbenchMode!=='direct'||external||backupDevice(config))return controls
  return <details class="connection-picker">
    <summary>{binding?'内置扫码':'设备直连'} · 高级连接选项</summary>
    {controls}
  </details>
}
