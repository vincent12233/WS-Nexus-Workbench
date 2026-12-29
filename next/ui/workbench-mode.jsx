import { useEffect, useState } from 'preact/hooks'
import { call } from './api.js'
import './workbench-mode.css'

const titles={chrome:'Chrome 网页',direct:'自研工作台'}

export function WorkbenchMode(){
  const [info,setInfo]=useState(null)
  const [confirm,review]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,warn]=useState('')
  useEffect(()=>{
    let alive=true
    call('workbench.mode',{}).then(value=>{if(alive)setInfo(value)},e=>{if(alive)warn(e.message)})
    return ()=>{alive=false}
  },[])
  const current=info?.mode||window.nexusWorkbenchMode
  const target=info?.restartRequired?current:current==='direct'?'chrome':'direct'
  async function prepare(){
    setBusy(true);warn('')
    try{
      const drafts=[]
      window.dispatchEvent(new CustomEvent('nexus-flush-workbench',{detail:drafts}))
      if((await Promise.all(drafts)).includes(false))throw Error('草稿未保存，请先回到原会话核对。')
      const state=await call('workbench.mode',{})
      setInfo(state)
      if(state.sending)throw Error('有消息仍在发送，请等待结果后重试。')
      review(true)
    }catch(e){warn(e.message)}
    finally{setBusy(false)}
  }
  async function apply(){
    setBusy(true);warn('')
    try{
      setInfo(await call('workbench.setMode',{mode:target,confirm:true}))
      review(false)
    }catch(e){warn(e.message)}
    finally{setBusy(false)}
  }
  return <section class="workbench-mode" aria-label="消息工作台模式">
    <div class="wb-mode-head">
      <strong>消息工作台 · {titles[current]}</strong>
      {!confirm&&<button class="btn" type="button" disabled={busy} onClick={prepare}>
        {info?.restartRequired?'撤销切换':'切换到'+titles[target]}</button>}
    </div>
    {info?.invalidPreference&&<p role="alert">无法读取上次的工作台设置，本次已使用 Chrome 网页模式。请重新选择需要的模式。</p>}
    {info?.restartRequired?<p role="status">已安排切换到{titles[info.nextMode]}，新发送已暂停。请在系统托盘右键完全退出 WS Nexus，再重新打开。</p>:
      <p>自研工作台支持助理号与已关联客户私聊，可引用回复、收发图片和文件、预览双语消息。待关联、三方和群聊仅供查阅。</p>}
    {confirm&&<>
      <p>本工作区有 {info.drafts} 份草稿，{info.unknown} 条发送结果待核对。{info.unknown>0&&'请在手机上核对，避免重复发送。'}</p>
      {!info.restartRequired&&<p>整个工作区下次启动时切换，确认后暂停新发送。保留原窗口配置和已授权接收。{target==='direct'?'只有网页登录的账号需要在手机上另行配对，发送要重新授权。':'网页版和设备连接分别登录，网页内的收发由 WhatsApp 管理。'}</p>}
      <div class="wb-mode-actions">
        <button type="button" class="btn" disabled={busy} onClick={()=>review(false)}>返回</button>
        <button type="button" class="btn primary" disabled={busy} data-nexus-workbench-mode={target}
          onClick={apply}>{info.restartRequired?'确认撤销切换':'确认下次启动切换'}</button>
      </div>
    </>}
    {error&&<p role="alert" class="mt-error">{error}</p>}
  </section>
}
