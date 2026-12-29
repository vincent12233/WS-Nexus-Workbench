// A single private stdin/stdout channel. This helper is never a web server.
// All executable code and weights come from the verified application folder.
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {pathToFileURL} from 'node:url'
import {env,pipeline} from './node_modules/@huggingface/transformers/src/transformers.js'
import {languages} from './language.mjs'

env.allowRemoteModels=false
env.allowLocalModels=true
env.useFSCache=false
env.useBrowserCache=false
env.localModelPath=__dirname
globalThis.fetch=async()=>{throw Error('Offline translation')}
const wasm=env.backends.onnx.wasm
wasm.numThreads=1
wasm.wasmPaths={mjs:pathToFileURL(join(__dirname,'ort-wasm-simd-threaded.mjs')).href}
wasm.wasmBinary=readFileSync(join(__dirname,'ort-wasm-simd-threaded.wasm'))

let translator
async function translate(request){
  const {text}=request
  if(typeof text!=='string'||!text.trim())return {error:'request'}
  if(text.length>4000)return {error:'too_long'}
  const direction=languages(request)
  if(!direction)return {error:'language'}
  translator??=await pipeline('translation','model',{
    dtype:'q8',local_files_only:true,
    session_options:{
      executionProviders:['wasm'],logSeverityLevel:3,graphOptimizationLevel:'basic',
      enableCpuMemArena:false,enableMemPattern:false,extra:{session:{disable_prepacking:'1'}}
    }
  })
  const {model,tokenizer}=translator
  const options={...direction,num_beams:1,do_sample:false,max_new_tokens:256}
  // Do not silently truncate messages, or show a partial translation as complete.
  const input=tokenizer._build_translation_inputs([text],{padding:true,truncation:false},options)
  if(input.input_ids.dims.at(-1)>384)return {error:'too_long'}
  const output=await model.generate({...input,...options})
  if(output.dims.at(-1)>=options.max_new_tokens+1||
     Number(output.data.at(-1))!==model.config.eos_token_id)return {error:'incomplete'}
  const result=tokenizer.batch_decode(output,{skip_special_tokens:true})[0]?.trim()
  return result?{text:result}:{error:'incomplete'}
}

async function run(){
  for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
    let id='',reply={error:'request'}
    try{
      const req=JSON.parse(line)
      if(typeof req?.id==='string'&&req.id.length>0&&req.id.length<=128){
        id=req.id
        reply=await translate(req)
      }
    }catch{reply={error:'failed'}}
    process.stdout.write(JSON.stringify({id,...reply})+'\n')
  }
}
run().catch(()=>{process.exitCode=1})
