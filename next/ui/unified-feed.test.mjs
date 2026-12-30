import test from 'node:test'
import assert from 'node:assert/strict'
import {unifiedFeed,feedKey,privateSearchTerm} from './unified-feed.mjs'

test('folder accounts page independently and never display a mismatched source',async()=>{
  const calls=[]
  const sources=['A','B','C'].map(account=>({role:'assistant',account,generation:1}))
  const data=await unifiedFeed(sources,async(role,[offset],account)=>{
    calls.push([account,offset])
    if(account==='C')return {rows:[{id:9,account:'D',last:'99'}]}
    const last=(account==='A'?['04','02']:['03','01'])[offset]
    return {rows:[{id:offset+1,account,last}],more:!offset}
  },10,false,()=>true)
  assert.deepEqual(calls,[['A',0],['B',0],['C',0],['A',1],['B',1]])
  assert.deepEqual(data.rows.map(r=>r.account+r.id),['A1','B1','A2','B2'])
  assert.equal(data.more,false)
  assert.equal(data.errors.length,1)
  assert.match(data.errors[0].error,/账号范围/)
})

test('mixed folders promote an older pin only when the list requests it',async()=>{
  const sources=[{role:'assistant',account:'A'},{role:'third',account:'T'}]
  const read=async(role,_,account)=>({rows:[{account,id:1,pinned:role==='third',last:account==='A'?'09':'03'}]})
  for(const pinFirst of [true,false]){
    const data=await unifiedFeed(sources,read,2,false,()=>true,pinFirst)
    assert.deepEqual(data.rows.map(row=>row.account),pinFirst?['T','A']:['A','T'])
  }
})

test('pasted phone numbers keep the country prefix and leading zeroes',()=>{
  for(const query of ['+1 (202) 555-0101','+1\u202f(202)\u00a0555\u20110101','＋１（２０２）５５５－０１０１'])
    assert.equal(privateSearchTerm(query),'+12025550101')
  assert.equal(privateSearchTerm(' ０９６ ０００.１９９９ '),'0960001999')
})

test('name punctuation and non-numeric queries never collapse into an empty search',()=>{
  for(const query of ['---','()','+','A-1 (东区)','客户０１','ＡＢＣ','王·林','①','12+34','+1 ext. 2'])
    assert.equal(privateSearchTerm(' '+query+' '),query)
  assert.equal(privateSearchTerm('  '),'')
})

test('merge by recency, preserve accounts, skip overlaps and isolate errors',async()=>{
  const row=(last,account='A')=>({id:1,account,last})
  const pages=[]
  const data=await unifiedFeed(['support','vip','third'],async(role,[offset])=>{
    pages.push([role,offset])
    if(role==='third')throw Error('offline')
    if(role==='vip')return {rows:[row(2)]}
    return offset?{rows:[row(3),row(1,'B')]}:{rows:[row(3)],more:true}
  },10,false,()=>true)
  assert.deepEqual(data.rows.map(feedKey),['support/A/thread/1','vip/A/thread/1','support/B/thread/1'])
  assert.deepEqual(data.errors,[{role:'third',error:'offline'}])
  assert.equal(data.more,false)
  assert.deepEqual(pages.at(-1),['support',1])
})

test('wait queue uses oldest first and does not prefetch beyond the page',async()=>{
  let calls=0
  const data=await unifiedFeed(['assistant','support'],async role=>{
    calls++
    return {rows:[{id:2,minutes:role==='support'?19:10}],more:true}
  },1,true,()=>true)
  assert.equal(calls,2)
  assert.equal(data.rows[0].role,'support')
  assert.equal(data.more,true)
})
