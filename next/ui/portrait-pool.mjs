// Retain only thumbnails, while a visible row uses this exact source/version.
// A virtual list may mount many messages from the same sender in one frame.
const thumbnails=new Map()

export function observeThumbnail(host,key,load,show) {
  let entry,closed=false
  function release(){
    if(!entry)return
    if(--entry.users===0)thumbnails.delete(key)
    entry=undefined
  }
  const observer=new IntersectionObserver(entries=>{
    if(closed)return
    if(!entries.at(-1)?.isIntersecting){
      if(entry){release();show('')}
      return
    }
    if(entry)return
    entry=thumbnails.get(key)
    if(!entry){
      entry={users:0,result:Promise.resolve().then(load).catch(()=>'')}
      thumbnails.set(key,entry)
    }
    entry.users++
    const current=entry
    current.result.then(url=>{if(current===entry)show(url)})
  },{rootMargin:'120px'})
  observer.observe(host)
  return ()=>{closed=true;observer.disconnect();release()}
}
