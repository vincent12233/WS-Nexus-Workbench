import test from 'node:test'
import assert from 'node:assert/strict'
import {createTranslationQueue,incomingText} from './bilingual-jobs.mjs'
import {setImmediate as tick} from 'node:timers/promises'

test('only incoming, untranslated foreign text is queued',()=>{
  const row={id:1,text:'¿Cómo estás?'}
  assert.ok(incomingText(row))
  for(const props of [{outgoing:true},{preserved:true},{revoked:true},{filename:'a'},{translation:'已译'},{text:'您好！'},{text:'123'}])
    assert.equal(incomingText({...row,...props}),false)
})
test('draft has priority over queued history, a closed chat rejects late responses',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const sent=[],received=[]
  const q=createTranslationQueue(async(op,args)=>{
    if(op==='translate'){
      sent.push(args.messageId)
      return {jobId:'j'+args.messageId,sourceRevision:'r'}
    }
    return {...args,state:'done',sourceRevision:'r',text:'done'}
  },(key,result)=>received.push([key,result.text]))
  q.add('1',{messageId:1});q.add('2',{messageId:2});q.add('draft',{messageId:0},()=>true)
  await tick();t.mock.timers.tick(160);await tick()
  assert.deepEqual(sent,[1,0])
  q.close();t.mock.timers.tick(1000);await tick()
  assert.deepEqual(received,[['1','done']])
})
test('an unsaved draft never goes to the model',async()=>{
  let posts=0,error=''
  const q=createTranslationQueue(()=>posts++,(key,r)=>{error=r.error})
  q.add('draft',{messageId:0},()=>false)
  await tick()
  assert.equal(posts,0);assert.match(error,/草稿/)
  q.close()
})
test('a new chat waits for cancellation when the previous start reply is late',async()=>{
  const operations=[],start=Promise.withResolvers(),cancel=Promise.withResolvers()
  const first=createTranslationQueue(async op=>{
    operations.push(op)
    return op==='cancel'?cancel.promise:start.promise
  },()=>assert.fail('old result'))
  const second=createTranslationQueue(async op=>{
    operations.push('new '+op)
    return {jobId:'two',sourceRevision:'2'}
  },()=>assert.fail('unexpected result'))
  first.add('draft',{})
  await tick()
  first.close()
  second.add('draft',{})
  await tick()
  assert.deepEqual(operations,['translate'])
  start.resolve({jobId:'one',sourceRevision:'1'})
  await tick()
  assert.deepEqual(operations,['translate','cancel'])
  cancel.resolve()
  await tick()
  assert.deepEqual(operations,['translate','cancel','new translate'])
  second.close()
})
