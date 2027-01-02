import test from 'node:test'
import assert from 'node:assert/strict'
import {typedNumber} from './new-chat.mjs'

test('a typed number needs its country code and keeps only digits',()=>{
  for(const text of ['+12025550120',' +1 (202) 555-0120 ','0012025550120','\u202a+1 202‑555‑0120\u202c','＋１２０２５５５０１２０'])
    assert.equal(typedNumber(text),'+12025550120')
  for(const text of ['','2025550120','+02025550120','+123456','+1234567890123456','+1202555012a','+12025550120,+12025550121'])
    assert.equal(typedNumber(text),'')
})
