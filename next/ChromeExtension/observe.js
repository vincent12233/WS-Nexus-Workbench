(()=>{
  let last,port,retry=0,timer,frame
  function send(force=false){
    if(document.hidden)return
    const phone=visibleCandidate(document.querySelector('#main header'))
    if(!force&&last===phone)return
    last=phone
    try{port?.postMessage({phone})}catch{last=undefined}
  }
  function connect(){
    if(document.hidden||port)return
    try{
      const connection=port=chrome.runtime.connect({name:'current-contact'})
      connection.onDisconnect.addListener(()=>{
        void chrome.runtime.lastError
        if(port!==connection)return
        port=undefined
        clearTimeout(timer)
        timer=setTimeout(connect,Math.min(30000,1000*2**Math.min(++retry,5)))
      })
      connection.onMessage.addListener(()=>{retry=0})
      send(true)
    }catch{/* Extension disabled or replaced. */}
  }
  function schedule(){
    if(!frame&&!document.hidden)frame=requestAnimationFrame(()=>{frame=null;send()})
  }
  const observer=new MutationObserver(schedule)
  observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,
    attributeFilter:['title','hidden','data-icon','data-testid','style']})
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){port?.disconnect();port=undefined;last=undefined}
    else connect()
  })
  window.addEventListener('pagehide',()=>{port?.disconnect();port=undefined;last=undefined})
  window.addEventListener('pageshow',connect)
  setInterval(()=>send(true),3000)
  connect()
})()
