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

test('a real gap outranks scheduled recovery and a manually closed window on each route',()=>{
  for(const account of desk){
    for(const fact of ['groupGap','historyGap','historyMissingNumbers','historyNumberConflict']){
      const device={...online,...account,[fact]:true,gap:{enabled:true,started:'now',reviewed:true},
        historySync:'scheduled',historyQueued:8,recovering:true}
      const [row]=state.syncAccounts([account],{rows:[device],errors:[]})
      assert.equal(state.recoveryStatus(row),'存在缺口')
      assert.equal(row.alert,true)
    }
  }
})
test('unapproved disconnects do not fabricate a reminder or conceal an earlier authorized one',()=>{
  const account=desk[3]
  const device={...online,...account,gap:{started:'now',enabled:false,marker:0,waiting:1}}
  const [idle,prior]=state.syncAccounts([account,{...account,gapCount:1,gapId:99}],{rows:[device],errors:[]})
  assert.equal(idle.alert,false)
  assert.equal(state.recoveryStatus(idle),'未报告缺口')
  assert.equal(prior.alert,true)
  assert.equal(state.recoveryStatus(prior),'断线记录待核对')
})
test('read guidance differentiates paused permissions and an interrupted submission',()=>{
  const account=desk[3]
  for(const readPause of ['locked','reconnect']){
    const device={...online,...account,autoRead:false,readPause,readFailure:'cancelled'}
    const [row]=state.syncAccounts([account],{rows:[device],errors:[]})
    assert.equal(row.alert,true)
    assert.match(state.readGuidance(device),/重新授权.*取消.*不会自动重试/)
  }
  assert.equal(state.readGuidance({readPause:'local'}),'')
})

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

test('selected rooms remain available on an old archive wait, without broadening private or send permissions',()=>{
  const find=(role,extra={})=>{
    const account={role,account:'X',generation:1}
    const device={...online,...account,archiveWaiting:true,canRetryArchive:true,catalogReady:true,watching:[7],...extra}
    return state.syncAccounts([account],{rows:[device],errors:[]})[0]
  }
  for(const role of ['support','vip']){
    assert.equal(find(role).status,'已连接')
    assert.equal(find(role).canSend,true)
    assert.equal(find(role).alert,false)
    assert.equal(find(role,{send:false}).canSend,false)
    assert.equal(find(role,{catalogReady:false}).status,'读取群目录')
    assert.equal(find(role,{watching:[]}).status,'未选群')
    for(const extra of [{phase:'reconnecting'},{catalogReady:false},{watching:[]}])
      assert.equal(find(role,extra).canSend,false)
  }
  for(const role of ['assistant','third']){
    assert.equal(find(role).status,'核对归档')
    assert.equal(find(role).canSend,false)
  }
})
