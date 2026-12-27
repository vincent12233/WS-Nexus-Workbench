import test from 'node:test'
import assert from 'node:assert/strict'
import { accountHealth } from './account-health.mjs'

const assistant={role:'assistant',code:'A',generation:2,binding:'A',enabled:true,scope:'all',revision:5}
const device={role:'assistant',account:'A',generation:2,phase:'online'}
const snapshot=(row=assistant,rows=[device],errors=[],offline=false)=>accountHealth([row],{rows,errors},offline)[0]

test('a previous binding, another role and an offline demo are never presented as live',()=>{
  for(const state of [snapshot(assistant,[{...device,generation:1}]),snapshot(assistant,[{...device,role:'vip'}]),
    snapshot(assistant,[],[{...device,role:'support'}]),snapshot(assistant,[device],[device],true)]){
    assert.equal(state.enabled,true)
    assert.equal(state.connected,false)
    assert.equal(state.attention,false)
  }
  assert.equal(snapshot(assistant,[]).idle,true)
  assert.equal(snapshot(assistant,[{...device,generation:1}]).idle,false)
})

test('disabled, revoked or paused accounts cannot look connected or prompt a reconnect',()=>{
  for(const [patch,label] of [[{enabled:false},'已停用'],[{binding:''},'已撤权'],[{scope:'none'},'暂停接收']]){
    const state=snapshot({...assistant,...patch})
    assert.equal(state.status,label)
    assert.equal(state.connected,false)
    assert.equal(state.idle,false)
    assert.equal(state.attention,false)
  }
})

test('one connection can have several issues, but contributes only one account to the filter',()=>{
  const vip={...assistant,role:'vip'}
  const state=snapshot(vip,[{...device,role:'vip',archiveWaiting:true,groupGap:true,readUnconfirmed:1}])
  assert.equal(state.connected,true)
  assert.equal(state.attention,true)
  assert.equal(state.issue,'群消息待核对，回执未确认')
  assert.equal(snapshot(assistant,[{...device,phase:'reconnecting'}]).connected,false)
  assert.equal(snapshot(assistant,[],[device]).failed,true)
  assert.equal(snapshot(assistant,[device],[device]).attention,false)
})

test('legacy archive flags affect private accounts only, never a support or VIP binding',()=>{
  for(const role of ['support','vip','assistant','third']){
    const seat=['support','vip'].includes(role)
    const state=snapshot({...assistant,role},[{...device,role,archiveWaiting:true,archiveLimited:true,canRetryArchive:true}])
    assert.equal(state.connected,true)
    assert.equal(state.attention,!seat)
    assert.equal(state.issue,seat?'':'核对归档，历史需核对')
  }
})

test('the monitor uses an empty account code and a started flag, without a role on the wire',()=>{
  const row={...assistant,code:'',role:'monitor'}
  const session={account:'',generation:2,phase:'waiting'}
  assert.equal(snapshot(row,[session]).connected,false)
  assert.equal(snapshot(row,[{...session,started:true}]).connected,true)
  assert.equal(snapshot(row,[],[{account:''}]).attention,true)
})
