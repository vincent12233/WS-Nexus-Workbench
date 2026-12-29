const languages=['英语','西班牙语','葡萄牙语','法语','德语','意大利语','阿拉伯语','印地语','印尼语','越南语','泰语','俄语','日语','韩语']

// Keep an active grant when reopening the dialog. Starting a new one never
// sends the model or port from the advanced controls to the built-in provider.
export function defaultProvider(info){
  if(info?.enabled&&info.provider==='local')return 'local'
  return info?.builtinAvailable?'builtin':'local'
}

export function translationGrant(info,provider,model='',port){
  if(!info?.allowed||info.mode==='关闭')return null
  if(provider==='builtin')return info.builtinAvailable?{provider,confirm:true}:null
  if(provider!=='local'||!model.trim()||!Number.isInteger(+port)||+port<1||+port>65535)return null
  return {provider,confirm:true,model:model.trim(),port:+port}
}

export function replyLanguages(info){
  const suggested=info?.language||''
  const options=info?.provider==='builtin'?[...languages]:
    [...new Set([...languages,...(suggested?[suggested]:[])])]
  return {options,selected:options.includes(suggested)?suggested:''}
}

// A queue belongs to exactly one open chat. Keys include the original, so an edit
// cannot inherit an old result. Never put chat text in persistent browser storage.
export function incomingText(row){
  return !!(row?.id && !row.outgoing && !row.translation && !row.filename && !row.preserved &&
    !row.revoked && row.text?.trim() && /\p{L}/u.test(row.text) &&
    !/^[\p{Script=Han}\p{N}\p{P}\p{Z}\p{S}\s]+$/u.test(row.text))
}

// The host owns one model slot. Wait for a late start reply and its cancellation
// before starting another chat. Polling and model execution never hold this gate.
let handoff=Promise.resolve()
function ordered(action){
  const next=handoff.then(action)
  handoff=next.catch(()=>{})
  return next
}

export function createTranslationQueue(request,update,provider){
  const queue=new Map()
  let current=null,closed=false
  function cancel(job){
    if(job?.id)ordered(()=>request('cancel',{jobId:job.id}))
  }
  function drop(key){
    queue.delete(key)
    if(current?.key===key){
      const job=current
      current=null
      clearTimeout(job.timer)
      cancel(job)
      pump()
    }
  }
  function finish(job,result){
    if(closed||current!==job)return
    current=null
    update(job.key,result)
    pump()
  }
  async function poll(job){
    try{
      const data=await request('poll',{jobId:job.id})
      if(closed||job!==current)return
      if(data.jobId!==job.id||data.sourceRevision!==job.revision)throw Error('原文已变化，请重新翻译。')
      if(data.state==='running'){
        if(Date.now()>job.deadline)throw Error('本机翻译超时。')
        job.timer=setTimeout(()=>poll(job),250)
        return
      }
      if(data.state!=='done'||!data.text?.trim())throw Error(data.issue||'未收到译文。')
      finish(job,{text:data.text.trim()})
    }catch(e){
      cancel(job)
      finish(job,{error:e.message})
    }
  }
  async function pump(){
    if(closed||current||!queue.size)return
    const key=queue.has('draft')?'draft':queue.keys().next().value
    const job=current=queue.get(key)
    queue.delete(key)
    try{
      if(job.flush&&await job.flush()===false)throw Error('请先核对并保存草稿。')
      if(closed||current!==job)return
      await ordered(async()=>{
        if(closed||current!==job)return
        const data=await request('translate',job.params)
        job.id=data.jobId
        if(closed||current!==job){await request('cancel',{jobId:job.id});return}
        job.revision=data.sourceRevision
        // Leave five seconds for the host to report its own timeout.
        const seconds=data.timeoutSeconds||(provider==='builtin'?60:20)
        job.deadline=Date.now()+seconds*1000+5000
        job.timer=setTimeout(()=>poll(job),150)
      })
    }catch(e){finish(job,{error:e.message})}
  }
  return {
    add(key,params,flush){
      if(closed||queue.has(key)||current?.key===key)return
      queue.set(key,{key,params,flush})
      pump()
    },
    drop,
    close(){
      closed=true
      queue.clear()
      if(current)drop(current.key)
    }
  }
}
