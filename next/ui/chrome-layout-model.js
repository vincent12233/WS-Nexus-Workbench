// Persist only display preferences. No customer values, callbacks, HTML, URLs
// or Chrome profile identifiers belong in a layout.
export const widgets={
  customer:'客户资料',followup:'业务跟进',ai:'AI 助手',translate:'翻译',
  phrases:'快捷话术',stats:'今日概况',status:'连接状态',shortcuts:'常用操作'
}
export const customerFields={
  avatar:'头像',name:'姓名',phone:'号码',tags:'标签',channel:'渠道',
  groupName:'来源群',validGroup:'有效群',city:'城市',job:'职业',years:'投资年限'
}
export const shortcuts={customers:'客户中心',tasks:'跟进中心',history:'历史消息',collection:'采集中心',groups:'群组监控'}
export const modes={split:'分屏',pure:'纯聊天',float:'浮窗',second:'双屏'}
export const fonts={system:'跟随工作区',yahei:'微软雅黑',song:'宋体'}
export const ranges={leftWidth:[184,380],rightWidth:[244,480],fontSize:[12,18],radius:[0,20],padding:[6,18]}
export const presetLimit=12
const defaults={
  assistant:['customer','followup','phrases','translate','ai','shortcuts','status','stats'],
  third:['customer','translate','phrases','ai','followup','shortcuts','status','stats'],
  support:['status','phrases','translate','shortcuts','stats','customer','followup','ai'],
  vip:['phrases','translate','status','ai','shortcuts','customer','followup','stats']
}

export const layoutRole=role=>Object.hasOwn(defaults,role)?role:'assistant'
const ordered=(values,allowed)=>[...new Set(values.filter(k=>typeof k==='string'&&Object.hasOwn(allowed,k)))]
export function clamp(key,value){
  const [min,max]=ranges[key]
  return Math.max(min,Math.min(max,Math.round(value)))
}

export function normalizeLayout(raw,role){
  const initial=defaults[layoutRole(role)]
  const placed=Array.isArray(raw?.left)&&Array.isArray(raw?.right)
  const left=placed?ordered(raw.left,widgets):[]
  const right=placed?ordered(raw.right,widgets).filter(id=>!left.includes(id)):[...initial]
  const current={
    left,right,
    fields:Array.isArray(raw?.fields)?ordered(raw.fields,customerFields):Object.keys(customerFields),
    actions:Array.isArray(raw?.actions)?ordered(raw.actions,shortcuts):Object.keys(shortcuts),
    mode:typeof raw?.mode==='string'&&Object.hasOwn(modes,raw.mode)?raw.mode:'split',
    font:typeof raw?.font==='string'&&Object.hasOwn(fonts,raw.font)?raw.font:'system',
    accent:typeof raw?.accent==='string'&&/^#[0-9a-f]{6}$/i.test(raw.accent)?raw.accent:'',
    leftWidth:214,rightWidth:304,fontSize:14,radius:10,padding:12
  }
  for(const key of Object.keys(ranges))if(Number.isFinite(raw?.[key]))current[key]=clamp(key,raw[key])
  return current
}

function normalizeGroup(group,role){
  const presets=[]
  if(Array.isArray(group?.presets))for(const preset of group.presets){
    const name=typeof preset?.name==='string'?preset.name.trim().slice(0,24):''
    if(name&&!presets.some(p=>p.name===name))presets.push({name,layout:normalizeLayout(preset.layout,role)})
    if(presets.length===presetLimit)break
  }
  return {current:normalizeLayout(group?.current,role),presets}
}

export function loadGroup(saved,role){
  const key=layoutRole(role)
  return normalizeGroup(saved?.version===1?saved.roles?.[key]:null,key)
}

export function saveGroup(saved,role,group){
  if(saved!=null&&saved.version!==1)throw Error('布局版本已更新，请升级客户端后编辑。')
  const roles={}
  for(const key of Object.keys(defaults)){
    if(key===layoutRole(role))roles[key]=normalizeGroup(group,key)
    else if(saved?.roles?.[key])roles[key]=loadGroup(saved,key)
  }
  return {version:1,roles}
}

// Index is the desired position after removing the old card. A null side
// only removes the card; its field and shortcut preferences stay intact.
export function moveWidget(layout,id,side,index){
  if(!Object.hasOwn(widgets,id)||![null,'left','right'].includes(side))return layout
  const next={...layout,left:layout.left.filter(k=>k!==id),right:layout.right.filter(k=>k!==id)}
  if(side)next[side].splice(index??next[side].length,0,id)
  return next
}
