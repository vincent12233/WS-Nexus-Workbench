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
export function showUnread(pane){
  const gap=panes.get(pane)?.gap
  if(gap?.el.isConnected){
    pane.scrollTop+=gap.el.getBoundingClientRect().top-pane.getBoundingClientRect().top+Math.max(0,gap.offset-12)
  }else if(pane)pane.scrollTop=pane.scrollHeight
}

export function readPayload(device,pane,phone){
  if(!device?.autoRead||!device.send||device.phase!=='online'||waitingForArchive(device)){
    panes.delete(pane)
    return {}
  }
  const grant=JSON.stringify([device.ticket,device.approval,phone])
  if(grant!==panes.get(pane)?.grant)panes.set(pane,{grant,book:readCoverage()})
  const state=panes.get(pane),{book}=state
  state.gap=null
  const bounds=pane.getBoundingClientRect(),height=bounds.bottom-bounds.top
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
  return ids.length?{readTicket:device.ticket,readApproval:device.approval,phone,readIds:ids.slice(-512)}:{}
}
