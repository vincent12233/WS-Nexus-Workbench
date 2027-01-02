import test from 'node:test'
import assert from 'node:assert/strict'
import {searchedNumber,typedNumber} from './new-chat.mjs'

test('a typed number needs its country code and keeps only digits',()=>{
  for(const text of ['+12025550120',' +1 (202) 555-0120 ','0012025550120','\u202a+1 202‑555‑0120\u202c','＋１２０２５５５０１２０'])
    assert.equal(typedNumber(text),'+12025550120')
  for(const text of ['','2025550120','+02025550120','+123456','+1234567890123456','+1202555012a','+12025550120,+12025550121'])
    assert.equal(typedNumber(text),'')
})

test('a search offers a new chat only for a full number that is not listed yet',()=>{
  const phone='+12025550120'
  assert.deepEqual(searchedNumber('+1 202-555-0120',[]),{phone})
  assert.deepEqual(searchedNumber(phone,[{phone:'+12025550121'},{name:'群',id:3},{phone,local:true}]),{phone})
  assert.deepEqual(searchedNumber(phone,[{phone}]),{})
  assert.deepEqual(searchedNumber(phone,[{phone:'12025550120'}]),{})
  assert.deepEqual(searchedNumber('(202) 555-0120',[]),{incomplete:true})
  for(const [text,rows] of [['2025550120',[{phone}]],['',[]],['王先生',[]],['5550',[]],['报价 2025550120',[]]])
    assert.deepEqual(searchedNumber(text,rows),{incomplete:false})
})
