import { Fragment } from 'preact'
import { Pin, Star } from './icons.js'
import StarOff from '~icons/tabler/star-off'
import PinOff from '~icons/tabler/pinned-off'

// Both are marks of this workspace alone, in private chats and groups.
export function MarkButtons({star,pin,mark,disabled}){
  return <Fragment>
    <button type="button" class="icon" title={star?'取消星标':'星标 · 仅本机可见'} aria-label={star?'取消星标':'星标消息'} disabled={disabled}
      onClick={()=>mark('star',!star)}>{star?<StarOff/>:<Star/>}</button>
    <button type="button" class="icon" title={pin?'取消置顶':'置顶 · 仅本机可见'} aria-label={pin?'取消置顶':'置顶消息'} disabled={disabled}
      onClick={()=>mark('pin',!pin)}>{pin?<PinOff/>:<Pin/>}</button>
  </Fragment>
}

export const BubbleMarks=({star,pin})=><Fragment>
  {star&&<span class="bubble-mark" role="img" aria-label="已星标" title="已星标 · 仅本机可见"><Star/></span>}
  {pin&&<span class="bubble-mark" role="img" aria-label="已置顶" title="已置顶 · 仅本机可见"><Pin/></span>}
</Fragment>
