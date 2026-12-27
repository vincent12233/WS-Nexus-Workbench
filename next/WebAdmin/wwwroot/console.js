import {el, button, time, overview, devices, audit, preferences, welcome} from './views.js'

const byId = id => document.getElementById(id)
const workspace = byId('workspace'), modal = byId('modal'), entry = byId('entry')
const picker = byId('picker'), content = byId('content'), login = byId('login')
const tabs = document.querySelectorAll('[data-tab]')
let data, tab = 'home', selected = '', dirty = false, busy = false, generation = 0
let flashTimer, codeTimer

async function api(path, body) {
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
    throw Object.assign(new Error(result?.error || fallback), {status:response.status})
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

function loginPage(message = '') {
  ++generation
  modal.close()
  clearTimeout(codeTimer)
  modal.replaceChildren()
  workspace.hidden = true
  entry.hidden = false
  data = null
  dirty = false
  selected = ''
  tab = 'home'
  content.replaceChildren()
  picker.replaceChildren()
  alertUser('')
  byId('updated').textContent = ''
  byId('flash').textContent = ''
  byId('login-error').textContent = message
  login.reset()
  byId('password').focus()
}

function show() {
  for (const control of tabs) {
    if (control.dataset.tab === tab) {
      control.setAttribute('aria-current', 'page')
      byId('heading').textContent = control.textContent
    } else control.removeAttribute('aria-current')
  }
  picker.hidden = !data?.devices.length || !['home','preferences'].includes(tab)
  if (!data) return
  const d = data.devices.find(row => row.id === selected) || data.devices[0]
  selected = d?.id || ''
  picker.replaceChildren(...data.devices.map(row => new Option(row.name, row.id, false, selected === row.id)))
  let nodes
  if (tab === 'devices') nodes = devices(data, navigate, revoke)
  else if (tab === 'audit') nodes = [audit(data.audit)]
  else if (!d) nodes = [welcome(addDevice, navigate, data.invites)]
  else if (tab === 'home') nodes = overview(d, navigate)
  else nodes = preferences(d, save, value => { dirty = value })
  content.replaceChildren(...nodes.filter(Boolean))
}

function leave() {
  return !dirty || window.confirm('设备设置尚未保存，放弃本次更改？')
}

function navigate(page, id = selected) {
  if (!leave()) {
    picker.value = selected
    return
  }
  tab = page
  selected = id
  dirty = false
  show()
  byId('main').focus({preventScroll:true})
  window.scrollTo(0, 0)
}

async function refresh(auto = false) {
  const ticket = ++generation
  byId('reload').disabled = true
  try {
    const snapshot = await api('dashboard')
    if (ticket !== generation) return
    if (auto && (dirty || modal.open || (tab === 'preferences' && content.contains(document.activeElement)))) return
    // Never silently replace a revoked device under a pending edit.
    if (selected && tab === 'preferences' && !snapshot.devices.some(row => row.id === selected)) {
      tab = 'devices'
      flash('原设备已解除配对，请重新选择。')
    }
    data = snapshot
    byId('updated').textContent = '刷新于 ' + new Date().toLocaleTimeString('zh-CN', {hour12:false})
    alertUser('')
    show()
  } catch (error) {
    if (ticket !== generation) return
    if (error.status === 401) loginPage('登录已过期，请重新登录。')
    else alertUser(error.message + (data ? ' 当前保留上一次读取的数据。' : ''))
  } finally {
    if (ticket === generation) byId('reload').disabled = false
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
  byId('reload').disabled = false
  login.inert = workspace.inert = modal.inert = true
  try {
    await run()
  } catch (error) {
    if (entry.hidden && error.status === 401) loginPage('登录已过期，请重新登录。')
    else if (!entry.hidden) {
      login.reset()
      byId('login-error').textContent = error.message
    } else if (modal.open) byId('modal-error').textContent = error.message
    else {
      alertUser(error.status === 409 ? '设置已在其他位置更新。请刷新并重新核对，再提交更改。' : error.message)
      byId('alert').scrollIntoView({block:'nearest'})
    }
  } finally {
    busy = false
    login.inert = workspace.inert = modal.inert = false
    if (!entry.hidden) byId('password').focus()
    else if (modal.open) modal.querySelector('input,button')?.focus()
  }
}

function save(change) {
  action(async () => {
    await api('settings', change)
    dirty = false
    flash('设置已保存，等待设备确认。')
    await refresh()
  })
}

function dialog(title, ...children) {
  const h = el('h2', '', title)
  h.id = 'dialog-title'
  const error = el('p')
  error.id = 'modal-error'
  error.setAttribute('role', 'alert')
  modal.replaceChildren(h, ...children, error)
  if (!modal.open) modal.showModal()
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
  field.oninput = () => { submit.disabled = !field.value.trim() }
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
  dialog('添加设备', el('p', '', '生成仅供一台桌面设备使用的配对码，10 分钟内有效。'), form)
}

for (const control of tabs) control.onclick = () => navigate(control.dataset.tab)
picker.onchange = () => navigate(tab, picker.value)
modal.oncancel = event => { if (busy) event.preventDefault() }
modal.onclose = () => {
  const paired = codeTimer != null
  clearTimeout(codeTimer)
  codeTimer = null
  modal.replaceChildren()
  // The desktop may already have consumed the one-time code while the dialog was open.
  if (paired && !workspace.hidden) poll()
}
byId('reload').onclick = () => {
  if (!leave()) return
  dirty = false
  action(refresh)
}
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
    await api('login', {password:byId('password').value})
    login.reset()
    await dashboard()
  })
}
window.addEventListener('beforeunload', event => {
  if (dirty) { event.preventDefault(); event.returnValue = true }
})
window.addEventListener('pageshow', event => { if (event.persisted) location.reload() })
function poll() {
  if (!document.hidden && !workspace.hidden && !busy && !modal.open && !byId('reload').disabled) refresh(true)
}
setInterval(poll, 30000)
document.addEventListener('visibilitychange', poll)
try {
  if ((await api('session')).authenticated) await dashboard()
  else loginPage()
} catch (error) {
  loginPage(error.message)
} finally {
  byId('boot').hidden = true
}
