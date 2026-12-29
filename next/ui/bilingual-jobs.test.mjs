import test from 'node:test'
import assert from 'node:assert/strict'
import {createTranslationQueue,incomingText,defaultProvider,translationGrant,replyLanguages} from './bilingual-jobs.mjs'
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

test('an available built-in translator needs only consent and cannot inherit local service settings',()=>{
  const info={allowed:true,builtinAvailable:true}
  assert.equal(defaultProvider(info),'builtin')
  assert.deepEqual(translationGrant(info,'builtin','private-model','11434'),{provider:'builtin',confirm:true})
  assert.equal(translationGrant({...info,builtinAvailable:false},'builtin','name',123),null)
  assert.equal(translationGrant({...info,allowed:false},'builtin'),null)
  assert.equal(translationGrant({...info,mode:'关闭'},'builtin'),null)
  assert.equal(translationGrant(info,'remote','name',123),null)
  assert.equal(defaultProvider({...info,enabled:true,provider:'local'}),'local')
})
test('legacy packages retain local model and loopback port controls',()=>{
  const legacy={allowed:true}
  assert.equal(defaultProvider(legacy),'local')
  assert.deepEqual(translationGrant(legacy,'local',' qwen2.5:3b ','11434'),
    {provider:'local',confirm:true,model:'qwen2.5:3b',port:11434})
  for(const port of ['','foo',0,1.2,65536])assert.equal(translationGrant(legacy,'local','model',port),null)
  assert.equal(translationGrant(legacy,'local','   ',123),null)
})
test('unsupported account preferences cannot trigger a built-in translation or pick another language',()=>{
  const builtin={provider:'builtin',language:'希腊语'}
  const result=replyLanguages(builtin)
  assert.equal(result.selected,'')
  assert.equal(result.options.includes('希腊语'),false)
  assert.equal(replyLanguages({...builtin,language:'中文'}).selected,'')
  assert.equal(result.options.length,14)
  for(const language of ['英语','西班牙语','日语','阿拉伯语','韩语'])
    assert.equal(replyLanguages({...builtin,language}).selected,language)
  assert.equal(replyLanguages({...builtin,provider:'local'}).selected,'希腊语')
})
test('built-in jobs can run for 60s, then a hard timeout cancels without substituting the draft',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']})
  const events=[],results=[]
  const q=createTranslationQueue(async(op,args)=>{
    events.push(op)
    if(op==='translate')return {jobId:'j',sourceRevision:'r',timeoutSeconds:60}
    return {...args,state:'running',sourceRevision:'r'}
  },(key,result)=>results.push(result))
  q.add('draft',{messageId:0,expectedText:'原稿',targetLanguage:'英语'})
  await tick();t.mock.timers.tick(59999);await tick()
  assert.deepEqual(results,[])
  t.mock.timers.tick(6000);await tick()
  assert.equal(events.at(-1),'cancel')
  assert.equal(results.length,1)
  assert.match(results[0].error,/超时/)
  assert.equal(results[0].text,undefined)
  q.close()
})
