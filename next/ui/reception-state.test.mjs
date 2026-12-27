import test from 'node:test'
import assert from 'node:assert/strict'
import {receptionState} from './reception-state.mjs'

test('reception state scopes failures and does not disclose account or error content',()=>{
  const connections={rows:[{role:'third',phase:'online'},{role:'third',phase:'reconnecting'},
    {role:'vip',phase:'online',mediaIssues:2}],errors:[{role:'assistant',account:'A',error:'sensitive'}]}
  assert.equal(receptionState(connections,'third').label,'1 个重连中')
  assert.equal(receptionState(connections,'assistant').label,'已停止')
  assert.equal(receptionState(connections,'vip').label,'附件待查')
  assert.equal(receptionState(connections,'support').alert,false)
  assert.equal(receptionState(connections).description,'1 个已停止，1 个重连中，1 个附件待查')
  assert.equal(receptionState().label,'')
})
test('monitor event stream and roster health are independent of the connection count',()=>{
  const monitor={account:'',events:true,eventStatus:'retrying',phase:'waiting',partialRosters:2}
  const state={rows:[monitor]}
  assert.equal(receptionState(state).description,'事件中断，名册不全')
  assert.equal(receptionState(state,'assistant').label,'')
  monitor.eventStatus='live'
  assert.equal(receptionState(state).label,'名册不全')
  monitor.partialRosters=0
  assert.equal(receptionState(state).alert,false)
})
test('verification and gaps do not masquerade as healthy connections',()=>{
  const state=row=>receptionState({rows:[row]})
  assert.equal(state({archiveWaiting:true}).label,'核对归档')
  assert.equal(state({historyMissingNumbers:true}).label,'历史缺口')
  assert.equal(state({readIssue:true}).label,'回执待查')
  assert.equal(state({recovering:true}).alert,false)
  assert.equal(state({recovering:true}).label,'补收中')
})
test('private history delay and failure stay visible without marking live reception offline',()=>{
  const state={rows:[{role:'assistant',historySync:'scheduled',canRetryArchive:true},{role:'third',historySync:'unsupported'}]}
  assert.equal(receptionState(state,'assistant').alert,false)
  assert.equal(receptionState(state,'assistant').label,'历史待补收')
  assert.equal(receptionState(state,'third').label,'历史需核对')
  assert.equal(receptionState(state).description,'1 个历史需核对')
  state.rows[0].historySync='empty'
  assert.equal(receptionState(state).label,'2 个历史需核对')
  state.rows[0].historyGap=true
  assert.equal(receptionState(state,'assistant').description,'历史缺口')
  state.rows[0]={role:'assistant',historySync:'requested'}
  assert.equal(receptionState(state,'assistant').label,'同步历史中')
  assert.equal(receptionState(state,'vip').description,'')
})

test('group alerts follow their seat and distinguish an empty selection from a delivery gap',()=>{
  const connections={rows:[{role:'support',catalogReady:true,watching:[]},
    {role:'vip',groupGap:true,notice:'private room name'}]}
  assert.equal(receptionState(connections,'support').label,'未选群')
  assert.equal(receptionState(connections,'vip').description,'群消息待核对')
  assert.equal(receptionState(connections,'assistant').alert,false)
  connections.rows[1].groupGap=false
  assert.equal(receptionState(connections,'vip').description,'群接收待核对')
})

test('legacy room archive flags cannot mask a directory, network or delivery issue',()=>{
  for(const role of ['support','vip']){
    const row={role,archiveWaiting:true,archiveLimited:true,canRetryArchive:true,phase:'online',catalogReady:true,watching:[3]}
    assert.equal(receptionState({rows:[row]}).alert,false)
    assert.equal(receptionState({rows:[{...row,watching:[]}]}).description,'未选群')
    assert.equal(receptionState({rows:[{...row,phase:'reconnecting',groupGap:true}]}).description,'重连中，群消息待核对')
    assert.equal(receptionState({rows:[row,{role:'third',archiveWaiting:true}]}).description,'1 个核对归档')
  }
})
