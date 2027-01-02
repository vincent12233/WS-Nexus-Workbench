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

test('a linked Baileys assistant reply requires the current connection and thread',()=>{
  assert.ok(activeSender(ref,sender))
  for(const change of [{generation:4},{account:'B'},{ticket:''},{approval:null},{role:'third'},{engine:'whatsmeow'},
    {transport:'waha'},{phase:'reconnecting'},{archiveWaiting:true},{phone:''},{approval:-1}]){
    assert.equal(activeSender(ref,{...sender,...change}),false)
  }
  for(const change of [{role:'third'},{kind:'waiting'},{target:0},{generation:0}]){
    assert.equal(activeSender({...ref,...change},sender),false)
  }
})

test('unfiled assistant replies bind a device, exact number, inbox head and original payload',()=>{
  const current={...ref,kind:'waiting',target:proof.phone}
  const device={...sender,background:true,autoRead:false}
  assert.ok(activeSender(current,device))
  for(const change of [{peer:sender.phone},{knownOnly:true},{background:false},{autoRead:true},
      {role:'third'},{account:'B'},{generation:3},{phone:proof.phone},{phase:'reconnecting'}])
    assert.equal(activeSender(current,{...device,...change}),false)
  const review={role:'assistant',account:'A',generation:2,waiting:true,phone:proof.phone,connection:'T',
    approval:5,latestPendingId:12,replyHead:10,expectedDraft:' OK ',expectedFile:''}
  const visible={...preview,threadId:0,text:'OK'}
  assert.doesNotThrow(()=>checkPreview(review,visible,sender.phone))
  for(const change of [{customerId:1},{threadId:1},{approval:-1},{connection:''},{phone:sender.phone},
      {role:'third'},{account:'B'},{replyHead:0},{replyHead:13},{latestPendingId:0},{outgoingText:'OK'}])
    assert.throws(()=>checkPreview({...review,...change},visible,sender.phone))
  const file={token:'a'.repeat(32),filename:'note.txt',size:5}
  const request={...review,expectedFile:file.token}
  const upload={...visible,fileToken:file.token,filename:file.filename,size:file.size}
  assert.doesNotThrow(()=>checkPreview(request,upload,sender.phone,false,file))
  for(const change of [{fileToken:'b'.repeat(32)},{filename:'other.txt'},{text:'other'},{size:7}])
    assert.throws(()=>checkPreview(request,{...upload,...change},sender.phone,false,file))
})

test('third-party senders are isolated by role, binding and exact waiting peer',()=>{
  const third={...ref,role:'third'}
  const device={...sender,role:'third',background:true}
  const waiting={...third,kind:'waiting',target:proof.phone}
  assert.ok(activeSender(third,device))
  assert.ok(activeSender(waiting,device))
  assert.ok(activeSender(waiting,{...device,peer:proof.phone}))
  for(const change of [{generation:3},{role:'assistant'},{account:'T'},{background:false},{autoRead:true},
    {engine:'whatsmeow'},{transport:'waha'},{phase:'reconnecting'},{archiveWaiting:true},{ticket:''},{approval:-1}]){
    assert.equal(activeSender(third,{...device,...change}),false)
    assert.equal(activeSender(waiting,{...device,...change}),false)
  }
  for(const change of [{peer:'+12025550120'},{knownOnly:true},{phone:proof.phone}])
    assert.equal(activeSender(waiting,{...device,...change}),false)
  for(const target of ['',0,73,'+12','+12025550119@g.us'])
    assert.equal(activeSender({...waiting,target},device),false)
})

test('third-party previews match their own recipient, quote and attachment, and never a translation',()=>{
  const input={role:'third',account:'T',phone:proof.phone,generation:2,waiting:true,latestPendingId:55,replyHead:54,
    connection:'session',approval:3,expectedDraft:' OK ',expectedFile:''}
  const display={...preview,account:'T',role:'third',threadId:0,text:'OK'}
  const linked={...input,waiting:false,threadId:8,customerId:6}
  assert.doesNotThrow(()=>checkPreview(input,display,sender.phone))
  assert.doesNotThrow(()=>checkPreview(linked,{...display,threadId:8},sender.phone))
  assert.throws(()=>checkPreview({...linked,customerId:0},{...display,threadId:8},sender.phone))
  for(const change of [{quoteId:8},{outgoingText:'OK'},{connection:''},{approval:undefined},{expectedFile:'token'},
    {threadId:8},{customerId:6},{replyHead:0},{replyHead:56},{latestPendingId:0},{role:'assistant'}])
    assert.throws(()=>checkPreview({...input,...change},display,sender.phone))
  for(const change of [{quote:{}},{threadId:8},{role:'assistant'},{change:'edit'},{filename:'test.pdf'},{text:'other'}])
    assert.throws(()=>checkPreview(input,{...display,...change},sender.phone))
  assert.throws(()=>checkPreview(input,display,sender.phone,true))
  assert.doesNotThrow(()=>checkPreview(input,{...display,unconfirmedAt:'recent'},sender.phone,true))
  assert.doesNotThrow(()=>checkPreview({...input,quoteId:8},{...display,quote:{text:'hi'}},sender.phone))
  const file={token:'a'.repeat(32),filename:'test.pdf',size:20}
  const attached={...display,fileToken:file.token,filename:file.filename,size:20}
  assert.doesNotThrow(()=>checkPreview({...input,expectedFile:file.token},attached,sender.phone,false,file))
  for(const change of [{fileToken:'b'.repeat(32)},{size:21},{quote:{text:'hi'}}])
    assert.throws(()=>checkPreview({...input,expectedFile:file.token},{...attached,...change},sender.phone,false,file))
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

test('direct media preview binds the exact draft, caption and file even for a receipt review',()=>{
  const file={filename:'发货清单.pdf',size:2201,token:'7f'.repeat(16)}
  const payload={...proof,expectedFile:file.token,expectedDraft:'  Order 450  ',outgoingText:undefined}
  const screen={...preview,text:'Order 450',fileToken:file.token,filename:file.filename,size:file.size}
  const verify=(input,display,attachment=file,pending=false)=>
    checkPreview(input,display,sender.phone,pending,attachment)
  assert.doesNotThrow(()=>verify(payload,screen))
  assert.doesNotThrow(()=>verify({...payload,expectedDraft:''},{...screen,text:''}))
  for(const change of [{text:''},{text:'Order 45'},{fileToken:'8f'.repeat(16)},{fileToken:''},{filename:'other.pdf'},
    {size:2200},{size:'2201'},{account:'B'},{phone:sender.phone},{quote:{outgoing:true,text:'x'}}]){
    assert.throws(()=>verify(payload,{...screen,...change}))
    assert.throws(()=>verify(payload,{...screen,...change,unconfirmedAt:'now'},file,true))
  }
  for(const change of [{outgoingText:'Order 450'},{expectedFile:''},{quoteId:42},{expectedFile:'11'.repeat(16)}])
    assert.throws(()=>verify({...payload,...change},screen))
  assert.throws(()=>verify(payload,screen,null))
  assert.throws(()=>verify(proof,preview))
  assert.throws(()=>verify(proof,{...preview,fileToken:file.token},null))
})

test('attachment bounds are checked before a new send while old long captions can be reconciled',()=>{
  const token='ab'.repeat(16),filename='image.png',max=8*1024*1024
  const testFile=(size,caption='',pending=false)=>checkPreview(
    {...proof,outgoingText:undefined,expectedFile:token,expectedDraft:caption},
    {...preview,fileToken:token,filename,size,text:caption,unconfirmedAt:pending?'yesterday':''},
    sender.phone,pending,{token,filename,size})
  assert.doesNotThrow(()=>testFile(max,'x'.repeat(1024)))
  for(const size of [0,1.5,NaN,-1,max+1])assert.throws(()=>testFile(size))
  assert.throws(()=>testFile(1,'x'.repeat(1025)))
  assert.doesNotThrow(()=>testFile(1,'x'.repeat(1025),true))
})
