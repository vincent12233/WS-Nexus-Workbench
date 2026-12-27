import test from 'node:test'
import assert from 'node:assert/strict'
import {homeCards,queueScopes,scopeKey,trendScale} from './home-cards.mjs'

test('account filters use queue counts, separate roles, and never infer the total from the four-row preview',()=>{
  const privateA={account:'A',role:'assistant',count:22,minutes:16}
  const vipA={account:'A',role:'vip',count:1,minutes:87}
  const scopes=queueScopes([privateA,vipA,{account:'B',role:'third',count:0}])
  assert.deepEqual(scopes,[privateA,vipA])
  assert.notEqual(scopeKey(privateA),scopeKey(vipA))
  assert.deepEqual(queueScopes([], [privateA,privateA,vipA]).map(c=>c.count),[2,1])
  assert.deepEqual(queueScopes([]),[])
})

test('chart scale follows the visible series, even when that series is empty',()=>{
  const rows=[{created:0,enriched:3},{created:0,enriched:13}]
  assert.deepEqual(trendScale(rows,['created','enriched']),{created:0,enriched:16,tick:5})
  assert.equal(trendScale(rows,['created']).tick,1)
  assert.equal(trendScale([{created:452,enriched:1}],['created']).tick,200)
})

test('adds the waiting list without losing a saved home order',()=>{
  const fresh=homeCards()
  assert.equal(fresh[0],'waiting')
  assert.deepEqual(homeCards(['trend','connections','inbox','events','agenda','summary']),fresh)
  const own=['agenda','trend','connections','inbox','events','summary']
  assert.deepEqual(homeCards(own),['waiting',...own])
  const moved=['agenda','waiting','trend','connections','inbox','events','summary']
  assert.deepEqual(homeCards(moved),moved)
  assert.deepEqual(homeCards(['unknown']),fresh)
  fresh.pop()
  assert.equal(homeCards().length,7)
})
