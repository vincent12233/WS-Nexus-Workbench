import test from 'node:test'
import assert from 'node:assert/strict'
import { translationIssues as issues } from './translation-check.js'

test('equivalent amounts, scripts and separators do not raise a difference',()=>{
  for(const [source,translation] of [
    ['3 saal','3 年'],['3 saal','三年'],['投资三年','3 years'],['३५ साल','35 岁'],['５００ 元','500 yuan'],
    ['Pay 1,00,000 now','请付 100000'],['5 lakh','50万'],['₹2.5 crore','2500万卢比'],['10万','100,000'],
    ['10k USD','10000 美元'],['1.000,50 €','1000.5 欧元'],['5 लाख','50 万'],['1.000 Rp','1,000 印尼盾'],
    ['+91 98765 43210','+919876543210'],['2026年12月25日','25 December 2026'],['见 https://a.example/x。','See https://a.example/x.'],
    ['Hello','你好'],['',''],['12','']
  ])assert.deepEqual(issues(source,translation),[],source+' → '+translation)
})

test('changed or dropped amounts are reported on both sides',()=>{
  assert.deepEqual(issues('入金 5000','deposit 50000'),['原文数字未在译文中找到 5000','译文多出数字 50000'])
  assert.deepEqual(issues('5万','5 dollars'),['原文数字未在译文中找到 5','译文多出数字 5'])
  assert.deepEqual(issues('付 100，再付 100','pay 100'),['原文数字未在译文中找到 100'])
  assert.deepEqual(issues('3 saal','几年'),['原文数字未在译文中找到 3'])
  assert.deepEqual(issues('Hi','你好 24'),['译文多出数字 24'])
})

test('ambiguous amounts consume the earliest matching translation only once',()=>{
  assert.deepEqual(issues('1000 1','1,000 1000'),['原文数字未在译文中找到 1','译文多出数字 1000'])
  assert.deepEqual(issues('1,000 1','1 1000'),['原文数字未在译文中找到 1','译文多出数字 1000'])
  assert.deepEqual(issues('1 1000 1000','1.000 1,000 1000'),[])
})

test('links and addresses must stay identical and do not count as amounts',()=>{
  assert.deepEqual(issues('打开 https://a.example/p?id=12','Open https://a.example/p?id=13'),
    ['译文缺少链接或邮箱 https://a.example/p?id=12','译文多出链接或邮箱 https://a.example/p?id=13'])
  assert.deepEqual(issues('写信 a1@b.example','write to us'),['译文缺少链接或邮箱 a1@b.example'])
})

test('pathological input stays fast',()=>{
  const started=performance.now()
  issues('1,'.repeat(8000),'1.'.repeat(8000))
  issues('1 '.repeat(8000),'2 '.repeat(8000))
  assert.ok(performance.now()-started<2000)
})
