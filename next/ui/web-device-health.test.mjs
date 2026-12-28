import test from 'node:test'
import assert from 'node:assert/strict'
import {deviceSummary} from '../WebAdmin/wwwroot/views.js'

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
