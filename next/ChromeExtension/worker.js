// Only this extension's top-level content script on WhatsApp Web may connect.
// One active tab per dedicated Chrome profile. No listening page API.
let current
chrome.runtime.onConnect.addListener(port=>{
  const source=port.sender
  if(port.name!=='current-contact'||source?.id!==chrome.runtime.id||source.frameId!==0||
      source.origin!=='https://web.whatsapp.com'||!source.tab?.active){
    port.disconnect()
    return
  }
  current?.stop()
  let native,closed=false
  function stop(){
    if(closed)return
    closed=true
    if(current?.port===port)current=null
    native?.disconnect()
    port.disconnect()
  }
  current={port,stop}
  try{native=chrome.runtime.connectNative('com.wsnexus.customer')}catch{return stop()}
  native.onDisconnect.addListener(()=>{void chrome.runtime.lastError;stop()})
  port.onDisconnect.addListener(stop)
  // A sustained connection resets reconnect backoff on the content side.
  setTimeout(()=>{if(!closed)port.postMessage({ready:true})},5000)
  port.onMessage.addListener(message=>{
    if(current?.port!==port)return
    const phone=message?.phone
    if(typeof phone!=='string'||phone!==''&&!/^\+[1-9]\d{6,14}$/.test(phone))return
    try{native.postMessage({phone})}catch{stop()}
  })
})
