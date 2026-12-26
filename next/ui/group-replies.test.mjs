import test from 'node:test'
import assert from 'node:assert/strict'
import {groupRow,mergeWaiting,taskKey,groupMutation,taskAge} from './group-replies.mjs'

const item={account:'S',role:'support',id:1,generation:4,messageId:6,version:2,title:'服务群',name:'旧名',
  reason:'mention',owner:'A',ageMinutes:1500,overdue:true,time:'2026-01-01 01:00:00',text:'咨询'}
test('each message has its own identity and route, even within one room',()=>{
  const a=groupRow(item)
  assert.equal(a.name,'服务群')
  assert.equal(a.preview,'咨询')
  assert.equal(a.minutes,1500)
  assert.notEqual(taskKey(a),taskKey({...a,messageId:8}))
  assert.notEqual(taskKey(a),taskKey({...a,generation:5}))
  assert.deepEqual(groupMutation(a,'assign','  B  '),{op:'assign',role:'support',account:'S',id:1,generation:4,messageId:6,version:2,owner:'B'})
  assert.equal(groupMutation({...a,version:undefined},'mark').version,0)
})
test('mixing open tasks and private chats keeps totals independent of page length',()=>{
  const personal={counts:[{role:'assistant',account:'A',count:2,minutes:16}],rows:[{role:'assistant',minutes:16}]}
  const groups={counts:[{role:'support',account:'S',count:6,minutes:1500,overdue:3}],rows:[item,{...item,messageId:7,ageMinutes:8,overdue:false,role:'vip'}]}
  const result=mergeWaiting(personal,groups)
  assert.deepEqual(result.rows.map(r=>r.minutes),[1500,16,8])
  assert.equal(result.total,8)
  assert.equal(result.groupTotal,6)
  assert.equal(result.groupLate,3)
  assert.equal(mergeWaiting(personal).total,2)
  assert.equal(mergeWaiting({},groups).total,6)
})
test('escalate without resetting the timer at midnight',()=>{
  assert.equal(taskAge(14),'')
  assert.equal(taskAge(15),'超时')
  assert.equal(taskAge(60),'紧急')
  assert.equal(taskAge(1500),'紧急')
})
