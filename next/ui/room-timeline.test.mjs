import assert from 'node:assert/strict'
import test from 'node:test'
import {matchMembers,mentionParts,noticeText,roomTimeline,typedMention} from './room-timeline.mjs'

const at=(time,id)=>({id,time:'2026-01-01 '+time})
const A={name:'王经理',phone:'+12025550101'},B={name:'',phone:'+12025550102'},C={name:'',phone:''},me={me:true}

test('events are placed by time between, before and after messages',()=>{
  const rows=roomTimeline([at('10:00:00',1),at('11:00:00',2)],[at('09:00:00',7),at('10:00:00',8),at('10:30:00',9),at('12:00:00',10)])
  assert.deepEqual(rows.map(r=>(r.notice?'n':'m')+r.id),['n7','n8','m1','n9','m2','n10'])
  assert.deepEqual(roomTimeline([at('10:00:00',1)]),[at('10:00:00',1)])
})

test('event wording names who acted, and never invents an unknown actor',()=>{
  const line=(kind,actor,people,extra)=>noticeText({kind,actor,people,total:people?.length,...extra})
  assert.equal(line('add',A,[B]),'王经理 添加了 +12025550102')
  assert.equal(line('add',null,[B]),'+12025550102 加入了群聊')
  assert.equal(line('join',B,[B]),'+12025550102 加入了群聊')
  assert.equal(line('leave',C,[C]),'未核实成员 退出了群聊')
  assert.equal(line('remove',A,[me]),'王经理 移除了 你')
  assert.equal(line('remove',null,[me]),'你 已被移出群聊')
  assert.equal(line('promote',A,[B]),'王经理 将 +12025550102 设为管理员')
  assert.equal(line('demote',null,[B]),'+12025550102 不再是管理员')
  assert.equal(line('subject',me,undefined,{text:'新群名'}),'你 将群名改为「新群名」')
  assert.equal(line('locked',A),'王经理 设为仅管理员可修改群资料')
  assert.equal(line('add',A,Array(6).fill(B),{total:70}),'王经理 添加了 '+Array(5).fill('+12025550102').join('、')+' 等 70 人')
})

test('only addressed numbers are shown as names',()=>{
  const list=[{token:'12025550101',...A},{token:'42',me:true},{token:'77',name:'',phone:''}]
  assert.deepEqual(mentionParts('@12025550101 和 @42，@77 @99 @120255501011',list),[
    {label:'@王经理',me:false,title:'+12025550101'},' 和 ',{label:'@我',me:true,title:''},'，',
    {label:'@未核实成员',me:false,title:''},' @99 @120255501011'])
  assert.deepEqual(mentionParts('请@42 a@42',list),['请',{label:'@我',me:true,title:''},' a@42'])
  assert.deepEqual(mentionParts('@42',[]),['@42'])
})

test('the picker follows the cursor and ignores e-mail addresses',()=>{
  assert.deepEqual(typedMention('你好 @王',5),{start:3,query:'王'})
  assert.deepEqual(typedMention('麻烦@王',4),{start:2,query:'王'})
  assert.deepEqual(typedMention('@',1),{start:0,query:''})
  assert.deepEqual(typedMention('请看，@12后面',6),{start:3,query:'12'})
  for(const [text,cursor] of [['a@b',3],['@王 ',3],['@@',2],['你好',2],['@王',0]])assert.equal(typedMention(text,cursor),null)
  assert.deepEqual(matchMembers([A,B],'王'),[A])
  assert.deepEqual(matchMembers([A,B],'+1202555010'),[A,B])
  assert.deepEqual(matchMembers([A,B],'0102'),[B])
  assert.deepEqual(matchMembers([A,B],''),[A,B])
})
