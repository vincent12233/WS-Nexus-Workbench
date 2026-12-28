import test from 'node:test'
import assert from 'node:assert/strict'
import {loadGroup,saveGroup,normalizeLayout,moveWidget,widgets,presetLimit} from './chrome-layout-model.js'

test('four roles start with independent ordered cards and never select a chat',()=>{
  const layouts=['assistant','third','support','vip'].map(role=>loadGroup(undefined,role).current)
  assert.equal(new Set(layouts.map(layout=>layout.right.join())).size,4)
  for(const layout of layouts){
    assert.equal(layout.mode,'split')
    assert.deepEqual(layout.left,[])
    assert.deepEqual(new Set(layout.right),new Set(Object.keys(widgets)))
  }
  layouts[0].right.splice(0)
  assert.equal(loadGroup(null,'assistant').current.right[0],'customer')
})

test('moving, hiding and restoring cards keeps their settings and does not mutate undo history',()=>{
  const first=normalizeLayout({fields:['phone','city'],actions:['groups','tasks']})
  const second=moveWidget(first,'customer','left')
  const third=moveWidget(second,'customer',null)
  const last=moveWidget(third,'customer','right',1)
  assert.deepEqual(second.left,['customer'])
  assert.ok(!third.right.includes('customer')&&!third.left.length)
  assert.deepEqual(last.right.slice(0,2),['followup','customer'])
  assert.deepEqual(last.fields,['phone','city'])
  assert.deepEqual(moveWidget(last,'customer','right',0),first)
  assert.equal(moveWidget(last,'execute','right'),last)
  assert.equal(moveWidget(last,'customer','__proto__'),last)
})

test('layout settings whitelist and deduplicate component IDs, actions and style values',()=>{
  const clean=normalizeLayout({
    left:['customer','customer','__proto__'],right:['customer','stats','execute'],
    fields:['city','onclick','job','city'],actions:['groups','constructor','groups','send'],
    mode:'launch',font:'untrusted',accent:'url(foo)',leftWidth:-1,rightWidth:99999,
    fontSize:NaN,radius:0,padding:12.8,html:'discard',phone:'discard'
  })
  assert.deepEqual(clean,{
    left:['customer'],right:['stats'],fields:['city','job'],actions:['groups'],
    mode:'split',font:'system',accent:'',leftWidth:184,rightWidth:480,fontSize:14,radius:0,padding:13
  })
  const empty=normalizeLayout({left:[],right:[],actions:[],fields:[],mode:'second',accent:'#12ea99'})
  assert.deepEqual(empty,normalizeLayout(empty))
  assert.equal(empty.mode,'second')
  assert.equal(empty.accent,'#12ea99')
  assert.equal(empty.right.length,0)
})

test('role snapshots round trip, keep the other roles and refuse to overwrite future versions',()=>{
  let saved
  for(const role of ['assistant','support','third','vip']){
    const group=loadGroup(saved,role)
    group.presets=[{name:role,layout:group.current}]
    group.current=moveWidget(group.current,'ai','left')
    saved=saveGroup(saved,role,group)
    group.current.left.length=0
  }
  const roundTrip=JSON.parse(JSON.stringify(saved))
  for(const role of Object.keys(saved.roles)){
    const {current,presets}=loadGroup(roundTrip,role)
    assert.deepEqual(current.left,['ai'])
    assert.deepEqual(presets,[{name:role,layout:normalizeLayout(null,role)}])
  }
  assert.throws(()=>saveGroup({version:2},'third',{}),/升级/)
  assert.deepEqual(loadGroup(saved,'__proto__'),loadGroup(saved,'assistant'))
})

test('local preset names are unique and bounded',()=>{
  const presets=[{}, {name:'   '},{name:' Me '},{name:'Me'},...Array.from({length:32},(_,i)=>({name:i+'-'.repeat(64)}))]
  const saved=saveGroup(null,'assistant',{presets})
  const list=loadGroup(saved,'assistant').presets
  assert.equal(list.length,presetLimit)
  assert.equal(list[0].name,'Me')
  assert.equal(list[1].name.length,24)
})
