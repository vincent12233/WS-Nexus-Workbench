import test from 'node:test'
import assert from 'node:assert/strict'
import {fillPhrase,readPhrases,segments,unfilled} from './phrases.js'

test('names are filled once and a missing name stays visible',()=>{
  const body='您好 {客户姓名}，我是 {助理名称}。{客户姓名}？'
  assert.equal(fillPhrase(body,{customer:' 李雷 ',assistant:'小美'}),'您好 李雷，我是 小美。李雷？')
  assert.equal(fillPhrase(body,{customer:'李雷'}),'您好 李雷，我是 {助理名称}。李雷？')
  for(const customer of ['','+919876543210','+91 98765 43210',null,undefined])
    assert.deepEqual(unfilled(fillPhrase(body,{customer,assistant:'小美'})),['{客户姓名}'],String(customer))
  assert.equal(fillPhrase('{客户姓名}',{customer:'{助理名称}',assistant:'小美'}),'{助理名称}')
  assert.equal(fillPhrase('{客户姓名}',{customer:'$& $1'+'राम'}),'$& $1राम')
  assert.equal(fillPhrase('{其他} {}',{customer:'李雷'}),'{其他} {}')
  assert.deepEqual(unfilled(''),[]);assert.deepEqual(unfilled(undefined),[])
})

test('pasted lines report repeats, long lines and the batch limit',()=>{
  const rows=readPhrases(' 你好 \r\n\n你好\n已有\n'+'长'.repeat(501)+'\nHi',[{id:1,body:'已有'}])
  assert.deepEqual(rows.map(r=>r.state),['new','repeat','repeat','long','new'])
  assert.equal(rows[0].body,'你好')
  const many=readPhrases(Array.from({length:202},(_,i)=>'第 '+i).join('\n'))
  assert.equal(many.filter(r=>r.state==='new').length,200)
  assert.equal(many.at(-1).state,'over')
  assert.deepEqual(readPhrases(' \n '),[])
})

test('segments keep the whole text',()=>{
  const body='{客户姓名}您好{助理名称}'
  assert.deepEqual(segments(body),['{客户姓名}','您好','{助理名称}'])
})
