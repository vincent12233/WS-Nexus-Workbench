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

test('connection and receive readiness are different, including all-groups mode',()=>{
  const live={...online,role:'support',account:'S',allRooms:true,watching:[]}
  const [offline,loading,empty,watching]=[null,live,{...live,catalogReady:true},{...live,catalogReady:true,watching:[1]}].map(
    row=>state.syncAccounts([desk[1]],{rows:row?[row]:[],errors:[]})[0])
  assert.equal(loading.status,'读取群目录')
  assert.equal(empty.status,'暂无可接收群')
  assert.equal(empty.connected,true)
  assert.equal(empty.canSend,false)
  assert.equal(empty.alert,false)
  assert.doesNotMatch(state.recoveryStatus(empty),/缺口/)
  assert.deepEqual([offline,loading,empty,watching].map(r=>r.ready),[false,false,false,true])
  assert.deepEqual([offline,loading,empty,watching].map(r=>r.receiveReview),[true,true,true,false])
  assert.equal(state.receptionState({rows:[empty.device]}).alert,false)
  const [manual]=state.syncAccounts([desk[1]],{rows:[{...empty.device,allRooms:false}],errors:[]})
  assert.equal(manual.status,'未选群')
  assert.equal(manual.alert,true)
})

test('receipt filters flag interrupted reads, never local-only choice, queue or submission alone',()=>{
  for(const a of desk){
    const row=extra=>({...online,...a,unconfirmed:0,catalogReady:true,watching:[1],...extra})
    const item=extra=>state.syncAccounts([{...a,unconfirmed:0}],{rows:[row(extra)],errors:[]})[0]
    for(const extra of [{readIssue:true},{readPause:'locked'},{readPause:'reconnect'},{readUnconfirmed:1},{readFailure:'cancelled'}]){
      assert.equal(item(extra).readReview,true)
      assert.equal(item(extra).receiveReview,false)
      assert.equal(item(extra).alert,true)
      const summary=state.receptionState({rows:[row(extra)]},a.role)
      assert.equal(summary.alert,true)
      assert.equal(summary.description.split('，').length,1)
    }
    for(const extra of [{autoRead:false,readPause:'local'},{readPending:1},{readSubmitted:4},{liveReceived:0}]){
      assert.equal(item(extra).readReview,false)
      assert.equal(item(extra).receiveReview,false)
      assert.equal(item(extra).alert,false)
    }
  }
})

test('gap alarms stay with the current account without fabricating a receipt or a gap after review',()=>{
  const a=desk[2]
  const device={...online,...a,catalogReady:true,allRooms:true,watching:[3]}
  const item=extra=>state.syncAccounts([a],{rows:[{...device,...extra}],errors:[]})[0]
  for(const extra of [{groupGap:true},{historyGap:true},{mediaIssues:1},{unresolvedLids:3},
      {gap:{enabled:true,marker:1,review:1}}]){
    assert.equal(item(extra).receiveReview,true)
    assert.equal(item(extra).readReview,false)
    assert.equal(item(extra).alert,true)
  }
  for(const gap of [{enabled:false,marker:1,review:1},{enabled:true,marker:1,reviewed:true,review:1}]){
    assert.equal(item({gap}).receiveReview,false)
    assert.equal(state.receptionState({rows:[{...device,gap}]}).alert,false)
  }
  const stale=item({generation:1,readUnconfirmed:4,groupGap:true})
  assert.equal(stale.device,null)
  assert.equal(stale.readReview,false)
  assert.equal(stale.alert,false)
})

test('a WAHA push outage explains fallback polling and clears on recovery',()=>{
  const account=desk[3]
  const current=liveStatus=>state.syncAccounts([account],{errors:[],rows:[
    {...online,...account,transport:'waha',liveStatus,phase:'waiting',interval:15}
  ]})[0]
  for(const status of ['retrying','unavailable']){
    const r=current(status)
    assert.equal(r.ready,true)
    assert.equal(r.canSend,true)
    assert.equal(r.health.label,'实时通知中断')
    assert.match(r.pollingHint,/15 秒/)
    assert.equal(state.matchesSyncFilter(r,'receive'),true)
    assert.equal(state.matchesSyncFilter(r,'reads'),false)
    assert.equal(state.matchesSyncFilter(r,'sends'),false)
  }
  for(const status of [undefined,'connecting','live']){
    const r=current(status)
    assert.equal(r.alert,false)
    assert.equal(r.pollingHint,'')
  }
})

test('issue filters preserve role separation and never interpret a past failure as a live outage',()=>{
  const accounts=desk.map(a=>({...a,failed:a.role==='third'?2:0}))
  const rows=state.syncAccounts(accounts,{errors:[],rows:accounts.map(a=>({
    ...online,...a,catalogReady:true,watching:[3],groupGap:a.role==='support',readUnconfirmed:a.role==='vip'?1:0
  }))})
  const show=key=>rows.filter(r=>state.matchesSyncFilter(r,key)).map(r=>r.account)
  assert.deepEqual(show('sends'),['A','T'])
  assert.deepEqual(show('receive'),['S'])
  assert.deepEqual(show('reads'),['V'])
  assert.deepEqual(show('alert'),['A','S','V'])
  assert.deepEqual(show('all'),['A','S','V','T'])
  assert.deepEqual(show('assistant'),['A'])
  assert.deepEqual(show('third'),['T'])
})
