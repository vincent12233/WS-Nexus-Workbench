// Device aliases and server messages are always text, never markup.
export function el(tag, className, ...children) {
  const node = document.createElement(tag)
  if (className) node.className = className
  node.append(...children.filter(item => item != null))
  return node
}

export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', 'icon')
  svg.setAttribute('aria-hidden', 'true')
  const use = document.createElementNS(ns, 'use')
  use.setAttribute('href', '#' + name)
  svg.append(use)
  return svg
}

export function button(label, handler, cls = '', glyph) {
  const control = el('button', cls, glyph && icon(glyph), label)
  control.type = 'button'
  control.onclick = handler
  return control
}

export const time = date => date ? new Date(date).toLocaleString('zh-CN', {hour12:false}) : '未上报'
const count = value => value.toLocaleString('zh-CN')
const roles = {assistant:'普通助理', support:'客服', vip:'VIP', third:'三方', monitor:'监控号'}
const platforms = {windows:'Windows', mac:'macOS', linux:'Linux'}
const actions = {
  login:'登录', logout:'退出', 'staff-add':'添加员工','staff-change':'更新员工','staff-remove':'移除员工', recovery:'恢复保护', invite:'生成配对码', cancel:'取消配对码',
  pair:'设备已配对', revoke:'撤销设备访问', settings:'保存设备设置', disconnect:'设备解除配对', applied:'设备确认设置'
}
const badge = (text, state = '') => el('span', 'badge ' + state, text)
const state = check => check.fresh ? badge('近期上报', 'green') : badge(check.label, 'amber')
const synced = d => !d.settings ? badge('暂无设置') : d.revision === d.reportedRevision ? badge('已确认', 'green') : badge('待设备确认', 'amber')
const heading = (title, trailing) => el('div', 'row', el('h2', '', title), trailing)
const empty = (title, hint, control) => el('section', 'panel empty', icon('monitor'), el('h2', '', title), el('p', '', hint), control)
const item = (name, value) => el('div', 'datum', el('dt', '', name), el('dd', '', value))
const pending = invites => invites.filter(i => Date.parse(i.expiresAt) > Date.now())

const scopes = {all:'全部设备', review:'消息待核对', changes:'近期变化', stale:'上报超时', missing:'缺少渠道数据'}
const freshnessMs = 150000
const channelNames = {all:'全部渠道', assistant:'助理私聊', third:'三方私聊', support:'客服群聊', vip:'VIP 群聊'}
const issues = {
  pendingSend:{label:'发送结果未知',unit:'条',help:'在「发送异常」查看待核对明细，对照手机后再决定是否重发。'},
  reviewWindows:{label:'断线待核对',unit:'次',help:'在「接收排查」查看断线时间，逐段对照手机上的消息。'},
  unconfirmedRead:{label:'已读未确认',unit:'条',help:'在「已读待查」检查连接和回传授权，再核对手机未读。'}
}

function reviewDetails(channels, {channel='all',issue='all'} = {}) {
  const reported = channels.filter(row => channel === 'all' || row.role === channel)
  const affected = new Set()
  const reasons = []
  for (const row of reported) {
    const parts = []
    for (const [key, info] of Object.entries(issues)) {
      if (!(row[key] > 0)) continue
      affected.add(key)
      if (issue === 'all' || issue === key) parts.push(info.label + ' ' + count(row[key]) + ' ' + info.unit)
    }
    if (parts.length) reasons.push(roles[row.role] + ' · ' + parts.join('，'))
  }
  return {reported:reported.length > 0, affected, reasons}
}

// Keep only a bounded set of aggregate counters in this tab. The first
// report after a gap, a re-pairing or a clock regression is a new baseline.
export function compareReports(previous, devices, now = Date.now()) {
  const next = new Map()
  for (const device of devices) {
    const seen = Date.parse(device.lastSeen)
    const prior = previous.get(device.id)
    if (!device.id || !Number.isFinite(seen) || seen > now || now-seen >= freshnessMs ||
        !device.status?.channels?.length) continue
    const values = new Map(), changes = new Map()
    // Do not compare replays to each other after an out-of-order response.
    if (prior?.seen > seen) {
      next.set(device.id,{seen:prior.seen,values,changes})
      continue
    }
    const continuous = prior && now-prior.seen < freshnessMs
    for (const row of device.status.channels) {
      if (!Object.hasOwn(channelNames,row.role) || row.role === 'all') continue
      for (const issue of Object.keys(issues)) {
        const key = row.role + '/' + issue
        const to = row[issue]
        if (!Number.isSafeInteger(to) || to < 0) continue
        values.set(key,to)
        if (!continuous || !prior.values.has(key)) continue
        const from = prior.values.get(key), change = prior.changes.get(key)
        if (from !== to && prior.seen === seen) values.delete(key)
        else if (from !== to) changes.set(key,{role:row.role,issue,from,to,at:seen})
        else if (from === to && change && now-change.at < freshnessMs) changes.set(key,change)
      }
    }
    next.set(device.id,{seen,values,changes})
  }
  return next
}

// A background refresh may have replaced a change before the click arrived.
export function dismissChanges(history, rows) {
  for (const {device,check} of rows) {
    const current = history.get(device.id)?.changes
    for (const change of check.changes || []) {
      const key = change.role + '/' + change.issue
      if (current?.get(key) === change) current.delete(key)
    }
  }
}

// Pending reads are in transit. Silence and the age of a message are never
// evidence of a gap. Only the last server-received snapshot can raise a flag.
function assess(d, now) {
  if (!d.lastSeen) return {kind:'missing', label:'等待首次上报'}
  const age = now - Date.parse(d.lastSeen)
  if (!Number.isFinite(age) || age < 0) return {kind:'missing', label:'上报时间待核实'}
  if (age >= freshnessMs) return {kind:'stale', label:'上报超时'}
  const channels = d.status?.channels
  if (!channels?.length) return {kind:'missing', fresh:true}
  const {reasons} = reviewDetails(channels)
  return {kind:reasons.length ? 'review' : 'clear', fresh:true, reasons}
}

export function deviceSummary(devices, now = Date.now(), historical = false, history) {
  const totals = {all:devices.length, review:0, stale:0, missing:0}
  let nextExpiry = Infinity, changeCount = 0
  const rows = devices.map(device => {
    if (historical) return {device, check:{kind:'history', label:'历史快照'}}
    const check = assess(device, now)
    if (check.fresh) nextExpiry = Math.min(nextExpiry, Date.parse(device.lastSeen) + freshnessMs)
    const report = history?.get(device.id)
    if (check.fresh && check.kind !== 'missing' && report?.seen === Date.parse(device.lastSeen)) {
      check.changes = [...report.changes.values()].filter(change => now-change.at < freshnessMs)
      if (check.changes.length) changeCount++
      for (const change of check.changes) nextExpiry = Math.min(nextExpiry,change.at+freshnessMs)
    }
    if (check.kind !== 'clear') totals[check.kind]++
    return {device, check}
  })
  return {totals, rows, historical, nextExpiry, changeCount}
}

// Count devices, not messages. An issue in another channel on the same
// device must not qualify it for the selected channel.
export function reviewDevices(summary, filters = {}, changesOnly = false) {
  const counts = {all:0, pendingSend:0, reviewWindows:0, unconfirmedRead:0}
  const rows = []
  let reported = 0
  for (const {device,check} of summary.rows) {
    if (!check.fresh || check.kind === 'missing') continue
    const details = reviewDetails(device.status.channels, filters)
    if (details.reported) reported++
    const changes = (check.changes || []).filter(c => !filters.channel || filters.channel === 'all' || filters.channel === c.role)
    const affected = changesOnly ? new Set(changes.map(c => c.issue)) : details.affected
    if (affected.size) counts.all++
    for (const key of affected) counts[key]++
    if (changesOnly) {
      const matches = changes.filter(c => !filters.issue || filters.issue === 'all' || filters.issue === c.issue)
      if (matches.length) rows.push({device,check:{...check,changes:matches}})
    } else if (details.reasons.length) rows.push({device,check:{...check,reasons:details.reasons}})
  }
  return {reported, counts, rows}
}

function changeLines(changes) {
  return changes.map(({role,issue,from,to,at}) => {
    const label = from === 0 ? '新出现' : to === 0 ? '已归零' : to > from ? '增加' : '减少'
    const stamp = new Date(at).toLocaleTimeString('zh-CN',{hour12:false})
    return el('div','counter-change',badge(label,to > from ? 'amber' : ''),
      el('span','',channelNames[role] + ' · ' + issues[issue].label),
      el('strong','',count(from) + ' → ' + count(to) + ' ' + issues[issue].unit),
      el('time','',stamp))
  })
}

function reviewControls(result, filters, change, changesOnly) {
  function choices(key, label, options) {
    const select = el('select')
    select.id = 'review-' + key
    for (const [value,text] of Object.entries(options)) select.add(new Option(text,value))
    select.value = filters[key]
    select.onchange = () => change({...filters,[key]:select.value})
    return el('label','',label,select)
  }
  const labels = {all:'全部事项'}
  for (const [key,info] of Object.entries(issues)) labels[key] = info.label
  for (const key of Object.keys(labels)) labels[key] += ' · ' + count(result.counts[key]) + ' 台'
  const status = el('small','', count(result.reported) + ' 台近期上报 · ' + count(result.rows.length) + ' 台符合条件')
  status.setAttribute('role','status')
  return el('div','review-controls',
    choices('channel','渠道',channelNames), choices('issue',changesOnly?'变化事项':'待核对事项',labels),
    button('重置',()=>change({channel:'all',issue:'all'}),'link'),status)
}

function filterDevices(summary, go, active) {
  const totals = {...summary.totals,changes:summary.changeCount}
  const filters = Object.keys(scopes).map(key => {
    const control = button(scopes[key] + ' ' + count(totals[key]), () => go('devices', undefined, key))
    control.dataset.scope = key
    if (key === 'changes' && totals.changes > 0) control.className = 'has-changes'
    if (active) control.setAttribute('aria-pressed', String(active === key))
    return control
  })
  const bar = el('div','device-filters', ...filters)
  bar.setAttribute('role','group')
  bar.setAttribute('aria-label','按设备状态筛选')
  return bar
}

function bytes(n) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return n.toLocaleString('zh-CN', {maximumFractionDigits:1}) + ' ' + units[i]
}

function metric(name, value, total, glyph) {
  return el('div', 'metric', icon(glyph), el('span', '', name),
    el('strong', '', count(value), total == null ? null : el('small', '', ' / ' + count(total))))
}

function accountsTable(accounts) {
  if (!accounts.length) return el('p', 'blank', '设备尚未上报账号。')
  const table = el('table', '',
    el('thead', '', el('tr', '', ...['用途', '总计', '已配对', '可接收', '在线'].map(s => el('th', '', s)))),
    el('tbody', '', ...accounts.map(a => el('tr', '',
      el('th', '', roles[a.role] || a.role),
      ...[a.total, a.paired, a.authorized].map(n => el('td', '', count(n))),
      el('td', '', el('strong', a.online ? 'online' : '', count(a.online)))))))
  table.setAttribute('aria-label', '账号状态')
  return el('div', 'table-wrap', table)
}

export const staffRoles = {owner:'企业管理员',operator:'操作员',viewer:'只读人员'}

// A second tab can replace the session cookie. Check identity and access
// before deciding whether an editor is safe to keep on screen.
export function dashboardTransition(user, snapshot, editor) {
  const actor = snapshot.user
  if (!actor?.name || !Object.hasOwn(staffRoles, actor.role) ||
      (user && (actor.name !== user.name || actor.role !== user.role))) return 'sign-in'
  if (!Array.isArray(snapshot.devices) || !Array.isArray(snapshot.invites) || !snapshot.license ||
      typeof snapshot.expired !== 'boolean') throw new Error('未收到完整的设备状态，请刷新。')
  if (!editor) return 'replace'
  if (snapshot.expired || actor.role === 'viewer') return 'locked'
  const device = snapshot.devices.find(row => row.id === editor.id)
  if (!device) return 'revoked'
  if (device.revision !== editor.revision) return editor.dirty ? 'conflict' : 'replace'
  return editor.dirty || editor.focused ? 'preserve' : 'replace'
}

export function enterprise(data, edit, remove, unavailable) {
  const plan = data.license
  const pendingCount = pending(data.invites).length
  const usage = data.devices.length + pendingCount
  const active = unavailable ? badge('上次快照') : badge(data.expired ? '已到期' : '生效中',data.expired?'amber':'green')
  const nodes = [el('section','panel',heading(plan.company,active),el('dl','',
    item('套餐',plan.plan), item('授权到期',plan.expiresAt?time(plan.expiresAt):'长期有效'),
    item('设备占用',usage+' / '+(plan.maxDevices??'不限')+' 台'),
    item('其中待配对',pendingCount+' 台'),item('到期后本地偏好宽限',plan.graceHours+' 小时')),
    el('small','','配对码同时作为一次性设备激活码，10 分钟内预留名额。换机时，先撤销旧设备，再为新设备生成配对码。授权到期后本机数据和备份仍可使用。'))]
  if (data.user.role === 'owner' && data.staff) nodes.push(el('section','panel',
    heading('员工账号',unavailable ? null : button('添加员工',()=>edit(null),'primary','plus')),
    el('p','','只读人员可查看设备状态和下载客户端。操作员还可调整通知、关闭行为、外观和密度。自动锁定、员工权限、设备配对、撤销和操作记录仅限企业管理员。'),
    !data.staff.length ? el('p','blank','暂无员工账号。请为每位员工单独创建登录名。') : null,
    ...data.staff.map(row=>el('div','line',
      el('div','expand',el('strong','',row.name),el('small','',staffRoles[row.role])),
      unavailable ? null : el('div','buttons',button('修改权限',()=>edit(row)),button('移除',()=>remove(row),'risk'))))))
  return nodes
}

function channels(rows, check, filters) {
  if (!rows) return el('section','panel',heading('渠道汇总'),el('p','blank','请在新版桌面端的 Web 管理中开启渠道汇总。'))
  if (!rows.length) return el('section','panel',heading('渠道汇总'),el('p','blank','此次快照没有可统计的消息渠道。'))
  const review = check.fresh && reviewDetails(rows,filters || {})
  const changes = check.fresh && filters?.scope === 'changes' && (check.changes || []).filter(c =>
    (filters.channel === 'all' || filters.channel === c.role) && (filters.issue === 'all' || filters.issue === c.issue))
  const steps = review && [...review.affected].filter(key => !filters || filters.issue === 'all' || filters.issue === key)
  const table = el('table','',el('thead','',el('tr','',...['渠道','实时新增','历史补收','今日导入','上报时距上次新增','发送待核对','已读排队','已读未确认','待核对断线'].map(label=>el('th','',label)))),
    el('tbody','',...rows.map(row=>el('tr',check.fresh && row.role === filters?.channel ? 'review-match' : '',el('th','',roles[row.role]),
      ...[row.live,row.recovered,row.imported].map(value=>el('td','',count(value))),
      el('td','',row.lastLiveMinutes==null?'暂无':row.lastLiveMinutes===0?'不足 1 分钟':row.lastLiveMinutes+' 分钟'),
      ...['pendingSend','pendingRead','unconfirmedRead','reviewWindows'].map(key=>el('td','',
        check.fresh && key !== 'pendingRead' && row[key] ? badge(count(row[key]),'amber') : count(row[key])))))))
  table.setAttribute('aria-label','渠道汇总')
  return el('section','panel',heading('渠道汇总',!check.fresh ? badge('历史快照') : null),
    changes?.length ? el('div','change-detail',...changeLines(changes),
      el('small','','计数归零不代表消息已送达或手机已读。')) : null,
    review && review.reasons.length ? el('div','warning channel-review',
      ...review.reasons.map(reason => el('div','',reason)),
      el('strong','','请在这台设备的「消息同步中心」核对'),
      ...steps.map(key => el('div','',issues[key].help))) : null,
    filters && review && !review.reasons.length ? el('p','review-cleared',
      review.reported ? '最新快照中没有符合原筛选条件的事项。' : '这台设备近期没有上报所选渠道。') : null,
    el('div','table-wrap',table),
    el('small','','以上次上报为准。实时、补收和已读按当前后台接收任务累计，任务重启会重置。今日导入按设备当地消息日期统计旧记录。发送和断线待核对来自本地记录。未确认数量不代表手机未读条数。'))
}

export function overview(d, go, canEdit, summary, review) {
  const status = d.status
  const check = summary.rows.find(row => row.device === d).check
  const filters = review ? el('div','review-back',
    button(review.scope === 'changes' ? '返回变化列表' : '返回待核对列表',()=>go('devices',d.id,review.scope),'link','arrow'),
    summary.historical ? null : el('small','',channelNames[review.channel] + ' · ' + (issues[review.issue]?.label || '全部事项'))
  ) : summary.historical ? null : filterDevices(summary, go)
  const head = el('section', 'panel device', icon('monitor'),
    el('div', 'expand', heading(d.name, state(check)),
      el('p', '', '最近上报 · ' + time(d.lastSeen))),
    canEdit ? button('设备设置', () => go('preferences'), '', 'sliders') : null)
  if (!status) return [filters, head, empty('等待设备上报', '请在已配对的桌面端解锁工作区，稍后刷新本页。')]
  const totals = key => status.accounts.reduce((sum, a) => sum + a[key], 0)
  const frequency = status.backupMinutes
  const details = channels(status.channels, check, review)
  return [
    filters, head,
    !check.fresh && !summary.historical ? el('p', 'warning', check.kind === 'stale'
      ? '超过 150 秒未上报。设备可能已锁定、退出或断网。以下为最后一次快照。'
      : '上报时间无法核实。以下只显示历史快照，请检查时间并刷新。') : null,
    review ? details : null,
    el('section', 'panel metrics',
      metric('在线账号', totals('online'), totals('total'), 'signal'),
      metric('可接收账号', totals('authorized'), totals('total'), 'shield'),
      metric('当日接收', status.received, null, 'receive'),
      metric('当日发送', status.sent, null, 'send')),
    review ? null : details,
    el('div', 'split',
      el('section', 'panel', heading('账号状态'),
        accountsTable(status.accounts),
        el('small', '', '可接收指账号在线且有有效的接收授权。群聊账号需已载入接收群。收发统计按设备当地日期计算，包含导入记录。')),
      el('section', 'panel', heading('运行信息', summary.historical ? null : synced(d)),
        el('dl', '',
          item('系统', platforms[status.platform] || status.platform),
          item('应用版本', status.version),
          item('资料库大小', bytes(status.databaseBytes)),
          item('托管内存', bytes(status.managedBytes)),
          item('自动备份', frequency ? '每 ' + frequency + ' 分钟' : '已关闭'),
          item('后台规则', status.automation ? '已开启' : '已关闭'))))
  ]
}

export function devices(data, go, revoke, canEdit, summary, scope, filters, change, dismiss) {
  const invites = pending(data.invites)
  const changesOnly = !summary.historical && scope === 'changes'
  const review = !summary.historical && (scope === 'review' || changesOnly) && reviewDevices(summary,filters,changesOnly)
  const rows = review ? review.rows : summary.rows.filter(row => summary.historical || scope === 'all' || row.check.kind === scope)
  const emptyText = !data.devices.length ? '还没有设备完成配对。' :
    review && !review.reported ? '暂无符合渠道条件的近期上报。请检查设备连接及桌面端的渠道汇总设置。' :
    changesOnly ? '暂无符合条件的变化。首次收到渠道上报时只记录当前计数。' :
    review ? '已上报的设备中没有符合条件的待核对事项。' : '没有符合筛选条件的设备。'
  return [
    el('section', 'panel', heading('已配对设备', el('small', '', data.devices.length + ' 台')),
      summary.historical ? el('p','filter-hint','以下为上次读取的全部设备，已暂停按状态筛选。') :
        filterDevices(summary, go, scope),
      summary.historical ? null : el('small','filter-hint',changesOnly ?
        '只显示近 150 秒内连续上报的计数变化，每项保留最近一次。接收任务重启可能重置已读计数。归零不代表消息已送达或手机已读。' :
        '仅按最近 150 秒内上报的渠道汇总判断消息待核对项。未上报与没有新消息均不能说明漏信。'),
      review ? reviewControls(review,filters,change,changesOnly) : null,
      changesOnly && rows.length ? el('div','row dismiss-changes',el('small','','清除只影响本页提示，设备记录不变。'),
        button('清除当前筛选的提示',()=>dismiss(rows),'link')) : null,
      !rows.length ? el('p', 'blank', emptyText) : null,
      ...rows.map(({device:d,check}) => el('div', 'line',
        el('div', 'expand', heading(d.name, state(check)), el('small', '', '配对于 ' + time(d.pairedAt)),
          el('small', '', '最近上报 ' + time(d.lastSeen)),
          check.kind === 'missing' && check.fresh ? el('small','','暂无渠道汇总') : null,
          ...(changesOnly ? changeLines(check.changes) : (check.reasons || []).map(reason => el('small','reason',reason)))),
        el('div', 'buttons', button(changesOnly ? '查看变化' : check.kind === 'review' ? '查看待核对项' : '查看', () => go('home', d.id, scope)), canEdit ? button('设置', () => go('preferences', d.id)) : null,
          revoke ? button('撤销访问', () => revoke(d, false), 'risk') : null)))),
    el('section', 'panel', heading('待配对', el('small', '', invites.length + ' 个')),
      !invites.length ? el('p', 'blank', '当前没有有效的配对码。') : null,
      ...invites.map(i => el('div', 'line', el('div', 'expand', el('strong', '', i.name), el('small', '', '有效期至 ' + time(i.expiresAt))),
        revoke ? button('取消配对码', () => revoke(i, true), 'risk') : null)),
      el('small', '', '配对码只显示一次。丢失后请先取消，再生成新的配对码。'))
  ]
}

export function audit(events) {
  return el('section', 'panel', heading('最近操作', el('small', '', '浏览器当地时间')),
    !events.length ? el('p', 'blank', '暂无操作记录。') : null,
    ...events.map(e => el('div', 'event', icon('history'), el('strong', '', actions[e.action] || e.action),
      el('span', '', (e.actor || '旧版本')+' · '+(e.name || '管理中心')), el('time', '', time(e.at)))))
}

export function welcome(add, go, invites) {
  return empty('连接第一台设备', '生成一次性配对码，在桌面端「Web 管理」中填写管理中心地址和配对码。',
    pending(invites).length ? button('查看待配对设备', () => go('devices'), '', 'monitor') : button('开始配对', add, '', 'plus'))
}

function setting(label, hint, field, value, choices) {
  const control = el(choices ? 'select' : 'input')
  control.name = field
  if (choices) {
    for (const [key, text] of choices) control.add(new Option(text, key, key === value, key === value))
  } else {
    control.type = 'checkbox'
    control.defaultChecked = value
  }
  return el('label', 'field', el('div', '', el('strong', '', label), el('small', '', hint)), control)
}

export function preferences(d, save, dirty, owner, discard) {
  if (!d.settings) return empty('等待设备上传初始设置', '请在这台设备上解锁工作区。')
  const s = d.settings
  const saveButton = el('button', 'primary', '保存设置')
  const cancel = button('放弃更改', discard)
  const reset = button('恢复默认值', () => {
    const fields = form.elements
    if(owner)fields.idle.value = 0
    fields.theme.value = 'system'
    fields.notifications.checked = fields.compact.checked = false
    fields.closeToTray.checked = d.status?.platform === 'windows'
    changed()
  }, 'link')
  const form = el('form', 'panel options',
    heading(d.name, synced(d)),
    el('p', '', '服务端版本 ' + d.revision + ' · 设备已确认版本 ' + d.reportedRevision),
    setting('自动锁定', '无操作时锁定桌面。关闭锁定后，离开设备前请主动锁定。', 'idle', s.idle,
      [0,5,15,30,60].map(n => [n, n ? n + ' 分钟' : '不自动锁定'])),
    setting('桌面通知', '还需系统允许显示通知。', 'notifications', s.notifications),
    setting('关闭窗口后继续运行', '保留在托盘或菜单栏，已授权账号可继续接收。', 'closeToTray', s.closeToTray),
    setting('工作区外观', '调整桌面工作区的颜色模式。', 'theme', s.theme,
      [['system','跟随系统'], ['light','浅色'], ['dark','深色']]),
    setting('紧凑布局', '缩小行距，在屏幕中显示更多内容。', 'compact', s.compact),
    el('div', 'row actions', reset, el('div', 'buttons', cancel, saveButton)))
  function values() {
    const f = form.elements
    return {idle:Number(f.idle.value), notifications:f.notifications.checked, closeToTray:f.closeToTray.checked,
      theme:f.theme.value, compact:f.compact.checked}
  }
  function changed() {
    const update = values()
    const hasChanges = Object.keys(update).some(key => update[key] !== s[key])
    cancel.disabled = !hasChanges
    saveButton.disabled = !dirty(hasChanges)
  }
  form.elements.idle.disabled = !owner
  if (!owner) form.elements.idle.title='仅企业管理员可修改'
  form.onchange = changed
  form.onsubmit = event => {
    event.preventDefault()
    if (!saveButton.disabled) save({id:d.id, revision:d.revision, settings:values()})
  }
  changed()
  return [form, el('small', '', '保存后等待桌面设备确认。恢复默认值只会更改表单，点击保存后生效。')]
}
