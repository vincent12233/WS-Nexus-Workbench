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
  login:'管理员登录', logout:'管理员退出', invite:'生成配对码', cancel:'取消配对码',
  pair:'设备已配对', revoke:'撤销设备访问', settings:'保存设备设置', disconnect:'设备解除配对', applied:'设备确认设置'
}
const recent = d => d.lastSeen && Date.now() - Date.parse(d.lastSeen) < 150000
const badge = (text, state = '') => el('span', 'badge ' + state, text)
const state = d => !d.lastSeen ? badge('等待首次上报') : recent(d) ? badge('近期上报', 'green') : badge('上报超时', 'amber')
const synced = d => !d.settings ? badge('暂无设置') : d.revision === d.reportedRevision ? badge('已确认', 'green') : badge('待设备确认', 'amber')
const heading = (title, trailing) => el('div', 'row', el('h2', '', title), trailing)
const empty = (title, hint, control) => el('section', 'panel empty', icon('monitor'), el('h2', '', title), el('p', '', hint), control)
const item = (name, value) => el('div', 'datum', el('dt', '', name), el('dd', '', value))
const pending = invites => invites.filter(i => Date.parse(i.expiresAt) > Date.now())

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

export function overview(d, go) {
  const status = d.status
  const head = el('section', 'panel device', icon('monitor'),
    el('div', 'expand', heading(d.name, state(d)),
      el('p', '', '最近上报 · ' + time(d.lastSeen))),
    button('设备设置', () => go('preferences'), '', 'sliders'))
  if (!status) return [head, empty('等待设备上报', '请在已配对的桌面端解锁工作区，稍后刷新本页。')]
  const totals = key => status.accounts.reduce((sum, a) => sum + a[key], 0)
  const frequency = status.backupMinutes
  return [
    head,
    !recent(d) ? el('p', 'warning', '超过 150 秒未上报。设备可能已锁定、退出或断网。以下为最后一次快照。') : null,
    el('section', 'panel metrics',
      metric('在线账号', totals('online'), totals('total'), 'signal'),
      metric('可接收账号', totals('authorized'), totals('total'), 'shield'),
      metric('当日接收', status.received, null, 'receive'),
      metric('当日发送', status.sent, null, 'send')),
    el('div', 'split',
      el('section', 'panel', heading('账号状态'),
        accountsTable(status.accounts),
        el('small', '', '可接收指账号在线且有有效的接收授权。群聊账号需先选群。收发统计按设备当地日期计算，包含导入记录。')),
      el('section', 'panel', heading('运行信息', synced(d)),
        el('dl', '',
          item('系统', platforms[status.platform] || status.platform),
          item('应用版本', status.version),
          item('资料库大小', bytes(status.databaseBytes)),
          item('托管内存', bytes(status.managedBytes)),
          item('自动备份', frequency ? '每 ' + frequency + ' 分钟' : '已关闭'),
          item('后台规则', status.automation ? '已开启' : '已关闭'))))
  ]
}

export function devices(data, go, revoke) {
  const invites = pending(data.invites)
  return [
    el('section', 'panel', heading('已配对设备', el('small', '', data.devices.length + ' 台')),
      !data.devices.length ? el('p', 'blank', '还没有设备完成配对。') : null,
      ...data.devices.map(d => el('div', 'line',
        el('div', 'expand', heading(d.name, state(d)), el('small', '', '配对于 ' + time(d.pairedAt)),
          el('small', '', '最近上报 ' + time(d.lastSeen))),
        el('div', 'buttons', button('查看', () => go('home', d.id)), button('设置', () => go('preferences', d.id)),
          button('撤销访问', () => revoke(d, false), 'risk'))))),
    el('section', 'panel', heading('待配对', el('small', '', invites.length + ' 个')),
      !invites.length ? el('p', 'blank', '当前没有有效的配对码。') : null,
      ...invites.map(i => el('div', 'line', el('div', 'expand', el('strong', '', i.name), el('small', '', '有效期至 ' + time(i.expiresAt))),
        button('取消配对码', () => revoke(i, true), 'risk'))),
      el('small', '', '配对码只显示一次。丢失后请先取消，再生成新的配对码。'))
  ]
}

export function audit(events) {
  return el('section', 'panel', heading('最近操作', el('small', '', '浏览器当地时间')),
    !events.length ? el('p', 'blank', '暂无操作记录。') : null,
    ...events.map(e => el('div', 'event', icon('history'), el('strong', '', actions[e.action] || e.action),
      el('span', '', e.name || '管理中心'), el('time', '', time(e.at)))))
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

export function preferences(d, save, dirty) {
  if (!d.settings) return empty('等待设备上传初始设置', '请在这台设备上解锁工作区。')
  const s = d.settings
  const saveButton = el('button', 'primary', '保存设置')
  const cancel = button('放弃更改', () => { form.reset(); changed() })
  const reset = button('恢复默认值', () => {
    const fields = form.elements
    fields.idle.value = 0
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
    dirty(hasChanges)
    saveButton.disabled = cancel.disabled = !hasChanges
  }
  form.onchange = changed
  form.onsubmit = event => {
    event.preventDefault()
    if (!saveButton.disabled) save({id:d.id, revision:d.revision, settings:values()})
  }
  changed()
  return [form, el('small', '', '保存后等待桌面设备确认。恢复默认值只会更改表单，点击保存后生效。')]
}
