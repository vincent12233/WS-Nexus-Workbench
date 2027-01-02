import { useEffect, useState } from 'preact/hooks'
import { Check } from './icons.js'
import { Modal } from './modules.jsx'
import './message-poll.css'

const share=(option,poll)=>poll.people?Math.round(option.count*100/poll.people):0

// The votes that reached this computer. Nobody can vote from here, and a person without one is unknown.
// The private title is the message's own text, so a group passes none and shows the poll's question.
export function MessagePoll({poll,title,direct,inspect}){
  return <div class="message-poll" role="group" aria-label={'投票：'+poll.name}>
    {title||<strong class="poll-name">{poll.name}</strong>}
    <small>{poll.multiple?'可选多项':'单选'}</small>
    <ul>{poll.options.map(option=><li key={option.text}>
      <span class="poll-option">{option.mine&&<Check/>}<span>{option.text}</span></span>
      {poll.readable&&<>
        <span class="poll-count" aria-label={option.count+' 票'}>{direct?
          [option.mine&&'我',option.count>(option.mine?1:0)&&'对方'].filter(Boolean).join('、'):option.count}</span>
        <span class="poll-bar" aria-hidden="true"><i style={{width:share(option,poll)+'%'}}/></span>
      </>}
    </li>)}</ul>
    <small class="poll-note" title="只统计本机已收到的投票，未收到的状态未知。投票请在手机上操作。">
      {!poll.readable?'未取得投票密钥，结果请在手机上查看':
        poll.people?direct?'仅显示本机已收到的投票':`本机已收到 ${poll.people} 人的投票`:'本机尚未收到投票'}
    </small>
    {inspect&&poll.people>0&&<button type="button" class="link" onClick={inspect}>查看投票</button>}
  </div>
}

// Opening the list reads this computer's own record and asks the phone for nothing.
export function PollVoters({request,message,close}){
  const [poll,show]=useState(null)
  const [error,setError]=useState('')
  useEffect(()=>{
    let live=true,timer
    async function load(){
      try{
        const next=await request({op:'poll',messageId:message.id})
        if(!live)return
        show(next);setError('')
      }catch(e){
        if(!live)return
        // The poll can be recalled while its details are open.
        show(null);setError(e.message)
      }
      timer=setTimeout(load,3000)
    }
    load()
    return ()=>{live=false;clearTimeout(timer)}
  },[message.id])
  return <Modal title="投票结果" close={close}>
    <div class="as-form chat-actions receipt-details">
      {error&&<p role="alert">{error}</p>}
      {!poll&&!error&&<p role="status">正在读取…</p>}
      {poll&&<>
        <strong class="poll-name">{poll.name}</strong>
        {poll.options.map(option=><section key={option.text} class="receipt-people" aria-label={option.text}>
          <h3>{option.text} <span>{option.count} 票</span></h3>
          {option.count?<ul>{option.voters.map((p,i)=><li key={p.phone||i}>
            <span><strong>{p.me?'我':p.name||p.phone||'未核实成员'}</strong>{p.name&&<small>{p.phone}</small>}</span>
            <time class="receipt-times" title={p.time}>{Number(p.time.slice(5,7))}月{Number(p.time.slice(8,10))}日 {p.time.slice(11,16)}</time>
          </li>)}</ul>:<p>本机尚未收到此选项的投票</p>}
        </section>)}
        <small>只列出本机已收到并核对的投票。其他成员状态未知，不代表未投票。</small>
      </>}
    </div>
  </Modal>
}
