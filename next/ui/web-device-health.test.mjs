import test from 'node:test'
import assert from 'node:assert/strict'
import {deviceSummary, dashboardTransition} from '../WebAdmin/wwwroot/views.js'

const now = Date.parse('2026-11-01T10:00:00Z')
const channel = {role:'assistant', pendingSend:0, pendingRead:0, unconfirmedRead:0, reviewWindows:0}
const device = (channels, ms=1000) => ({lastSeen:new Date(now-ms).toISOString(), status:{channels}})
const check = d => deviceSummary([d], now).rows[0].check

test('a device with multiple issues and channels counts once, preserving channel attribution', () => {
  const d = device([{...channel, pendingSend:3}, {...channel, role:'vip', reviewWindows:1, unconfirmedRead:2}])
  const {totals,rows} = deviceSummary([d,device([channel])],now)
  assert.deepEqual(totals, {all:2,review:1,stale:0,missing:0})
  assert.equal(rows[0].device,d)
  assert.deepEqual(rows[0].check.reasons,['普通助理 · 发送结果未知 3 条','VIP · 断线待核对 1 次，已读未确认 2 条'])
})

test('stale data cannot raise a current alert at the 150 second boundary', () => {
  const channels = [{...channel, role:'support', reviewWindows:1}]
  assert.equal(check(device(channels,149999)).kind,'review')
  const stale = check(device(channels,150000))
  assert.equal(stale.kind,'stale')
  assert.equal(stale.reasons,undefined)
  assert.equal(check(device(undefined,180000)).kind,'stale')
})

test('missing, old-client and unreliable timestamps stay outside current diagnosis', () => {
  const channels = [{...channel,unconfirmedRead:1}]
  for (const d of [device([]),device(null),device(undefined),{},device(channels,-1000),
    {...device(channels),lastSeen:'bad'}, {...device(channels),lastSeen:null}]) {
    const assessment = check(d)
    assert.equal(assessment.kind,'missing')
    assert.equal(assessment.reasons,undefined)
  }
})

test('queued reads, imports and silence do not imply a lost message', () => {
  for (const lastLiveMinutes of [null, 0, 10, 3000]) {
    const result = check(device([{...channel,role:'third',live:0,imported:50,pendingRead:9,lastLiveMinutes}]))
    assert.equal(result.kind,'clear')
    assert.deepEqual(result.reasons,[])
  }
})

test('offline or expired dashboards never diagnose cached snapshots as live', () => {
  const devices = [device([{...channel,pendingSend:1}]),device([channel]),device([channel],150000),{}]
  const cached = deviceSummary(devices, now, true)
  assert.deepEqual(cached.totals,{all:4,review:0,stale:0,missing:0})
  assert.ok(cached.rows.every(({check}) => check.kind === 'history' && !check.fresh && !check.reasons))
  assert.deepEqual(deviceSummary(devices, now).totals,{all:4,review:1,stale:1,missing:1})
})

const user = {name:'operator01',role:'operator'}
const editor = {id:'device-B',revision:1,dirty:true}
const snapshot = {user,license:{},expired:false,invites:[],devices:[{id:'device-A',revision:1},{id:'device-B',revision:1}]}
const next = (patch, draft=editor) => dashboardTransition(user,{...snapshot,...patch},draft)

test('same-revision updates preserve drafts or focus and match devices by id', () => {
  assert.equal(next({}),'preserve')
  assert.equal(next({},{...editor,dirty:false,focused:true}),'preserve')
  assert.equal(next({},{...editor,dirty:false}),'replace')
  assert.equal(next({devices:snapshot.devices.slice(0,1)}),'revoked')
  assert.equal(next({expired:true}),'locked')
})

test('a newer revision cannot silently replace or accept a pending draft', () => {
  const newer = {devices:[{id:'device-B',revision:2}]}
  assert.equal(next(newer),'conflict')
  assert.equal(next(newer,{...editor,dirty:false}),'replace')
  assert.equal(next(newer,{...editor,revision:2}),'preserve')
})

test('changed sessions and unexpected roles take priority over open editors', () => {
  for (const actor of [null,{...user,name:'operator02'},{...user,role:'viewer'},{...user,role:'owner'}]) {
    assert.equal(next({user:actor}),'sign-in')
    assert.equal(next({user:actor},null),'sign-in')
  }
  for (const role of ['superuser','toString','__proto__']) {
    assert.equal(dashboardTransition(null,{...snapshot,user:{...user,role}}),'sign-in')
  }
  const viewer = {...user,role:'viewer'}
  assert.equal(dashboardTransition(viewer,{...snapshot,user:viewer},editor),'locked')
  assert.throws(() => next({devices:null}),/完整/)
  assert.throws(() => next({expired:null}),/完整/)
})
