import WorldPin from '~icons/tabler/world-pin'
import WorldOff from '~icons/tabler/world-x'
import './pin-length.css'

export const PinAll=({pinned})=>pinned?<WorldOff/>:<WorldPin/>
export const defaultPin='604800'
const lengths=[['86400','24 小时'],[defaultPin,'7 天'],['2592000','30 天']]

// How long a pin for everyone lasts, as on the phone. Who sees it is said before it is confirmed.
export function PinLength({value,choose,disabled,group,replaces}){
  return <>
    <fieldset class="pin-length" disabled={disabled}>
      <legend>置顶时长</legend>
      {lengths.map(([seconds,label])=><label key={seconds}>
        <input type="radio" name="pin-length" value={seconds} checked={value===seconds} onChange={()=>choose(seconds)}/>{label}
      </label>)}
    </fieldset>
    <p>{group?'全群成员都会看到这条置顶，群里会出现置顶提示。':'对方也会看到这条置顶，聊天里会出现置顶提示。'}到期后自动取消。</p>
    {replaces&&<div><small>已有 3 条置顶，确认后最早的一条会被替换</small><div class="as-preview">{replaces}</div></div>}
  </>
}
export const unpinNote=group=>group?'将为全群取消这条置顶，消息本身不受影响。':'将为双方取消这条置顶，消息本身不受影响。'
