import test from 'node:test'
import assert from 'node:assert/strict'
import {readCoverage, readPayload} from './reading-coverage.mjs'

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
