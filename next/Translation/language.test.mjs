import test from 'node:test'
import assert from 'node:assert/strict'
import {languages} from './language.mjs'

const examples=[
  ['英语','en','How are you today?'],['西班牙语','es','¿Podemos hablar mañana?'],
  ['葡萄牙语','pt','Olá, qual o preço?'],['法语','fr','Bonjour'],['德语','de','Guten Tag'],
  ['意大利语','it','Grazie'],['阿拉伯语','ar','مرحبا'],['印地语','hi','नमस्ते'],
  ['印尼语','id','Selamat pagi'],['越南语','vi','Xin chào'],['泰语','th','สวัสดี'],
  ['俄语','ru','Привет'],['日语','ja','今日はどうですか'],['韩语','ko','안녕하세요']
]
const incoming=text=>languages({sourceLanguage:'自动',targetLanguage:'中文',text})

test('recognizes short messages in all reply languages',()=>{
  for(const [,lang,text] of examples)assert.deepEqual(incoming(text),{src_lang:lang,tgt_lang:'zh'},text)
})
test('outgoing drafts use the chosen direction even with product names and numbers',()=>{
  for(const [targetLanguage,lang] of examples)
    assert.deepEqual(languages({sourceLanguage:'中文',targetLanguage,text:'Hello 系列 3 件。'}),
      {src_lang:'zh',tgt_lang:lang})
})
test('skip unsupported directions, Chinese, emoji, links and numbers',()=>{
  for(const text of ['Καλημέρα','כמה','收到','✅ 123','https://example.org/hello','hi@example.com'])
    assert.equal(incoming(text),null)
  assert.equal(languages({sourceLanguage:'中文',targetLanguage:'toString',text:'好'}),null)
  assert.equal(languages({sourceLanguage:'未知',targetLanguage:'英语',text:'好'}),null)
  assert.equal(incoming('Bonjour https://example.org/hello hi@example.com').src_lang,'fr')
})
