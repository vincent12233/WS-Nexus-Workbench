import {useEffect,useRef,useState} from 'preact/hooks'
import {Users} from './icons.js'
import {call} from './api.js'
import './group-picture.css'

// Only render the bytes of the current encrypted-workspace entry. A row reused
// for another account must never show its predecessor's thumbnail, even briefly.
export function GroupPicture({group,className='grp-picture'}){
  const ref=useRef()
  const key=group?.picture
  const [image,setImage]=useState()
  useEffect(()=>{
    setImage(null)
    if(!key)return
    let live=true
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(e=>e.isIntersecting))return
      observer.disconnect()
      call('assistant.groupPicture',{picture:key}).then(({photo})=>{
        if(live&&/^data:image\/(png|jpeg|webp);base64,/.test(photo))setImage({key,photo})
      }).catch(()=>{})
    })
    observer.observe(ref.current)
    return ()=>{live=false;observer.disconnect()}
  },[key])
  return <span ref={ref} class={'group-picture '+className} aria-hidden="true">
    {key&&image?.key===key
      ?<img src={image.photo} alt="" decoding="async" onError={()=>setImage(null)}/>
      :<Users/>}
  </span>
}
