import test from 'node:test'
import assert from 'node:assert/strict'
import {presenceLabel,seenLabel} from './peer-presence.mjs'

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
