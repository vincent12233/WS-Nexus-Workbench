import test from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate} from 'node:timers/promises'
import {observeThumbnail} from './portrait-pool.mjs'

function observe(t) {
  const prior=globalThis.IntersectionObserver
  globalThis.IntersectionObserver=class {
    constructor(callback){this.callback=callback}
    observe(node){node.visible=flag=>this.callback([{isIntersecting:flag}])}
    disconnect(){}
  }
  t.after(()=>{if(prior)globalThis.IntersectionObserver=prior;else delete globalThis.IntersectionObserver})
  return (key,read)=>{
    const node={seen:[]}
    node.close=observeThumbnail(node,key,read,url=>node.seen.push(url))
    t.after(node.close)
    return node
  }
}

test('repeated messages share one read and decode until the last row leaves',async t=>{
  const mount=observe(t)
  let count=0
  const read=()=>String(++count)
  const rows=Array.from({length:50},()=>mount('member/7/1',read))
  for(const row of rows)row.visible(true)
  await setImmediate()
  for(const row of rows)assert.deepEqual(row.seen,['1'])
  const later=mount('member/7/1',read)
  later.visible(true)
  for(const row of rows)row.close()
  await setImmediate()
  assert.deepEqual(later.seen,['1'])
  later.visible(false)
  later.visible(true)
  await setImmediate()
  assert.deepEqual(later.seen,['1','','2'])
})

test('unmounted rows ignore old replies and account, version and invalid image stay isolated',async t=>{
  const mount=observe(t)
  let resolve
  const old=mount('chat/A/8/4/1',()=>new Promise(done=>{resolve=done}))
  const active=mount('chat/A/8/4/2',()=> 'fresh')
  const other=mount('chat/B/8/4/2',()=> 'separate')
  const broken=mount('member/4/2',()=>{throw Error('unreadable')})
  for(const row of [old,active,other,broken])row.visible(true)
  await setImmediate()
  old.close()
  resolve('stale')
  await setImmediate()
  assert.deepEqual(old.seen,[])
  assert.deepEqual(active.seen,['fresh'])
  assert.deepEqual(other.seen,['separate'])
  assert.deepEqual(broken.seen,[''])
})
