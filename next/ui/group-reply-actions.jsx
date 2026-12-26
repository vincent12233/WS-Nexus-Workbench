import {useState} from 'preact/hooks'
import {call} from './api.js'
import {Modal} from './modules.jsx'
import {groupMutation,reasonLabel,taskAge} from './group-replies.mjs'

export function GroupReplyActions({role,account,id,generation,message,disabled,notify,refresh}){
  const task=message.groupReply
  const [owner,setOwner]=useState(null)
  const [saving,setSaving]=useState(false)
  const label=task?.done?'恢复待回复':task?'处理完成':'标记待回复'
  const level=task&&!task.done&&taskAge(task.ageMinutes)
  async function update(op,value){
    if(disabled||saving)return
    setSaving(true)
    try{
      const args=groupMutation({role,account,id,generation,messageId:message.id,version:task?.version},op,value)
      await call('assistant.groupReplies',args)
      notify(op==='assign'?args.owner?'已登记负责人':'已取消认领':op==='done'?'已处理，未发送群消息':'已加入群聊待回复',true)
    }catch(e){notify(e.message)}
    finally{setSaving(false);setOwner(null);refresh()}
  }
  return <span class="group-reply-actions" data-late={!!level}>
    {task&&<span class="group-reply-status">{reasonLabel[task.reason]} · {task.done?'已处理':level||'待回复'}{task.owner&&' · '+task.owner}</span>}
    {task&&!task.done&&<button type="button" class="link" disabled={disabled||saving} onClick={()=>setOwner(task.owner||'')}>{task.owner?'转交':'认领'}</button>}
    <button type="button" class="link" disabled={disabled||saving} onClick={()=>update(!task?'mark':task.done?'reopen':'done')}>{label}</button>
    {owner!==null&&<Modal title={task?.owner?'转交群消息':'认领群消息'} close={()=>{if(!saving)setOwner(null)}}>
      <form class="as-form" onSubmit={e=>{e.preventDefault();if(owner.trim())update('assign',owner)}}>
        <label class="field">负责人<input class="control" maxLength={60} required value={owner}
          placeholder="输入姓名或昵称" onInput={e=>setOwner(e.currentTarget.value)}/></label>
        <small>仅在此工作区登记，不会发送消息或通知对方。</small>
        <div class="form-actions">
          {task?.owner&&<button type="button" class="link" disabled={saving} onClick={()=>update('assign','')}>取消认领</button>}
          <button class="btn primary" disabled={saving||!owner.trim()||owner.trim()===task?.owner}>保存负责人</button>
        </div>
      </form>
    </Modal>}
  </span>
}
