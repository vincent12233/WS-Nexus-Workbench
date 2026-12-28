import {el, button, time, overview, devices, deviceSummary, audit, preferences, welcome, enterprise, staffRoles} from './views.js'

const byId = id => document.getElementById(id)
const workspace = byId('workspace'), modal = byId('modal'), entry = byId('entry')
const picker = byId('picker'), content = byId('content'), login = byId('login')
const tabs = document.querySelectorAll('[data-tab]')
let data, tab = 'home', selected = '', dirty = false, busy = false, generation = 0
let deviceScope = 'all'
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
  deviceScope = 'all'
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

function show() {
  const focusedScope = document.activeElement?.dataset?.scope
  const owner = data?.user.role === 'owner'
  const canEdit = !!data && data.user.role !== 'viewer' && !data.expired
  const canAdd = owner && !data.expired
  byId('add').hidden = !canAdd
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
  picker.replaceChildren(...data.devices.map(row => new Option(row.name, row.id, false, selected === row.id)))
  let nodes
  if (tab === 'devices') nodes = devices(data, navigate, owner ? revoke : null, canEdit, deviceSummary(data.devices), deviceScope)
  else if (tab === 'enterprise') nodes = enterprise(data, editStaff, removeStaff)
  else if (tab === 'audit') nodes = [audit(data.audit)]
  else if (!d) nodes = [canAdd ? welcome(addDevice, navigate, data.invites) :
    el('p','panel', '暂无已配对设备，请联系企业管理员。')]
  else if (tab === 'home') nodes = overview(d, navigate, canEdit, deviceSummary(data.devices))
  else nodes = preferences(d, save, value => { dirty = value }, owner)
  const expiry = data.license.expiresAt
  if (expiry && (data.expired || Date.parse(expiry) - Date.now() <= 14*86400000)) {
    const alert = el('p', 'warning', data.expired ? '授权已到期。配对、设置同步与下载已暂停。设备仍可在本机工作、备份和导出。' :
      '企业授权将于 ' + time(expiry) + ' 到期，请及时联系服务商续期。')
    alert.setAttribute('role','status')
    nodes.unshift(alert)
  }
  content.replaceChildren(...nodes.filter(Boolean))
  if (focusedScope) content.querySelector('[data-scope="' + focusedScope + '"]')?.focus({preventScroll:true})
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
  show()
  const target = content.querySelector('.device-filters [aria-pressed="true"]') || byId('main')
  target.focus({preventScroll:true})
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
    else {
      alertUser(error.message + (data ? ' 当前保留上一次读取的数据。' : ''))
      // Age the cached snapshots even while the management API is unreachable.
      if (data && (tab === 'home' || tab === 'devices')) show()
    }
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
      byId('password').value = ''
      byId('login-error').textContent = error.message
    } else if (modal.open) byId('modal-error').textContent = error.message
    else {
      alertUser(error.message)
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
