import test from 'node:test'
import assert from 'node:assert/strict'
import {historyCategories,messageHistoryCategories,historyCategory,historyCategoryKey} from './history-categories.mjs'

test('shared message categories expose the requested shortcuts and keep room/waiting filters',()=>{
  assert.deepEqual(historyCategories.map(c=>c.label),['全部记录','图片','文件','链接','视频','音频','全部附件','星标','置顶'])
  assert.deepEqual(messageHistoryCategories.map(c=>c.label),['全部记录','图片','文件','链接','视频','音频','全部附件'])
})

test('legacy file+media and new top-level categories resolve to the same filters',()=>{
  for(const [media,key] of [['image','image'],['video','video'],['audio','audio'],['document','document']]){
    assert.equal(historyCategoryKey({kind:'file',media}),key)
    assert.equal(historyCategoryKey(historyCategory(key)),key)
  }
  assert.deepEqual(historyCategory('image'),{kind:'image',media:''})
  assert.deepEqual(historyCategory('document'),{kind:'document',media:''})
  assert.deepEqual(historyCategory('link'),{kind:'link',media:''})
  assert.deepEqual(historyCategory('file'),{kind:'file',media:''})
  assert.deepEqual(historyCategory('star'),{kind:'star',media:''})
  assert.deepEqual(historyCategory('pin'),{kind:'pin',media:''})
  assert.deepEqual(historyCategory('unknown'),{kind:'',media:''})
  assert.equal(historyCategoryKey({kind:'link'}),'link')
  assert.equal(historyCategoryKey({kind:'file'}),'file')
  assert.equal(historyCategoryKey({}),'')
})
