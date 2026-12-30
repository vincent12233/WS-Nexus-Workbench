import test from 'node:test'
import assert from 'node:assert/strict'
import {atReadingEnd, readCoverage, readPayload, roomPageRead, showUnread, watchReading} from './reading-coverage.mjs'

test('phone sync with send disabled waits for visible coverage under a single policy revision',()=>{
  const device={ticket:'device',approval:1,phoneRead:2,autoRead:false,send:false,phase:'online'}
  let top=0
  const row={dataset:{liveId:'44',unreadLive:'true'},getBoundingClientRect:()=>({top,bottom:top+200,height:200})}
  const pane={getBoundingClientRect:()=>({top:0,bottom:100}),querySelectorAll:()=>[row]}
  assert.equal(readPayload(device,pane),null)
  top=-100
  device.phoneRead=4
  assert.equal(readPayload(device,pane),null)
  top=0
  assert.deepEqual(readPayload(device,pane,'peer'),null)
  top=-100
  assert.deepEqual(readPayload(device,pane,'peer'),{readTicket:'device',readApproval:1,phone:'peer',readIds:[44],readRevision:4})
  assert.deepEqual(readPayload({...device,phoneRead:0},pane),{})
})

test('a jump skips the middle of a long message, reading the missing portion completes it',()=>{
  const book=readCoverage()
  assert.equal(book.see(7,0,300,100),false)
  assert.equal(book.see(7,-200,300,100),false)
  assert.equal(book.see(7,-100,300,100),true)
  assert.equal(book.see(7,-100,340,100),false)
  assert.equal(book.see(8,20,20,100),true)
})
test('receipts keep the exact rows seen across viewports, constrained to a single connection grant',()=>{
  const device={ticket:'a',approval:1,autoRead:true,send:true,phase:'online'}
  const pane={getBoundingClientRect:()=>({top:0,bottom:500}),querySelectorAll:()=>rows}
  let rows=Array.from({length:51},(_,i)=>({dataset:{liveId:String(i+1)},getBoundingClientRect:()=>({top:i*10,bottom:i*10+10,height:10})}))
  assert.equal(readPayload(device,pane).readIds.length,50)
  rows=[rows[50],{...rows[0],dataset:{liveId:'52'}}]
  const data=readPayload(device,pane)
  assert.deepEqual(data.readIds,[52])
  // Messages no longer in the current render cannot be submitted.
  assert.deepEqual(readPayload({...device,approval:2},pane).readIds,[52])
  assert.deepEqual(readPayload({...device,send:false},pane),{})
})
test('more than 50 visible rows are retained without duplicating the overlap',()=>{
  let top=0
  const rows=Array.from({length:78},(_,i)=>({dataset:{liveId:String(i+1)},getBoundingClientRect:()=>({top:i*10-top,bottom:i*10-top+10,height:10})}))
  const pane={getBoundingClientRect:()=>({top:0,bottom:500}),querySelectorAll:()=>rows}
  const device={ticket:'b',approval:3,autoRead:true,send:true,phase:'online'}
  readPayload(device,pane)
  top=280
  assert.deepEqual(readPayload(device,pane).readIds,rows.map((_,i)=>i+1))
  assert.equal(readPayload({...device,ticket:'new'},pane).readIds.length,50)
})

test('opening at the bottom cannot consume an unseen incoming device message',()=>{
  const device={ticket:'a',approval:1,autoRead:true,send:true,phase:'online'}
  let top=-50
  const rows=[0,1].map(i=>({dataset:{liveId:String(i+1),unreadLive:'true'},
    getBoundingClientRect:()=>({top:top+i*50,bottom:top+(i+1)*50,height:50})}))
  const pane={getBoundingClientRect:()=>({top:0,bottom:50}),querySelectorAll:()=>rows}
  assert.equal(readPayload(device,pane),null)
  top=0
  assert.deepEqual(readPayload(device,pane).readIds,[1,2])
})

test('a temporary sync pause cannot turn an authorized phone read into a local-only read',()=>{
  const pane={getBoundingClientRect:()=>({top:0,bottom:80}),querySelectorAll:()=>[]}
  for(const role of ['assistant','third','support','vip']){
    const device={role,autoRead:true,send:true,ticket:'current',approval:2,phase:'online'}
    for(const phase of ['reconnecting','syncing','waiting'])assert.equal(readPayload({...device,phase},pane),null)
    assert.deepEqual(readPayload({...device,autoRead:false},pane),{})
    assert.deepEqual(readPayload({...device,archiveWaiting:true},pane),['support','vip'].includes(role)?{}:null)
  }
})

function reader(count){
  const target=new EventTarget(),doc=new EventTarget()
  const observers=[]
  doc.defaultView=target
  target.ResizeObserver=target.MutationObserver=class {
    constructor(check){this.check=check;observers.push(this)}
    observe(){this.active=true}
    disconnect(){this.active=false}
  }
  Object.assign(doc,{hasFocus:()=>!doc.blurred,querySelector:q=>q==='dialog[open]'?doc.dialog:doc.dock})
  const pane=Object.assign(new EventTarget(),{
    ownerDocument:doc,isConnected:true,clientHeight:100,scrollTop:0,scrollHeight:count*10+30,
    closest:selector=>selector==='[inert]'?pane.blocked:pane.host,
    getBoundingClientRect:()=>({top:0,bottom:pane.clientHeight,left:0,right:100})
  })
  const rows=Array.from({length:count},(_,i)=>({
    dataset:{liveId:String(i+1),unreadLive:'true'},
    getBoundingClientRect:()=>({height:10,top:i*10-pane.scrollTop,bottom:i*10-pane.scrollTop+10})
  }))
  pane.querySelectorAll=()=>rows
  function update(){for(const observer of observers)if(observer.active)observer.check()}
  return {pane,doc,update,rows,scroll:y=>{pane.scrollTop=y;pane.dispatchEvent(new Event('scroll'))}}
}

for(const role of ['support','vip'])
test(role+' unread pages only hand off a complete, visible page on explicit confirmation',()=>{
  const device={role,ticket:'grant',approval:3,autoRead:true,send:true,phase:'online'}
  const {pane,doc,scroll}=reader(50)
  const ids=Array.from({length:50},(_,i)=>i+1)
  const mark=()=>roomPageRead(device,pane,ids)
  const stop=watchReading(()=>readPayload(device,pane),pane)
  scroll(430)
  assert.equal(mark(),null) // Jumped over the middle.
  doc.blurred=true
  for(let y=100;y<500;y+=100)scroll(y)
  doc.blurred=false
  scroll(430)
  assert.equal(mark(),null)
  for(let y=100;y<500;y+=100)scroll(y)
  assert.equal(mark(),null) // Not at the end yet.
  scroll(430)
  assert.deepEqual(mark(),{op:'read',last:50,readTicket:'grant',readApproval:3,readIds:ids})
  doc.dialog={parentElement:{}}
  assert.equal(mark(),null)
  doc.dialog=null
  assert.equal(roomPageRead(device,pane,[...ids,51]),null)
  assert.equal(roomPageRead({...device,approval:4},pane,ids),null)
  assert.deepEqual(roomPageRead(null,pane,ids),{op:'read',last:50})
  stop()
})

test('a pane becoming visible or a removed overlay resumes observation without requiring a scroll',()=>{
  const {pane,doc,update,scroll}=reader(1)
  let reads=0
  pane.clientHeight=0
  const stop=watchReading(()=>reads++,pane)
  assert.equal(reads,0)
  pane.clientHeight=100
  doc.dialog={parentElement:{}}
  update()
  doc.dialog=null
  pane.blocked={}
  update()
  pane.blocked=null
  doc.dock={parentElement:{},getBoundingClientRect:()=>({left:50,right:120,top:10,bottom:60})}
  update()
  assert.equal(reads,0)
  doc.dock=null
  update()
  assert.ok(reads>0)
  stop()
  const end=reads
  update();scroll(10);doc.defaultView.dispatchEvent(new Event('focus'))
  assert.equal(reads,end)
})

test('scrolling across a split message completes coverage only after every line was visible under the same grant',()=>{
  // A message can fit in the pane and still straddle two scroll positions.
  let top=60
  const row={dataset:{liveId:'7',unreadLive:'true'},getBoundingClientRect:()=>({top,bottom:top+80,height:80})}
  const pane={getBoundingClientRect:()=>({top:0,bottom:100}),querySelectorAll:()=>[row]}
  for(const role of ['assistant','support','vip']){
    const device={role,ticket:role,approval:1,autoRead:true,send:true,phase:'online'}
    top=60
    assert.equal(readPayload(device,pane),null)
    top=-50
    assert.equal(readPayload(device,pane),null) // skipped 10 px
    top=-30
    assert.equal(readPayload({...device,approval:2},pane),null)
    top=60
    assert.equal(readPayload(device,pane),null) // earlier grant cannot be reused
    top=-30
    assert.deepEqual(readPayload(device,pane)?.readIds,[7])
  }
})

test('scrolling the outer chat frame measures only exposed lines and requires a visible end',()=>{
  const device={role:'vip',ticket:'grant',approval:2,autoRead:true,send:true,phase:'online'}
  const {pane,rows}=reader(1)
  let top=150
  pane.host=Object.assign(new EventTarget(),{
    clientHeight:160,getBoundingClientRect:()=>({top:0,bottom:160,left:0,right:100})
  })
  pane.getBoundingClientRect=()=>({top,bottom:top+100,left:0,right:100})
  rows[0].getBoundingClientRect=()=>({top,bottom:top+50,height:50})
  const samples=[]
  const stop=watchReading(()=>samples.push(readPayload(device,pane)),pane)
  assert.deepEqual(samples,[null]) // Only the first ten pixels are visible.
  top=100
  pane.host.dispatchEvent(new Event('scroll'))
  assert.deepEqual(samples.at(-1)?.readIds,[1])
  assert.equal(roomPageRead(device,pane,[1]),null) // Inner end still clipped.
  top=60
  pane.host.dispatchEvent(new Event('scroll'))
  assert.deepEqual(roomPageRead(device,pane,[1])?.readIds,[1])
  stop()
  pane.host.dispatchEvent(new Event('scroll'))
  assert.equal(samples.length,3)
})

test('a viewport clipping the beginning of the page cannot advance the read cursor',()=>{
  const device={role:'support',ticket:'grant',approval:2,autoRead:true,send:true,phase:'online'}
  const {pane,doc,rows}=reader(1)
  const win=doc.defaultView
  win.innerHeight=100
  let top=-5
  pane.getBoundingClientRect=()=>({top,bottom:top+100,left:0,right:100})
  rows[0].getBoundingClientRect=()=>({top,bottom:top+10,height:10})
  const marks=[]
  const stop=watchReading(()=>marks.push(roomPageRead(device,pane,[1])),pane)
  assert.deepEqual(marks,[null])
  top=0
  win.dispatchEvent(new Event('scroll'))
  assert.deepEqual(marks.at(-1)?.readIds,[1])
  win.innerHeight=80
  win.dispatchEvent(new Event('resize'))
  assert.equal(marks.at(-1),null)
  stop()
})

test('the locator reveals the nested pane, with no read while offscreen or horizontally clipped',()=>{
  const device={role:'third',ticket:'grant',approval:1,autoRead:true,send:true,phase:'online'}
  const {pane,doc,rows}=reader(1)
  const host=pane.host=Object.assign(new EventTarget(),{
    clientHeight:150,scrollTop:0,getBoundingClientRect:()=>({top:0,bottom:150,left:0,right:100})
  })
  pane.getBoundingClientRect=()=>({top:160-host.scrollTop,bottom:260-host.scrollTop,left:0,right:100})
  rows[0].getBoundingClientRect=()=>({top:160-host.scrollTop,bottom:170-host.scrollTop,height:10})
  assert.equal(atReadingEnd(pane),false)
  assert.equal(readPayload(device,pane),null)
  assert.equal(roomPageRead(null,pane,[1]),null)
  showUnread(pane)
  assert.equal(host.scrollTop,110)
  doc.defaultView.innerWidth=70
  assert.equal(readPayload(device,pane),null)
  assert.equal(atReadingEnd(pane),false)
  doc.defaultView.innerWidth=100
  assert.deepEqual(readPayload(device,pane)?.readIds,[1])
  assert.equal(atReadingEnd(pane),true)
})
