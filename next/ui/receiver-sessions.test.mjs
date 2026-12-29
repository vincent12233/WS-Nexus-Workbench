import test from 'node:test'
import assert from 'node:assert/strict'
import {createWebSessions} from './web-sessions.js'

test('direct restores each receiver once, including the monitor, without starting WhatsApp Web',async t=>{
  const rows=['assistant','third','support','vip','monitor'].map((role,i)=>({
    code:i===4?'':String(i),generation:i+1,role,transport:'device',enabled:true,binding:'bound',scope:'all',phoneTail:'1234'
  }))
  const called=[]
  const registry=createWebSessions(async(action,args)=>{
    if(action==='maintenance.accounts')return {rows}
    called.push({action,...args})
    return {started:false}
  },()=>{},{},false,true)
  await Promise.all([registry.restore(),registry.restore(false)])
  registry.open(rows[0])
  assert.deepEqual(called.map(c=>c.action).sort(),[...Array(4).fill('device.resume'),'groupSync.resume'])
  assert.deepEqual(called.map(c=>c.account).sort(),['','0','1','2','3'])
  assert.ok(called.every(x=>!x.send&&!x.autoRead&&!x.sendFiles))
  registry.lock()
  registry.online()
  await registry.restore()
  assert.equal(called.length,5)
})
