import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {runInNewContext} from 'node:vm'
import {createWebSessions,chromeEligible} from './web-sessions.js'

const source=name=>readFileSync(new URL('../ChromeExtension/'+name,import.meta.url),'utf8')
const manifest=JSON.parse(source('manifest.json'))
const profiles=['assistant','third','support','vip','monitor'].map((role,i)=>({
  role,code:i===4?'':role,generation:1,enabled:true,scope:'all',binding:'bound',transport:'device',phoneTail:'0101'
}))

test('Chrome startup restores isolated accounts without selecting a conversation or granting sends',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const events=[]
  const sessions=createWebSessions(async(action,args)=>{
    events.push({action,...args})
    if(action==='maintenance.accounts')return {rows:profiles}
    if(action==='web.saved')return {saved:true,paused:args.account==='third'}
    return {}
  },()=>{},{},true)
  await sessions.restore()
  assert.deepEqual(events.filter(e=>e.action==='web.saved').map(e=>e.account).sort(),['assistant','support','third','vip'])
  const opens=events.filter(e=>e.action==='web.open')
  assert.equal(opens.length,3)
  assert.equal(new Set(opens.map(e=>e.view)).size,3)
  assert.ok(opens.every(e=>e.background))
  assert.equal(events.filter(e=>e.action==='device.resume').length,4)
  assert.equal(events.filter(e=>e.action==='groupSync.resume').length,1)
  assert.ok(!events.some(e=>e.action==='web.place'||e.send||e.autoRead))
  sessions.open(profiles[1])
  assert.equal(sessions.count,4)
  const {view}=sessions.get(profiles[1]).identity
  sessions.status({view,state:'closed'})
  sessions.ensure(profiles[1])
  assert.equal(sessions.count,3)
  sessions.close(profiles[2])
  assert.equal(events.at(-1).manual,true)
  sessions.reconcile(profiles.filter(r=>r.role!=='vip'))
  assert.equal(sessions.count,1)
  sessions.open(profiles[4])
  assert.equal(sessions.count,1)
  sessions.lock()
  assert.equal(sessions.count,0)
  assert.equal(events.at(-1).manual,undefined)
  assert.equal(chromeEligible({...profiles[0],scope:'none'}),false)
  assert.equal(chromeEligible({...profiles[0],deleted:true}),false)
})

test('Chrome startup probes cannot reopen after lock or replace a newer selection',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for(const lock of [false,true]){
    let resolve,opens=0
    const sessions=createWebSessions(async action=>{
      if(action==='maintenance.accounts')return {rows:[profiles[0]]}
      if(action==='web.saved')return new Promise(r=>{resolve=r})
      if(action==='web.open')opens++
      return {}
    },()=>{},{},true)
    const ready=sessions.restore()
    await Promise.resolve()
    if(lock)sessions.lock()
    else sessions.open(profiles[0])
    resolve({saved:true})
    await ready
    assert.equal(opens,lock?0:1)
    sessions.lock()
  }
})

test('Chrome manifest restricts contact observation to the official page and a fixed extension id',()=>{
  assert.equal(manifest.manifest_version,3)
  assert.deepEqual(manifest.permissions,['nativeMessaging'])
  assert.deepEqual(manifest.content_scripts[0].matches,['https://web.whatsapp.com/*'])
  assert.equal(manifest.externally_connectable,undefined)
  const id=createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest('hex').slice(0,32)
    .replace(/./g,x=>'abcdefghijklmnop'[parseInt(x,16)])
  assert.ok(readFileSync(new URL('../Windows/ChromeLink.cs',import.meta.url),'utf8').includes('chrome-extension://'+id+'/'))
})

test('Only one fully visible and unambiguous international contact title supplies context',()=>{
  const visibleCandidate=runInNewContext(source('candidate.js')+'\nvisibleCandidate')
  const label='+1 (202) 555 0123'
  const node={innerText:label,title:label,offsetWidth:100,scrollWidth:100,checkVisibility:()=>true}
  let contact=true,group=false,titles=[node]
  const header={checkVisibility:()=>true,querySelectorAll:()=>titles,querySelector:selector=>selector.includes('group')?group:contact}
  assert.equal(visibleCandidate(header),'+12025550123')
  contact=false
  assert.equal(visibleCandidate(header),'')
  contact=true;group=true
  assert.equal(visibleCandidate(header),'')
  group=false
  for(const bad of [{innerText:'同名联系人'},{title:'+12025550124'},{scrollWidth:110},
     {checkVisibility:()=>false},{innerText:'12025550123',title:'12025550123'}]){
    titles=[{...node,...bad}]
    assert.equal(visibleCandidate(header),'')
  }
  titles=[node,node]
  assert.equal(visibleCandidate(header),'')
  assert.equal(visibleCandidate(null),'')
})

test('The extension does not expose a page API or forward arbitrary fields',()=>{
  const listener=()=>({addListener(fn){this.emit=fn}})
  const native=[],sent=[]
  function port(){
    return {name:'current-contact',sender:{id:'id',frameId:0,origin:'https://web.whatsapp.com',tab:{active:true}},
      onMessage:listener(),onDisconnect:listener(),postMessage:x=>sent.push(JSON.stringify(x)),disconnect(){this.closed=true}}
  }
  const runtime={id:'id',onConnect:listener(),connectNative(name){
    assert.equal(name,'com.wsnexus.customer')
    const session=port();native.push(session);return session
  }}
  runInNewContext(source('worker.js'),{chrome:{runtime},setTimeout:()=>{}})
  for(const change of [{origin:'https://example.org'},{frameId:1},{id:'other'},{tab:{active:false}}]){
    const p=port();Object.assign(p.sender,change);runtime.onConnect.emit(p)
    assert.ok(p.closed)
  }
  assert.equal(native.length,0)
  const a=port();runtime.onConnect.emit(a)
  a.onMessage.emit({phone:'bad'})
  a.onMessage.emit({phone:'+12025550123',chat:'secret'})
  const b=port();runtime.onConnect.emit(b)
  assert.ok(native[0].closed&&a.closed)
  a.onMessage.emit({phone:'+12025550124'})
  b.onMessage.emit({phone:''})
  assert.deepEqual(sent,['{"phone":"+12025550123"}','{"phone":""}'])
  native[1].onDisconnect.emit()
  assert.ok(b.closed)
})
