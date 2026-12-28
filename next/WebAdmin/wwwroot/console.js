import {el, button, time, overview, devices, deviceSummary, compareReports, dismissChanges,
  dashboardTransition, audit, preferences, welcome, enterprise, staffRoles} from './views.js'

const byId = id => document.getElementById(id)
const workspace = byId('workspace'), modal = byId('modal'), entry = byId('entry')
const picker = byId('picker'), content = byId('content'), login = byId('login')
const tabs = document.querySelectorAll('[data-tab]')
let data, tab = 'home', selected = '', dirty = false, busy = false, generation = 0
let deviceScope = 'all'
const defaultFilters = {channel:'all',issue:'all'}
let reviewFilters = defaultFilters, changeFilters = defaultFilters
let reportHistory = new Map()
let flashTimer, codeTimer, snapshotTimer
let unavailable = false, editorRevision, dialogValid

async function api(path, body) {
  if (unavailable && body && path !== 'logout' && path !== 'login') throw new Error('请等待重新连接后再提交。')
  const options = {cache:'no-store', mode:'same-origin', credentials:'same-origin', referrerPolicy:'same-origin',
    redirect:'error', signal:AbortSignal.timeout(15000)}
  if (body) Object.assign(options, {
    method:'POST', body:JSON.stringify(body), headers:{'Content-Type':'application/json', 'X-Nexus-Web':'1'}
  })
  let response
  try {
    response = await fetch('/api/' + path, options)
  } catch {
    throw new Error(body ? '未收到服务端确认。请刷新后核对操作结果。' : '暂时无法连接管理服务，请稍后刷新。')
  }
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) {
    const fallback = response.status === 429 ? '尝试次数过多，请稍后再试。' : '操作未完成，请刷新后重试。'
    throw Object.assign(new Error(result?.error || fallback), {status:response.ok ? 0 : response.status})
  }
  return result
}

function flash(message) {
  clearTimeout(flashTimer)
  byId('flash').textContent = message
  flashTimer = setTimeout(() => { byId('flash').textContent = '' }, 4000)
}

function alertUser(message) {
  byId('alert').hidden = !message
  byId('alert').textContent = message
}

function canSave() {
  return dirty && !unavailable && !data.expired && ['owner','operator'].includes(data.user.role) &&
    data.devices.some(row => row.id === selected && row.revision === editorRevision)
}

function connection(message = '') {
  unavailable = !!message
  byId('connection').hidden = !unavailable
  byId('connection-text').textContent = message
    ? message + (data ? ' 当前显示上次快照，已暂停提交。' : '') + ' 将自动重试。' : ''
  workspace.classList.toggle('historical', unavailable || !!data?.expired)
  byId('add').hidden = unavailable || data?.user.role !== 'owner' || data.expired
  const saveButton = content.querySelector('.options .primary')
  if (saveButton) saveButton.disabled = !canSave()
  if (modal.open) {
    byId('modal-connection').textContent = message ? '暂时无法刷新，已暂停提交。将自动重试。' : ''
    const submit = modal.querySelector('form .primary, .danger')
    if (submit) submit.disabled = unavailable || (modal.dataset.pairing && !modal.querySelector('input').value.trim())
  }
}

function refreshPending(value) {
  byId('retry').disabled = byId('reload').disabled = value
}

function loginPage(message = '') {
  ++generation
  modal.close()
  clearTimeout(codeTimer)
  clearTimeout(snapshotTimer)
  modal.replaceChildren()
  workspace.hidden = true
  entry.hidden = false
  data = null
  dirty = false
  connection()
  refreshPending(false)
  selected = ''
  tab = 'home'
  deviceScope = 'all'
  reviewFilters = changeFilters = defaultFilters
  reportHistory.clear()
  content.replaceChildren()
  picker.replaceChildren()
  byId('identity').textContent='Web 管理中心'
  byId('username').focus()
  alertUser('')
  byId('updated').textContent = ''
  byId('flash').textContent = ''
  byId('login-error').textContent = message
  login.reset()
}

function updatePicker() {
  picker.replaceChildren(...data.devices.map(row => new Option(row.name, row.id, false, selected === row.id)))
}

function show() {
  clearTimeout(snapshotTimer)
  const focusedScope = document.activeElement?.dataset?.scope
  const focusedFilter = document.activeElement?.closest('.review-controls') && document.activeElement.id
  const owner = data?.user.role === 'owner'
  const canEdit = !!data && (owner || data.user.role === 'operator') && !data.expired
  const canAdd = owner && !data.expired && !unavailable
  byId('add').hidden = !canAdd
  byId('downloads').hidden = !!data?.expired
  if (data) byId('identity').textContent = data.license.company + ' · ' + staffRoles[data.user.role] + ' / ' + data.user.name
  if ((tab === 'audit' && !owner) || (tab === 'preferences' && !canEdit)) {
    tab = 'home'
    dirty = false
  }
  for (const control of tabs) {
    control.hidden = (control.dataset.tab === 'audit' && !owner) || (control.dataset.tab === 'preferences' && !canEdit)
    if (control.dataset.tab === tab) {
      control.setAttribute('aria-current', 'page')
      byId('heading').textContent = control.textContent
    } else control.removeAttribute('aria-current')
  }
  picker.hidden = !data?.devices.length || !['home','preferences'].includes(tab)
  if (!data) return
  const d = data.devices.find(row => row.id === selected) || data.devices[0]
  selected = d?.id || ''
  updatePicker()
  let nodes
  function summary() {
    const result = deviceSummary(data.devices, Date.now(), unavailable || data.expired, reportHistory)
    // Age out a device on time even between two 30-second network polls.
    if (Number.isFinite(result.nextExpiry)) snapshotTimer = setTimeout(show, Math.max(1, result.nextExpiry - Date.now()))
    return result
  }
  const filters = deviceScope === 'changes' ? changeFilters : reviewFilters
  if (tab === 'devices') nodes = devices(data, navigate, owner && !unavailable ? revoke : null, canEdit, summary(),
    deviceScope, filters, next => {
      if (deviceScope === 'changes') changeFilters = next
      else reviewFilters = next
      show()
      if (!content.contains(document.activeElement)) byId('review-channel')?.focus({preventScroll:true})
    }, rows => {
      dismissChanges(reportHistory,rows)
      show()
      content.querySelector('[data-scope="changes"]')?.focus({preventScroll:true})
    })
  else if (tab === 'enterprise') nodes = enterprise(data, editStaff, removeStaff, unavailable)
  else if (tab === 'audit') nodes = [audit(data.audit)]
  else if (!d) nodes = [canAdd ? welcome(addDevice, navigate, data.invites) :
    el('p','panel', '暂无已配对设备，请联系企业管理员。')]
  else if (tab === 'home') nodes = overview(d, navigate, canEdit, summary(),
    ['review','changes'].includes(deviceScope) ? {...filters,scope:deviceScope} : null)
  else {
    editorRevision = d.revision
    nodes = preferences(d, save, value => { dirty = value; return canSave() }, owner, () => {
      dirty = false
      alertUser('')
      show()
    })
  }
  const expiry = data.license.expiresAt
  if (data.expired || (expiry && Date.parse(expiry) - Date.now() <= 14*86400000)) {
    const alert = el('p', 'warning', data.expired ? '授权已到期。配对、状态上报、设置同步与下载已暂停。以下为历史快照。设备仍可在本机工作、备份和导出。' :
      '企业授权将于 ' + time(expiry) + ' 到期，请及时联系服务商续期。')
    alert.setAttribute('role','status')
    nodes.unshift(alert)
  }
  content.replaceChildren(...nodes.filter(Boolean))
  if (focusedScope) content.querySelector('[data-scope="' + focusedScope + '"]')?.focus({preventScroll:true})
  if (focusedFilter) byId(focusedFilter)?.focus({preventScroll:true})
}

function leave() {
  return !dirty || window.confirm('设备设置尚未保存，放弃本次更改？')
}

function navigate(page, id = selected, scope = 'all') {
  if (!leave()) {
    picker.value = selected
    return
  }
  tab = page
  selected = id
  deviceScope = scope
  dirty = false
  alertUser('')
  show()
  const target = content.querySelector('.device-filters [aria-pressed="true"]') || byId('main')
  target.focus({preventScroll:true})
  window.scrollTo(0, 0)
}

function disconnected(message) {
  reportHistory.clear()
  connection(message)
  // Keep the original version and inputs, even when manual refresh fails.
  if (!data) content.replaceChildren()
  else if (tab !== 'preferences' || !content.querySelector('.options')) show()
}

async function refresh() {
  const ticket = ++generation
  const previous = data
  refreshPending(true)
  try {
    const snapshot = await api('dashboard')
    if (ticket !== generation) return
    const editor = selected && tab === 'preferences' ? {
      id:selected, revision:editorRevision, dirty, focused:content.contains(document.activeElement)
    } : null
    const transition = dashboardTransition(data?.user, snapshot, editor)
    if (transition === 'sign-in') return loginPage('登录账号或权限已变化，请重新登录。')
    if (modal.open && dialogValid && !dialogValid(snapshot)) {
      modal.close()
      flash(modal.dataset.pairing ? '配对码已使用或失效，请核对设备列表。' : '操作对象已变更，请重新核对。')
    }
    data = snapshot
    reportHistory = snapshot.expired ? new Map() : compareReports(reportHistory,snapshot.devices)
    connection()
    if (transition === 'conflict' || transition === 'preserve') {
      updatePicker()
      if (transition === 'conflict') {
        alertUser('这台设备的设置已有新版本。已保留本页草稿并暂停保存，请记下改动，点击「放弃更改」加载新版本。')
      }
    } else {
      alertUser('')
      if (transition === 'revoked' || transition === 'locked') {
        dirty = false
        tab = 'devices'
        if (transition === 'revoked') alertUser('原设备已解除配对，未提交草稿。请重新选择设备。')
      } else if (tab === 'home' && selected && !snapshot.devices.some(row => row.id === selected)) {
        tab = 'devices'
        alertUser('正在核对的设备已解除配对，请重新选择。')
      }
      show()
    }
    byId('updated').textContent = '刷新于 ' + new Date().toLocaleTimeString('zh-CN', {hour12:false})
  } catch (error) {
    if (ticket !== generation) return
    if (error.status === 401 || error.status === 403) loginPage('登录或访问权限已失效，请重新登录。')
    else {
      data = previous
      disconnected(error instanceof TypeError ? '未收到完整的设备状态。' : error.message)
    }
  } finally {
    if (ticket === generation) refreshPending(false)
  }
}

function dashboard() {
  entry.hidden = true
  workspace.hidden = false
  content.replaceChildren(el('p', '', '正在获取设备…'))
  show()
  return refresh()
}

// Serialize user actions. An older poll may not replace a committed change.
async function action(run) {
  if (busy) return
  busy = true
  ++generation
  refreshPending(false)
  login.inert = workspace.inert = modal.inert = true
  try {
    await run()
  } catch (error) {
    if (entry.hidden && error.status === 401) loginPage('登录已过期，请重新登录。')
    else if (!entry.hidden) {
      byId('password').value = ''
      byId('login-error').textContent = error.message
    } else {
      if (error.status === 403 || error.status === 409) await refresh()
      else if (!error.status || error.status >= 500) disconnected('未确认操作结果，请恢复连接后核对。')
      if (!entry.hidden) return
      if (modal.open) byId('modal-error').textContent = error.message
      else {
        if (byId('alert').hidden || error.status !== 409) alertUser(error.message)
        byId('alert').scrollIntoView({block:'nearest'})
      }
    }
  } finally {
    busy = false
    login.inert = workspace.inert = modal.inert = false
    if (!entry.hidden) byId('password').focus()
    else if (modal.open) modal.querySelector('input,button')?.focus()
  }
}

function save(change) {
  if (!canSave()) return
  action(async () => {
    await api('settings', change)
    dirty = false
    flash('设置已保存，等待设备确认。')
    await refresh()
  })
}

function dialog(title, ...children) {
  dialogValid = null
  const h = el('h2', '', title)
  h.id = 'dialog-title'
  const error = el('p')
  error.id = 'modal-error'
  error.setAttribute('role', 'alert')
  const status = el('p')
  status.id = 'modal-connection'
  status.setAttribute('role', 'status')
  modal.replaceChildren(h, ...children, status, error)
  if (!modal.open) modal.showModal()
}

function staffUnchanged(row) {
  return snapshot => snapshot.staff?.some(current => current.name === row.name && current.revision === row.revision)
}

function editStaff(existing) {
  const name = el('input')
  name.required = true
  name.value = existing?.name || ''
  name.readOnly = !!existing
  name.autocomplete = 'off'
  name.maxLength = 40
  name.placeholder = '例 support01'
  const role = el('select')
  for (const key of ['viewer','operator']) role.add(new Option(staffRoles[key], key))
  role.value = existing?.role || 'viewer'
  const password = el('input')
  password.type = 'password'
  password.required = !existing
  password.minLength = 16
  password.maxLength = 512
  password.autocomplete = 'new-password'
  const form = el('form','',el('label','','登录名',name),el('label','','权限',role),
    el('label','',existing?'新密码，留空则保留原密码':'独立密码，至少 16 个字符',password),
    el('small','',existing?'保存后此员工须重新登录。':'请通过安全方式交付员工密码，勿复用管理员密码。'),
    el('div','buttons',button('取消',()=>modal.close()),el('button','primary','保存账号')))
  form.onsubmit = event => {
    event.preventDefault()
    action(async () => {
      await api('staff',{name:name.value.trim(),role:role.value,password:password.value,revision:existing?.revision||''})
      password.value = ''
      modal.close()
      flash('员工账号已保存。')
      await refresh()
    })
  }
  dialog(existing?'修改员工权限':'添加员工',form)
  if (existing) dialogValid = staffUnchanged(existing)
}

function removeStaff(row) {
  const submit = button('确认移除',()=>action(async()=>{
    await api('staff/remove',{name:row.name,revision:row.revision})
    modal.close()
    flash('已移除员工，原登录会话已失效。')
    await refresh()
  }),'danger')
  dialog('移除员工',el('p','','确定移除 '+row.name+' 的访问权限？操作记录将保留。'),
    el('div','buttons',button('取消',()=>modal.close()),submit))
  dialogValid = staffUnchanged(row)
}

function revoke(row, invite) {
  const label = invite ? '取消配对码' : '撤销设备访问'
  const submit = button('确认' + label, () => action(async () => {
    await api('revoke', {id:row.id})
    modal.close()
    flash(invite ? '配对码已取消。' : '设备访问已撤销。')
    await refresh()
  }), 'danger')
  dialog(label, el('strong', '', row.name),
    el('p', '', invite ? '该配对码会立即失效。' : '设备将无法继续同步设置和状态。重新连接需要新的配对码。桌面资料仍会保留。'),
    el('div', 'buttons', button('返回', () => modal.close()), submit))
  dialogValid = snapshot => (invite ? snapshot.invites : snapshot.devices).some(current => current.id === row.id)
}

function copyField(label, value) {
  const field = el('input')
  field.readOnly = true
  field.value = value
  field.autocomplete = 'off'
  field.setAttribute('aria-label', label)
  field.onclick = () => field.select()
  const copy = button('复制', async () => {
    try {
      await navigator.clipboard.writeText(value)
      copy.textContent = '已复制'
    } catch {
      if (!field.isConnected) return
      field.select()
      byId('modal-error').textContent = '请手动复制选中的内容。'
    }
  }, '', 'copy')
  copy.setAttribute('aria-label', '复制' + label)
  return el('div', 'copy', el('strong', '', label), el('div', 'buttons', field, copy))
}

function showCode(name, result) {
  dialog('连接「' + name + '」', el('p', '', '打开桌面端「Web 管理」，填写以下两项并确认连接。'),
    copyField('管理中心地址', location.origin), copyField('一次性配对码', result.code),
    el('p', 'warning', '仅显示一次，有效期至 ' + time(result.expiresAt) + '。请勿分享给他人。'),
    el('div', 'buttons', button('完成', () => modal.close(), 'primary')))
  dialogValid = snapshot => !snapshot.expired && snapshot.invites.some(row =>
    row.name === name.normalize() && Date.parse(row.expiresAt) === Date.parse(result.expiresAt))
  codeTimer = setTimeout(() => {
    modal.close()
    flash('配对码显示时间已结束。')
  }, Math.min(600000, Math.max(0, Date.parse(result.expiresAt) - Date.now())))
}

function addDevice() {
  const field = el('input')
  field.required = true
  field.maxLength = 48
  field.placeholder = '例如 客服工作站 01'
  field.autocomplete = 'off'
  const submit = el('button', 'primary', '生成配对码')
  submit.disabled = true
  field.oninput = () => { submit.disabled = unavailable || !field.value.trim() }
  const form = el('form', '', el('label', '', '设备别名', field),
    el('small', '', '别名会写入操作记录，请避免使用姓名和手机号码。'),
    el('div', 'buttons', button('取消', () => modal.close()), submit))
  form.onsubmit = event => {
    event.preventDefault()
    const name = field.value.trim()
    if (!name) return
    action(async () => {
      const result = await api('invitations', {name})
      navigate('devices')
      showCode(name, result)
    })
  }
  modal.dataset.pairing = 'true'
  dialog('添加设备', el('p', '', '生成仅供一台桌面设备使用的配对码，10 分钟内有效。'), form)
  dialogValid = snapshot => !snapshot.expired
}

for (const control of tabs) control.onclick = () =>
  navigate(control.dataset.tab, selected, control.dataset.tab === 'devices' ? deviceScope : 'all')
picker.onchange = () => navigate(tab, picker.value, deviceScope)
modal.oncancel = event => { if (busy) event.preventDefault() }
modal.onclose = () => {
  const paired = codeTimer != null
  clearTimeout(codeTimer)
  codeTimer = null
  dialogValid = null
  delete modal.dataset.pairing
  modal.replaceChildren()
  // The desktop may already have consumed the one-time code while the dialog was open.
  if (paired && !workspace.hidden) poll()
}
byId('reload').onclick = byId('retry').onclick = () => refresh()
byId('add').onclick = () => {
  if (!leave()) return
  if (dirty) { dirty = false; show() }
  addDevice()
}
byId('sign-out').onclick = () => {
  if (!leave()) return
  action(async () => { await api('logout', {}); loginPage() })
}
login.onsubmit = event => {
  event.preventDefault()
  byId('login-error').textContent = ''
  action(async () => {
    await api('login', {name:byId('username').value.trim(),password:byId('password').value})
    login.reset()
    await dashboard()
  })
}
window.addEventListener('beforeunload', event => {
  if (dirty) { event.preventDefault(); event.returnValue = true }
})
window.addEventListener('pageshow', event => { if (event.persisted) location.reload() })
function poll() {
  if (!document.hidden && !workspace.hidden && !busy && !byId('reload').disabled) refresh()
}
setInterval(poll, 30000)
document.addEventListener('visibilitychange', poll)
window.addEventListener('online', poll)
window.addEventListener('offline', () => {
  if (workspace.hidden || busy) return
  ++generation
  refreshPending(false)
  disconnected('网络连接已中断。')
})
try {
  if ((await api('session')).authenticated) await dashboard()
  else loginPage()
} catch (error) {
  loginPage(error.message)
} finally {
  byId('boot').hidden = true
}
