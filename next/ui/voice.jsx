import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import Microphone from '~icons/tabler/microphone'
import Check from '~icons/tabler/check'
import X from '~icons/tabler/x'
import { oggVoice } from './ogg-voice.mjs'

// A host that cannot record Opus keeps the earlier mono WAV. It is sent as an ordinary audio file.
async function voiceFile(chunks) {
  const rate=16000
  const audio=await new OfflineAudioContext(1,1,rate).decodeAudioData(await new Blob(chunks).arrayBuffer())
  const samples=audio.getChannelData(0).subarray(0,rate*240)
  if(!samples.length||samples.length*2+44>8388608) throw new Error('invalid recording')
  const wave=new DataView(new ArrayBuffer(44+samples.length*2))
  function label(at,s){for(let i=0;i<s.length;i++)wave.setUint8(at+i,s.charCodeAt(i))}
  label(0,'RIFF');wave.setUint32(4,wave.byteLength-8,true);label(8,'WAVEfmt ')
  wave.setUint32(16,16,true);wave.setUint16(20,1,true);wave.setUint16(22,1,true)
  wave.setUint32(24,rate,true);wave.setUint32(28,rate*2,true);wave.setUint16(32,2,true);wave.setUint16(34,16,true)
  label(36,'data');wave.setUint32(40,samples.length*2,true)
  for(let i=0;i<samples.length;i++)wave.setInt16(44+i*2,Math.max(-1,Math.min(1,samples[i]))*32767,true)
  return new File([wave],'voice-'+Date.now()+'.wav',{type:'audio/wav'})
}

async function voiceNote(chunks) {
  const {bytes}=oggVoice(new Uint8Array(await new Blob(chunks).arrayBuffer()))
  return new File([bytes],'voice-'+Date.now()+'.ogg',{type:'audio/ogg'})
}

const opus='audio/webm;codecs=opus'

// The host allows the microphone only right after a click on [data-nexus-record].
function useRecorder(finished) {
  const active=useRef(null),done=useRef()
  done.current=finished
  const [state,setState]=useState('')
  const [seconds,setSeconds]=useState(0)
  const [error,setError]=useState('')
  function stop(discard=false) {
    const current=active.current
    if(!current)return
    clearInterval(current.timer)
    if(discard){
      active.current=null
      if(current.url)URL.revokeObjectURL(current.url)
      setState('');setSeconds(0)
    } else setState('准备试听')
    if(current.recorder?.state==='recording')current.recorder.stop()
    current.stream?.getTracks().forEach(track=>track.stop())
  }
  useLayoutEffect(()=>{
    const discard=()=>stop(true)
    const hidden=()=>{if(document.hidden)discard()}
    window.addEventListener('nexus-lock',discard)
    document.addEventListener('visibilitychange',hidden)
    return ()=>{
      window.removeEventListener('nexus-lock',discard)
      document.removeEventListener('visibilitychange',hidden)
      discard()
    }
  },[])
  async function start(e) {
    if(!e.isTrusted||active.current)return
    if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder||!window.OfflineAudioContext)
      return setError('当前窗口不支持录音。请选择 MP3 或 WAV 文件。')
    const current=active.current={}
    setError('');setState('等待麦克风授权')
    try {
      const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1}})
      if(active.current!==current){stream.getTracks().forEach(t=>t.stop());return}
      current.stream=stream
      const native=MediaRecorder.isTypeSupported(opus)
      const recorder=current.recorder=new MediaRecorder(stream,native?{mimeType:opus,audioBitsPerSecond:32000}:{audioBitsPerSecond:48000})
      const chunks=[]
      recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)}
      recorder.onerror=()=>{if(active.current===current){stop(true);setError('录音中断，请重试。')}}
      recorder.onstop=async()=>{
        if(active.current!==current)return
        clearInterval(current.timer);stream.getTracks().forEach(t=>t.stop())
        try {
          const voice=await (native?voiceNote:voiceFile)(chunks)
          if(active.current!==current)return
          if(voice.size>8388608)throw Error('recording too long')
          current.file=voice
          current.url=URL.createObjectURL(voice)
          setState('试听')
          done.current?.(current.file)
        } catch {if(active.current===current){stop(true);setError('录音为空、过长或无法播放，请重新录制。')}}
      }
      recorder.start()
      setState('录音中')
      const started=Date.now()
      current.timer=setInterval(()=>{
        const elapsed=Math.floor((Date.now()-started)/1000)
        setSeconds(elapsed)
        if(elapsed>=240)stop()
      },500)
    } catch {
      if(active.current===current){stop(true);setError('没有获得麦克风权限或设备不可用。可返回并选择音频文件。')}
    }
  }
  return {state,seconds,error,start,stop,setError,file:active.current?.file,url:active.current?.url}
}

export function Voice({save,stage,busy,online}) {
  const {state,seconds,error,start,stop,file,url}=useRecorder()
  return <>
    <h3>录制本机语音</h3>
    <p>点「开始录音」才会请求麦克风。每段最多 4 分钟、8 MiB。「确认保存录音」只记录在本机。</p>
    {stage&&online&&<small>要发语音，请将录音加入回复草稿并留空正文。开启媒体和发送权限后，先核对收件人，再点「发送」直接发出。</small>}
    {!state?<button class="btn primary" data-nexus-record="true" onClick={start}>开始录音</button>:<>
      <p role="status">{state} · {seconds} 秒</p>
      {state==='试听'&&<audio controls src={url}/>}
      <div class="form-actions">
        <button class="btn" disabled={busy} onClick={()=>stop(true)}>丢弃录音</button>
        {state==='录音中'&&<button class="btn primary" onClick={()=>stop()}>停止录音</button>}
        {state==='试听'&&stage&&<button class="btn" disabled={busy} onClick={()=>stage(file)}>加入当前回复草稿</button>}
        {state==='试听'&&<button class="btn primary" disabled={busy} onClick={()=>save(file)}>确认保存录音</button>}
      </div>
    </>}
    {error&&<p role="alert">{error}</p>}
  </>
}

/** Record inside a composer. The result becomes the draft attachment and is reviewed like any other file.
 * `ready` may turn false while recording, for example when a message arrives. The clip then waits here. */
export function VoiceNote({hidden,ready,granted,requestGrant,stage,notify}) {
  const latest=useRef()
  latest.current={ready,stage}
  const {state,seconds,error,start,stop,setError,file,url}=useRecorder(voice=>{if(latest.current.ready)add(voice)})
  function add(voice){latest.current.stage([voice]);stop(true)}
  useLayoutEffect(()=>{if(error){notify(error);setError('')}},[error])
  const clock=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0')
  return <span class="voice-note">
    {!state?!hidden&&<button type="button" class="icon voice-start" aria-label="录制语音" title="录制语音，最长 4 分钟" disabled={!ready}
      data-nexus-record={granted?'true':undefined} onClick={e=>granted?start(e):requestGrant()}><Microphone/></button>:
    <div class="voice-bar" role="group" aria-label="录音">
      <button type="button" class="icon" aria-label="丢弃录音" title="丢弃录音" onClick={()=>stop(true)}><X/></button>
      <span role="status" data-live={state==='录音中'?'':null}>{state==='试听'?'录音已保留，请先阅读新消息或清空文字':state}</span>
      <time aria-hidden="true">{clock}</time>
      {state==='试听'&&<audio controls src={url}/>}
      {state==='录音中'&&<button type="button" class="icon voice-done" aria-label="完成录音" title="完成录音" onClick={()=>stop()}><Check/></button>}
      {state==='试听'&&<button type="button" class="icon voice-done" aria-label="加入回复" title="加入回复" disabled={!ready} onClick={()=>add(file)}><Check/></button>}
    </div>}
  </span>
}
