import test from 'node:test'
import assert from 'node:assert/strict'
import {defaultAdminOrigin,usesDefaultAdmin,pairingRequest,webAdminClient} from './admin.mjs'

const code='0123456789ab_cd-'.repeat(2)
const request=pairingRequest(' HTTPS://Web.Example.com:8443/ ',' '+code+' ',true)
const paired={connected:true,pending:false,revision:1,origin:request.origin}
const idle={connected:false,pending:false,revision:0,origin:''}

test('the prefilled Railway management address is opt-in and custom URLs never select the default launcher',()=>{
  assert.equal(defaultAdminOrigin,'https://nexus-admin-production-25c847e2.up.railway.app')
  assert.ok(usesDefaultAdmin(defaultAdminOrigin))
  assert.ok(usesDefaultAdmin(' '+defaultAdminOrigin.toUpperCase()+'/ '))
  for(const suffix of ['.example.net',':8443','?token=x','/other','@other.example.net','/#'])
    assert.equal(usesDefaultAdmin(defaultAdminOrigin+suffix),false)
  assert.equal(usesDefaultAdmin(request.origin),false)
  assert.throws(()=>pairingRequest(defaultAdminOrigin,code,false),/确认/)
  assert.equal(pairingRequest(defaultAdminOrigin,code,true).origin,defaultAdminOrigin)
})

test('pairing submits a canonical HTTPS origin and explicit one-time authorization',()=>{
  assert.deepEqual(request,{origin:'https://web.example.com:8443',code,confirm:true})
  assert.equal(pairingRequest('https://10.20.30.40/',code,true).origin,'https://10.20.30.40')
  assert.equal(pairingRequest('https://[2001:db8::1]',code,true).origin,'https://[2001:db8::1]')
  assert.throws(()=>pairingRequest(request.origin,code,false),/确认/)
  for(const key of ['',code.slice(1),code+'0',code.replace('_','+')])
    assert.throws(()=>pairingRequest(request.origin,key,true),/配对码/)
})

test('only remote origin addresses are accepted, without embedded credentials or parameters',()=>{
  for(const address of ['','http://web.example.com','https://web.example.com/secret','https://web.example.com/..',
    'https://web.example.com?code=x','https://web.example.com/#','https://web.example.com\\','https://web.example.com:99999',
    'https://user:pass@web.example.com','https://@web.example.com','https://localhost','https://server','https://a.localhost.',
    'https://127.0.0.10','https://127.1','https://[::]','https://[::1]','https://[::ffff:127.0.0.1]','https://0.0.0.0',
    'https://example.com:0','https://%65xample.com','https://169.254.1.1'])
    assert.throws(()=>pairingRequest(address,code,true),/根地址|远程服务器/,address)
})

function harness(){
  let timer,next
  const calls=[],updates=[],options=[]
  const client=webAdminClient({
    call:(method,args)=>{calls.push([method,args]);return next()},
    after:(run,delay)=>{assert.ok(!timer);timer={run,delay};return timer},
    cancel:handle=>{if(handle===timer)timer=null},
    update:value=>updates.push(value),
    apply:value=>options.push(value)
  })
  return {client,calls,updates,options,delay:()=>timer?.delay,fire:()=>timer.run(),respond:value=>{next=()=>value}}
}

test('unpaired workspaces do not sync and failed pairing does not leak codes or poll again',async()=>{
  const h=harness()
  h.respond(idle)
  await h.client.start()
  assert.equal(h.delay(),undefined)
  h.respond({...idle,error:'配对码已过期'})
  await h.client.pair(request)
  assert.equal(h.delay(),undefined)
  assert.equal(h.updates.at(-1).state.error,'配对码已过期')
  assert.ok(!JSON.stringify(h.updates).includes(code))
  assert.deepEqual(h.calls,[['webAdmin.state',undefined],['webAdmin.pair',request]])
})

test('pairing polls a pending exchange and applies committed desk settings just once before the next minute',async()=>{
  const h=harness()
  h.respond(idle)
  await h.client.start()
  h.respond({...idle,pending:true})
  await h.client.pair(request)
  assert.equal(h.delay(),1000)
  h.respond({state:{...paired,pending:true},options:null})
  await h.fire()
  assert.equal(h.delay(),1000)
  const options={revision:7,options:{density:'compact'}}
  h.respond({state:paired,options})
  await h.fire()
  assert.equal(h.delay(),60000)
  h.respond({state:paired,options:null})
  await h.fire()
  assert.deepEqual(h.options,[options])
  assert.deepEqual(h.calls.slice(2),Array(3).fill(['webAdmin.sync',undefined]))
  h.respond(idle)
  await h.client.disconnect()
  assert.deepEqual(h.calls.at(-1),['webAdmin.disconnect',{confirm:true}])
  assert.equal(h.delay(),undefined)
})

test('channel reporting opt-in and withdrawal trigger an immediate sync and never overlap pending requests',async()=>{
  const h=harness()
  h.respond(paired)
  await h.client.start()
  h.respond({...paired,detailed:true})
  assert.equal(await h.client.reporting(true),true)
  assert.deepEqual(h.calls.at(-1),['webAdmin.reporting',{enabled:true,confirm:true}])
  assert.equal(h.delay(),0)
  h.respond({state:{...paired,detailed:true,pending:true},options:null})
  await h.fire()
  assert.equal(await h.client.reporting(false),false)
  assert.equal(h.delay(),1000)
  h.respond({state:{...paired,detailed:true},options:null})
  await h.fire()
  h.respond({...paired,detailed:false})
  assert.equal(await h.client.reporting(false),true)
  assert.deepEqual(h.calls.at(-1),['webAdmin.reporting',{enabled:false,confirm:true}])
  assert.equal(h.delay(),0)
})

test('locking cancels polling, ignores stale settings and blocks concurrent bridge calls',async()=>{
  const h=harness()
  h.respond(paired)
  await h.client.start()
  assert.equal(h.delay(),0)
  let resolve
  h.respond(new Promise(r=>resolve=r))
  const pending=h.fire()
  assert.equal(await h.client.retry(),false)
  assert.equal(await h.client.disconnect(),false)
  h.client.stop()
  const count=h.updates.length
  resolve({state:paired,options:{options:{idle:5},revision:20}})
  await pending
  assert.equal(h.updates.length,count)
  assert.equal(h.options.length,0)
  assert.equal(h.delay(),undefined)
  assert.equal(await h.client.retry(),false)
  assert.equal(h.calls.length,2)
})

test('bridge failures retry with backoff and remote revocation stops the heartbeat',async()=>{
  const h=harness()
  h.respond(paired)
  await h.client.start()
  h.respond(Promise.reject(Error('上次同步失败')))
  await h.fire()
  assert.equal(h.delay(),60000)
  assert.equal(h.updates.at(-1).error,'上次同步失败')
  h.respond({state:{...idle,error:'设备已撤销'},options:null})
  await h.fire()
  assert.equal(h.delay(),undefined)
  assert.equal(h.updates.at(-1).state.error,'设备已撤销')
})

test('a native error after a completed transfer clears stale pending state without another enrollment',async()=>{
  const updates=[]
  let reads=0
  const client=webAdminClient({
    async call(method){
      if(method==='webAdmin.state'){reads++;return idle}
      if(method==='webAdmin.pair')return {...idle,pending:true}
      throw Error('file write failed')
    },
    update:value=>updates.push(value)
  })
  await client.start()
  await client.pair(request)
  await client.retry()
  assert.equal(reads,2)
  assert.equal(updates.at(-1).state.pending,false)
  assert.match(updates.at(-1).error,/请稍后重试/)
  client.stop()
})
