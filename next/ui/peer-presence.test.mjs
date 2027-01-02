import test from 'node:test'
import assert from 'node:assert/strict'
import {presenceLabel,roomLabel,seenLabel} from './peer-presence.mjs'

const now=new Date(2027,0,2,9,30)
const at=(...parts)=>Math.floor(new Date(...parts).getTime()/1000)

test('last seen uses the local calendar day',()=>{
  assert.equal(seenLabel(at(2027,0,2,0,5),now),'最后上线 今天 00:05')
  assert.equal(seenLabel(at(2027,0,1,23,59),now),'最后上线 昨天 23:59')
  assert.equal(seenLabel(at(2026,11,31,8,0),now),'最后上线 2026年12月31日 08:00')
  assert.equal(seenLabel(at(2027,0,2,8,0),new Date(2027,2,1,9,0)),'最后上线 1月2日 08:00')
})

test('an unknown or hidden state is never shown as offline',()=>{
  for(const row of [null,undefined,{},{state:''},{state:'offline',lastSeen:0},{state:'offline'},{state:'offline',lastSeen:'1'},{state:'other'}])
    assert.equal(presenceLabel(row,now),'')
  assert.equal(presenceLabel({state:'typing'}),'正在输入…')
  assert.equal(presenceLabel({state:'recording'}),'正在录音…')
  assert.equal(presenceLabel({state:'online'}),'在线')
  assert.equal(presenceLabel({state:'offline',lastSeen:at(2027,0,2,9,0)},now),'最后上线 今天 09:00')
})

test('a group names at most two writers and only counts unknown or further members',()=>{
  const a={phone:'+12025550123',name:'小王'},b={phone:'+12025550124',name:''},unknown={phone:'',name:''}
  const label=(people,total=people.length)=>roomLabel({state:'typing',people,total})
  assert.equal(label([a]),'小王 正在输入…')
  assert.equal(label([a,b]),'小王、+12025550124 正在输入…')
  assert.equal(label([{...a,voice:true}]),'小王 正在录音…')
  assert.equal(label([{...a,voice:true},b]),'小王、+12025550124 正在输入…')
  assert.equal(label([unknown]),'1 位成员正在输入…')
  assert.equal(label([a,unknown]),'2 位成员正在输入…')
  assert.equal(label([a,b,unknown],7),'7 位成员正在输入…')
  for(const row of [null,{},{state:''},{state:'typing'},{state:'typing',people:[],total:0}])assert.equal(roomLabel(row),'')
  assert.equal(roomLabel({state:'unnamed'}),'群成员状态暂不可用')
})
