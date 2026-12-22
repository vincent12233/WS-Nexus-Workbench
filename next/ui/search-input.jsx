import { useRef, useState } from 'preact/hooks'

// Keep the IME's intermediate value local, including during a background refresh.
// Only a committed value should reset paging, selection or trigger a lookup.
export function SearchInput({value,onInput,inputRef,onCompositionStart,...props}){
  const [draft,setDraft]=useState(null)
  const composing=useRef(false)
  function commit(e){
    if(e.currentTarget.value!==value)onInput(e)
  }
  // Preact needs native lowercase event names for composition events.
  return <input {...props} ref={inputRef} value={draft??value}
    oncompositionstart={e=>{
      composing.current=true
      setDraft(e.currentTarget.value)
      onCompositionStart?.(e)
    }}
    onInput={e=>{
      if(composing.current||e.isComposing)setDraft(e.currentTarget.value)
      else commit(e)
    }}
    oncompositionend={e=>{
      composing.current=false
      setDraft(null)
      commit(e)
    }}/>
}
