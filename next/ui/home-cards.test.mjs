import test from 'node:test'
import assert from 'node:assert/strict'
import {homeCards} from './home-cards.mjs'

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
