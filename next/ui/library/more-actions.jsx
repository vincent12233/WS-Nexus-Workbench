import {useRef} from 'preact/hooks'
import {Dropdown} from 'antd'
import {Ellipsis} from '../icons.js'

// Occasional row actions behind one button. Each item is
// [key, label, Icon, action, {danger, title}], or null for a divider.
export function MoreActions({label,items,disabled}){
  const host=useRef()
  // A divider only makes sense between two items.
  items=items.filter((item,i)=>item||i&&items[i+1])
  if(!items.length)return null
  return <span class="more-actions" ref={host}>
    <Dropdown trigger={['click']} placement="bottomRight" autoFocus disabled={disabled} menu={{items:items.map(item=>{
      if(!item)return {type:'divider'}
      const [key,text,Icon,action,{danger,title}={}]=item
      return {key,danger,icon:<Icon/>,label:<span title={title}>{text}</span>,onClick:({domEvent})=>{
        // The menu disappears, so dialogs return focus to the button. The same
        // Enter key must not then press whatever just received focus.
        domEvent.preventDefault()
        host.current?.querySelector('button').focus()
        action()
      }}
    })}}>
      <button type="button" className="btn" disabled={disabled} aria-label={label}><Ellipsis/></button>
    </Dropdown>
  </span>
}
