import test from 'node:test'
import assert from 'node:assert/strict'
import * as state from './reception-state.mjs'

const desk=[
  {account:'A',role:'assistant',generation:1,unconfirmed:1},
  {account:'S',role:'support',generation:1},
  {account:'V',role:'vip',generation:2},
  {account:'T',role:'third',generation:1}
]
const online={phase:'online',generation:1,transport:'device',send:true,autoRead:true}

test('sync center highlights unresolved sends even offline and never credits a prior binding or monitor',()=>{
  const rows=state.syncAccounts(desk,{rows:[
    {...online,account:'V',role:'vip',watching:[8]},
    {...online,account:'',events:true}
  ],errors:[{account:'S',role:'support',error:'offline'}]})
  assert.equal(rows.length,4)
  assert.deepEqual(rows.filter(r=>r.alert).map(r=>r.account).sort(),['A','S'])
  assert.equal(rows.filter(r=>r.connected).length,0)
  assert.equal(rows.find(r=>r.account==='A').outgoing,'1 条待核对')
  assert.equal(rows.find(r=>r.account==='S').status,'已停止')
})

test('reconnect and group selection block sending, while a submitted receipt is not phone confirmation',()=>{
  const rows=state.syncAccounts(desk,{rows:[
    {...online,account:'A',role:'assistant',phase:'reconnecting'},
    {...online,account:'S',role:'support',catalogReady:true,watching:[]},
    {...online,account:'V',generation:2,role:'vip',watching:[7],catalogReady:true,readSubmitted:6,readPending:2},
    {...online,account:'T',role:'third',readIssue:true,readUnconfirmed:3}
  ],errors:[]})
  const find=code=>rows.find(r=>r.account===code)
  assert.equal(find('A').connected,false)
  assert.equal(find('A').canSend,false)
  assert.equal(find('S').canSend,false)
  assert.equal(find('S').alert,true)
  assert.equal(find('V').canSend,true)
  assert.equal(find('V').receipts,'已提交 6 · 处理中 2')
  assert.equal(find('T').alert,true)
  assert.match(find('T').receipts,/未确认 3/)
})
