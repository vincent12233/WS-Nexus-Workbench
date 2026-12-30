import {waitingForArchive} from './reception-state.mjs'

// Each row records only ranges actually on screen. A fast scroll cannot
// bridge a skipped section. Row height changes invalidate the measurement.
export function readCoverage(){
  const seen=new Map()
  return {
    see(id,top,height,viewport){
      if(height<=0||viewport<=0)return false
      let row=seen.get(id)
      if(row?.height!==height){
        row={height,ranges:[],complete:false}
        seen.set(id,row)
      }
      if(row.complete)return true
      if(top>=viewport||top+height<=0)return false
      // A row shorter than the pane can still straddle two scroll positions.
      if(top>=-1&&top+height<=viewport+1)return row.complete=true
      const parts=[...row.ranges,[Math.max(0,-top),Math.min(height,viewport-top)]].sort((a,b)=>a[0]-b[0])
      row.ranges=[]
      for(const part of parts){
        const tail=row.ranges.at(-1)
        if(tail&&part[0]<=tail[1]+1)tail[1]=Math.max(tail[1],part[1])
        else row.ranges.push(part)
      }
      return row.complete=row.ranges[0][0]<=1&&row.ranges[0][1]>=height-1
    },
    next(id){
      const first=seen.get(id)?.ranges[0]
      return first&&first[0]<=1?first[1]:0
    },
    retain(current){for(const id of seen.keys())if(!current.has(id))seen.delete(id)}
  }
}

const panes=new WeakMap()

// In a short or floating chat the whole .chat-center can scroll independently
// of .messages. A row inside the inner pane may be clipped by either viewport.
function visibleBounds(pane){
  const win=pane.ownerDocument?.defaultView
  const rect=pane.getBoundingClientRect()
  const host=pane.closest?.('.chat-center')
  const frame=host?.getBoundingClientRect()
  const frameTop=frame?frame.top+(host.clientTop||0):0
  const paneTop=rect.top+(pane.clientTop||0)
  const end=paneTop+(pane.clientHeight??rect.bottom-rect.top)
  const top=Math.max(0,frameTop,paneTop)
  const bottom=Math.min(end,win?.innerHeight??Infinity,frame?frameTop+host.clientHeight:Infinity)
  // Coverage tracks vertical ranges, so never credit a horizontally clipped line.
  const clipped=rect.left<Math.max(0,frame?.left??0)-1||
    rect.right>Math.min(frame?.right??Infinity,win?.innerWidth??Infinity)+1
  return {top,bottom,visible:!clipped&&bottom>top,endVisible:bottom>=end-1}
}

export function atReadingEnd(pane){
  if(pane.scrollTop+pane.clientHeight+4<pane.scrollHeight)return false
  const bounds=visibleBounds(pane)
  return bounds.visible&&bounds.endVisible
}

export function showUnread(pane){
  if(!pane)return
  const host=pane.closest?.('.chat-center')
  if(host){
    const top=host.getBoundingClientRect().top+(host.clientTop||0)
    const rect=pane.getBoundingClientRect()
    if(rect.top<top)host.scrollTop+=rect.top-top
    else if(rect.bottom>top+host.clientHeight)host.scrollTop+=rect.bottom-top-host.clientHeight
  }
  const gap=panes.get(pane)?.gap
  if(gap?.el.isConnected){
    pane.scrollTop+=gap.el.getBoundingClientRect().top-pane.getBoundingClientRect().top+Math.max(0,gap.offset-12)
  }else pane.scrollTop=pane.scrollHeight
}

export function readPayload(device,pane,phone){
  if(!device?.phoneRead&&(!device?.autoRead||!device.send)){
    panes.delete(pane)
    return {}
  }
  // Committing a local read removes its eligible phone keys. If this grant
  // is still present but temporarily unavailable, remeasure when it resumes.
  if(device.phase!=='online'||waitingForArchive(device)){
    panes.delete(pane)
    return null
  }
  const grant=JSON.stringify([device.role,device.account,device.ticket,device.approval,phone,device.phoneRead])
  if(grant!==panes.get(pane)?.grant)panes.set(pane,{grant,book:readCoverage()})
  const state=panes.get(pane),{book}=state
  const bounds=visibleBounds(pane),height=bounds.bottom-bounds.top
  if(!bounds.visible)return null
  state.gap=null
  const ids=[],present=new Set()
  let partial=false
  for(const el of pane.querySelectorAll('[data-live-id]')){
    const id=Number(el.dataset.liveId)
    if(!Number.isSafeInteger(id)||id<=0||present.has(id)||el.dataset.outgoing==='true'||el.dataset.unreadLive==='false')continue
    present.add(id)
    const rect=el.getBoundingClientRect()
    if(book.see(id,rect.top-bounds.top,rect.height,height))ids.push(id)
    else if(el.dataset.unreadLive==='true'||el.dataset.unreadLive==null&&rect.height>height&&rect.bottom>bounds.top&&rect.top<bounds.bottom){
      state.gap??={el,offset:book.next(id)}
      partial=true
    }
  }
  book.retain(present)
  if(partial)return null
  return ids.length?{readTicket:device.ticket,readApproval:device.approval,phone,readIds:ids.slice(-512),
    ...(device.phoneRead?{readRevision:device.phoneRead}:{})}:{}
}

function readable(pane,blocked){
  const doc=pane.ownerDocument
  if(!pane.isConnected||doc.hidden||!doc.hasFocus()||!pane.clientHeight)return false
  const dialog=doc.querySelector('dialog[open]')
  const inert=pane.closest('[inert]')
  const dock=doc.querySelector('.desk-dock')
  if(dialog){
    blocked?.observe(dialog,{attributeFilter:['open']})
    // A dialog can be removed before the browser emits its close event.
    if(dialog.parentElement)blocked?.observe(dialog.parentElement,{childList:true})
    return false
  }
  if(inert){
    blocked?.observe(inert,{attributeFilter:['inert']})
    return false
  }
  if(dock){
    const a=pane.getBoundingClientRect(),b=dock.getBoundingClientRect()
    if(a.right>b.left&&b.right>a.left&&a.bottom>b.top&&b.bottom>a.top){
      blocked?.observe(dock,{attributeFilter:['class','style']})
      if(dock.parentElement)blocked?.observe(dock.parentElement,{childList:true})
      return false
    }
  }
  return true
}

export function watchReading(read,pane){
  if(!pane)return
  const doc=pane.ownerDocument,win=doc.defaultView
  const host=pane.closest('.chat-center')
  const blocked=new win.MutationObserver(check)
  const size=new win.ResizeObserver(check)
  let live=true
  function check(){
    if(!live)return
    blocked.disconnect()
    if(readable(pane,blocked))read()
  }
  win.addEventListener('focus',check)
  win.addEventListener('resize',check)
  win.addEventListener('scroll',check)
  doc.addEventListener('visibilitychange',check)
  pane.addEventListener('scroll',check)
  host?.addEventListener('scroll',check)
  size.observe(pane)
  if(host)size.observe(host)
  for(const row of pane.querySelectorAll('[data-unread-live="true"]'))size.observe(row)
  check()
  return ()=>{
    live=false
    size.disconnect()
    blocked.disconnect()
    win.removeEventListener('focus',check)
    win.removeEventListener('resize',check)
    win.removeEventListener('scroll',check)
    doc.removeEventListener('visibilitychange',check)
    pane.removeEventListener('scroll',check)
    host?.removeEventListener('scroll',check)
  }
}

// The room cursor advances in arrival order. A skipped row would otherwise
// become permanently ineligible when the operator confirms a whole page.
export function roomPageRead(device,pane,ids){
  if(!ids.length||!pane||!readable(pane))return null
  const mark={op:'read',last:ids.at(-1)}
  if(!device?.autoRead&&!device?.phoneRead)return visibleBounds(pane).visible?mark:null
  const payload=readPayload(device,pane)
  if(!payload?.readIds||!atReadingEnd(pane)||
      payload.readIds.length!==ids.length||ids.some((id,i)=>payload.readIds[i]!==id))return null
  return {...mark,readTicket:payload.readTicket,readApproval:payload.readApproval,readIds:payload.readIds,
    ...(payload.readRevision?{readRevision:payload.readRevision}:{})}
}
