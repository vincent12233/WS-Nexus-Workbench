import { useEffect, useRef, useState } from 'preact/hooks'
import Smile from '~icons/tabler/mood-smile'

// A short offline set. Windows opens the full one with Win + period.
const groups=Object.entries({
  表情:'😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 😉 😍 🥰 😘 😋 😎 🤩 🥳 😏 🤔 🤗 🤭 😴 😌 😔 😢 😭 😤 😡 😱 😳 😅 🙄 😬 🤒 🤧 🥺',
  手势:'👍 👎 👌 ✌️ 🤞 🤝 🙏 👏 🙌 💪 👋 ✋ 👉 👈 👆 👇 ☝️ 🤙 ✊ 👀 🙋 🙆 🙅 🤷',
  心意:'❤️ 🧡 💛 💚 💙 💜 🖤 💕 💖 💔 🌹 💐 🌸 🎉 🎊 🎁 🎂 🏆 ⭐ ✨ 🔥 💯',
  办公:'✅ ☑️ ❌ ❗ ❓ ⚠️ 📌 📎 📄 📦 🚚 ✈️ 🏠 🏢 🛒 💰 💵 💳 🧾 📊 📈 📅 ⏰ ⏳ 📞 📱 💻 📧 📷 🔒 🔑 💡',
  生活:'☀️ 🌙 ☁️ 🌧️ 🌈 ❄️ ☕ 🍵 🍺 🍷 🍚 🍜 🍕 🍎 🍉 ⚽ 🎵 🚗 🏖️ 🐶 🐱'
}).map(([name,list])=>[name,[...new Set(list.split(' '))]])

/** Write at the cursor like typing, so undo, length limits and draft saving keep working. */
export function typeAtCursor(field,text){
  const from=document.activeElement
  field.focus()
  // After a dialog the field can have focus while the page selection is still elsewhere.
  field.setSelectionRange(field.selectionStart,field.selectionEnd)
  if(!document.execCommand('insertText',false,text)&&field.value.length+text.length<=field.maxLength){
    field.setRangeText(text,field.selectionStart,field.selectionEnd,'end')
    field.dispatchEvent(new Event('input',{bubbles:true}))
  }
  if(from!==field&&from?.closest?.('.emoji-panel'))from.focus()
}

/** Shared by every composer of the message workbench. Choosing only edits the draft. */
export function EmojiPicker({disabled}){
  const [open,setOpen]=useState(false)
  const toggle=useRef()
  const field=()=>toggle.current?.closest('.compose')?.querySelector('textarea')
  // Keep the cursor in the draft while the mouse is used.
  const stay=e=>e.preventDefault()
  function close(){setOpen(false);field()?.focus()}
  useEffect(()=>{
    if(!open)return
    const outside=e=>{if(!toggle.current?.closest('.compose')?.contains(e.target))setOpen(false)}
    const escape=e=>{if(e.key==='Escape'&&!e.defaultPrevented&&toggle.current?.closest('.compose')?.contains(e.target)){e.preventDefault();close()}}
    document.addEventListener('pointerdown',outside)
    document.addEventListener('keydown',escape)
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape)}
  },[open])
  useEffect(()=>{if(disabled)setOpen(false)},[disabled])
  // One stable element: the panel must not move the draft field beside it, which would lose its cursor.
  return <span class="emoji-picker">
    <button ref={toggle} type="button" class="icon emoji-toggle" aria-label="插入表情" title="插入表情" aria-expanded={open}
      disabled={disabled} onMouseDown={stay} onClick={()=>open?close():setOpen(true)}><Smile/></button>
    {open&&<div class="emoji-panel" role="group" aria-label="选择表情">
      {groups.map(([name,list])=><section key={name} aria-label={name}>
        <strong>{name}</strong>
        <div>{list.map(emoji=><button key={emoji} type="button" onMouseDown={stay}
          onClick={()=>{const draft=field();if(draft&&!draft.readOnly)typeAtCursor(draft,emoji)}}>{emoji}</button>)}</div>
      </section>)}
    </div>}
  </span>
}
