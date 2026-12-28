import test from 'node:test'
import assert from 'node:assert/strict'
import {deviceSummary, dashboardTransition, reviewDevices, compareReports, dismissChanges} from '../WebAdmin/wwwroot/views.js'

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
  const rows = [device(channels,149999),device(channels,90000),device(channels,160000)]
  assert.equal(deviceSummary(rows,now).nextExpiry,now+1)
  assert.equal(deviceSummary(rows,now+1).nextExpiry,now+60000)
  assert.equal(deviceSummary(rows,now,true).nextExpiry,Infinity)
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

test('a review must match the selected issue on the same channel of the same device', () => {
  const a = device([{...channel,pendingSend:2},{...channel,role:'vip',reviewWindows:1}])
  const b = device([{...channel,role:'vip',pendingSend:5,unconfirmedRead:3}])
  const c = device([{...channel,role:'third',pendingSend:1}])
  const summary = deviceSummary([a,b,c],now)
  const result = reviewDevices(summary,{channel:'vip',issue:'pendingSend'})
  assert.equal(result.reported,2)
  assert.deepEqual(result.counts,{all:2,pendingSend:1,reviewWindows:1,unconfirmedRead:1})
  assert.deepEqual(result.rows.map(row => row.device),[b])
  assert.deepEqual(result.rows[0].check.reasons,['VIP · 发送结果未知 5 条'])
  assert.equal(reviewDevices(summary,{channel:'assistant',issue:'reviewWindows'}).rows.length,0)
  assert.equal(reviewDevices(summary,{channel:'third'}).rows[0].device,c)
  assert.equal(summary.rows[1].check.reasons[0],'VIP · 发送结果未知 5 条，已读未确认 3 条')
})

test('issue counts measure distinct devices, while detail retains each affected channel', () => {
  const d = device([{...channel,role:'support',unconfirmedRead:3},{...channel,role:'vip',unconfirmedRead:7}])
  const result = reviewDevices(deviceSummary([d],now),{issue:'unconfirmedRead'})
  assert.deepEqual(result.counts,{all:1,pendingSend:0,reviewWindows:0,unconfirmedRead:1})
  assert.deepEqual(result.rows[0].check.reasons,['客服 · 已读未确认 3 条','VIP · 已读未确认 7 条'])
})

test('no recent reports is distinct from valid reports with no issues, including queued reads', () => {
  const row = {...channel,role:'support',pendingRead:4}
  const devices = [device([row]),device([{...row,pendingSend:2}],150000),device([row],-100),device(null)]
  const summary = deviceSummary(devices,now)
  const clear = reviewDevices(summary,{channel:'support'})
  assert.equal(clear.reported,1)
  assert.equal(clear.rows.length,0)
  assert.equal(reviewDevices(summary,{channel:'vip'}).reported,0)
  const cached = reviewDevices(deviceSummary([device([{...row,unconfirmedRead:5}])],now,true))
  assert.equal(cached.reported,0)
  assert.equal(cached.rows.length,0)
})

const report = (id, ms, channels) => ({id, name:'private alias', lastSeen:new Date(now+ms).toISOString(),
  status:{channels, accounts:[{role:'assistant'}], version:'sensitive metadata'}})

test('changes are scoped to paired id, channel and issue, with one entry per changed counter', () => {
  const vip = {...channel,role:'vip',reviewWindows:3}
  const baseline = compareReports(new Map(),[report('a',0,[channel,vip]),report('b',0,[channel])],now)
  const current = [report('b',30000,[{...channel,pendingRead:9}]),
    report('a',30000,[{...vip,reviewWindows:0},{...channel,pendingSend:4}])]
  const history = compareReports(baseline,current,now+30000)
  const summary = deviceSummary(current,now+30000,false,history)
  assert.equal(summary.changeCount,1)
  assert.equal(summary.totals.review,1)
  const results = reviewDevices(summary,{},true)
  assert.deepEqual(results.counts,{all:1,pendingSend:1,reviewWindows:1,unconfirmedRead:0})
  assert.equal(results.rows[0].device.id,'a')
  const changes = results.rows[0].check.changes
  assert.deepEqual(changes.map(c=>[c.role,c.issue,c.from,c.to]),[
    ['vip','reviewWindows',3,0],['assistant','pendingSend',0,4]
  ])
  assert.equal(reviewDevices(summary,{channel:'vip',issue:'pendingSend'},true).rows.length,0)
  const vipOnly = reviewDevices(summary,{channel:'vip'},true)
  dismissChanges(history,vipOnly.rows)
  const repeated = compareReports(history,current,now+35000)
  const next = deviceSummary(current,now+35000,false,repeated)
  assert.equal(reviewDevices(next,{channel:'vip'},true).rows.length,0)
  assert.equal(reviewDevices(next,{},true).rows[0].check.changes.length,1)
  assert.equal(next.totals.review,1)
})

test('repeated snapshots never renew the age of a change or revive a dismissed change', () => {
  const row = (ms,value) => report('a',ms,[{...channel,unconfirmedRead:value}])
  let history = compareReports(new Map(),[row(0,0)],now)
  history = compareReports(history,[row(10000,5)],now+10000)
  const current = [row(100000,5)]
  history = compareReports(history,current,now+100000)
  const visible = deviceSummary(current,now+100000,false,history)
  assert.equal(visible.changeCount,1)
  assert.equal(visible.nextExpiry,now+160000)
  assert.equal(deviceSummary(current,now+160000,false,history).changeCount,0)
  assert.equal(deviceSummary(current,now+100000,true,history).changeCount,0)
  const next = [row(110000,2)]
  const updated = compareReports(history,next,now+110000)
  dismissChanges(updated,visible.rows)
  const summary = deviceSummary(next,now+110000,false,updated)
  assert.deepEqual(summary.rows[0].check.changes.map(c=>[c.from,c.to]),[[5,2]])
  dismissChanges(updated,summary.rows)
  const repeat = [row(120000,2)]
  assert.equal(deviceSummary(repeat,now+120000,false,compareReports(updated,repeat,now+120000)).changeCount,0)
})

test('missing evidence, new pairing and stale or reversed reports cannot imply a recovery', () => {
  const before = report('a',0,[{...channel,pendingSend:7}])
  const baseline = compareReports(new Map(),[before],now)
  for (const [ms,devices] of [[1000,[]],[1000,[report('a',1000,null)]],[1000,[report('a',1000,[])]],
    [1000,[report('a',1000,[{...channel,role:'third'}])]],[1000,[report('b',1000,[channel])]],
    [1000,[report('a',-1000,[channel])]],[1000,[report('a',0,[channel])]],
    [1000,[report('a',1001,[channel])]],[150000,[report('a',150000,[channel])]]]) {
    const history = compareReports(baseline,devices,now+ms)
    assert.equal(deviceSummary(devices,now+ms,false,history).changeCount,0)
  }
  assert.equal(compareReports(baseline,[],now+100).size,0)
})

test('consecutive out-of-order reports cannot create fresh changes, and transient data contains only counters', () => {
  let history = new Map()
  for (const [ms,n] of [[5000,4],[1000,1],[2000,0],[5000,4],[5000,0],[6000,4]]) {
    const devices = [report('a',ms,[{...channel,pendingSend:n,name:'private alias',peer:'contact'}])]
    history = compareReports(history,devices,now+7000)
    assert.equal(deviceSummary(devices,now+7000,false,history).changeCount,0)
  }
  const raw = JSON.stringify(history,(_,value) => value instanceof Map ? [...value] : value)
  assert.doesNotMatch(raw,/alias|contact|sensitive|accounts|peer/)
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
