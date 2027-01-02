import test from 'node:test'
import assert from 'node:assert/strict'
import {formatMessage,plainMessage,textParts,webLink,wrapSelection} from './message-format.mjs'

const nodes=text=>formatMessage(text)?.flatMap(b=>b.nodes)
const bold=(...nodes)=>({type:'bold',nodes}),italic=(...nodes)=>({type:'italic',nodes}),strike=(...nodes)=>({type:'strike',nodes})

test('draws the marks of the phone and nests them',()=>{
  assert.deepEqual(nodes('*满减* 今天 _有效_，~原价~'),[bold('满减'),' 今天 ',italic('有效'),'，',strike('原价')])
  assert.deepEqual(nodes('*加粗 _斜体_*'),[bold('加粗 ',italic('斜体'))])
  assert.deepEqual(nodes('*a**b*'),[bold('a**b')])
  assert.deepEqual(nodes('(*a*)'),['(',bold('a'),')'])
  assert.deepEqual(nodes('编号 `A*1*` 和 ```x = 1\n y```'),['编号 ',{type:'code',text:'A*1*'},' 和 ',{type:'code',text:'x = 1\n y'}])
})

test('leaves everything else exactly as written',()=>{
  for(const text of ['','普通文字','3*4*5=60','a_b_c','snake_case_name','这 * 不是*','*a\nb*','**','***','*','``','``````','``` ```','2 * 3 * 4',
    '价格 *','>','- ','1.','1.5 元','-5','价~100~200','你*好*吗'])assert.equal(formatMessage(text),null,JSON.stringify(text))
  assert.equal(plainMessage('3*4*5=60'),'3*4*5=60')
})

test('lists and quotes are lines of their own',()=>{
  assert.deepEqual(formatMessage('要点：\n- 第一\n* *第二*\n2. 第三\n> 引用\n> 两行\n结束'),[
    {type:'text',nodes:['要点：']},{type:'item',mark:'•',nodes:['第一']},{type:'item',mark:'•',nodes:[bold('第二')]},
    {type:'item',mark:'2.',nodes:['第三']},{type:'quote',nodes:['引用','\n','两行']},{type:'text',nodes:['结束']}])
  // A list mark counts only at the start of a real line.
  assert.deepEqual(formatMessage('```a```- b'),[{type:'text',nodes:[{type:'code',text:'a'},'- b']}])
  assert.equal(plainMessage('*你好*\n- _一_\n> 二'),'你好\n• 一\n二')
})

test('links are ordinary web addresses with their real host',()=>{
  const [,link,rest]=nodes('看 https://example.com/a_b_c?x=1*2，谢谢')
  assert.deepEqual([link.text,link.host,rest],['https://example.com/a_b_c?x=1*2','example.com','，谢谢'])
  assert.deepEqual(nodes('*www.example.com*.')[0].nodes[0].href,'https://www.example.com/')
  assert.deepEqual(nodes('看https://a.com谢谢').map(x=>x.text||x),['看','https://a.com','谢谢'])
  assert.equal(nodes('https://a.com/中文 好')[0].text,'https://a.com/中文')
  assert.equal(webLink('https://a.com/x_(y)).').text,'https://a.com/x_(y)')
  assert.ok(webLink('https://аpple.com').disguised&&webLink('https://аpple.com').host.startsWith('xn--'))
  for(const [url,opens] of [['https://example.com/x',true],['http://192.168.1.1/x',false],['https://0x7f.1/',false],
    ['https://router.local/',false],['https://аpple.com',false]])assert.equal(webLink(url).opens,opens,url)
  for(const bad of ['https://','https://localhost','https://bank.com@evil.com','http://user:pass@a.com','www.','https://'+'a'.repeat(2100)+'.com'])
    assert.equal(webLink(bad),null,bad)
  for(const text of ['javascript:alert(1)','file:///c:/a','xhttps://a.com','ftp://a.com','tel:123'])assert.equal(formatMessage(text),null,text)
})

test('no character is lost and long hostile text stays fast',()=>{
  const strip=text=>text.replace(/[*_~`]/g,'')
  for(const text of ['a *b* _c_ ~d~ `e` f','*_~x~_*','_a *b_ c*'])assert.equal(strip(textParts(nodes(text)).join('')),strip(text))
  const started=performance.now()
  for(const part of ['*a ','_*~a','`','```','> ','www.','https://a.b ','*a* '])formatMessage(part.repeat(Math.floor(65536/part.length)))
  assert.ok(performance.now()-started<2000)
})

test('the keys mark the selected words, keep outer spaces and undo themselves',()=>{
  assert.deepEqual(wrapSelection('价格 优惠 中',2,6,'*'),{start:3,end:5,text:'*优惠*'})
  assert.deepEqual(wrapSelection('*优惠*',0,4,'*'),{start:0,end:4,text:'优惠'})
  for(const [value,from,to] of [['abc',1,1],['a  b',1,3],['a\nb',0,3]])assert.equal(wrapSelection(value,from,to,'_'),null)
})
