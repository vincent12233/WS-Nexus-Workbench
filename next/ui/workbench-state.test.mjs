import test from 'node:test'
import assert from 'node:assert/strict'
import {conversationKey,acceptResult,activeSender,selectedText,checkPreview,checkReceipt} from './workbench-state.mjs'
import {createSendCoordinator} from './send-coordinator.mjs'

const ref={kind:'thread',role:'assistant',account:'A',generation:2,target:73,epoch:7}
const sender={...ref,phase:'online',engine:'baileys',transport:'device',phone:'+12025550188',ticket:'T',approval:5}
const proof={...ref,phone:'+12025550119',threadId:73,expectedDraft:' 中文 ',outgoingText:'Hola',expectedFile:''}
const preview={...ref,threadId:73,sender:sender.phone,phone:proof.phone,text:'Hola',operation:'abc',filename:'',size:0}

test('conversation binding includes account, role, binding generation, kind and original target',()=>{
  assert.ok(acceptResult(ref,{...ref},7))
  assert.equal(acceptResult(ref,ref,8),false)
  assert.equal(acceptResult(ref,{...ref,epoch:6},7),false)
  for(const change of [{role:'third'},{account:'B'},{generation:3},{kind:'room'},{target:74}]) {
    const other={...ref,...change}
    assert.notEqual(conversationKey(ref),conversationKey(other))
    assert.equal(acceptResult(ref,other,7),false)
  }
  const waiting={...ref,kind:'waiting',target:'+12025550119'}
  assert.notEqual(conversationKey(waiting),conversationKey(ref))
  assert.equal(acceptResult(null,waiting,7),false)
  assert.equal(acceptResult(ref,{...ref,generation:undefined},7),false)
})

test('only the active linked Baileys assistant can grant or submit a reply',()=>{
  assert.ok(activeSender(ref,sender))
  for(const change of [{generation:4},{account:'B'},{ticket:''},{approval:null},{role:'third'},{engine:'whatsmeow'},
    {transport:'waha'},{phase:'reconnecting'},{archiveWaiting:true},{phone:''},{approval:-1}]){
    assert.equal(activeSender(ref,{...sender,...change}),false)
  }
  for(const change of [{role:'third'},{kind:'waiting'},{target:0},{generation:0}]){
    assert.equal(activeSender({...ref,...change},sender),false)
  }
})

test('an unready or invalid choice never falls back to the original draft',()=>{
  assert.equal(selectedText(' 中文 ',{mode:'original',text:' 中文 ',ready:true}),'中文')
  const choice={mode:'translated',language:'es',text:' Hola ',ready:true}
  assert.equal(selectedText('中文',choice),'Hola')
  for(const bad of [undefined,{...choice,ready:false},{...choice,text:' '},{...choice,mode:'original'},
    {...choice,mode:'unknown'},{...choice,text:'A'.repeat(16001)}])assert.equal(selectedText('中文',bad),'')
})

test('the exact outgoing payload, recipient and account must match even on the resolution screen',()=>{
  assert.doesNotThrow(()=>checkPreview(proof,preview,sender.phone))
  for(const change of [{account:'B'},{threadId:2},{operation:''},{text:'中文'},{size:20},{phone:'+12025550120'},
    {filename:'old.pdf'},{sender:'+12025550121'},{generation:3}])
    assert.throws(()=>checkPreview(proof,{...preview,...change,unconfirmedAt:'pending'},sender.phone))
})

test('an open preview exclusively holds the prepare slot, cancellation and rebinding do not queue a send',async()=>{
  const coordinator=createSendCoordinator()
  let starts=0
  const submit=async()=>++starts
  const one=coordinator.reserve(ref)
  assert.throws(()=>coordinator.reserve({...ref,account:'B'}))
  one.cancel()
  const two=coordinator.reserve(ref)
  await assert.rejects(one.submitPrivate(ref,submit))
  await assert.rejects(two.submitPrivate({...ref,epoch:8},submit))
  two.cancel()
  assert.equal(starts,0)
  const three=coordinator.reserve(ref)
  const pending=three.submitPrivate(ref,submit)
  await assert.rejects(three.submitPrivate(ref,submit))
  await pending
  assert.equal(starts,1)
  assert.doesNotThrow(()=>coordinator.reserve(ref))
})

test('a locked, expired or previously used preview cannot send, even after a failed submission',async()=>{
  let now=0,starts=0
  const coordinator=createSendCoordinator(()=>now)
  const fail=async()=>{starts++;throw Error('lost')}
  const first=coordinator.reserve(ref)
  await assert.rejects(first.submitPrivate(ref,fail),/lost/)
  await assert.rejects(first.submitPrivate(ref,fail))
  const old=coordinator.reserve(ref)
  now+=120001
  await assert.rejects(old.submitPrivate(ref,fail))
  old.cancel()
  const last=coordinator.reserve(ref)
  coordinator.lock()
  await assert.rejects(last.submitPrivate(ref,fail))
  assert.throws(()=>coordinator.reserve(ref))
  assert.equal(starts,1)
})

test('reconciliation can never authorize a new send',()=>{
  assert.throws(()=>checkPreview(proof,preview,sender.phone,true))
  assert.doesNotThrow(()=>checkPreview(proof,{...preview,unconfirmedAt:'recent'},sender.phone,true))
})

test('receipts from another operation, account or role cannot complete or continue this submission',()=>{
  const receipt={account:'A',role:'assistant',ticket:'abc',phase:'sending'}
  for(const phase of ['sending','failed','sent','unknown'])
    assert.doesNotThrow(()=>checkReceipt(proof,'abc',{...receipt,phase}))
  for(const change of [{account:'B'},{ticket:'xyz'},{role:'third'},{phase:'resolved'}])
    assert.throws(()=>checkReceipt(proof,'abc',{...receipt,...change}))
  assert.throws(()=>checkReceipt(proof,'abc',null))
})
