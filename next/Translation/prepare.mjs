// Bundle the text-only JS and portable CPU backend. Executed at build time.
import {build} from '../ui/node_modules/esbuild/lib/main.js'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {readFile,writeFile,copyFile,mkdir} from 'node:fs/promises'
import {createReadStream} from 'node:fs'
import {resolve,join,dirname} from 'node:path'

if(!process.argv[2])throw Error('Pass the directory containing model/')
const out=resolve(process.argv[2]), source=import.meta.dirname
const runtime=createRequire(import.meta.url).resolve('onnxruntime-web')
const common=createRequire(runtime).resolve('onnxruntime-common')
const wasm=['ort-wasm-simd-threaded.mjs','ort-wasm-simd-threaded.wasm']
const models=['config.json','generation_config.json','special_tokens_map.json','tokenizer_config.json','tokenizer.json',
  'onnx/encoder_model_quantized.onnx','onnx/decoder_model_merged_quantized.onnx','MODEL-LICENSE.txt']
const files=['translate.cjs',...wasm,'LICENSES.txt',...models.map(m=>'model/'+m)]

await mkdir(out,{recursive:true})
for(const file of wasm)await copyFile(join(dirname(runtime),file),join(out,file))
await build({
  entryPoints:[join(source,'translate.mjs')],outfile:join(out,'translate.cjs'),
  platform:'node',target:'node24',format:'cjs',bundle:true,legalComments:'inline',
  // Select one ONNX backend and its matching Tensor implementation. No native
  // addons, image libraries, system C++ runtime or platform-specific DLLs.
  alias:{'onnxruntime-node':runtime,'onnxruntime-web':runtime,'onnxruntime-common':common},
  plugins:[{name:'text-only',setup(b){
    b.onResolve({filter:/^sharp$/},()=>({path:'sharp',namespace:'text-only'}))
    b.onLoad({filter:/.*/,namespace:'text-only'},()=>({contents:'export default function unsupported(){throw Error("No image support")}'}))
  }}],logOverride:{'empty-import-meta':'silent'}
})

const notices=[]
for(const [name,file] of [['@huggingface/transformers','LICENSE'],['@huggingface/jinja','LICENSE'],['tinyld','license']]){
  const dir=join(source,'node_modules',name)
  const {version}=JSON.parse(await readFile(join(dir,'package.json'),'utf8'))
  notices.push(name+' '+version,await readFile(join(dir,file),'utf8'))
}
const commit='89f8206ba4f1c22c39e0297fb55272e8ce8cd7d0'
if((await readFile(join(dirname(runtime),'../__commit.txt'),'utf8')).trim()!==commit)throw Error('Unexpected ONNX runtime version')
notices.push('Microsoft ONNX Runtime Web and Common, '+commit)
for(const [name,hash] of [['LICENSE','2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c'],
  ['ThirdPartyNotices.txt','e9e90971a8e75a9a8ac0c6412e29c1202d079998389915aa485f46c816c3b4cc']]){
  const response=await fetch('https://raw.githubusercontent.com/microsoft/onnxruntime/'+commit+'/'+name)
  if(!response.ok)throw Error('Missing ONNX notice '+name)
  const content=Buffer.from(await response.arrayBuffer())
  if(createHash('sha256').update(content).digest('hex')!==hash)throw Error('Invalid notice '+name)
  notices.push(content.toString('utf8'))
}
await writeFile(join(out,'LICENSES.txt'),notices.join('\n\n'))
let manifest=''
for(const file of files.sort()){
  const hash=createHash('sha256')
  for await(const chunk of createReadStream(join(out,file)))hash.update(chunk)
  manifest+=hash.digest('hex').toUpperCase()+'  '+file+'\n'
}
await writeFile(join(out,'files.sha256'),manifest)
