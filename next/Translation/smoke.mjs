// Check the actual packaged worker with the same permissions as the desktop.
import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {resolve,join} from 'node:path'

const cwd=resolve(process.argv[2])
const requests=[
  {id:'1',text:'¿Podemos hablar mañana?',sourceLanguage:'自动',targetLanguage:'中文'},
  {id:'2',text:'明天 10 点。',sourceLanguage:'中文',targetLanguage:'西班牙语'},
  {id:'3',text:'1'.repeat(4001),sourceLanguage:'中文',targetLanguage:'英语'}
]
const env={}
for(const key of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[key])env[key]=process.env[key]
const child=spawnSync(process.argv[3]||process.execPath,[
  '--no-global-search-paths','--permission','--allow-fs-read='+cwd,join(cwd,'translate.cjs')
],{cwd,env,encoding:'utf8',timeout:150000,input:requests.map(r=>JSON.stringify(r)).join('\n')+'\n'})
if(child.error)throw child.error
assert.equal(child.status,0,child.stderr)
const replies=child.stdout.trim().split('\n').map(line=>JSON.parse(line))
assert.deepEqual(replies.map(r=>r.id),requests.map(r=>r.id))
assert.match(replies[0].text,/\p{Script=Han}/u)
assert.match(replies[1].text,/mañana/iu)
assert.match(replies[1].text,/10/)
assert.equal(replies[2].error,'too_long')
console.log('Offline worker passed',replies[0].text,replies[1].text)
