import { Fragment } from 'preact'
import {applyChatAction} from './chat-actions.jsx'
import {AccountTabs,accountViewKey,DirectWelcome,unreadTotal} from './direct-desk.jsx'
import {OwnAccount} from './own-account.jsx'
import {FolderRail,FolderEditor,usePrivateFolders,privateRole} from './private-folders.jsx'
import {AddWhatsApp} from './maintenance.jsx'
import {ChromeWorkspace} from './chrome-workspace.jsx'
import {useBilingualComposer} from './bilingual-composer.jsx'
import {activeSender,checkPreview,selectedText} from './workbench-state.mjs'
import {historyCategories,historyCategory,historyCategoryKey,messageHistoryCategories} from './history-categories.mjs'
import { backupDevice, deviceName } from './connection-picker.jsx'
import { SearchInput } from './search-input.jsx'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Radio, ArrowRight, ArrowDown, ArrowUpRight, Copy, Clipboard, Send, Check, ChevronDown, CircleAlert, Languages, List, Sliders, Star, Pin, Contacts, Notebook, CalendarCheck,
  Message as MessageIcon, Ellipsis, FileUp, Settings, Search, Undo, User, X, MapPin, Briefcase, TrendUp, Users, Lock } from './icons.js'
import { Badge, Kbd } from './ui.jsx'
import { BrandMark } from './brand.jsx'
import { Avatar, dayLabel } from './overview.jsx'
import { call, trial } from './api.js'
import { avatarUrl, boxNames } from './data.js'
import { Modal, Pager, downloadFile } from './modules.jsx'
import { ChatReply, fileBase64, scanConversation } from './assistant.jsx'
import { ChatFollowUp } from './business.jsx'
import { Photo } from './customers.jsx'
import { readVcard } from './chat-contacts.js'
import { SeatHistory } from './seat-history.jsx'
import { RoomReplyAccess, SeatDirectory, SeatSend, SeatStatus, seatPending, submitSeat } from './seat-online.jsx'
import { RoomChange, RoomReactions } from './room-changes.jsx'
import { RoomForward } from './room-forward.jsx'
import { ForwardSelection, ForwardTargets, byTime, forwardEach, forwardItem, forwardNotice, forwardSent, queueForwards, targetLimit, toggleTarget, useForwardQueue } from './forward-queue.jsx'
import { RoomReceipts } from './room-receipts.jsx'
import { MessagePoll, PollVoters } from './message-poll.jsx'
import { PinnedMessages, sharedPin } from './pinned-messages.jsx'
import { BubbleMarks, MarkButtons } from './message-marks.jsx'
import { PinAll, PinLength, defaultPin, unpinNote } from './pin-length.jsx'
import { JumpDate } from './jump-date.jsx'
import { NewChat, canStartChat } from './new-chat.jsx'
import { ownReaction } from './room-reactions.mjs'
import { Mentioned, useMentionPicker } from './mentions.jsx'
import { MessageText, formatDraft } from './message-text.jsx'
import { plainMessage } from './message-format.mjs'
import { noticeText, roomTimeline } from './room-timeline.mjs'
import { checkPreparedQuote, EnableReplies, OnlineSend, prepareReply, ReplyShortcuts, sendOnce, usePhrasePicker, useReplyTransfers } from './online-send.jsx'
import { PhraseGap, PhraseManager, PhraseText } from './phrase-manager.jsx'
import { fillPhrase } from './phrases.js'
import { useDevicePortraits } from './device-portraits.jsx'
import { GroupPicture } from './group-picture.jsx'
import { ChatCard,RoomCard,useChatCard } from './chat-card.jsx'
import { PeerPresence,RoomPresence } from './chat-presence.jsx'
import { portraitOf,portraitKey,waitingInitials,RowPortrait } from './chat-portrait.jsx'
import SingleCheck from '~icons/tabler/check'
import DoubleCheck from '~icons/tabler/checks'
import Mic from '~icons/tabler/microphone'
import CircleQuestion from '~icons/tabler/help-circle'
import Smartphone from '~icons/tabler/device-mobile'
import IncomingCall from '~icons/tabler/phone-incoming'
import Clock from '~icons/tabler/clock-hour-4'
import Paperclip from '~icons/tabler/paperclip'
import Pencil from '~icons/tabler/pencil'
import Info from '~icons/tabler/info-circle'
import Recall from '~icons/tabler/trash'
import Smile from '~icons/tabler/mood-smile'
import ImageIcon from '~icons/tabler/photo'
import VideoIcon from '~icons/tabler/video'
import AudioIcon from '~icons/tabler/wave-sine'
import DocumentIcon from '~icons/tabler/file-text'
import { DeviceBook, bookScope } from './device-book.jsx'
import { DeviceImport, ActiveConnections } from './device.jsx'
import { SyncCenter } from './sync-center.jsx'
import { EmojiPicker } from './emoji.jsx'
import { Voice, VoiceNote } from './voice.jsx'
import { restoreInboxReceiver } from './receiver-sessions.js'
import {atReadingEnd,readPayload,roomPageRead,showUnread,watchReading} from './reading-coverage.mjs'
import {useChatWindow} from './chat-window.jsx'
import { DeviceContact } from './device-contact.jsx'
import { useDeviceHistory } from './device-history.jsx'
import { InlineTranslation, copyTranslation, useTranslationTasks } from './inline-translation.jsx'
import { WebSwitch, WebWorkbench } from './web-workbench.jsx'
import './chat.css'
import './web-workbench.css'
import {InboxBar,LiveBoard,UnifiedInbox,SendingBubble,useReadingPosition,useInboxKeys,intakeStamp} from './live-inbox.jsx'
import {privateSearchTerm} from './unified-feed.mjs'
import {useWaitingReplies} from './waiting-replies.jsx'
import {GroupReplyActions} from './group-reply-actions.jsx'
import './live-inbox.css'
import './direct-thread.css'
import {receptionState,syncingHistory,waitingForArchive} from './reception-state.mjs'

const fields = {job:[Briefcase,'职业'],city:[MapPin,'所在城市'],years:[TrendUp,'投资年限']}

function ChatAvatar({contact,extra={},notify,label,thumbnail=false}) {
  const [portrait,setPortrait]=useState(null)
  const photoCurrent=contact.version===extra.photoVersion
  const visible=photoCurrent&&contact.hasPhoto&&extra.photo?{...contact,avatar:extra.photo}:contact
  if(!visible.avatar&&!contact.hasPhoto)return <Avatar contact={visible}/>
  async function show(){
    try{
      const photo=await portraitOf(contact)
      const src=photo||contact.avatar
      if(!src)throw Error('头像已移除，请刷新会话。')
      setPortrait({src,version:contact.version,id:photo?contact.id:null})
    }catch(e){setPortrait(null);notify(e.message)}
  }
  return <>
    <button class="chat-portrait" aria-label={label} onClick={show}>
      {contact.hasPhoto&&(thumbnail||!photoCurrent||!extra.photo)?<RowPortrait key={portraitKey(contact)} contact={contact}/>:<Avatar contact={visible}/>}
    </button>
    {portrait&&portrait.version===contact.version&&<Photo title={contact.name+' · '+privateLabel(contact.role)+' '+contact.account}
      src={portrait.src} id={portrait.id} alt={contact.unlinked?'待关联会话头像':'客户头像'} onReload={show} close={()=>setPortrait(null)}/>}
  </>
}

function Profile({contact, decide, busy, locate, close, go,extra,revision,notify,schedule}) {
  const {result,field,label,suggestion,evidenceTime,answer} = contact
  return <aside class="details">
    <header class="chat-bar"><h2>客户资料</h2>
      <button class="link" onClick={()=>go('customers',{customerId:contact.id})}>查看主档</button>
      <button class="icon" aria-label="关闭资料" onClick={close}><X/></button>
    </header>
    <div class="identity">
      <ChatAvatar {...{contact,extra,notify}} label="查看客户头像"/>
      <div>
        <h2>{contact.name}</h2>
        {contact.group && <p><Users/>{contact.group}</p>}
      </div>
    </div>
    {field && <section class="decision">
      {result ? <>
        <h3><Check/>{result==='accept' ? '已更新' : '已保留原值'}</h3>
        <p>{label} · {contact[field]||'未填写'}</p>
        {contact.canUndo===false ? <small>资料已有后续修改，无法撤销</small> :
          <button class="btn" disabled={busy} onClick={()=>decide('undo')}><Undo/>撤销核对</button>}
      </> : <>
        <h3><CircleAlert/>{label}待核对</h3>
        <div class="comparison">
          <div><small>当前资料</small>{contact[field]||'未填写'}</div><ArrowRight/>
          <div><small>客户提到</small>{suggestion}</div>
        </div>
        <button class="link source-link" onClick={locate} disabled={busy}>
          <span><MessageIcon/>定位原文 · {evidenceTime}</span>
          <q>{answer[0]}</q>
          {contact.evidenceChange&&<small>{changeLabel({change:contact.evidenceChange,preserved:true})}</small>}
        </button>
        <div class="actions">
          <button class="btn" disabled={busy} onClick={()=>decide('keep')}>保留原值</button>
          <button class="btn primary" disabled={busy||!!contact.evidenceChange} onClick={()=>decide('accept')}>确认更新</button>
        </div>
      </>}
    </section>}
    <dl>{Object.entries(fields).map(([key,[Icon,name]])=>
      <div key={key}><dt><Icon/>{name}</dt><dd>{contact[key]||'未填写'}</dd></div>)}
      {extra.age&&<div><dt><User/>年龄</dt><dd>{extra.age}</dd></div>}
      {extra.investor&&<div><dt><TrendUp/>是否股民</dt><dd>{extra.investor}</dd></div>}
    </dl>
    <CustomerLinks {...{contact,go,revision,schedule}} facts={extra.facts}/>
  </aside>
}

function CustomerLinks({contact:{threadId,id:customerId,phone,account},go,revision,facts,schedule}) {
  const [data,setData]=useState(null)
  const [error,setError]=useState('')
  useEffect(()=>{
    let live=true
    call('workspace.summary',{threadId,customerId,account}).then(result=>{
      if(live){setData(result);setError('')}
    }).catch(e=>{if(live){setData(null);setError(e.message)}})
    return ()=>{live=false}
  },[threadId,customerId,account,revision])
  const {profile,group,entry,task}=data||{}
  const link=(title,info,page,target)=><button aria-label={title} onClick={()=>go(page,{customerId,...target})}>
    <span>{title}<ArrowRight/></span><small>{info}</small>
  </button>
  return <section class="chat-summary">
    {link('客户中心',[phone,profile?.phase,profile?.rating,profile?.owner].filter(Boolean).join(' · ')||'查看完整档案','customers')}
    {facts>0&&link('核对补档建议',facts+' 项待核对 · 仅补客户主档空白','enrich',{threadId,account})}
    {error&&<small role="alert">{error}</small>}
    {data&&<>
      {group?link('最近群关系',group.name+' · '+(group.active?'在群':'已离群'),'groups',{groupId:group.id,tab:'members'}):
        <small>暂无已关联的群记录</small>}
      {link('业务记录',entry?[entry.kind,entry.title,entry.status].join(' · '):'暂无业务','business',entry&&{entryId:entry.id})}
      {link('跟进任务',task?[task.due||'未定日期',task.title].join(' · '):'暂无待跟进事项','tasks')}
      {schedule&&<button type="button" disabled={data.customerId!==customerId} onClick={schedule}>
        <span>安排跟进<CalendarCheck/></span>
      </button>}
    </>}
  </section>
}

const pageSize = 60

const lookups={contacts:'联系人',cards:'核对名片',drafts:'待处理草稿',copies:'冲突副本',messages:'消息',files:'附件',new:'新建会话'}

function Invitation() {
  const field=useRef()
  const [state,setState]=useState('')
  async function copy(){
    try{await navigator.clipboard.writeText(field.current.value);setState('已复制邀请文案。')}
    catch{field.current?.select();setState('无法访问剪贴板，请手动复制所选文字。')}
  }
  return <details class="chat-invite">
    <summary>邀请好友</summary>
    <small>仅复制文字，不会访问链接或发送邀请。</small>
    <input class="control" aria-label="邀请文案" readOnly ref={field} value="来 WhatsApp 和我聊天：https://www.whatsapp.com/download"/>
    <button class="link" onClick={copy}>复制邀请文案</button> <small role="status">{state}</small>
  </details>
}

function ContactCards({codes,seat,busy,open,error,warn,connections}) {
  const [account,select]=useState(codes.includes(seat)?seat:codes[0]||'')
  const [source,setSource]=useState(null)
  const device=connections?.rows.find(r=>r.role==='assistant'&&r.account===account)
  const scope=bookScope(device)
  const [reading,setReading]=useState(false)
  const [matches,setMatches]=useState(null)
  const [query,search]=useState('')
  const [kind,setKind]=useState('')
  const [offset,setOffset]=useState(0)
  const list=useRef()
  const reset=()=>{setOffset(0);search('');setKind('');warn('')}
  const receive=next=>{reset();setSource(next);setMatches(null)}
  useLayoutEffect(()=>{
    if(source?.scope&&source.scope!==scope)receive(null)
  },[scope,source])
  async function load(file){
    if(!file)return
    setReading(true);receive(null)
    try{
      const data=await readVcard(file)
      setSource({...data,filename:file.name})
    }catch(e){warn(e.message)}finally{setReading(false)}
  }
  useEffect(()=>{
    if(!source||!account)return
    let live=true
    const phones=[...new Set(source.rows.map(row=>row.phone).filter(Boolean))]
    call('workspace.cards',{account,phones}).then(rows=>{
      if(live)setMatches({account,source,data:new Map(rows.map(row=>[row.phone,row]))})
    }).catch(e=>{if(live)warn(e.message)})
    return ()=>{live=false}
  },[source,account])
  useLayoutEffect(()=>{if(list.current)list.current.scrollTop=0},[query,kind,account,offset,source])
  const data=matches?.source===source&&matches.account===account?matches.data:null
  const q=query.trim().toLowerCase()
  const rows=data&&source.rows.filter(row=>{
    const hit=data.get(row.phone)
    if(kind==='duplicate'&&row.count<2||kind==='single'&&row.count!==1||kind==='invalid'&&row.phone||
      kind==='linked'&&!hit||kind==='missing'&&(hit||!row.phone))return false
    return !q||[row.name,row.pushname,row.phone,row.raw,row.uid,hit?.name].some(value=>value?.toLowerCase().includes(q))
  })
  return <>
    {!source&&<small>按完整号码核对手机通讯录。核对不会改写客户、会话或独立号码，关闭后清空名片。</small>}
    <div class="chat-book-search">
      <select class="control" aria-label="名片所属助理" disabled={busy||reading} value={account}
        onChange={e=>{reset();select(e.currentTarget.value)}}>
        {codes.map(code=><option key={code} value={code}>助理 {code}</option>)}
      </select>
      {trial?<button class="btn" disabled={busy||reading} onClick={()=>load(new File([
        [['Vikram Rao','+1 (202) 555-0101'],['Vikram','+12025550101'],['小林','0961234567'],['未填写','']]
          .map(([name,tel])=>'BEGIN:VCARD\nVERSION:3.0\nFN:'+name+'\nTEL:'+tel+'\nEND:VCARD').join('\n')
      ],'示例联系人.vcf'))}>载入示例名片</button>:
      <label class="btn chat-card-input"><FileUp/>选择 VCF 文件<input type="file" aria-label="选择 VCF 文件" accept=".vcf,.vcard,text/vcard,text/x-vcard"
          disabled={busy||reading} onChange={e=>{const file=e.currentTarget.files[0];e.currentTarget.value='';load(file)}}/></label>}
      {!reading&&connections&&account&&!backupDevice(device)&&<DeviceBook row={device} account={account} disabled={busy} receive={receive} warn={warn}/>}
      {source&&<>
        <button class="link" disabled={busy} onClick={()=>{warn('');setSource({...source})}}>重新核对</button>
        <button class="link" disabled={busy} onClick={()=>receive(null)}>清除结果</button>
      </>}
    </div>
    {!account&&<small>请先在账号管理添加普通助理。</small>}
    {!source&&!reading&&<small>{trial?'网页仅使用虚构名片。桌面工作区可选择手机导出的 VCF 文件。':'在手机通讯录中导出 vCard。最多 4 MiB、10,000 条号码，仅使用获准核对的名片。'}</small>}
    {source&&<div class="chat-book-info"><span>{source.filename} · {source.cards} 张名片</span>
      {data&&<span>匹配 {data.size} 位客户 · 显示 {rows.length} 条</span>}</div>}
    {source?.truncated&&<small role="status">本次通讯录超出读取上限，仅显示部分联系人。可在手机上分批导出 VCF 文件核对其余号码。</small>}
    {(reading||source&&account&&!data&&!error)&&<small role="status">正在核对名片…</small>}
    {data&&<>
      <div class="chat-book-search">
        <label class="find"><Search/><SearchInput type="search" aria-label="搜索名片" value={query} placeholder="姓名、号码或名片标识"
          onInput={e=>{search(e.currentTarget.value);setOffset(0)}}/></label>
        <select class="control" aria-label="名片核对结果" value={kind} onChange={e=>{setKind(e.currentTarget.value);setOffset(0)}}>
          <option value="">全部名片</option><option value="duplicate">重复号码</option><option value="single">无重复</option>
          <option value="linked">已匹配客户</option><option value="missing">未匹配客户</option><option value="invalid">号码需核对</option>
        </select>
      </div>
      <div class="chat-book-list book-cards" aria-live="polite" ref={list}>
        {!rows.length&&<p class="empty">没有匹配的名片</p>}
        {rows.slice(offset,offset+40).map((row,i)=>{
          const hit=data.get(row.phone)
          return <article key={offset+i}>
            <Avatar contact={row}/>
            <div>
              <div class="chat-book-title"><strong>{row.name}</strong>
                {row.count>1&&<span>重复 {row.count} 条</span>}
                <span class={hit?'book-linked':'book-missing'}>{hit?'已匹配客户':row.phone?'未匹配客户':'号码需核对'}</span>
              </div>
              {source.scope?<small><bdi>{row.phone}</bdi>{row.pushname&&row.pushname!==row.name&&' · 昵称 '+row.pushname}</small>:
                <small>原号 {row.raw||'未提供'}{row.phone&&' · 规范号码 '+row.phone}</small>}
              <small>名片 #{row.card}{row.uid&&' · '+row.uid}</small>
              {hit&&<small>#{hit.customerId} · {hit.name} · {hit.checkedPhone||'未人工核实'} · {hit.threadId?'会话 #'+hit.threadId:'该助理暂无会话'}</small>}
            </div>
            <div>{hit&&<>{(hit.threadId>0||source.scope)&&
              <button class="btn" disabled={busy} onClick={()=>open(hit)}>{hit.threadId?'打开会话':'新建会话'}</button>}
              <button class="link" disabled={busy} onClick={()=>open(hit,true)}>客户档案</button>
            </>}</div>
          </article>
        })}
      </div>
      <Pager offset={offset} limit={40} total={rows.length} onChange={setOffset}/>
    </>}
  </>
}


function Directory({accounts,seat,close,go,enter,connections,activeDraft,direct}) {
  const codes=accounts.filter(a=>a.name.startsWith('助理 ')).map(a=>a.name.slice(3))
  const [filter,setFilter]=useState({view:'contacts',query:'',account:seat,offset:0})
  const [page,setPage]=useState(null)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [file,setFile]=useState(null)
  const [recipient,select]=useState(null)
  const {view,account,query,offset}=filter
  const creating=view==='new'
  const exact=creating&&filter.exact
  const history=view==='messages'||view==='files'
  const ready=page?.filter===filter
  const current=page&&page.filter.account===account&&page.filter.view===view&&!!page.filter.exact===!!exact&&(!exact||query.trim())?page:null
  const results=useRef()
  const mounted=useRef(true)
  function change(patch){setFilter({...filter,offset:0,...patch})}
  useLayoutEffect(()=>{
    function discard(){mounted.current=false;setFile(null);select(null)}
    window.addEventListener('nexus-lock',discard)
    return ()=>{mounted.current=false;window.removeEventListener('nexus-lock',discard)}
  },[])
  useLayoutEffect(()=>{
    let live=true
    setError('')
    if(view==='cards')return
    if(creating&&(!account||(exact&&!query.trim())))return
    const timer=setTimeout(()=>call('workspace.directory',filter).then(result=>{
      if(live){results.current.scrollTop=0;setPage({...result,filter})}
    }).catch(e=>{if(live){setPage(null);setError(e.message)}}),query?180:0)
    return ()=>{live=false;clearTimeout(timer)}
  },[filter])
  function selectView(next) {
    if(next===view)return
    if(next!=='contacts'&&next!=='new')setFile(null)
    setFilter({view:next,query:'',offset:0,account:next==='new'&&!codes.includes(account)?'':account})
  }
  function chooseFile(e){
    const item=e.currentTarget.files[0]
    e.currentTarget.value=''
    if(!item)return
    setFile(null);setError('')
    if(!item.size||item.size>8388608)return setError('请选择不超过 8 MiB 的非空文档。')
    if(!/\.(pdf|txt|xlsx)$/i.test(item.name))return setError('请选择 PDF、TXT 或 XLSX 文档。')
    setFile(item)
  }
  async function stage(){
    if(busy)return
    setBusy(true);setError('')
    try {
      const {threadId,customerId,account,version,phone,lastId,generation}=recipient
      const proof={customerId,account,version,phone,lastId,generation}
      const document={filename:file.name,data:await fileBase64(file)}
      if(!mounted.current)return
      if(threadId&&activeDraft.current?.threadId===threadId)await activeDraft.current.check()
      if(!mounted.current)return
      const target=threadId
        ? await call('workspace.attachDraft',{...proof,threadId,...document,expectedDraft:'',expectedFile:''})
        : await call('workspace.start',{...proof,document})
      if(mounted.current)enter({...recipient,threadId:threadId||target.threadId,withDocument:true})
    } catch(e){if(mounted.current)setError(e.message)}
    finally{if(mounted.current)setBusy(false)}
  }
  const cancel=()=>{if(!busy){select(null);setError('')}}
  async function open(row,profileOnly=false) {
    if(busy)return
    setBusy(true);setError('')
    try {
      const {threadId,account,customerId,version}=row
      if(view==='cards'){
        const [fresh]=await call('workspace.cards',{account,phones:[row.phone]})
        if(!mounted.current)return
        if(fresh?.customerId!==customerId||fresh.version!==version||fresh.threadId!==threadId)
          throw Error('客户资料或会话已变化，请重新核对名片。')
        if(profileOnly)return jump('customers',{customerId})
      }
      // Recheck the profile and seat before opening even if the app still has a cached snapshot.
      const result=threadId
        ? await call('workspace.snapshot',{threadId,account,limit:1,contactsOnly:true})
        : await call('workspace.start',{customerId,account,version})
      if(threadId&&(result.contacts[0]?.id!==customerId||result.contacts[0].version!==version))
        throw Error('客户资料或会话已变化，请刷新通讯录后重新核对。')
      if(mounted.current)enter({...row,threadId:threadId||result.threadId})
    } catch(e){if(mounted.current)setError(e.message)}
    finally{if(mounted.current)setBusy(false)}
  }
  const jump=(key,target)=>{close();go(key,target)}
  return <Modal title="助理通讯录" close={close} wide>
    <div class="chat-book">
      {recipient&&<Modal title="核对文档收件人" close={cancel}>
        <div class="chat-document-review">
          <div class="chat-book-title"><span>助理 {recipient.account}</span><ArrowRight/><strong>{recipient.name}</strong></div>
          <bdi>{recipient.phone} · #{recipient.customerId}</bdi>
          <div class="book-confirm"><FileUp/><div>{file.name}<small>{Math.ceil(file.size/1024)} KiB</small></div></div>
          <small>{trial?'仅使用合成资料，云端暂存草稿。':'只加入这个会话的空白草稿。回到私聊后再点击发送。'}</small>
          {error&&<p role="alert">{error}</p>}
          <div class="form-actions">
            <button class="btn" disabled={busy} onClick={cancel}>重新选择</button>
            <button class="btn primary" disabled={busy} onClick={stage}>{busy?'正在保存…':'加入草稿并打开会话'}</button>
          </div>
        </div>
      </Modal>}
      <div class="chat-book-tabs">
        {Object.entries(lookups).map(([key,title])=><button class="link" key={key} aria-pressed={key===view}
          onClick={()=>selectView(key)} disabled={busy}>{title}</button>)}
      </div>
      {!recipient&&error&&<p role="alert">{error}</p>}
      {view==='cards'?<ContactCards {...{codes,seat:account,busy,open,error,warn:setError,connections}}/>:<>
      <div class="chat-book-search">
        <select class="control" aria-label="通讯录助理" value={account} disabled={busy} onChange={e=>change({account:e.currentTarget.value})}>
          <option value="">{creating?'请选择助理':'全部助理'}</option>
          {codes.map(code=><option key={code} value={code}>助理 {code}</option>)}
          {account&&!codes.includes(account)&&<option value={account}>助理 {account}（历史）</option>}
        </select>
        <label class="find"><Search/><SearchInput type="search" aria-label="查找通讯录" maxLength={240} value={query}
          disabled={busy} placeholder={exact?'含区号的完整号码':history?'原文、译文、文件名、来源编号、客户或号码':view==='drafts'?'草稿内容、文件名、客户或号码':'姓名、原始号码、群名或 #客户编号'}
          onInput={e=>change({query:e.currentTarget.value})}/></label>
        <button class="link" onClick={()=>change({offset})} disabled={busy}>刷新</button>
        {!direct&&(creating||view==='contacts')&&<label class="btn chat-card-input" title="PDF、TXT 或 XLSX，最多 8 MiB"><FileUp/>{file?'更换文档':'选择文档'}
          <input type="file" aria-label="选择文档" accept=".pdf,.txt,.xlsx" disabled={busy} onChange={chooseFile}/>
        </label>}
      </div>
      {file&&<div class="book-confirm">
        <FileUp/><div><strong>{file.name}</strong><small>{Math.ceil(file.size/1024)} KiB · 请选择收件人，仅加入空白草稿</small></div>
        <button class="link" onClick={()=>setFile(null)}>移除文档</button>
      </div>}
      {creating?<div class="chat-book-filter">
        <label><input type="checkbox" checked={!!exact} onChange={e=>change({exact:e.currentTarget.checked})}/>按完整号码查找，包含已有会话</label>
      </div>:<div class="chat-book-filter">
        <label><input type="checkbox" checked={!!filter.shared} onChange={e=>change({shared:e.currentTarget.checked})}/>多助理同客</label>
        {history&&<>
          <label><input type="checkbox" checked={!!filter.star} onChange={e=>change({star:e.currentTarget.checked})}/>星标</label>
          <label><input type="checkbox" checked={!!filter.pin} onChange={e=>change({pin:e.currentTarget.checked})}/>置顶</label>
          <select class="control" aria-label="消息方向" value={filter.direction||''} onChange={e=>change({direction:e.currentTarget.value})}>
            <option value="">全部方向</option><option value="incoming">客户来信</option><option value="outgoing">助理回复</option>
          </select>
          <select class="control" aria-label="消息来源" value={filter.source||''} onChange={e=>change({source:e.currentTarget.value})}>
            <option value="">全部来源</option><option value="import">有来源记录</option><option value="local">无来源记录</option>
          </select>
          <input class="control" type="date" aria-label="开始日期" value={filter.from||''} onChange={e=>change({from:e.currentTarget.value})}/>
          至<input class="control" type="date" aria-label="截止日期" value={filter.to||''} onChange={e=>change({to:e.currentTarget.value})}/>
        </>}
      </div>}
      <div class="chat-book-info">
        <span>{exact?'核对带 + 和不带 + 的在档号码，不读取独立手机号登记':creating?'仅列出与该助理尚无会话的在档客户':history?'定位原文及上下文，保留未读状态':view==='copies'?'进入对应会话，点击“找回草稿副本”':view==='drafts'?'每份草稿仅供对应助理核对':'同一客户按助理分列'}{current?' · '+current.total+' 条':''}</span>
        <button class="link" disabled={busy} onClick={()=>jump('enrich',{tab:'pending',account})}>查看待关联的私聊<ArrowRight/></button>
      </div>
      <div ref={results} class="chat-book-list" aria-live="polite" aria-busy={!ready&&!error} inert={!ready&&!!current}>
        {creating&&!account?<p class="empty">请选择助理，再从已有档案中选择客户。</p>:exact&&!query.trim()?<p class="empty">请输入含区号的完整号码。</p>:!current&&!error?<p class="empty">正在查找…</p>:
          current?.total===0?<p class="empty">{view==='drafts'?'暂无待处理的草稿':'没有匹配的记录'}</p>:null}
        {current?.rows.map(row=><article key={view==='copies'?row.external:row.threadId+'/'+row.customerId+'/'+row.messageId}>
          {row.threadId>0&&!history&&view!=='copies'?<ChatAvatar thumbnail key={row.account+'/'+row.version}
            contact={{...row,id:row.customerId,avatar:avatarUrl(row.avatar)}} label={'查看'+row.name+'的头像'} notify={setError}/>:
            <Avatar contact={{name:row.name,avatar:avatarUrl(row.avatar)}}/>}
          <div>
            <div class="chat-book-title"><strong>{row.name}</strong><span data-account={row.account}>助理 {row.account}</span>
              {row.readOnly&&<span>仅查看</span>}{row.accounts>1&&<span>{row.accounts} 位助理</span>}
              {row.hasDraft&&(view==='contacts'||file)&&<span>有草稿</span>}
              {file&&row.unread&&<span>有未读</span>}
            </div>
            <small>#{row.customerId} · {row.phone||'无号码'}{row.checkedPhone&&' · '+row.checkedPhone}
              {row.rawPhone&&row.rawPhone!==row.phone&&' · 原号 '+row.rawPhone}{row.group&&' · '+row.group}</small>
            {history&&<small>{row.stamp} · {row.outgoing?'回复':'来信'}{row.external&&' · '+row.external}</small>}
            {view==='copies'&&<small>{row.stamp}</small>}
            {row.filename&&<b><FileUp/>{row.filename}</b>}
            {row.text&&<p>{row.text}</p>}{row.translation&&<p>{row.translation}</p>}
          </div>
          <div>
            {file?<button class="btn" disabled={busy||row.readOnly||row.hasDraft||row.unread||!row.phone}
              onClick={()=>{setError('');select(row)}}>选为收件人</button>:<button class="btn" disabled={busy} onClick={()=>open(row)}>
              {creating&&!row.threadId?'建立会话':history?'定位原文':view==='drafts'?'核对草稿':'打开会话'}
            </button>}
            <button class="link" disabled={busy} onClick={()=>jump('customers',{customerId:row.customerId})}>客户档案</button>
          </div>
        </article>)}
      </div>
      {current&&(current.total>40||current.filter.offset>0)&&<div inert={!ready}>
        <Pager limit={40} offset={current.filter.offset} total={current.total} onChange={offset=>change({offset})}/>
      </div>}
      {view==='contacts'&&<Invitation/>}
      </>}
    </div>
  </Modal>
}

// Keep Workspace.DeliveryLabel and Assistant.RoomDelivery semantics intact.
// A single group participant receipt never warrants the aggregate double check.
const receiptStates=new Map([
  ['等待平台确认',['pending',Clock]],
  ['已提交 · 待回执',['pending',Clock]],
  ['服务器已接收',['sent',SingleCheck,'平台服务器已接收，尚未确认送达']],
  ['已送达',['delivered',DoubleCheck]],
  ['已读',['read',DoubleCheck]],
  ['已播放',['played',Mic]],
  ['已有成员收到',['member-delivered',Users,'至少一位群成员收到，尚未确认全员收到']],
  ['已有成员已读',['member-read',Users,'至少一位群成员已读，尚未确认全员已读']],
  ['平台报告失败',['failed',CircleAlert]],
  ['已同步 · 无回执',['unknown',CircleQuestion,'消息已同步，平台未提供送达或已读状态']],
  ['手机核对，非平台回执',['manual',Smartphone]]
])

function Receipt({delivery,compact=false}) {
  const [state,Icon,hint]=receiptStates.get(delivery)||[]
  if(compact&&!Icon)return null
  return <span class="chat-receipt" data-state={state} title={hint||delivery}
    role={compact?'img':null} aria-label={compact?delivery:null} aria-description={compact?hint:null}>
    {Icon&&<Icon/>}{!compact&&(delivery||'无平台回执')}
  </span>
}

function changeLabel({change,preserved}){
  if(!change)return ''
  return (change==='edit'?'已编辑':'已撤回')+(preserved?' · 保留证据原文':'')
}

function Preview({row,translated,peer='客户',draft=row.hasDraft}) {
  if(draft&&row.draftPreview!=null){
    const text=row.draftPreview.replace(/\s+/g,' ').trim()||'未发送'
    const latest=row.preview&&!row.change?'\n'+(row.outgoing?'我':peer)+'：'+row.preview:''
    return <small title={'草稿：'+text+latest}><b class="draft-label">草稿</b><bdi dir="auto">{text}</bdi></small>
  }
  return <small title={translated?'原文：'+row.preview:row.preview}>
    {draft&&<b class="draft-label">草稿</b>}
    {row.outgoing?<>{row.change!=='revoke'&&<Receipt delivery={row.delivery} compact/>}我：</>:row.preview&&peer+'：'}
    {(row.preserved||row.change==='edit')&&changeLabel(row)+' · '}
    {translated||plainMessage(row.preview||'')||(draft?'未发送':row.directoryOnly||!row.lastId&&row.last?'等待同步消息':'暂无消息')}
  </small>
}

const categories=['','进群','未进群','待关联','入金','开户','报名','跟票']
const pendingSize=50

function InboxTime({stamp}) {
  if(!stamp)return null
  const today=new Date(),date=new Date(stamp.slice(0,10)+'T12:00:00')
  let label=stamp.slice(11,16)
  if(date.toDateString()!==today.toDateString()){
    const sameYear=date.getFullYear()===today.getFullYear()
    today.setDate(today.getDate()-1)
    label=date.toDateString()===today.toDateString()?'昨天':stamp.slice(sameYear?5:2,10).replaceAll('-','/')
  }
  return <time title={stamp} dateTime={stamp.replace(' ','T')}>{label}</time>
}

// Each source has its own cursor. Advance only past rows actually shown.
async function inbox(params,base,[start,unlinked,local=0]) {
  const {category,query,account,unreadOnly,listId,draftOnly,draftPreview,replyOnly,pending,role='assistant'}=params
  const waiting=category==='待关联'
  const linked=params.pinnedOnly&&!params.privateFlags||listId||pending||(category&&!waiting)
  const [threads,unmatched,notes]=await Promise.all([
    waiting?{contacts:[],total:0}:
      call('workspace.snapshot',{...params,offset:start,limit:pageSize,inboxPage:true}).then(data=>({
        more:data.more,contacts:data.contacts.map(c=>({...c,avatar:avatarUrl(c.avatar)}))
      })),
    linked||!params.recentFirst&&!(base.waitingCount||base.directoryOnlyCount||base.connected)?null:call('assistant.coverage',{kind:'inbox',role,account,query,phoneArchive:params.phoneArchive,
      privateFlags:params.privateFlags,pinFirst:params.pinFirst,pinnedOnly:params.pinnedOnly,markedToo:params.markedToo,offset:unlinked,unreadOnly,draftOnly,draftPreview,replyOnly}),
    params.includeLocal?call('assistant.rooms',{role,account,allAccounts:!account,query,filter:draftOnly?'draft':unreadOnly?'unread':'',draftPreview,offset:local}):null
  ])
  const rows=[],queued=unmatched?.rows||[]
  let i=0,j=0,k=0
  while(rows.length<pageSize){
    const c=threads.contacts[i],p=queued[j],note=notes?.rooms[k]
    // Do not consume older threads until the next pending page is available.
    if(!p&&unlinked+j<unmatched?.total)break
    // Local records are permanently distinct from an online recipient, even with the same name.
    if(note&&(!params.pinFirst||!c?.pinned&&!p?.pinned)&&(params.recentFirst||!c?.pinned)&&(!c||note.last>c.last)&&(!p||note.last>p.last)){
      rows.push({...note,local:true})
      k++
      continue
    }
    if(!c&&!p)break
    if(c&&(!p||(params.pinFirst&&!!c.pinned!==!!p.pinned?c.pinned:
      (!params.recentFirst&&c.pinned)||c.last>p.last||c.last===p.last&&(c.sourceId||0)>=(p.lastPendingId||0)))){rows.push(c);i++}
    else{
      rows.push({...p,role,unlinked:true,name:p.phone,outgoing:p.outgoingLast})
      if(++j===queued.length&&unlinked+j<unmatched.total)break
    }
  }
  const next=[start+i,unlinked+j,local+k]
  return {params,rows,next,accounts:notes?.accounts,more:notes?.more||k<notes?.rooms.length||threads.more||i<(threads.total??threads.contacts.length)||next[1]<unmatched?.total}
}

const allChats={query:'',category:'',kind:'',listId:0,draftOnly:false,onlyUnread:false,offset:0}

function SyncSummary({role,account,connections,login,notify,go,expandScope}) {
  const [open,setOpen]=useState(false)
  const matches=r=>r.role===role&&(!account||r.account===account)
  const rows=connections.rows.filter(matches),errors=connections.errors.filter(matches)
  const health=receptionState({rows,errors})
  const limited=rows.some(r=>r.archiveLimited)
  const scheduled=rows.some(r=>r.historySync==='scheduled')
  const history=rows.some(r=>syncingHistory(r)||r.recovering)
  const label=errors.length?'有连接已停止':health.alert?health.label:
    history?'正在同步历史':scheduled?'历史待补收':limited?'接收中 · 后台核对归档':!rows.length?'登录 WhatsApp':rows.length===1?privateLabel(role)+' '+rows[0].account+' 已连接':rows.length+' 个'+privateLabel(role)+'已连接'
  const added=rows.reduce((n,r)=>n+r.added+(r.transport==='device'||r.phase==='waiting'?0:r.linked+r.pending),0)
  const discovered=rows.reduce((n,r)=>n+(r.directoryCount||0),0)
  const count=!added&&discovered?discovered+' 个会话':'新增 '+added+' 条'
  const connect=()=>{setOpen(false);login()}
  return <>
    <button class="chat-sync" data-issue={health.alert}
      onClick={rows.length||errors.length?()=>setOpen(true):connect}>
      <Radio/><span>{label}</span><small>{rows.length?count:'同步私聊'}</small><ArrowRight/>
    </button>
    {open&&<Modal title="WhatsApp 同步状态" wide close={()=>setOpen(false)}>
      <ActiveConnections inChat connections={{rows,errors}} notify={notify} expandScope={item=>{setOpen(false);expandScope(item)}} go={(...args)=>{setOpen(false);go(...args)}}/>
      {!rows.length&&<p>当前没有在线{privateLabel(role)}。</p>}
      <div class="form-actions">
        {(!account||!rows.length)&&<button class="btn" onClick={connect}>登录 WhatsApp 并同步私聊</button>}
        <button class="btn primary" onClick={()=>setOpen(false)}>返回会话</button>
      </div>
    </Modal>}
  </>
}

const privateLabel=role=>role==='third'?'三方':'助理'
function People({direct,role,firstPage,pendingReplies,login,expandScope,connections,demo,target,contacts,total,unreadCount,chatUnread,privateCounts=[],person,openChat,unlinked,openWaiting,notify,accounts,go,choose,account,setAccount,directory,translate,translation,listView,refresh}) {
  const pane = useRef()
  // Remember only view controls for this unlocked tab. Re-read messages on return.
  const saved=listView.current.role===role&&listView.current.account===account?listView.current:{}
  const [view,setView]=useState(saved.view||allChats)
  const {query,category,kind,listId,draftOnly,onlyUnread,offset}=view
  const change=patch=>setView({...view,offset:0,...patch})
  const [lists,setLists]=useState([])
  const [filter,setFilter]=useState(!!saved.filter)
  const [matches,setMatches] = useState(null)
  const [menu,setMenu]=useState(null)
  const label=privateLabel(role)
  const counters=privateCounts.filter(row=>row.role===role&&(!account||account===row.account))
  const waitingCount=counters.reduce((n,row)=>n+row.waiting,0)
  const directoryOnlyCount=counters.reduce((n,row)=>n+row.directory,0)
  const shownUnread=account||role==='third'?counters.reduce((n,row)=>n+row.unread,0):chatUnread?.[role]??unreadCount
  const canPin=!direct&&menu&&accounts.some(a=>a.name===label+' '+menu.contact.account)
  const cursors=useRef(saved.cursors||[[0,0]])
  const restore=useRef(saved.top||0)
  // Both the device login and the account manager can deep-link a mailbox.
  // Discard the previous page and search only for a new explicit link.
  const mailbox=target?.role===role&&(target.synced||target.account)
  const intake=intakeStamp(connections,role,account)
  useLayoutEffect(()=>{
    if(mailbox&&listView.current.target!==target){
      setView(allChats);setFilter(false);setMenu(null)
      cursors.current=[[0,0]];restore.current=0
    }
  },[target])
  const waiting=category==='待关联'
  const params=useMemo(()=>({role,query:privateSearchTerm(query),category,account,listId,draftOnly,unreadOnly:onlyUnread,
    replyOnly:kind==='reply',pending:kind==='review',page:offset}),[role,query,category,account,listId,draftOnly,onlyUnread,kind,offset])
  function selectCategory(value){
    change(value==='待关联'?{...allChats,category:value,query}:{category:value})
  }
  useEffect(()=>{
    if(person&&waiting&&!unlinked)selectCategory('')
  },[person])
  useEffect(()=>{
    if(filter||listId)call('assistant.lists').then(setLists).catch(e=>notify(e.message))
  },[filter,listId,contacts])
  useLayoutEffect(()=>{
    listView.current={target,role,account,view,filter,cursors:cursors.current,top:pane.current.scrollTop}
  },[target,account,view,filter])
  useLayoutEffect(()=>{
    let live=true
    const timer=setTimeout(()=>inbox(params,{contacts,total,waitingCount,directoryOnlyCount,connected:intake!=='[]'},cursors.current[offset]).then(result=>{
      if(!live)return
      if(offset&&!result.rows.length)return change({})
      setMatches(result)
    }).catch(e=>{if(live)setMatches({params,rows:[],error:e.message})}),query?160:0)
    return ()=>{live=false;clearTimeout(timer)}
  },[params,contacts,total,waitingCount,directoryOnlyCount,intake])
  // Keep a same-mailbox page in place while a search settles. Only the
  // confirmed page can open a conversation or satisfy a queued Enter.
  const ready=matches?.params===params
  const result=matches&&matches.params.account===account&&matches.params.role===role&&matches.params.category===category?matches:null
  useEffect(()=>{
    if(ready&&mailbox&&target.account===account&&result.rows.length&&view===allChats)firstPage()
  },[target,account,result,ready])
  function actions(e,c) {
    if(c.unlinked)return
    e.preventDefault()
    const row=e.currentTarget.closest('.chat-person').querySelector('.person')
    row.focus({preventScroll:true})
    const rect=row.getBoundingClientRect()
    setMenu({contact:c,x:e.clientX||rect.left+12,y:e.clientY||rect.top+28})
  }
  async function pinRow() {
    const {threadId,account,id:customerId}=menu.contact
    setMenu(null)
    try {
      await call('assistant.message',{threadId,account,customerId,op:'pinThread'})
      await refresh()
    } catch(e) { notify(e.message) }
  }
  useLayoutEffect(()=>{
    if(!ready)return
    pane.current.scrollTop=restore.current
    restore.current=0
  },[ready])
  const {field,move}=useInboxKeys(ready&&!result.error,params)
  const portraits=useDevicePortraits(account,!demo&&connections?.rows,notify)
  const latestRows=useMemo(()=>new Map(contacts.map(c=>[c.threadId,c])),[contacts])
  return <aside class="people" ref={pane} onKeyDown={move} onScroll={e=>{listView.current.top=e.currentTarget.scrollTop}}>
    <div class="chat-filters-top">
    <header class="chat-bar"><button class="chat-switch" title="切换收件箱" onClick={choose}>会话<ChevronDown/></button>
      {role==='assistant'&&<button class="icon" title="助理通讯录 · 消息与附件" aria-label="助理通讯录" onClick={directory}><Users/></button>}
      <button class="icon" title="筛选会话" aria-label="筛选会话" aria-pressed={!!account||!!kind||!!listId||draftOnly} onClick={()=>setFilter(!filter)}><Sliders/></button>
      <button class="link" aria-pressed={onlyUnread} onClick={()=>change({category:waiting?'':category,onlyUnread:!onlyUnread})}>{onlyUnread?'查看全部':'未读 '+shownUnread}</button>
    </header>
    {!trial&&!demo&&!!(contacts.length||waitingCount||directoryOnlyCount)&&<SyncSummary {...{role,account,connections,login,notify,go,expandScope}}/>}
    <label class="find"><Search/><SearchInput type="search" {...field} maxLength={240} aria-label="搜索会话"
      placeholder={waiting?'搜索号码':'搜索姓名、号码或群名'} value={query} onInput={e=>change({query:e.currentTarget.value})}/></label>
    <div class="chat-categories" role="group" aria-label="私聊分类">
      {categories.map(key=><button key={key} aria-pressed={category===key} onClick={()=>selectCategory(key)}
        title={key==='待关联'?waitingCount+' 条消息待关联'+(directoryOnlyCount?'，另有 '+directoryOnlyCount+' 个会话等待同步消息':''):null}>
        {key||'全部'}{key==='待关联'&&(waitingCount>0||directoryOnlyCount>0)&&<span aria-hidden="true"/>}
      </button>)}
    </div>
    </div>
    {(filter||account||kind||listId||draftOnly)&&<div class="chat-filter">
      <select class="control" aria-label={label+'账号'} value={account} onChange={e=>{change({});setAccount(e.currentTarget.value)}}>
        <option value="">所有{label}</option>{accounts.filter(a=>a.name.startsWith(label+' ')).map(a=><option key={a.name} value={a.name.slice(3)}>{a.name}</option>)}
        {account&&!accounts.some(a=>a.name===label+' '+account)&&<option value={account}>{label} {account}（历史）</option>}
      </select>
      {!waiting&&<>
      <select class="control" aria-label="会话类别" value={kind} onChange={e=>change({kind:e.currentTarget.value})}>
        <option value="">全部会话</option><option value="reply">待回复</option><option value="review">待核对</option>
      </select>
      <select class="control" aria-label="自定义名单" value={String(listId)} onChange={e=>change({listId:Number(e.currentTarget.value)})}>
        <option value="0">全部名单</option>{lists.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
      <label><input type="checkbox" checked={draftOnly} onChange={e=>change({draftOnly:e.currentTarget.checked})}/>仅有草稿</label>
      {portraits.toggle}
      </>}
      <button class="link" onClick={()=>{setView(allChats);setAccount('');setFilter(false)}}>清除筛选</button>
    </div>}
    <div class="chat-matches" aria-busy={!ready} inert={!ready}>
    {result?.rows.map(saved=>{
      // Read acknowledgements and receipts arrive in the workspace snapshot
      // before the independent pending/filtered page has been merged.
      const current=!saved.unlinked&&latestRows.get(saved.threadId)
      const c=current&&current.account===saved.account&&current.id===saved.id?current:saved
      const translated=translation&&!c.hasDraft&&c.previewTranslation
      const selected=c.unlinked?unlinked?.phone===c.phone&&unlinked.account===c.account:c.threadId===person
      const button=<button class="person" title={c.name+' · '+label+' '+c.account} aria-current={selected?'true':null}
        aria-keyshortcuts={c.unlinked?null:'Shift+F10'} onContextMenu={e=>actions(e,c)}
        onKeyDown={e=>{if(!e.isComposing&&(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'))actions(e,c)}}
        onClick={()=>{if(ready)c.unlinked?openWaiting(c):openChat(c.threadId)}}>
        {(c.unlinked?c.portraitId>0:c.hasPhoto)?<RowPortrait key={portraitKey(c)} contact={c}/>:c.unlinked?waitingInitials(c.phone):<Avatar contact={c}/>}
        <span>
          <span class="chat-row-title">
            {c.pinned&&<span class="chat-pin" role="img" aria-label="已置顶"><Pin/></span>}
            <strong>{c.name}</strong>
            {!account&&<b data-account={c.account}><span>{label} </span>{c.account}</b>}
            {!c.unlinked&&<InboxTime stamp={c.last}/>}
          </span>
          {pendingReplies.some(t=>t.account===c.account&&(t.threadId?t.threadId===c.threadId&&t.customerId===c.id:t.phone===c.phone))?
            <small class="chat-submitting"><Clock/>发送中…</small>:
            <Preview row={c} translated={translated} peer={c.unlinked?'对方':'客户'}/>}
          {!!c.unlinked&&<small class="chat-unlinked">待关联{c.waiting>0&&` · ${c.waiting} 条`}<InboxTime stamp={c.last}/></small>}
        </span>
        {c.unread && <i aria-label={'未读 '+(c.unreadMessages||1)}>{c.unreadMessages||1}</i>}
      </button>
      return <div class="chat-person" key={c.unlinked?c.account+'/'+c.phone:c.threadId}>
        {c.unlinked?button:portraits.row(c,button)}
        {!c.unlinked&&<button class="icon chat-row-more" aria-haspopup="dialog" tabIndex={-1} aria-label={'会话操作 · '+c.name+' · '+label+' '+c.account}
          title="会话操作 · Shift+F10" onClick={e=>actions(e,c)}><ChevronDown/></button>}
        {!direct&&!c.hasDraft&&!!c.lastId&&c.preview&&c.change!=='revoke'&&<button class="icon chat-row-translate" data-translated={translated?'true':null} title={translated?'查看最新译文':'翻译最新消息'}
          aria-label={'翻译最新消息 · '+c.name+' · '+label+' '+c.account}
          onClick={()=>translate({contact:c,messageId:c.lastId,latest:true})}><Languages/></button>}
      </div>
    })}
    {!result?.rows.length&&<p class="empty" role="status">{!result?'正在查找…':result.error||
      (result.params.query?'没有匹配的会话':onlyUnread?'没有未读会话':waiting?'暂无待关联的私聊':'暂无会话')}</p>}
    </div>
    {menu&&<div class="chat-row-menu" style={{'--menu-x':menu.x+'px','--menu-y':menu.y+'px'}}>
      <Modal title={menu.contact.name+' · '+label+' '+menu.contact.account} close={()=>setMenu(null)}>
        {canPin&&<button class="row" autoFocus onClick={pinRow}><Pin/>{menu.contact.pinned?'取消置顶会话':'置顶会话'}</button>}
        <button class="row" autoFocus={!canPin} onClick={()=>{setMenu(null);openChat(menu.contact.threadId)}}><MessageIcon/>打开会话</button>
        <button class="row" onClick={()=>{setMenu(null);go('customers',{customerId:menu.contact.id})}}><Contacts/>客户档案</button>
      </Modal>
    </div>}
    <footer>
      {result?.params.page>0 && <button class="link" disabled={!ready} onClick={()=>change({offset:offset-1})}>上一页</button>}
      {result?.more && <button class="link" disabled={!ready} onClick={()=>{cursors.current[offset+1]=result.next;change({offset:offset+1})}}>下一页</button>}
      {role==='assistant'&&<button class="link" onClick={()=>go('enrich',{tab:'import'})}>导入记录</button>}
      <button class="link" onClick={()=>go('customers')}>所有客户<ArrowRight/></button>
    </footer>
  </aside>
}

function Suggestion({message, onSave, cancel, busy, replacing}) {
  const [field,setField] = useState('city')
  const [value,setValue] = useState('')
  return <form class="chat-suggest" onSubmit={e=>{
    e.preventDefault()
    if (value.trim()) onSave({messageId:message.id,expectedText:message.text,field,suggestion:value.trim()})
  }}>
    <p>根据这条来信创建核对项。{replacing?'创建后上一项将无法撤销。':''}</p>
    <label>资料项<select value={field} onChange={e=>setField(e.currentTarget.value)}>
      {Object.entries(fields).map(([key,[,label]])=><option key={key} value={key}>{label}</option>)}
    </select></label>
    <input aria-label="建议值" maxLength={120} placeholder="输入客户提到的内容" autoFocus value={value} onInput={e=>setValue(e.currentTarget.value)}/>
    <div class="actions">
      <button type="button" class="btn" onClick={cancel}>取消</button>
      <button class="btn primary" disabled={busy || !value.trim()}>加入核对</button>
    </div>
  </form>
}

const mediaTypes={
  image:['图片',ImageIcon],video:['视频',VideoIcon],audio:['音频',AudioIcon],document:['文档',DocumentIcon]
}
const previewMime={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',wav:'audio/wav',mp3:'audio/mpeg',ogg:'audio/ogg',opus:'audio/ogg',m4a:'audio/mp4',mp4:'video/mp4',txt:'text/plain'}
const fileMime=name=>previewMime[name.split('.').pop().toLowerCase()]
function PrivacyNotice({value}){
  return <span class="privacy-notice" title="请在手机上查看">{/^\[(限时|一次性)/.test(value)?<Lock/>:/^\[(语音|视频)来电，/.test(value)?<IncomingCall/>:<Smartphone/>}{value.startsWith('[')&&value.endsWith('，请在手机上查看]')?value.slice(1,-1):value}</span>
}

// Recalled, cleared and limited messages have nothing of their own to pass on.
const canForward=m=>!m.privacyNotice&&m.change!=='revoke'&&!m.preserved&&(!!m.filename||!!m.text.trim())
// A group poll carries its question separately. A private one is its own text.
const pinText=p=>(p.poll?'投票：':'')+(typeof p.poll==='string'&&p.poll||plainMessage(messageBody(p))||p.filename)
function messageBody({text,filename}){
  const marker='[附件] '+filename
  if(!filename)return text
  if(text===marker||text==='[附件]')return ''
  return text.startsWith(marker+'\n')?text.slice(marker.length+1):text
}
function FileLabel({item:{filename,size},query}){
  const kind=fileMime(filename)?.split('/')[0]
  const [label,Icon]=mediaTypes[kind]||mediaTypes.document
  const ext=filename.split('.').pop().toUpperCase()
  return <span class="chat-file-label">
    <Icon/>
    <span>{highlight(filename,query)}<small>{label} · {ext}{!!size&&' · '+(size<1024?size+' B':Math.ceil(size/1024)+' KiB')}</small></span>
  </span>
}

function ForwardItems({items}){
  const [only]=items
  return items.length>1?<div class="as-preview forward-list" aria-label={'所选 '+items.length+' 条消息'}>{items.map(m=><div key={m.id}>
    {m.filename&&<FileLabel item={m}/>}{messageBody(m)}</div>)}</div>:<>
    {only.filename&&<FileLabel item={only}/>}
    {messageBody(only)&&<div class="as-preview">{messageBody(only)}</div>}
  </>
}

// Pictures and voice notes belong in the bubble. Read them only near the
// viewport. Video, text and documents still open on an explicit click.
const bubbleMedia=({filename})=>!!filename&&/^(image|audio)\//.test(fileMime(filename)||'')
function BubbleMedia({item,pinned,...source}){
  const [near,show]=useState(false)
  const box=useRef()
  useEffect(()=>{
    const view=new IntersectionObserver(([entry])=>{
      if(!entry.isIntersecting)return
      view.disconnect();show(true)
    },{root:box.current.closest('.messages'),rootMargin:'240px 0px'})
    view.observe(box.current)
    return ()=>view.disconnect()
  },[])
  return <div ref={box} class="direct-media" data-kind={fileMime(item.filename).split('/')[0]} title={item.filename}>
    {near&&<Attachment {...source} id={item.id} inline pinned={pinned}/>}
  </div>
}

// Jump to a message already on the page and mark it for a moment.
function showMessage(pane,id){
  const row=pane?.querySelector(`[data-live-id="${Number(id)}"]`)
  if(!row)return false
  row.scrollIntoView({block:'center'})
  row.animate?.([{background:'color-mix(in srgb,var(--accent) 24%,transparent)'},{background:'transparent'}],1400)
  return true
}
// The excerpt is this computer's own copy of the original. A sender's version
// of it is never shown, so a missing original is stated instead of guessed.
// The quote shares the bubble with the reply. Its own element keeps the reply selectable and readable alone.
const replyBody=(reply,body)=>reply&&body?<span>{body}</span>:body
// A private poll's question is the message's own text.
const pollBody=(poll,body)=>poll?<MessagePoll direct poll={poll} title={<span>{body}</span>}/>:body

function ReplyQuote({reply,name,tone,locate}){
  if(!reply.id)return <div class="reply-quote" data-missing=""><span>引用的原消息不在本机</span></div>
  const [label,Icon]=reply.filename?mediaTypes[fileMime(reply.filename)?.split('/')[0]]||mediaTypes.document:[]
  return <button type="button" class="reply-quote" data-tone={reply.outgoing?null:tone} title="查看原消息" aria-label={'查看原消息 · '+(reply.outgoing?'我':name)}
    onClick={()=>locate(reply.id)}>
    <strong>{reply.outgoing?'我':name}</strong>
    <span>{Icon&&<Icon/>}{plainMessage(messageBody(reply))||label}</span>
  </button>
}

// A stable colour tells members apart, as on the phone. It never identifies anyone.
function senderTone(sender){
  let sum=0
  for(const ch of sender)sum=(sum*31+ch.codePointAt(0))%997
  return sum%8
}

const RevokedNote=()=><span class="revoked-note"><Undo/>消息已撤回</span>

function Message({contact,message, keyword, translation, demo, direct, continued, suggest, menu,checked,multi,toggle,quote,forward,mark:tag,translate,task,notify,media,locate,react,shared,children}) {
  const {outgoing,time,change,preserved} = message
  const [reacting,setReacting]=useState(false)
  if(change==='revoke'&&!preserved)return <div class={'message revoked'+(outgoing?' outgoing':'')}>
    {direct?<div class="direct-bubble"><RevokedNote/><time>{time}</time></div>:<><div><Undo/>消息已撤回</div><time>{time}</time></>}
  </div>
  const text=messageBody(message)
  const mark=part=>{
    const start=keyword?part.indexOf(keyword):-1
    return start<0?part:<>{part.slice(0,start)}<mark>{keyword}</mark>{part.slice(start+keyword.length)}</>
  }
  // One peer and one account are already named in the header.
  const author=<span class="live-author" data-quiet={direct?'':null}>{outgoing?'我 · '+privateLabel(contact.role)+' '+contact.account:'对方 · '+contact.name}</span>
  const more=<button class="icon bubble-tools" aria-label="消息操作" title="消息操作" onClick={menu}><Ellipsis/></button>
  return <div class={'message'+(outgoing?' outgoing':'')+(checked?' checked':'')} data-continued={continued?'':null}
    onContextMenu={e=>{e.preventDefault();menu()}}>
    {multi?<input type="checkbox" aria-label="选择消息" checked={checked} onChange={toggle}/>:direct?
      <span class="direct-actions">
        {quote&&<button type="button" class="icon" title="引用回复" aria-label="引用回复" onClick={()=>quote(message)}><Undo/></button>}
        {forward&&<button type="button" class="icon" title="转发" aria-label="转发" onClick={forward}><ArrowUpRight/></button>}
        {react&&<button type="button" class="icon" title="回应" aria-label="回应" aria-expanded={reacting} onClick={()=>setReacting(!reacting)}><Smile/></button>}
        {suggest&&!message.privacyNotice&&<button type="button" class="icon" title="标记资料" aria-label="标记资料" onClick={suggest}><User/></button>}
        {tag&&<MarkButtons {...message} mark={tag}/>}
        {more}
      </span>:more}
    {!direct&&author}
    <div class={direct?'direct-bubble':null}>
      {direct&&author}
      {message.reply&&<ReplyQuote reply={message.reply} name={contact.name} locate={locate}/>}
      {media}
      {message.privacyNotice?<PrivacyNotice value={text}/>:pollBody(message.poll,replyBody(message.reply,
        text&&(direct?<MessageText {...{text,mark,notify}} source={!demo&&{kind:'message',id:message.id}} find={keyword}/>:mark(text))))}
      {message.filename&&!media&&<button class="chat-attachment" aria-label="查看附件" title={'查看附件 · '+message.filename} onClick={menu}>
        <FileLabel item={message}/>
      </button>}
      {children}
      {translation && message.translation && <div class="translation">{message.translation}
        {direct&&<button class="link" onClick={()=>copyTranslation(message.translation,notify)}>复制译文</button>}
      </div>}
      {direct&&<time title={time} dateTime={time}>
        <BubbleMarks {...message} shared={shared}/>{change&&<span class="chat-change">{changeLabel(message)}</span>}{time.slice(0,5)}
        {outgoing&&<Receipt delivery={message.delivery}/>}
      </time>}
    </div>
    {react&&reacting&&<QuickReactions current={message.myReaction} close={()=>setReacting(false)}
      choose={emoji=>{setReacting(false);react(emoji)}}/>}
    {(!direct&&(message.star||message.pin)||message.reaction||message.myReaction||message.peerReaction)&&<small class="chat-markers">
      {!direct&&message.star&&<span role="img" aria-label="已星标" title="已星标"><Star/></span>}
      {!direct&&message.pin&&<span><Pin/>置顶</span>}
      {message.reaction&&<span title="仅本机可见">本机 {message.reaction}</span>}
      {message.myReaction&&<span class="chat-react mine" role="img" aria-label={'我回应 '+message.myReaction}>我 {message.myReaction}</span>}
      {message.peerReaction&&<span class="chat-react" role="img" aria-label={'对方回应 '+message.peerReaction}>对方 {message.peerReaction}</span>}
    </small>}
    {!direct&&(!outgoing || !demo || !message.translation || translate) && <time>
      {change&&<span class="chat-change">{changeLabel(message)}</span>}{time}
      {outgoing&&(!demo||message.delivery)&&<Receipt delivery={message.delivery}/>}
      {translate&&<button class="link" onClick={translate}>
        {task?.status==='处理失败'?'翻译失败 · 重试':task?'翻译 · '+task.status:message.translation?'修订译文':'翻译'}
      </button>}
      {translation&&message.translation&&<button class="link" onClick={()=>copyTranslation(message.translation,notify)}>复制译文</button>}
      {suggest && <button class="link" onClick={suggest}>标记资料</button>}
    </time>}
    {translate&&task?.error&&<small class="chat-translate-error" title={task.error}>{task.error}</small>}
  </div>
}

// A rejected local write can be retried from the unchanged composer. Successful writes are never replayed on refresh errors.
function useLocalWrite() {
  const [status,setStatus]=useState(null)
  async function save(write) {
    setStatus({pending:true})
    try { const result=await write();setStatus(null);return result }
    catch(e) {setStatus({error:e.message});return null}
  }
  function statusLine(retry) {
    if(!status)return null
    return <div class="chat-write" role="status">
      {status.pending?'正在保存…':<>
        <span>保存未确认，文字已保留。{status.error}</span>
        <button type="button" class="link" onClick={retry}>重试保存</button>
      </>}
    </div>
  }
  return {save,statusLine,error:status?.error,clear:()=>setStatus(null)}
}

const randomKey=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('')

function RecoveryCopies({recover,canRestore,restored,notify,version}) {
  const [count,setCount]=useState(0)
  const [page,setPage]=useState(null)
  const [confirm,setConfirm]=useState('')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  useEffect(()=>{
    let live=true
    recover('count').then(({total})=>{if(live)setCount(total)}).catch(e=>{if(live)notify(e.message)})
    return ()=>{live=false}
  },[version])
  async function open(offset=0){
    try{
      const result=await recover('list',{offset})
      setError('');setConfirm('');setCount(result.total)
      setPage(result.total?{...result,offset}:null)
    }catch(e){notify(e.message)}
  }
  async function apply(op,row){
    if(busy)return
    setBusy(true)
    try{
      const result=await recover(op,{text:row.text,recoveryKey:row.token})
      if(op==='restore'){
        restored(row.text,result.draftFile);setCount(count-1);setPage(null)
        notify('已找回草稿，未发送。',true)
      }else await open()
    }catch(e){setError(e.message)}
    finally{setBusy(false)}
  }
  if(!count)return null
  return <>
    <button type="button" class="link chat-recover" onClick={()=>open()}>找回草稿副本 · {count}</button>
    {page&&<Modal title="找回草稿副本" close={()=>setPage(null)}>
      <div class="as-form">
        <small>已有文字或附件时可手动复制文字。恢复副本前，请先处理当前草稿。</small>
        {error&&<p role="alert">{error}</p>}
        {page.rows.map(row=><section key={row.token}>
          {row.filename&&<small>含附件 · {row.filename}</small>}
          <label class="field">{row.stamp}<textarea readOnly value={row.text} aria-label="冲突草稿文字" onFocus={e=>e.currentTarget.select()}/></label>
          <div class="form-actions">
            <button type="button" disabled={busy} class="btn" onClick={()=>confirm===row.token?apply('discard',row):setConfirm(row.token)}>
              {confirm===row.token?'确认删除副本':'删除副本'}
            </button>
            <button type="button" disabled={busy||!canRestore} class="btn primary" onClick={()=>apply('restore',row)}>恢复到空白草稿</button>
          </div>
        </section>)}
        <Pager limit={10} offset={page.offset} total={count} onChange={open}/>
      </div>
    </Modal>}
  </>
}

// The first failed compare-and-set stores its text in the same transaction. During a conflict
// every later edit targets only that window's copy, including flushes before unmount and lock.
function useSharedDraft(write,notify,onRejected,refresh,identity,copyVersion,preserveRejected=false) {
  const [draft,setDraft]=useState('')
  const [file,setFile]=useState(null)
  const [conflict,setConflict]=useState(null)
  const [compare,setCompare]=useState(false)
  const state=useRef({base:'',pending:null}).current
  if(!state.key)state.key=randomKey()
  const recover=(op,args)=>call('workspace.recovery',{...identity,op,...args})
  function discardOwn(text){
    const recoveryKey=state.key
    state.key=randomKey()
    if(text)recover('discard',{recoveryKey,text}).catch(e=>notify(e.message))
  }
  function setAttachment(next) {
    state.token=next?.token||''
    setFile(next)
  }
  function load(text,attachment=null) {
    clearTimeout(state.timer)
    state.base=text
    state.pending=null
    state.pendingReply=undefined
    state.conflicted=false
    state.retrying=false
    setAttachment(attachment)
    setDraft(text)
    setConflict(null)
    setCompare(false)
  }
  function clearDelivered() {
    if(state.pending!==null||state.saving||state.conflicted||state.base!==draft||state.token!==(file?.token||''))return false
    load('')
    return true
  }
  function accepted(result,text) {
    if(result?.draftConflict) {
      state.conflicted=true
      if(text)state.copy=text
      setConflict(result)
      notify(text?'草稿已有改动，已保留本窗口的文字副本。':'草稿已有改动，请先核对。')
      return false
    }
    return !!result
  }
  function flush() {
    if(state.pending===null)return state.saving??(state.conflicted?Promise.resolve(false):undefined)
    clearTimeout(state.timer)
    const text=state.pending, expectedDraft=state.base
    state.pending=null
    if(state.conflicted){
      if(!text)return Promise.resolve(false)
      state.copy=text
      return recover('save',{text,recoveryKey:state.key}).then(()=>false).catch(e=>{
        if(state.pending===null&&state.conflicted)state.pending=text
        notify('副本未保存，请复制保留文字。'+e.message)
        return false
      })
    }
    state.base=text
    const saving=write({text,expectedDraft,expectedFile:state.token,recoveryKey:state.key,pendingReply:state.pendingReply}).then(result=>{
      if(!accepted(result,text))return false
      if(state.retrying&&state.saving===saving&&state.pending===null){
        state.retrying=false
        notify('草稿已保存。',true)
      }
      if(state.resolving){discardOwn(state.copy);state.copy='';state.resolving=false}
      refresh?.(!!text!==!!expectedDraft)
      // A change from one non-empty draft to another does not invalidate the
      // desktop snapshot. Refresh only the open list, after a successful save.
      window.dispatchEvent(new Event('nexus-inbox-draft'))
      return true
    }).catch(error=>{
      if(state.saving===saving){
        state.base=expectedDraft
        if(preserveRejected){
          state.retrying=true
          if(state.pending===null)state.pending=text
        }
      }
      notify('草稿未保存。'+error.message)
      if(!preserveRejected)onRejected()
      return false
    }).finally(()=>{if(state.saving===saving)state.saving=null})
    state.saving=saving
    return saving
  }
  useLayoutEffect(()=>{
    const saveBeforeSwitch=e=>e.detail.push(flush())
    window.addEventListener('nexus-flush-workbench',saveBeforeSwitch)
    window.addEventListener('nexus-save-drafts',saveBeforeSwitch)
    window.addEventListener('nexus-lock',flush)
    window.addEventListener('pagehide',flush)
    return ()=>{
      window.removeEventListener('nexus-flush-workbench',saveBeforeSwitch)
      window.removeEventListener('nexus-save-drafts',saveBeforeSwitch)
      window.removeEventListener('nexus-lock',flush)
      window.removeEventListener('pagehide',flush)
      flush()
    }
  },[])
  function type(text,pendingReply) {
    setDraft(text)
    clearTimeout(state.timer)
    if(state.pending===null)state.pendingReply=pendingReply
    state.pending=text
    state.timer=setTimeout(flush,350)
  }
  async function record(local,outgoing,submit) {
    if(outgoing && conflict!==null){setCompare(true);return}
    const saving=flush()
    if(outgoing && saving && !await saving)return
    const result=await local.save(()=>submit(state.base,state.token,state.key))
    if(!result)onRejected()
    if(!accepted(result,state.base))return
    if(outgoing)load(result.repeated?result.draft:'',result.draftFile)
    return result
  }
  const notice=conflict!==null && <div class="chat-write" role="status">
    草稿已有改动，本窗口的文字尚未保存到共享草稿。
    <button type="button" class="link" onClick={()=>setCompare(true)}>核对草稿</button>
  </div>
  const dialog=compare && <Modal title="核对回复草稿" close={()=>setCompare(false)}>
    <div class="as-form">
      <label class="field">已保存的草稿<textarea readOnly value={conflict.draft} placeholder="空白"/></label>
      <label class="field">本窗口的草稿<textarea readOnly value={draft} placeholder="空白"/></label>
      {(conflict.draftFile||file)&&<small>仅更换文字，附件以已保存的草稿为准。当前附件为 {conflict.draftFile?.filename||'无'}。</small>}
      <div class="form-actions">
        <button type="button" class="btn" onClick={()=>{
          discardOwn(state.copy);state.copy='';state.resolving=false;load(conflict.draft,conflict.draftFile)
        }}>采用已保存的草稿</button>
        <button type="button" class="btn primary" onClick={()=>{
          load(draft,conflict.draftFile);state.base=conflict.draft;state.pending=draft;state.resolving=true;flush()
        }}>用本窗口草稿覆盖</button>
      </div>
    </div>
  </Modal>
  // Long-lived draft callbacks must not retain a mounted vnode and its previous message list.
  const copies=()=>!conflict&&<RecoveryCopies version={copyVersion} recover={recover} canRestore={!draft&&!file&&!state.saving} notify={notify}
    restored={(text,file)=>{load(text,file);refresh?.(true)}}/>
  return {draft,type,flush,record,load,clearDelivered,notice,dialog,copies,file,setAttachment}
}

function ReadOnlyDraft({draft,incoming,deleted=false,reason}) {
  return <div class="compose">
    <p role="status">{reason||(deleted?'账号已删除':'账号已停用或撤权')+'，仅可查看历史。'}{(incoming || draft) && '下方文字仍可复制。'}</p>
    {incoming && <textarea aria-label="客户来信" value={incoming} readOnly/>}
    {draft && <textarea aria-label="回复草稿" value={draft} readOnly/>}
  </div>
}

function ReplyHandoff({item,request,save,saving,saveError,close}) {
  const [checked,setChecked]=useState(false)
  const [reviewed,setReviewed]=useState(false)
  const [copied,setCopied]=useState(false)
  const [download,setDownload]=useState(false)
  const [working,setWorking]=useState(false)
  const [error,setError]=useState('')
  const live=useRef(true)
  const field=useRef()
  useLayoutEffect(()=>()=>{live.current=false},[])
  const {proof,name,account,filename}=item
  const text=proof.expectedDraft.trim()
  const busy=working||saving
  async function take(attachment) {
    if(!checked||busy)return
    setWorking(true);setError('');setReviewed(false)
    try {
      const result=await request('handoff',{...proof,attachment})
      if(!live.current)return
      if(attachment){
        downloadFile(result.filename,Uint8Array.from(atob(result.data),ch=>ch.charCodeAt(0)),'application/octet-stream')
        setDownload(true)
      }else{
        try {await navigator.clipboard.writeText(result.text);setCopied(true)}
        catch{field.current?.select();setError('无法访问剪贴板，请手动复制所选文字。')}
      }
    } catch(e){setError(e.message);setChecked(false)}
    finally{setWorking(false)}
  }
  return <Modal title="核对单条回复" close={()=>{if(!busy)close()}}>
    <div class="as-form chat-handoff">
      <div class="chat-book-title"><strong>{name}</strong><span data-account={account}>{privateLabel(proof.role)} {account}</span></div>
      <bdi>{proof.phone}</bdi>
      {text&&<textarea rows="5" ref={field} aria-label="将复制的回复" readOnly value={text}/>}
      {filename&&<span><FileUp/> {filename}</span>}
      <label><input type="checkbox" disabled={busy} checked={checked}
        onChange={e=>{setChecked(e.currentTarget.checked);setReviewed(false)}}/>我已核对{privateLabel(proof.role)}账号和收件号码</label>
      <div class="chat-plan">
        {text&&<button class="btn" disabled={!checked||busy} onClick={()=>take(false)}>{copied?'再次复制文字':'复制文字'}</button>}
        {filename&&<button class="btn" disabled={!checked||busy} onClick={()=>take(true)}>{download?'再次导出附件':'导出附件'}</button>}
      </div>
      <small role="status">{copied&&'文字已复制。'}{download&&'已请求下载，请检查文件。'}复制和下载会保留草稿，应用不会代发。</small>
      {error&&<p role="alert">{error}</p>}
      <label><input type="checkbox" checked={reviewed} disabled={!checked||busy}
        onChange={e=>setReviewed(e.currentTarget.checked)}/>我已在其他应用核对这条回复，可以记入会话并清空草稿</label>
      {saveError&&<p role="alert">保存未确认。{saveError}</p>}
      <div class="form-actions">
        <button class="btn" disabled={busy} onClick={close}>保留草稿</button>
        <button class="btn primary" disabled={!checked||!reviewed||busy} onClick={e=>save(e,proof)}>
          {saving?'保存中…':saveError?'重试记入会话':'记为人工核对'}
        </button>
      </div>
      <small>人工核对仅记录本次操作，无法确认平台送达或已读。</small>
    </div>
  </Modal>
}

function ReadingGuide({pane}){
  return <button class="link read-guide" onClick={()=>showUnread(pane.current)}>定位未读消息 · 读完并回到底部后同步</button>
}

// Only follow pane resizes when the reader was already at the latest message.
function usePinnedEnd(ref,enabled=true) {
  const bottom=useRef(true)
  useLayoutEffect(()=>{
    const pane=ref.current
    let height=pane.clientHeight,top=pane.scrollTop,input=-1e4
    // One composer bar can replace another within a frame. The pane grows, the
    // browser clamps the offset, and the pane shrinks before any event arrives.
    // With a new height, a lower offset means reading back only after real input.
    const touched=()=>{input=performance.now()}
    const gestures=['wheel','touchmove','pointerdown','keydown']
    const held=()=>pane.scrollTop>=top||pane.clientHeight!==height&&performance.now()-input>500
    const measure=()=>{
      // The new-message bar shrinks the pane. Scroll anchoring can fire a
      // scroll event before ResizeObserver and make a pinned reader look
      // 48px away from the end. Never pull back a reader scrolling up.
      if(enabled&&bottom.current&&pane.clientHeight<height&&held())
        pane.scrollTop=pane.scrollHeight
      height=pane.clientHeight
      top=pane.scrollTop
      const distance=pane.scrollHeight-top-height
      bottom.current=distance<=4
      pane.classList.toggle('scrolled-away',distance>64)
    }
    const observer=new ResizeObserver(()=>{
      if(!enabled)return
      if(bottom.current&&held())pane.scrollTop=pane.scrollHeight
      measure()
    })
    observer.observe(pane)
    pane.addEventListener('scroll',measure)
    for(const type of gestures)pane.addEventListener(type,touched,{passive:true})
    return ()=>{
      observer.disconnect();pane.removeEventListener('scroll',measure)
      for(const type of gestures)pane.removeEventListener(type,touched)
    }
  },[enabled])
  return bottom
}

// Local incoming text stays in the unlocked tab, separate from shared outgoing drafts.
function useIncoming(notes,identity){
  const id=JSON.stringify(identity)
  const [note,setNote]=useState(()=>notes.get(id))
  const sender=note?.sender||''
  function setIncoming(text,author=sender){
    const next=text===null?null:{text,sender:author}
    if(next&&(text||author))notes.set(id,next)
    else if(notes.get(id)===note)notes.delete(id)
    setNote(next)
  }
  return {note,incoming:note?.text??null,sender,setIncoming}
}

function SendRoute({from,to}){
  return <small class="live-route" title={from+' → '+to}>
    <bdi>{from}</bdi><ArrowRight/><bdi>{to}</bdi>
  </small>
}

function ReplyBar({message,name,disabled,locate,cancel}) {
  return <div class="chat-draft-attachment chat-quote" role="status">
    <button type="button" class="chat-quote-link" title="定位引用原文" aria-label="定位引用原文" aria-description={message.text} disabled={disabled} onClick={locate}>
      <Undo/><span><strong>回复{message.outgoing?'自己':name}</strong>　{message.text}</span>
    </button>
    <button class="icon" aria-label="取消在线引用" disabled={disabled} onClick={cancel}><X/></button>
    <small>引用保留到锁定或关闭工作台。</small>
  </div>
}

function Thread({positions,contact, transfers, demo, direct, active, connections, refresh, notify, go, openChat, setDrawer, setCollapsed, options={}, configure, panel, drawer,revision,onChatCustomer,jump,consumed,translate,applied,translation,setTranslation,activeDraft,notes,quotes}) {
  const frame=useChatWindow()
  const {threadId, reviewId, version, unread} = contact
  const role=contact.role||'assistant'
  const identity={threadId,role,account:contact.account,customerId:contact.id}
  const request=(action,args)=>call('workspace.'+action,{...identity,...args})
  const [tool,setTool]=useState(null)
  const local=useLocalWrite()
  const [extra,setExtra]=useState({})
  const [selectedIds,setMulti]=useState([])
  const historySearch=useRef({})
  const [restore,setRestore]=useState('')
  const [history,setHistory] = useState(null)
  // The unmount flush must use the binding that opened this editor, even
  // when a later device poll has already reported a different binding.
  const binding=useRef()
  const reloadDraft=useRef(false)
  // Selection belongs to the loaded history. Paging and receipt updates only merge rows.
  function replaceHistory(data,ids=[]){
    if(direct)binding.current??=data.generation
    setHistory(data)
    if(quoted&&data.messages.some(m=>m.id===quoted.id&&!m.canQuote))setQuoted(null)
    setMulti(ids)
    setPreviewId(0)
  }
  const [failure,setFailure] = useState('')
  const tasks=useTranslationTasks(contact,!direct&&extra.model&&!history?.readOnly&&extra.mode!=='关闭',revision,notify)
  useLayoutEffect(()=>{
    if(!history||applied?.threadId!==threadId||!applied.messageId)return
    const pane=scroller.current
    if(pane.scrollHeight-pane.scrollTop-pane.clientHeight<4)scroll.current='bottom'
    const update=m=>m.id===applied.messageId?{...m,translation:applied.value}:m
    setHistory({...history,messages:history.messages.map(update),evidence:history.evidence.map(update)})
  },[applied])
  const drafts=useSharedDraft(args=>request('draft',direct?{...args,generation:binding.current}:args),notify,load,changed=>{
    if(changed&&mounted.current)refresh().catch(e=>notify(e.message))
  },identity,undefined,direct)
  const [fileOpen,setFileOpen]=useState(false)
  const [previewId,setPreviewId]=useState(0)
  const [quoted,setQuoted]=useState(null)
  const quoteSource=useRef()
  const picker=useRef()
  const imagePicker=useRef()
  const pickingAt=useRef()
  const [captionApproved,approveCaption]=useState(false)
  const editor=useRef()
  const {draft,flush}=drafts
  // The tab owns only a reference and the draft it belongs to. Reload the original on return.
  const quoteScope=generation=>JSON.stringify([contact.account,contact.id,contact.phone,generation])
  useLayoutEffect(()=>{
    if(!history)return
    const previous=quotes.get(threadId)
    if(!quoted&&!previous)return
    const scope=quoteScope(history.generation)
    if(!quoted||drafts.file||drafts.notice||history.readOnly||previous&&previous.scope!==scope){
      quotes.delete(threadId)
      if(quoted)setQuoted(null)
    }else quotes.set(threadId,{id:quoted.id,draft,scope})
  },[quoted,draft,drafts.file,!!drafts.notice,history?.generation,history?.readOnly,contact.phone])
  const draftTask=tasks[0]?.draft===draft?tasks[0]:null
  const {note,incoming,setIncoming}=useIncoming(notes,identity)
  const [selected,setSelected] = useState(null)
  const transfer=transfers.pending.find(t=>t.account===contact.account&&(!direct||t.role===role))
  const sending=!!transfer&&(transfer.threadId?transfer.threadId===threadId&&transfer.customerId===contact.id:transfer.phone===contact.phone)
  const [syncDraft,setSyncDraft]=useState(sending)
  const [working,setBusy] = useState(false)
  const busy=working||sending||syncDraft
  const [excerpt,setExcerpt] = useState(false)
  const messages = history && (excerpt ? history.evidence : history.messages)
  const multi=selectedIds.length?messages.filter(m=>selectedIds.includes(m.id)):[]
  const mounted = useRef(true)
  const scroller = useRef()
  const proof = useRef()
  const anchor = useRef()
  const operation = useRef()
  const readingPage = useRef(0)
  const scroll = useRef('bottom')
  const atBottom = usePinnedEnd(scroller,!history?.anchor&&!excerpt)
  const reading=useRef(null)
  const resizeStart=useRef(0)
  // An older message can have a larger id and the same timestamp as the latest arrival.
  const last=history?.lastId??history?.messages.at(-1)?.id
  const newer=!!history&&contact.lastId>(last||0)
  const updated=newer||history?.backfilled
  function latest() {
    run(async()=>{
      const data=await request('thread')
      positions.current.delete(readingKey)
      scroll.current='bottom';setExcerpt(false);replaceHistory(data)
    })
  }
  const device=!demo&&!trial&&contact.phone&&!history?.readOnly&&connections.rows.find(r=>
    r.role===role&&r.account===contact.account&&r.phone!==contact.phone&&(!r.peer||r.peer===contact.phone))
  const generation=history?.generation
  const cardContact={...contact,role,generation}
  const chatInfo=useChatCard(direct&&active!==false&&device,cardContact)
  const threadRef={role,account:contact.account,generation,kind:'thread',target:threadId}
  const directSender=direct&&activeSender(threadRef,device)
  const thirdText=direct&&role==='third'
  const rebound=direct&&!!history&&(binding.current!==history.generation||
    device?.generation!=null&&device.generation!==binding.current)
  const unbound=direct&&!!history&&!history.readOnly&&!generation
  const restricted=direct&&!demo&&(role!=='assistant'&&!thirdText||rebound||unbound||thirdText&&!directSender)
  const waiting = !history || busy || history.readOnly || restricted
  const backfill=useDeviceHistory(device,{...identity,phone:contact.phone,version},contact.name,load)
  const pause=device?.phase==='reconnecting'?'正在重连':device?.archiveWaiting?'核对接收范围':''
  const connection=pause||(!device?'未连接':device.recovering?'正在补收':!direct&&device.autoRead?'已连接 · 自动回传已读':device.send?'已连接 · 可发送':'已连接 · 仅接收')
  const sendTicket=device?.send&&!pause?device.ticket+'/'+device.approval:''
  // The open thread can refresh before its inbox row. Require both to show the same recipient context.
  const canReview=!waiting&&!drafts.notice&&!failure&&!history.anchor&&!excerpt&&contact.lastId===last&&!unread&&!!contact.phone
  const replying=incoming===null
  const draftLength=draft.trim().length
  const hasReply=replying&&!!(draftLength||drafts.file)
  const online=replying&&!demo&&!trial&&!restricted
  const reconciling=!!(direct&&history?.pendingReply)
  const [awaitingGrant,waitForGrant]=useState(null)
  const grantReady=awaitingGrant&&device?.ticket===awaitingGrant.ticket&&device.send&&(!awaitingGrant.files||device.sendFiles)
  const directReady=directSender&&active!==false&&(!awaitingGrant||grantReady)&&!drawer&&!panel&&!transfer
  const fileGrant=directReady&&device.media&&device.send&&device.sendFiles
  const fileDraft=direct&&drafts.file
  const directText=directSender&&!fileDraft&&!reconciling&&!history?.deliveryWarning
  const fileScope=direct?{role,generation,phone:contact.phone}:null
  const canSelect=directReady&&canReview&&!tool&&!fileOpen&&!drafts.file&&!quoted&&!reconciling
  const canAttach=direct?canSelect&&fileGrant:!backupDevice(device)&&replying&&canReview&&!drafts.file&&!quoted
  const canRemove=!history?.readOnly&&!restricted&&!reconciling&&!waiting&&!drafts.notice&&
    (!direct||active!==false&&!failure&&!newer&&!unread&&!history?.anchor&&!excerpt)
  useLayoutEffect(()=>{
    if(direct)approveCaption(false)
  },[draft,drafts.file?.token,generation,sendTicket,contact.lastId,version,active,fileGrant])
  const bilingualActive=direct&&!demo&&!thirdText&&active!==false&&!restricted&&!!generation&&!history.readOnly
  const bilingual=useBilingualComposer({
    enabled:bilingualActive,identity:{...identity,generation,phone:contact.phone},contact,
    draft,flush,quoted,file:drafts.file,go,pendingReply:history?.pendingReply,
    disabled:!!(busy||tool||panel||drawer||drafts.notice||drafts.file||!replying)
  })
  const choice=bilingualActive&&!fileDraft?bilingual.choice:null
  // Opt-in, and only for words exactly as typed to a private customer. Translations,
  // files and anything that may already have been sent are still reviewed first.
  // So is a forwarded message that arrived in the draft by itself.
  const forwards=useForwardQueue(quotes,threadId,{notify,scope:role+'/'+contact.account,open:id=>openChat(id,true),drafted:!busy&&!!(draft||drafts.file),
    idle:direct&&!demo&&replying&&!waiting&&!tool&&!failure&&!draft&&!drafts.file&&!drafts.notice&&
      !quoted&&!reconciling&&!history.deliveryWarning,
    async take(item){
      setBusy(true)
      try{
        if(await flush()===false)throw Error('请先核对草稿。')
        await call('workbench.forward',{...item.from,...item.message,
          target:{threadId,customerId:contact.id,version,phone:contact.phone}})
        const data=await request('thread')
        if(mounted.current){
          local.clear();operation.current=null;setRestore('')
          drafts.load(data.draft,data.draftFile)
        }
        refresh().catch(e=>notify(e.message))
        return data.draft
      }finally{if(mounted.current)setBusy(false)}
    }})
  const enterSends=direct&&!demo&&contact.role==='assistant'&&options.enterSends===true&&directText&&choice?.mode!=='translated'&&
    (!forwards.loaded||draft!==forwards.loaded)
  const outgoing=fileDraft||thirdText?draft.trim():direct?selectedText(draft,choice):''
  const tooLong=!!drafts.file&&draftLength>1024
  // An old pending send must still be reviewable, even if its caption predates the limit.
  const canPrepare=online&&!transfer&&hasReply&&canReview&&!pause&&(!tooLong||(direct?reconciling:!!history.deliveryWarning))&&
    (!direct||directReady&&!fileOpen&&(fileDraft?
      fileGrant&&!quoted&&(reconciling||!draftLength||captionApproved):!!outgoing))
  const quote=online&&!reconciling&&!history?.readOnly&&!drafts.file&&(!direct||directReady&&!busy&&!drafts.notice&&!failure)?message=>{
    setQuoted(message);setTool(null);setMulti([])
    requestAnimationFrame(()=>editor.current?.focus())
  }:null
  // The directory may target the open composer before its debounce timer has saved a change.
  useLayoutEffect(()=>{
    activeDraft.current={threadId,async check(){
      if(draft||quoted||drafts.file||drafts.notice||incoming!==null||busy||await flush()===false)
        throw Error('此会话还有草稿或正在编辑，请先回到会话核对。')
    }}
    return ()=>{activeDraft.current=null}
  })
  const replyProof=()=>({...identity,version,phone:contact.phone,lastId:contact.lastId,generation:history.generation,
    expectedDraft:draft,expectedFile:drafts.file?.token||''})
  useLayoutEffect(()=>{
    const item=tool?.handoff?.proof||(!busy&&!tool?.online?.outcome&&tool?.online?.proof)
    if(item&&tool.online?.preview&&tool.online.sendTicket!==sendTicket){
      setTool(null)
      if(!pause)notify('连接已变化，请重新核对发送。')
    }else if(item&&(drafts.notice||item.version!==version||item.lastId!==contact.lastId||item.account!==contact.account)){
      setTool(null)
      if(!drafts.notice)notify('客户或会话已变化，请重新核对。')
    }
  },[tool,busy,version,contact.lastId,contact.account,!!drafts.notice,sendTicket])
  useEffect(()=>{
    if(demo||trial||!history)return
    let current=true
    const ids=new Set(history.messages.concat(history.evidence).map(m=>m.id))
    if(quoted)ids.add(quoted.id)
    request('receipts',{ids:[...ids]}).then(({pins,facts,deliveryWarning,pendingReply,receipts,lastId,latestInsert,changes=[],reactions=[],polls=[],readOnly=history.readOnly,deleted=history.deleted})=>{
      if(!current)return
      if(readOnly&&!history.readOnly){
        setTool(null)
        setSelected(null)
        setQuoted(null)
      }
      setExtra(prev=>prev.facts===facts?prev:{...prev,facts})
      if(history.deliveryWarning&&!deliveryWarning&&!contact.hasDraft&&drafts.clearDelivered())setQuoted(null)
      const responses=new Map(reactions.map(m=>[m.id,m]))
      const voted=new Map(polls.map(m=>[m.id,m.poll]))
      const updates=new Map(changes.map(m=>[m.id,m]))
      const stale=m=>updates.has(m.id)&&['text','change','preserved'].some(k=>updates.get(m.id)[k]!==m[k])
      if(quoted&&stale(quoted)){
        setQuoted(null)
        notify('原消息已变更，引用已取消。草稿已保留。')
      }
      if(tool?.items?.some(stale))setTool(null)
      if(changes.length){
        const revoked=id=>updates.get(id)?.change==='revoke'
        if(selected&&messages.some(m=>m.id===selected&&stale(m))){
          setSelected(null)
          notify('来信已变更，请核对后重新标记资料。')
        }
        if(selectedIds.some(revoked))setMulti(selectedIds.filter(id=>!revoked(id)))
      }
      function apply(m){
        if(receipts[m.id])m={...m,delivery:receipts[m.id]}
        if(responses.has(m.id))m={...m,...responses.get(m.id)}
        if(voted.has(m.id))m={...m,poll:voted.get(m.id)}
        const update=updates.get(m.id)
        if(!update)return m
        const revoked=update.change==='revoke'
        return {...m,...update,canQuote:m.canQuote&&!revoked&&!update.preserved,
          ...revoked&&{myReaction:'',peerReaction:'',poll:null},
          ...revoked&&!update.preserved&&{filename:'',star:false,pin:false,reaction:''}}
      }
      setHistory(h=>({...h,pins,readOnly,deleted,deliveryWarning,pendingReply,backfilled:h.backfilled||latestInsert>h.latestInsert&&latestInsert!==lastId,
        messages:h.messages.map(apply),evidence:h.evidence.map(apply)}))
    }).catch(e=>{if(current)notify(e.message)})
    return ()=>{current=false}
  },[revision])
  const canSuggest = !contact.field || contact.result
  const narrow = () => scroller.current.closest('.chat').clientWidth < 900
  const showProfile = () => narrow() ? setDrawer('show-profile') : setCollapsed(false)
  const close = () => { setDrawer(''); if(!narrow()) setCollapsed(true) }

  function type(text) {
    local.clear()
    operation.current=null
    if (incoming!==null) { setIncoming(text); return }
    setRestore('')
    drafts.type(text,history?.pendingReply)
  }
  useLayoutEffect(()=>()=>{mounted.current=false},[])
  useLayoutEffect(()=>{
    if(!history||failure)return
    onChatCustomer?.(contact.id)
    return ()=>onChatCustomer?.(0)
  },[!!history,!!failure,contact.id])

  const [marking,setMarking]=useState(false)
  const canMark=direct&&!demo&&!trial&&!!history&&!history.readOnly
  const locateMessage=id=>showMessage(scroller.current,id)||load(id)
  async function mark(op,messageId,value){
    if(marking)return
    setMarking(true)
    try{
      const {id,star,pin,pins}=await call('workbench.mark',{...identity,phone:contact.phone,generation:history.generation,op,messageId,value})
      if(!mounted.current)return
      const apply=m=>m.id===id?{...m,star,pin}:m
      setHistory(h=>({...h,pins,messages:h.messages.map(apply),evidence:h.evidence.map(apply)}))
    }catch(e){notify(e.message)}
    finally{if(mounted.current)setMarking(false)}
  }
  async function load(anchor=0,select=false) {
    if(!mounted.current)return
    const index=++readingPage.current
    try {
      let [data,opts]=await Promise.all([request('thread',{anchor}),call('assistant.tools',identity)])
      const position=!history&&!anchor&&!jump&&!failure&&positions.current.get(readingKey)
      if(position&&data.hasMore&&!data.messages.some(m=>m.id===position.id)){
        anchor=position.id
        data=await request('thread',{anchor})
      }
      const saved=!history&&quotes.get(threadId)
      let original
      if(saved&&!data.readOnly&&!data.draftFile&&saved.draft===data.draft&&saved.scope===quoteScope(data.generation)){
        const source=page=>page.messages.find(m=>m.id===saved.id)
        original=source(data)??await request('thread',{anchor:saved.id}).then(source,()=>null)
      }
      if (!mounted.current||index!==readingPage.current) return
      if(original?.canQuote)setQuoted(original)
      else if(saved)notify('草稿或原消息已变化，引用已取消。')
      setExtra({...opts,photoVersion:contact.version})
      if(!history||jump?.withDocument||reloadDraft.current){
        drafts.load(data.draft,data.draftFile)
        reloadDraft.current=false
      }
      if(anchor||jump?.withDocument){
        scroll.current=anchor?'anchor':'bottom';setExcerpt(false);setSelected(null)
      }
      replaceHistory(data,select?[anchor]:[])
      setFailure('')
    } catch (error) { if(index===readingPage.current)setFailure(error.message) }
  }
  useLayoutEffect(()=>{
    if(jump){
      consumed()
      if(jump.customerId!==contact.id||jump.account!==contact.account){setFailure('会话所属客户已变化，请重新查找。');return}
      load(jump.messageId)
    }else if(!history&&readingPage.current===0)load()
  },[jump])
  // Re-read the authoritative draft even if the operator left and reopened this
  // thread during delivery. Do not reset scroll position or overwrite another chat.
  useLayoutEffect(()=>{
    if(sending){setSyncDraft(true);return}
    if(!syncDraft)return
    let current=true
    request('thread').then(data=>{
      if(!current)return
      drafts.load(data.draft,data.draftFile)
      if(!quotes.has(threadId))setQuoted(null)
      setRestore('')
      operation.current=null
      if(history&&atBottom.current&&!history.anchor&&!excerpt){
        scroll.current='bottom'
        replaceHistory(data)
      }else if(history)setHistory(h=>({...h,deliveryWarning:data.deliveryWarning,pendingReply:data.pendingReply}))
    }).catch(e=>{
      if(current){reloadDraft.current=!!direct;setFailure(e.message)}
    }).finally(()=>{if(current)setSyncDraft(false)})
    return ()=>{current=false}
  },[sending])
  // A connected device can interleave historical batches with live messages.
  const connected=!!device&&!pause
  const followDraft=connected||!drafts.file&&!quoted&&(!draft||newer&&!history.backfilled)
  // The first silent sync may finish while the user opens the attachment
  // picker. Refresh that same thread without acknowledging a new inbound message.
  const followPicker=tool?.tab==='phrases'&&connected&&newer&&!unread&&!draft&&!quoted
  const followLive=updated&&!working&&(!syncDraft||sending)&&!history.anchor&&followDraft&&replying&&!excerpt&&(!tool||followPicker)&&!panel&&!previewId&&
    !drawer&&!fileOpen&&!multi.length&&!selected&&!backfill.active&&!failure&&!jump
  useLayoutEffect(()=>{
    if(!followLive)return
    const pane=scroller.current
    let live=true,loading=false
    async function follow(){
      if(loading||!atBottom.current||document.hidden)return
      loading=true
      try {
        const data=await request('thread')
        if(!live||!atBottom.current||document.hidden)return
        if(!connected&&draft&&data.latestInsert!==data.lastId)return
        scroll.current='bottom'
        replaceHistory(data)
      } catch(e){if(live)notify(e.message)}
      finally {loading=false}
    }
    follow()
    pane.addEventListener('scroll',follow)
    document.addEventListener('visibilitychange',follow)
    return ()=>{
      live=false
      pane.removeEventListener('scroll',follow)
      document.removeEventListener('visibilitychange',follow)
    }
  },[followLive,contact.lastId,!!draft,connected,quoted?.id])
  const unreadAcrossPages=history?.hasMore&&unread&&(
    contact.unreadMessages>history.messages.filter(m=>!m.outgoing).length||
    history.unreadAnchor>0&&!history.messages.some(m=>m.id===history.unreadAnchor)||
    !history.messages.some(m=>m.id===history.latestInsert))
  function markRead() {
    const pane=scroller.current
    if(!last||busy||updated||!unread||tool||backfill.active||drawer||panel||excerpt||history.anchor||
        reading.current===history.latestInsert) return
    const payload=readPayload(device,pane,contact.phone)
    if(unreadAcrossPages||!payload||!atReadingEnd(pane))return
    reading.current=history.latestInsert
    request('read',{lastId:last,latestInsert:history.latestInsert,...(direct?{generation:binding.current}:{}),...payload}).then(refresh).catch(e=>{reading.current=null;notify(e.message)})
  }
  useLayoutEffect(()=>{
    const el = scroller.current
    if (!history || !el) return
    if (scroll.current==='anchor') {
      anchor.current?.scrollIntoView({block:'center'})
      anchor.current?.focus({preventScroll:true})
    } else if (scroll.current==='proof') {
      proof.current?.scrollIntoView({block:'center'})
      proof.current?.focus({preventScroll:true})
    } else if (scroll.current==='bottom') {
      el.scrollTop=el.scrollHeight
      // Receipts may expand before paint and browser scroll anchoring can
      // advance scrollTop. Finish this jump unless the reader moved up.
      const top=el.scrollTop
      requestAnimationFrame(()=>{
        if(el.isConnected&&el.scrollTop>=top)el.scrollTop=el.scrollHeight
      })
    } else if (typeof scroll.current==='number') el.scrollTop=el.scrollHeight-scroll.current
    scroll.current=null
  },[history,excerpt])
  const readingKey=contact.role+'/'+contact.account+'/'+threadId+'/'+contact.id
  useReadingPosition(positions,readingKey,scroller,!!history&&!history.anchor&&!excerpt,atBottom)
  useLayoutEffect(()=>{
    // Translation controls can change message heights when a write finishes.
    if(atBottom.current&&!history?.anchor&&!excerpt)scroller.current.scrollTop=scroller.current.scrollHeight
  },[sending,busy])
  useEffect(()=>{
    if(!unread||restricted||direct&&active===false){reading.current=null;return}
    if(newer||busy)return
    return watchReading(markRead,scroller.current)
  },[unread,unreadAcrossPages,direct&&active,restricted,history,excerpt,newer,busy,tool,backfill.active,panel,drawer,device?.approval,device?.ticket,device?.phoneRead,device?.autoRead,device?.phase,device?.send,device?.archiveWaiting])

  const acting=useRef(false)
  async function run(action) {
    if (busy||acting.current) return
    acting.current=true
    setBusy(true)
    try { await action() }
    catch (error) { notify(error.message) }
    finally { acting.current=false;setBusy(false) }
  }
  function moreHistory(forward) {
    run(async()=>{
      const page=await request('thread',forward?{after:history.messages.at(-1).id}:{before:history.messages[0].id})
      if (!mounted.current) return
      if(!forward)scroll.current=scroller.current.scrollHeight-scroller.current.scrollTop
      setHistory(h=>forward?{...h,hasNext:page.hasNext,messages:[...h.messages,...page.messages]}:
        {...h,hasMore:page.hasMore,messages:[...page.messages,...h.messages]})
    })
  }
  function locate() {
    setDrawer('')
    if (!proof.current) {
      scroll.current='proof'
      setExcerpt(true)
      return
    }
    proof.current.scrollIntoView({block:'center'})
    proof.current.focus({preventScroll:true})
  }
  function locateQuote(){
    const source=history.anchor===quoted.id?anchor.current:quoteSource.current
    if(!source)return load(quoted.id)
    source.scrollIntoView({block:'center'})
    source.focus({preventScroll:true})
  }
  function decide(result) {
    run(async()=>{
      await request('decide',{reviewId,version,result})
      await refresh()
    })
  }
  function suggest(values) {
    run(async()=>{
      await request('suggest',values)
      setSelected(null)
      if (mounted.current) replaceHistory(await request('thread'))
      await refresh()
      if (mounted.current) showProfile()
    })
  }
  async function checkMediaAccess(file){
    const status=await call('workbench.capabilities',threadRef)
    if(file?!status.canSendFiles:!status.canQuote)
      throw Error(status.reasons?.[0]||(file?'发送附件的授权已变化，请重新开启。':'暂不可引用回复，请重新核对账号。'))
  }
  async function attachDraft(file,epoch) {
    if(!canReview||await flush()===false)throw Error('请先核对最新会话和草稿。')
    if(!mounted.current)return
    if(direct){
      await checkMediaAccess(true)
      if(!mounted.current)return
      if(!canAttach||sendEpoch.current!==epoch)throw Error('连接、会话或草稿已变化，请重新选择附件。')
    }
    const {draftFile}=await request('attachDraft',{...replyProof(),...file})
    if(!mounted.current)return
    drafts.setAttachment(draftFile)
    setTool(null)
    refresh().catch(()=>notify('附件已加入草稿，请稍后刷新列表。',true))
  }
  function openGrant(requireFiles=false){
    const {ticket,approval,account,phone}=device
    setTool({epoch:sendEpoch.current,requireFiles,upgrade:direct&&!!device.send,previewText:directText&&!requireFiles&&canPrepare,
      enable:{role,ticket,approval,account,phone,peer:contact.phone,...direct&&{generation,threadId,customerId:contact.id}}})
  }
  function needFileGrant(){
    if(!device?.media){
      notify('本次连接未开启媒体附件。请在账号管理中核对媒体权限，重新连接时勾选「本次允许媒体附件」。')
      return true
    }
    if(fileGrant)return false
    openGrant(true)
    return true
  }
  function chooseAttachment(input){
    if(!canSelect||needFileGrant())return
    pickingAt.current=sendEpoch.current
    input.current.click()
  }
  function pickedAttachment(e){
    const input=e.currentTarget
    if(pickingAt.current!=null&&pickingAt.current!==sendEpoch.current)notify('会话已变化，请重新选择附件。')
    else stageFiles(input.files)
    pickingAt.current=null
    input.value=''
  }
  function stageFiles(files) {
    if(trial||!files.length)return
    if(files.length!==1)return notify('每份草稿只能添加一个附件。')
    if(quoted)return notify('请先取消在线引用，再添加附件。')
    if(drafts.file)return notify('请先移除现有草稿附件。')
    if(direct&&canSelect&&needFileGrant())return
    if(direct&&!directReady)return notify('请先确认助理账号在线且已连接此会话。')
    if(!canAttach)return notify('请先回到最新会话的回复草稿。')
    const file=files[0]
    const epoch=sendEpoch.current
    run(async()=>{
      notify('')
      await attachDraft(await attachmentData(file),epoch)
      editor.current?.focus()
    })
  }
  function removeAttachment() {
    if(direct&&!canRemove)return
    const epoch=sendEpoch.current
    run(async()=>{
      if(await flush()===false||!mounted.current)return
      if(direct&&epoch!==sendEpoch.current)throw Error('会话或草稿已变化，请重新核对附件。')
      await call('assistant.file',{...direct?replyProof():identity,draft:true,remove:true,expectedFile:drafts.file.token})
      if(!mounted.current)return
      drafts.setAttachment(null);setFileOpen(false);await refresh()
    })
  }
  function handoff() {
    run(async()=>{
      if(await flush()===false||!mounted.current)return
      const proof=replyProof()
      await request('handoff',proof)
      if(!mounted.current)return
      local.clear()
      setTool({handoff:{proof,name:contact.name,account:contact.account,filename:drafts.file?.filename}})
    })
  }
  // Explicitly sending follows the conversation again. Subsequent manual
  // scrolling while a receipt is in flight still takes precedence.
  function submitReply(item,repeat){
    const pane=scroller.current
    pane.scrollTop=pane.scrollHeight
    atBottom.current=true
    return transfers.submit(item,repeat)
  }
  // Reject stale async previews even if a reconnect restores the same number.
  const sendEpoch=useRef(0)
  const approval=useRef()
  function cancelApproval(){
    approval.current?.cancel()
    approval.current=null
  }
  useLayoutEffect(()=>{
    if(!direct)return
    const stop=()=>{
      sendEpoch.current++
      cancelApproval()
      approveCaption(false)
      setFileOpen(false)
      setPreviewId(0)
      setTool(null)
    }
    window.addEventListener('nexus-lock',stop)
    window.addEventListener('nexus-flush-workbench',stop)
    return ()=>{
      window.removeEventListener('nexus-lock',stop)
      window.removeEventListener('nexus-flush-workbench',stop)
      cancelApproval()
    }
  },[])
  // The only expected change during text authorization is sendTicket becoming
  // available. Even a draft edit followed by Undo invalidates this identity.
  const sendContext=useMemo(()=>({}),[contact.phone,contact.account,contact.lastId,version,quoted?.id,
    history?.generation,history?.readOnly,draft,drafts.file?.token,!!drafts.notice,replying,drawer,panel,
    directSender,direct&&active,direct&&device?.ticket,direct&&device?.approval,direct&&device?.phone,
    direct&&device?.sendFiles,direct&&device?.media,captionApproved,direct&&history?.deliveryWarning,
    direct&&history?.pendingReply,choice?.mode,choice?.language,outgoing])
  useLayoutEffect(()=>{
    sendEpoch.current++
    if(direct&&(approval.current||tool?.enable)){
      cancelApproval()
      if((tool?.enable||tool?.online)&&!busy){
        setTool(null)
        notify('发件账号、会话或草稿已变化，请重新核对。')
      }
    }
  },[sendTicket,sendContext])
  useLayoutEffect(()=>{
    if(!awaitingGrant)return
    const {ticket,context,epoch,expires}=awaitingGrant
    if(device?.ticket!==ticket||context&&context!==sendContext){
      waitForGrant(null)
      return
    }
    if(grantReady&&!busy){
      waitForGrant(null)
      // Both the grant response and the refreshed device list must agree.
      // Consume this once, with no queued retry and no call to send.start.
      if(context&&directText&&canPrepare&&!tool&&sendEpoch.current===epoch+1&&
          Date.now()<expires&&!document.hidden)prepareOnline()
      return
    }
    const timer=setTimeout(()=>{
      waitForGrant(null)
      notify('发送授权尚未同步，请核对连接状态。')
    },Math.max(0,expires-Date.now()))
    return ()=>clearTimeout(timer)
  },[awaitingGrant,grantReady,device?.ticket,sendContext,busy])
  function enableReplies(files){
    run(async()=>{
      if(direct&&(!directReady||!canReview||tool.epoch!==sendEpoch.current||
          tool.upgrade!==!!device.send||files&&!device.media||tool.requireFiles&&!files)){
        setTool(null)
        throw Error('接收账号或会话已变化，请重新开启回复。')
      }
      const previewText=tool.previewText&&!files
      const expires=Date.now()+8000
      try{
        const granted=await call('device.enableSend',{...tool.enable,...files&&{sendFiles:true},confirm:true})
        if(previewText&&(!activeSender(threadRef,granted)||!granted.send||granted.sendFiles||
            granted.ticket!==device.ticket||granted.phone!==device.phone||granted.approval!==device.approval))
          throw Error('发送授权与当前账号不一致，请重新核对。')
      }catch(error){
        if(!direct)throw error
        if(mounted.current)setTool(current=>current===tool?{...tool,error:error.message}:current)
        return
      }
      window.dispatchEvent(new Event('nexus-devices'))
      if(direct&&!mounted.current)return
      if(direct)waitForGrant({ticket:tool.enable.ticket,files,expires,epoch:tool.epoch,context:previewText?sendContext:null})
      setTool(null)
      if(previewText)return
      notify(files?'已开启附件发送，草稿未发送。请先预览并核对。':
        direct?'已开启文字回复，草稿未发送。请先预览并核对。':'已开启回复，草稿未发送。点击发送或按回车直接发送。',true)
    })
  }
  function prepareOnline(from) {
    if(!canPrepare||tool)return
    const instant=from==='enter'&&enterSends
    const epoch=sendEpoch.current
    if(device&&!device.send)return openGrant()
    run(async()=>{
      const lease=transfers.coordinator?.reserve({...threadRef,epoch})
      approval.current=lease
      let held=false
      try{
        if(await flush()===false||!mounted.current)return
        lease?.check({...threadRef,epoch:sendEpoch.current})
        if(direct&&(fileDraft||quoted)){
          await checkMediaAccess(!!fileDraft)
          lease.check({...threadRef,epoch:sendEpoch.current})
        }
        const proof={...replyProof(),...thirdText&&{connection:device.ticket,approval:device.approval},
          ...quoted&&{quoteId:quoted.id},...choice?.mode==='translated'&&{outgoingText:outgoing}}
        const {available,reason,phone:sender}=await call('send.available',{role:proof.role,account:proof.account,peer:proof.phone})
        if(available&&(!device?.send||device.phone!==sender))throw Error('发件账号已变化，请刷新连接后重新发送。')
        lease?.check({...threadRef,epoch:sendEpoch.current})
        const preview=available?await prepareReply(proof,sender,quoted):null
        if(!mounted.current)return
        if(epoch!==sendEpoch.current)throw Error('连接、会话或草稿已变化，未发送。')
        if(direct&&preview)checkPreview(proof,preview,sender,reconciling,drafts.file)
        local.clear()
        const item={proof,preview,reason,sendTicket,approval:lease,language:choice?.language,directText}
        if(direct&&!instant||!preview||preview.unconfirmedAt||preview.repeatAt){
          setTool({online:item})
          held=!!lease&&!!preview
        }else if(direct)await deliver(item)
        else await submitReply(item)
      }finally{
        if(!held&&approval.current===lease)cancelApproval()
      }
    })
  }
  function approved(item,action){
    if(!direct)return action()
    if(!mounted.current||!canPrepare||!device?.send||item.sendTicket!==sendTicket||
        item.approval!==approval.current||item.proof.expectedDraft!==draft||item.preview.text!==outgoing)
      throw Error('发送授权或外发内容已改变，请重新核对。')
    checkPreview(item.proof,item.preview,device.phone,reconciling,drafts.file)
    return item.approval.submitPrivate({...threadRef,epoch:sendEpoch.current},action)
  }
  async function deliver(item,repeat){
    try{
      await approved(item,()=>submitReply(item,repeat))
      if(mounted.current)setTool(null)
    }catch(e){
      // The bridge may have persisted the reviewed translation before the
      // renderer lost its response. Never revert it or retry automatically.
      if(direct&&mounted.current){
        try{
          const data=await request('thread')
          if(!mounted.current)return
          drafts.load(data.draft,data.draftFile)
          replaceHistory(data)
        }catch{if(mounted.current){reloadDraft.current=true;setFailure('无法核实提交结果，请先刷新会话。')}}
      }
      if(mounted.current)setTool({online:{...item,outcome:e.message}})
    }finally{cancelApproval()}
  }
  function submitOnline(verified,repeat) {
    run(async()=>{
      const item=tool.online
      if(!item.preview.unconfirmedAt)return deliver(item,repeat)
      let result
      try{result=await approved(item,()=>sendOnce(item,verified))}
      catch(e){result={error:e.message}}
      finally{cancelApproval()}
      if(!mounted.current)return
      if(result.phase==='resolved'){
        if(verified==='sent')setQuoted(null)
        setTool(null);setRestore('');operation.current=null
        notify('已登记手机核对结果，没有发送消息。',true)
        try{
          const data=await request('thread')
          if(!mounted.current)return
          drafts.load(data.draft,data.draftFile)
          scroll.current='bottom';replaceHistory(data)
        }catch{reloadDraft.current=!!direct;setFailure('操作已完成，暂时无法刷新会话。')}
      }else{
        const outcome='核对结果未能保存。'
        setTool({online:{...item,outcome:outcome+(result.error||'')}})
      }
      await refresh()
    })
  }
  function send(e,proof) {
    e.preventDefault()
    if(direct&&!demo)return
    if(quoted&&incoming===null)return prepareOnline()
    const outgoing = incoming===null
    const text = (incoming ?? draft).trim()
    if ((!text && !(outgoing&&drafts.file)) || waiting) return
    run(async()=>{
      const stored=await drafts.record(local,outgoing,(expectedDraft,expectedFile,recoveryKey)=>{
        if(!outgoing)return request('record',{text,outgoing,operation:note.key??=randomKey()})
        const payload={text,outgoing,expectedDraft,expectedFile,recoveryKey,...(proof&&{...proof,manual:true})}
        const signature=JSON.stringify(payload)
        if(operation.current?.signature!==signature)
          operation.current={signature,key:randomKey()}
        return request('record',{...payload,operation:operation.current.key})
      })
      if(!stored)return
      if(proof)setTool(null)
      operation.current=null
      if(stored.repeated)notify('上次已保存，未重复记录。',true)
      if(!outgoing)setIncoming(null)
      if (!mounted.current) return refresh()
      if (outgoing) setRestore('')
      scroll.current='bottom'
      setExcerpt(false)
      try {
        replaceHistory(await request('thread'))
        await refresh()
      } catch {setFailure('已保存，暂时无法刷新会话。')}
    })
  }
  function insert(text) {
    const updated=(incoming??draft)+((incoming??draft)?'\n':'')+text
    if(updated.length>16000) throw new Error('草稿不能超过 16000 字。')
    type(updated)
  }
  const names={customer:contact.name,assistant:extra.assistantName}
  const picking=usePhrasePicker({draft,phrases:extra.phrases,names,insert:type,editor,
    enabled:replying&&!reconciling&&!waiting&&!drafts.notice&&!drafts.file&&!history?.readOnly})
  function openTranslation(message){
    run(async()=>{
      if(!message&&await flush()===false)throw Error('请先核对草稿。')
      if(!mounted.current)return
      setTool(null)
      const messageId=message?.id||0
      translate({contact,messageId,original:message?.text??draft,file:drafts.file?.token||'',task:message?tasks[messageId]:draftTask,
        replace(value){
          local.clear();operation.current=null
          setRestore({original:draft,value})
          drafts.load(value,drafts.file)
        }})
    })
  }
  async function afterChange(next,update) {
    if(!mounted.current)return
    if(next)setExtra({...next,photo:extra.photo,photoVersion:extra.photoVersion})
    if(update==='metadata')return refresh()
    if(update){
      scroll.current=update==='bottom'||atBottom.current&&!updated&&!excerpt&&!history?.anchor?'bottom':null
      setExcerpt(false)
      replaceHistory(await request('thread'))
      await refresh()
    }
  }
  const showSend=online&&(direct?directSender&&(!fileDraft||fileGrant):hasReply)
  const sendTitle=pause?'恢复连接后请重新发送':
    direct&&!hasReply?'输入消息后可预览发送':
    direct&&reconciling?'核对上次发送':
    !device?.send?'核对发送权限':
    direct?'预览发送至 '+contact.phone:'以'+privateLabel(contact.role)+' '+contact.account+' 发送至 '+contact.phone
  const input=<textarea ref={editor} {...picking.field} rows={direct?1:2} maxLength={16000} data-chat-draft={replying?'':null} aria-label={replying?'回复草稿':'客户来信'}
    placeholder={fileDraft?'添加说明（可选，仅发送原文）':direct?'输入消息':replying?'以'+privateLabel(contact.role)+' '+contact.account+' 回复…':'记录客户来信原文…'}
    value={incoming ?? draft} disabled={!history} readOnly={busy||reconciling||reloadDraft.current}
    onInput={e=>type(e.currentTarget.value)} onBlur={flush}
    onPaste={trial?null:pasteFiles(stageFiles)}
    style={{height:options.composeHeight?options.composeHeight+'px':null}}
    onPointerDown={e=>resizeStart.current=e.currentTarget.offsetHeight}
    onPointerUp={e=>{if(e.currentTarget.offsetHeight!==resizeStart.current)configure({composeHeight:e.currentTarget.offsetHeight})}}
    onKeyDown={e=>{
      picking.keyDown(e)
      if(e.key==='Enter'&&!e.defaultPrevented&&!e.shiftKey&&!e.altKey&&!e.isComposing&&e.keyCode!==229){
        e.preventDefault()
        if(e.repeat)return
        if(direct&&!demo)prepareOnline('enter')
        else if(!online)send(e)
        else if(device||e.ctrlKey||e.metaKey)prepareOnline()
        else notify('未连接，草稿已保留。如需仅在本机记录，请点击「记录回复」。')
      }
      if(e.altKey&&(e.key==='ArrowUp'||e.key==='ArrowDown')){
        e.preventDefault()
        const height=e.currentTarget.offsetHeight+(e.key==='ArrowUp'?12:-12)
        configure({composeHeight:Math.max(40,Math.min(height,Math.floor(innerHeight/4)))})
      }
    }}/>
  return <>
    <section class={direct?'chat-center direct-thread':'chat-center'} {...frame.attrs} onKeyDown={formatDraft} {...fileDrop(!trial&&(direct?canSelect:canAttach),stageFiles)}>
      {frame.grip}
      <header class="chat-bar">
        <button class="icon mobile-list" aria-label="会话列表" onClick={()=>setDrawer('list')}><List/></button>
        {direct&&contact.phone?<ChatCard key={readingKey} contact={cardContact} info={chatInfo}/>:
          <ChatAvatar {...{contact,extra,notify}} label="查看会话头像"/>}
        <div class="chat-peer">
          <div><h2 title={contact.name}>{contact.name}</h2><Badge class="sender" data-account={contact.account}>{privateLabel(contact.role)} {contact.account}</Badge></div>
          <div>{direct&&<PeerPresence device={active!==false&&device} contact={cardContact}/>}
          {!demo&&!trial&&!history?.readOnly&&<button type="button" class="chat-connection"
            data-live={!!device&&!pause} data-paused={!!pause}
            title={privateLabel(contact.role)+' '+contact.account+' · '+connection+'，打开账号管理'}
            onClick={()=>go('accounts',{role,tab:'accounts',code:contact.account})}>
            {connection}{device&&<span>{device.transport==='device'?deviceName(device):device.liveStatus==='live'?'WAHA 实时':'WAHA 定时'}</span>}
          </button>}</div>
        </div>
        <button class="icon chat-find" title="查找当前会话 · Ctrl+F" aria-keyshortcuts="Control+F Meta+F" aria-label="查找当前会话" disabled={!history||busy}
          onClick={()=>setTool({tab:'history'})}><Search/></button>
        <button class="icon chat-tools" title="会话工具" aria-label="会话工具" disabled={!history||busy} onClick={()=>setTool({})}><Ellipsis/></button>
        {frame.control}
        <button class="icon profile-toggle" onClick={showProfile} aria-label="客户资料"><User/></button>
      </header>
      {unreadAcrossPages&&!excerpt&&!history.anchor&&<button class="link older" disabled={busy} onClick={()=>moreHistory(false)}>还有未加载的未读消息 · 加载更早消息</button>}
      {unread&&!!(device?.autoRead||device?.phoneRead)&&!unreadAcrossPages&&!excerpt&&!history?.anchor&&<ReadingGuide pane={scroller}/>}
      {!!multi.length&&(direct?<ForwardSelection items={multi} ready={!demo&&!history.readOnly&&multi.every(canForward)}
        forward={()=>setTool({items:multi,tab:'forwardTo'})} cancel={()=>setMulti([])}>
        <button class="link" onClick={()=>setTool({items:multi})}>更多操作</button>
      </ForwardSelection>:<div class="chat-selection"><span>已选 {multi.length} 条</span>
        <button class="link" onClick={()=>setTool({items:multi})}>批量操作</button>
        <button class="link" onClick={()=>setMulti([])}>取消</button></div>)}
      {direct&&history&&!multi.length&&<PinnedMessages pins={history.pins} name={contact.name} locate={locateMessage} disabled={marking}
        remove={canMark&&(pin=>mark('pin',pin.id,false))}>{pinText}</PinnedMessages>}
      <div class="messages" ref={scroller}>
        {failure && <button class="btn" onClick={()=>load()}>{failure} 查看最新消息</button>}
        {excerpt ? <button class="link older" onClick={()=>{scroll.current='bottom';setExcerpt(false)}}>返回最新消息</button> :
          history?.hasMore ? <button class="link older" disabled={busy} onClick={()=>moreHistory(false)}>更早的消息</button>:
          backfill.start&&<button class="link older" disabled={waiting} onClick={backfill.start}>从手机补收</button>}
        {messages?.map((message,i)=>{
          const evidence = message.evidence && !message.outgoing
          const located=!excerpt&&history.anchor===message.id
          const source=message.id===quoted?.id
          return <div key={message.id} data-live-id={message.id} data-outgoing={message.outgoing} data-unread-live={!!message.unreadLive} ref={located?anchor:source?quoteSource:null} class={located?'chat-anchor':source?'chat-source':null} tabIndex={located||source?-1:null}>
            {message.day!==messages[i-1]?.day && <div class="date-rule">{dayLabel(message.day)}</div>}
            <div ref={evidence?proof:null} class={evidence?'evidence':''} tabIndex={evidence?-1:null}>
              <Message direct={direct} media={direct&&bubbleMedia(message)?
                <BubbleMedia item={message} pinned={atBottom} {...identity} scope={fileScope}/>:null} continued={direct&&message.day===messages[i-1]?.day&&message.outgoing===messages[i-1]?.outgoing}
                contact={contact} message={message} demo={demo} translation={translation} keyword={evidence && contact.keyword}
                quote={direct&&!multi.length&&message.canQuote&&quote}
                forward={direct&&!demo&&!history.readOnly&&canForward(message)?()=>setTool({items:[message],tab:'forwardTo'}):null}
                mark={canMark&&message.change!=='revoke'?(op,value)=>mark(op,message.id,value):null}
                shared={direct&&sharedPin(history.pins,message.id)}
                locate={locateMessage}
                notify={notify} task={tasks[message.id]} translate={!direct&&!waiting&&!multi.length&&!message.filename&&message.text?()=>openTranslation(message):null}
                react={direct&&sendTicket&&!multi.length&&!waiting&&(message.canQuote||message.filename)&&message.change!=='revoke'?
                  emoji=>setTool({items:[message],react:emoji}):null}
                menu={()=>setTool({items:[message]})} checked={selectedIds.includes(message.id)} multi={!!multi.length}
                toggle={()=>setMulti(selectedIds.includes(message.id)?selectedIds.filter(id=>id!==message.id):[...selectedIds,message.id])}
                suggest={!thirdText && !restricted && !history.readOnly && !message.outgoing && !message.preserved && canSuggest ? ()=>setSelected(message.id) : null}>
                {bilingualActive&&translation&&!message.translation&&!message.outgoing&&!message.filename&&
                  !message.preserved&&message.change!=='revoke'&&bilingual.bubble(message)}
                {!multi.length&&message.filename&&fileMime(message.filename)&&!(direct&&bubbleMedia(message))&&<>
                  <button class="link chat-inline" aria-expanded={previewId===message.id}
                    onClick={()=>setPreviewId(previewId===message.id?0:message.id)}>
                    <ChevronDown/>{previewId===message.id?'收起预览':'就地预览'}
                  </button>
                  {previewId===message.id&&<Attachment {...identity} scope={fileScope} id={message.id} inline/>}
                </>}
              </Message>
            </div>
            {selected===message.id && <Suggestion message={message} replacing={!!contact.result}
              onSave={suggest} busy={busy} cancel={()=>setSelected(null)}/>}
          </div>
        })}
        {sending&&!excerpt&&!history?.anchor&&<SendingBubble account={privateLabel(contact.role)+' '+contact.account} body={transfer.translated?'正在提交已核对的译文':draft} file={drafts.file?.filename}/>}
        {!excerpt&&history?.hasNext&&<button class="link older" disabled={busy} onClick={()=>moreHistory(true)}>较新的消息</button>}
        {messages?.length===0 && <p class="empty">{direct?'暂无消息记录。':device?'此会话暂未收到消息记录，可以先发送消息。':'还没有消息。可记录客户来信或'+privateLabel(role)+'回复。'}</p>}
        {!canSuggest && <button class="link review-mobile" onClick={showProfile}><CircleAlert/>{contact.label}待核对<ArrowRight/></button>}
      </div>
      {!updated&&!excerpt&&!history?.anchor&&<div class="chat-jump">
        <button class="icon" aria-label="回到底部" title="回到底部" onClick={()=>{scroller.current.scrollTop=scroller.current.scrollHeight}}><ArrowDown/></button>
      </div>}
      {backfill.link}
      {!excerpt&&(updated||!!history?.anchor)&&<button class="link chat-latest" disabled={busy} onClick={latest} aria-live="polite">
        <ArrowDown/>{newer?'有新消息 · 查看最新':history.anchor?'当前为历史上下文 · 返回最新消息':'已补收历史消息，刷新会话'}
        {newer&&unread&&<span>{contact.unreadMessages||1} 条未读</span>}
      </button>}
      {quoted&&replying&&<ReplyBar message={quoted} name={contact.name} disabled={waiting||reconciling} locate={locateQuote}
        cancel={()=>{setQuoted(null);editor.current?.focus()}}/>}
      {direct&&replying&&!history?.readOnly&&forwards.view}
      {replying&&drafts.file&&<div class="chat-draft-attachment" data-direct={direct?'':null}>
        <button class="link chat-pending-file" aria-label={direct?'预览草稿附件':null} title={drafts.file.filename} onClick={()=>setFileOpen(true)}>
          {direct?<FileLabel item={drafts.file}/>:<><Paperclip/>草稿附件 · <span>{drafts.file.filename}</span></>}
        </button>
        {!history?.readOnly&&!restricted&&!reconciling&&<button class="icon" disabled={!canRemove} aria-label="移除草稿附件"
          title="移除草稿附件" onClick={removeAttachment}><X/></button>}
        {online&&direct&&<small class={tooLong?'attention':''} role="status">原文说明 {draftLength} / 1024
          {tooLong?' · 请缩短说明':draftLength>0&&/\.(mp3|wav|ogg)$/i.test(drafts.file.filename)?' · 将按文件发送':' · 不翻译'}</small>}
        {online&&!direct&&<small class={tooLong?'attention':''} role="status">附言 {draftLength} / 1024
          {tooLong?' · 请缩短附言后再在线发送':draftLength>0&&/\.(mp3|wav|ogg)$/i.test(drafts.file.filename)?' · 带附言的音频将按文档发送':''}</small>}
      </div>}
      {history?.readOnly||restricted ? <ReadOnlyDraft draft={draft} incoming={incoming} deleted={history?.deleted}
        reason={rebound?'发件账号绑定已改变，请复制保留文字并重新打开会话。':
          unbound?'尚未登记'+privateLabel(role)+'账号绑定，当前只可查看历史。':
          thirdText&&!history?.readOnly?'请连接此会话的三方账号后回复。':null}/> : <form class="compose" onSubmit={send} data-direct={direct?'':null}>
        {direct?<SendRoute from={privateLabel(role)+' '+contact.account+(device?.phone?' · '+device.phone:'')} to={contact.name+' · '+(contact.phone||'尚无号码')}/>:
          online&&device?.send&&<SendRoute from={privateLabel(contact.role)+' '+contact.account} to={contact.name+' · '+contact.phone}/>}
        {local.statusLine(send)}
        {replying&&!busy&&history?.deliveryWarning&&<div class="seat-warning" role="status">
          {reconciling?'上次发送结果尚未确认，请先在手机核对。相同内容已禁止重发。':history.deliveryWarning}
        </div>}
        {history&&replying&&!reconciling&&drafts.copies()}
        {replying && drafts.notice}
        {online&&canReview&&!draft&&!drafts.file&&!history.deliveryWarning&&
          <ReplyShortcuts phrases={extra.phrases} {...{names,editor}} insert={type} manage={extra.phrases?.length?()=>setTool({phrases:true}):null}/>}
        {picking.view}
        {replying&&<PhraseGap {...{draft,editor}}/>}
        {!direct&&input}
        {fileDraft&&draftLength>0&&!reconciling&&<label class="direct-caption">
          <input type="checkbox" disabled={waiting||tooLong||!!drafts.notice} checked={captionApproved}
            onChange={e=>approveCaption(e.currentTarget.checked)}/>确认使用原文说明
        </label>}
        {!direct&&<div>
          {!trial&&!backupDevice(device)&&replying&&!drafts.file&&!quoted&&<>
            <input type="file" hidden ref={picker} accept={fileTypes} aria-label="选择草稿附件"
              onChange={e=>{stageFiles(e.currentTarget.files);e.currentTarget.value=''}}/>
            <button class="icon" type="button" aria-label="添加草稿附件" disabled={!canAttach}
              title="选择、拖放或粘贴一个附件，最大 8 MiB" onClick={()=>picker.current.click()}><Paperclip/></button>
          </>}
          <button class="icon" type="button" aria-label="插入常用语或附件" title="常用语、附件和录音" disabled={waiting} onClick={()=>setTool({tab:'phrases'})}><MessageIcon/></button>
          {online&&role==='assistant'&&<button type="button" class="link" disabled={waiting||!!drafts.notice||newer||!!history?.anchor||excerpt}
            onClick={async()=>{if(await flush()!==false&&mounted.current)setTool({reply:replyProof()})}}>
            {extra.model?'AI 回复':'授权 AI'}</button>}
          {replying&&draftLength>0&&<button class="link" type="button" disabled={waiting||!!drafts.notice}
            onClick={()=>openTranslation()}><Languages/>{draftTask?.status==='处理失败'?'草稿翻译失败 · 重试':'翻译草稿'}</button>}
          {restore?.value===draft&&replying&&<button class="link" type="button" disabled={waiting||!!drafts.notice}
            onClick={()=>type(restore.original)}>恢复原稿</button>}
          {messages?.some(m=>m.translation) &&
            <button class="link" type="button" aria-pressed={translation} onClick={()=>setTranslation(!translation)}>
              <Languages/>{translation?'隐藏译文':'显示译文'}
            </button>}
          <button class="link" type="button" disabled={waiting} onClick={()=>{local.clear();setIncoming(replying?'':null)}}>
            {replying?<><Notebook/>记录来信</>:<><X/>取消来信</>}
          </button>
          {hasReply&&!quoted&&<button class="link" type="button"
            disabled={!canReview} title={contact.phone?'阅读最新消息后，可复制文字或导出附件':'请先补充客户号码'} onClick={handoff}>复制或导出</button>}
        </div>}
        <footer class="chat-reply-actions">
          {directSender&&replying&&!quoted&&!fileDraft&&!reconciling&&<>
            {fileGrant&&<>
              <input type="file" hidden ref={picker} accept={fileTypes} aria-label="选择草稿附件" onChange={pickedAttachment}/>
              <input type="file" hidden ref={imagePicker} accept=".png,.jpg,.jpeg,.webp" aria-label="选择草稿图片" onChange={pickedAttachment}/>
              <button class="link direct-attach" type="button" aria-label="添加草稿图片" disabled={!canSelect}
                title="选择 PNG、JPG 或 WebP 图片，最大 8 MiB" onClick={()=>chooseAttachment(imagePicker)}><ImageIcon/>图片</button>
            </>}
            <button class="link direct-attach" type="button" aria-label="添加草稿附件" disabled={!canSelect}
              title={fileGrant?'选择、拖放或粘贴图片、音视频、PDF、TXT 或 XLSX，最大 8 MiB':
                device.media?'授权本次连接逐条发送附件':'请先为本次连接开启媒体附件'}
              onClick={()=>chooseAttachment(picker)}><Paperclip/>附件</button>
          </>}
          {fileDraft&&directSender&&!fileGrant&&<button class="link direct-attach" type="button"
            disabled={!directReady||!canReview} onClick={needFileGrant}><Paperclip/>开启附件发送</button>}
          {bilingualActive&&!fileDraft&&bilingual.composer}
          {direct&&replying&&<EmojiPicker disabled={waiting||!!drafts.notice}/>}
          {direct&&input}
          {directSender&&replying&&<VoiceNote hidden={draftLength>0||!!fileDraft||!!quoted||reconciling} ready={canSelect&&!draftLength}
            granted={!!fileGrant} requestGrant={needFileGrant} stage={stageFiles} notify={notify}/>}
          {sending?<small class="chat-submitting" role="status"><Clock/>发送中，可切换会话</small>:
          transfer&&hasReply?<small role="status">此{privateLabel(role)}正在发送其他回复，草稿会保留</small>:
          pause&&hasReply?<small role="status">{pause}，发送暂停 · {quoted?'保留草稿和引用':'保留草稿'}</small>:
          direct&&!demo?<small class={directSender&&device.send&&!awaitingGrant&&!reconciling&&!unread&&!newer&&!history?.anchor&&!excerpt&&!fileDraft?'direct-keys':''}>{!contact.phone?'客户尚未绑定号码，暂不可发送':
            !device?'尚未连接此会话的发件账号 · 仅保存草稿':
            !directSender?'当前连接仅接收 · 请核对 Baileys '+privateLabel(role)+'账号':
            awaitingGrant?'正在核对发送授权…':
            fileDraft&&!device.media?'请为此账号重新连接并开启媒体附件':
            fileDraft&&!fileGrant?'请先开启附件发送':
            !device.send?'仅接收 · 可开启本次文字回复':
            reconciling?'仅登记手机核对结果，不会重新发送':
            unread||newer||history?.anchor||excerpt?'请先阅读最新消息':
            fileDraft?(draftLength?'附件和原文说明将一起发送':'只发送附件，不附文字'):
            fileGrant&&!hasReply?'也可粘贴或拖入文件 · 最大 8 MiB':
            enterSends?'回车直接发送 · Shift + 回车换行':'回车预览 · 核对后发送 · Shift + 回车换行'}</small>:
          <small>{replying&&extra.block&&'拦截中文 · '}{trial?'云端临时记录，不外发':demo?'仅本地模拟':!replying?'仅本机记录来信，不外发':
            device?.send?'回车发送 · Shift + 回车换行':device?'仅接收 · 可开启发送':'未连接 · 回车不发送'}
          </small>}
          {(!direct||demo)&&(!quoted||!replying)&&<button class={direct?'btn primary':'btn'} type="submit" title="仅保存记录，不会发给对方" disabled={waiting||!(hasReply||incoming?.trim())}>
            <Check/>{!replying?'保存来信':demo?'模拟发送':'记录回复'}</button>}
          {showSend&&<button class="btn primary"
            data-round={direct&&(!hasReply||device.send&&!reconciling)?'':null} type="button" aria-keyshortcuts="Enter Control+Enter Meta+Enter" aria-label="在线发送"
            disabled={!canPrepare} title={sendTitle} onClick={prepareOnline}>
            <Send/>{direct?<span>{!device.send?'开启回复':reconciling?'核对上次发送':'预览发送'}</span>:device?.send?'发送':'在线发送'}
          </button>}
        </footer>
      </form>}
    </section>
    {drafts.dialog}
    {fileOpen&&drafts.file&&<Modal title={drafts.file.filename} close={()=>setFileOpen(false)}>
      <Attachment {...identity} scope={fileScope} expectedFile={drafts.file.token} review={direct&&history?.readOnly}/>
      {!waiting&&!reconciling&&<div class="form-actions"><button class="btn" disabled={!canRemove} onClick={removeAttachment}>从草稿移除附件</button></div>}
    </Modal>}
    {backfill.dialog}
    {tool?.followup?<ChatFollowUp contact={tool.followup} {...{notify,refresh}} close={()=>setTool(null)}/>:
    tool?.reply?<ChatReply contact={{...contact,generation:history.generation}} {...{go,notify,refresh}}
      proof={tool.reply} saved={text=>{
        local.clear();operation.current=null;setRestore('')
        drafts.load(text,drafts.file)
        refresh().catch(e=>notify(e.message))
      }}
      authorized={async()=>{setExtra(await call('assistant.tools',identity));await refresh()}} close={()=>setTool(null)}/>:
    tool?.enable?<EnableReplies direct={direct} enterSends={contact.role==='assistant'&&options.enterSends===true} connection={tool.enable} busy={busy} close={()=>setTool(null)} previewText={tool.previewText}
      submit={enableReplies} media={direct&&device?.media} requireFiles={tool.requireFiles} upgrade={tool.upgrade} error={tool.error}/>:
    tool?.online?<OnlineSend item={tool.online} busy={busy} submit={submitOnline} close={()=>{cancelApproval();setTool(null)}}
      manage={()=>{cancelApproval();setTool(null);go('accounts',{role,tab:'accounts',code:contact.account})}}>
      {fileDraft&&tool.online.preview?.fileToken===fileDraft.token&&fileMime(fileDraft.filename)&&
        <Attachment {...identity} scope={fileScope} expectedFile={fileDraft.token} review/>}
    </OnlineSend>:
    tool?.handoff?<ReplyHandoff item={tool.handoff} request={request} save={send} saving={busy} saveError={local.error}
      close={()=>{local.clear();setTool(null)}}/>:tool?.phrases?<PhraseManager account={contact.account} role={contact.role} close={()=>setTool(null)}
      changed={next=>setExtra(prev=>({...prev,phrases:next.phrases,assistantName:next.name}))}/>:tool&&<ChatTools managePhrases={()=>setTool({phrases:true})} names={names} {...{tool,demo,go,openChat,insert,extra,contact,draft,notify,afterChange,flush,openTranslation}} readOnly={direct||history?.readOnly}
      textOnlyDevice={backupDevice(device)} contactsPaused={device?.archiveWaiting||device?.archiveLimited}
      generation={history?.generation} sendTicket={sendTicket} directRead={direct} attachDraft={!direct&&canAttach?attachDraft:null} backfill={backfill.start}
      quote={quote} fileScope={fileScope}
      historySearch={historySearch} locate={(id,select)=>{setTool(null);load(id,select)}}
      close={()=>setTool(null)} setMulti={setMulti} incoming={incoming!==null} store={quotes}/>}
    <Profile extra={extra} go={go} contact={contact} decide={decide} busy={waiting} locate={locate} close={close} revision={revision} notify={notify}
      schedule={!trial&&!waiting&&history&&!history.readOnly?async()=>{
        if(await flush()!==false&&mounted.current)setTool({followup:contact})
      }:null}/>
  </>
}

function WaitingComposer({role,account,phone,lastPendingId,directoryGeneration,page,latest,device,restricted,transfers,notify,refresh,login,go,quoted,setQuoted}) {
  const {generation,draft:initial,draftFile,canSend,deliveryWarning}=page.composer
  const identity={role,account,phone,generation,lastPendingId,directoryGeneration}
  const editor=useRef(),picker=useRef(),alive=useRef(true)
  const [busy,setBusy]=useState(false)
  const [failure,setFailure]=useState(false)
  const [tool,setTool]=useState(null)
  const transfer=transfers.pending.find(t=>t.account===account)
  const sending=transfer?.phone===phone
  const [syncing,setSyncing]=useState(sending)
  const locked=busy||sending||syncing
  const update=args=>call('assistant.waitingDraft',{...identity,...args})
  const drafts=useSharedDraft(update,notify,()=>setFailure(true),changed=>{
    if(alive.current&&changed)refresh().catch(e=>notify(e.message))
  },identity)
  const {draft,file,flush}=drafts
  const [{phrases,name:assistantName},setPhrases]=useState({phrases:[]})
  const names={assistant:assistantName}
  const picking=usePhrasePicker({draft,phrases,names,insert:drafts.type,editor,enabled:!locked&&!file&&canSend&&!failure})
  useEffect(()=>{
    if(!canSend)return
    let active=true
    call('assistant.phrases',{account}).then(list=>{if(active)setPhrases(list)})
      .catch(()=>{if(active)setPhrases({phrases:[]})})
    return ()=>{active=false}
  },[account,generation,canSend])
  useLayoutEffect(()=>{
    drafts.load(initial,draftFile)
    return ()=>{alive.current=false}
  },[])
  async function reload(){
    const {composer}=await call('assistant.pending',{account,phone,lastPendingId})
    if(!alive.current||composer?.generation!==generation)return
    drafts.load(composer.draft,composer.draftFile)
    if(!composer.draft&&!composer.draftFile)setQuoted(null)
  }
  useLayoutEffect(()=>{
    if(sending){setSyncing(true);return}
    if(syncing)reload().catch(e=>notify(e.message)).finally(()=>setSyncing(false))
  },[sending])
  useLayoutEffect(()=>{
    if(quoted)editor.current?.focus()
  },[quoted])
  const warning=useRef(deliveryWarning)
  useLayoutEffect(()=>{
    if(warning.current&&!deliveryWarning&&!initial&&!draftFile&&drafts.clearDelivered())setQuoted(null)
    warning.current=deliveryWarning
  },[deliveryWarning])
  const pause=device?.phase==='reconnecting'||device?.archiveWaiting
  const connection=device&&!pause?device.ticket+'/'+device.approval:''
  const proof={...identity,waiting:true,latestPendingId:page.latestPendingId,replyHead:page.replyHead,
    expectedDraft:draft,expectedFile:file?.token||'',quoteId:quoted?.id}
  const issue=failure?'草稿未保存，请复制保留后重新打开':
    !canSend?'请核对国际号码、排除设置或号码归属':restricted?'当前连接未覆盖此号码':!device?'此号码未连接':pause?'正在恢复连接':
    !latest?'返回最新消息后可回复':transfer?'此'+privateLabel(role)+'正在发送':file&&!device.media?'本次连接未授权媒体':''
  const enabled=!locked&&!issue&&!!(draft.trim()||file)
  useLayoutEffect(()=>{
    if(!busy&&tool?.connection&&(tool.connection!==connection||tool.latest!==page.replyHead)){
      setTool(null);notify('连接或会话已变化，请重新核对。')
    }
  },[connection,page.replyHead,tool,busy])
  const acting=useRef(false),sendEpoch=useRef(0)
  useLayoutEffect(()=>{sendEpoch.current++},[connection,device?.send,account,phone,page.replyHead,
    latest,canSend,restricted,draft,file?.token,quoted?.id,!!drafts.notice])
  async function run(action){
    if(locked||acting.current)return
    acting.current=true
    setBusy(true)
    try{
      if(await flush()!==false&&alive.current)await action()
    }catch(e){
      if(alive.current){setTool(null);notify(e.message)}
    }finally{acting.current=false;if(alive.current)setBusy(false)}
  }
  function prepare(){
    if(!enabled||tool)return
    const epoch=sendEpoch.current
    run(async()=>{
      const review={connection,latest:page.replyHead}
      if(!device.send){
        const {ticket,approval,phone:sender}=device
        setTool({...review,enable:{role,ticket,approval,account,phone:sender,peer:phone}})
        return
      }
      const preview=await prepareReply(proof,device.phone,quoted)
      if(!alive.current)return
      if(epoch!==sendEpoch.current)throw Error('连接、会话或草稿已变化，未发送。')
      const online={proof,preview}
      if(preview.unconfirmedAt||preview.repeatAt)setTool({...review,online})
      else await transfers.submit(online)
    })
  }
  function submit(verified,repeat){
    run(async()=>{
      if(tool.online.preview.unconfirmedAt){
        await sendOnce(tool.online,verified)
        await reload()
        await refresh()
      }else await transfers.submit(tool.online,repeat)
      setTool(null)
    })
  }
  function changeFile(files){
    if(files&&(files.length!==1||file||quoted||!device?.media))return notify('请确认媒体权限，并移除引用或已有附件。')
    const source=files?.[0]
    run(async()=>{
      const changes=source?{file:await attachmentData(source)}:{remove:true}
      const saved=await update({...proof,text:draft,...changes})
      if(!alive.current)return
      drafts.setAttachment(saved.draftFile)
      await refresh()
    })
  }
  return <>
    <div class="chat-waiting">
      <span>{device&&!pause?'已连接 · ':''}匹配客户中心后自动关联</span>
      {restricted&&canSend?<button class="link" onClick={()=>go('accounts',{role,tab:'accounts',code:account})}>检查接收范围<ArrowRight/></button>:
        !device&&canSend?<button class="link" onClick={login}>连接{privateLabel(role)}<ArrowRight/></button>:
        <button class="link" onClick={()=>go('customers',{q:phone,tab:'主档'})}>核对客户<ArrowRight/></button>}
    </div>
    <form class="compose" onSubmit={e=>{e.preventDefault();prepare()}} {...fileDrop(!locked&&!file&&device?.media,changeFile)}>
      {device?.send&&<SendRoute from={privateLabel(role)+' '+account} to={phone}/>}
      {deliveryWarning&&!locked&&<div class="seat-warning" role="status">{deliveryWarning}</div>}
      {quoted&&<div class="chat-draft-attachment chat-quote"><span>{quoted.body}</span>
        <button class="icon" type="button" disabled={locked} aria-label="取消在线引用" onClick={()=>setQuoted(null)}><X/></button>
      </div>}
      {file&&<div class="chat-draft-attachment">
        <button type="button" class="link chat-pending-file" title={file.filename} onClick={()=>setTool({file})}><Paperclip/><span>{file.filename}</span></button>
        <button class="icon" type="button" aria-label="移除草稿附件" disabled={locked} onClick={()=>changeFile(null)}><X/></button>
      </div>}
      {!locked&&!draft&&!file&&!deliveryWarning&&canSend&&latest&&!failure&&
        <ReplyShortcuts {...{phrases,names,editor}} insert={drafts.type} manage={()=>setTool({phrases:true})}/>}
      {picking.view}
      <PhraseGap {...{draft,editor}}/>
      <textarea ref={editor} {...picking.field} data-chat-draft="" rows="2" maxLength={16000} aria-label="回复草稿"
        placeholder={'以'+privateLabel(role)+' '+account+' 回复 '+phone+'…'} readOnly={locked} value={draft}
        onInput={e=>drafts.type(e.currentTarget.value)} onBlur={flush} onPaste={pasteFiles(changeFile)}
        onKeyDown={e=>{
          picking.keyDown(e)
          if(e.key==='Enter'&&!e.defaultPrevented&&!e.shiftKey&&!e.altKey&&!e.isComposing&&e.keyCode!==229){
            e.preventDefault()
            if(!e.repeat)prepare()
          }
        }}/>
      <footer class="chat-reply-actions">
        <input ref={picker} type="file" hidden accept={fileTypes} onChange={e=>{
          const files=[...e.currentTarget.files];e.currentTarget.value=''
          if(files.length)changeFile(files)
        }}/>
        {!backupDevice(device)&&<button type="button" class="icon" aria-label="添加附件" title={device?.media?'添加附件':'请先授权媒体附件'}
          disabled={locked||!!file||!!quoted||!device?.media} onClick={()=>picker.current.click()}><Paperclip/></button>}
        {sending?<small class="chat-submitting" role="status"><Clock/>发送中，可切换会话</small>:
          <small>{issue||(device?.send?'回车发送 · Shift + 回车换行':'仅接收 · 点击在线发送可授权')}</small>}
        <button class="btn primary" type="button" aria-label="在线发送" aria-keyshortcuts="Enter Control+Enter Meta+Enter"
          disabled={!enabled} onClick={prepare}><Send/>{device?.send?'发送':'在线发送'}</button>
      </footer>
    </form>
    {tool?.phrases?<PhraseManager {...{account,role}} close={()=>setTool(null)} changed={setPhrases}/>:tool?.file?<Modal title={tool.file.filename} close={()=>setTool(null)}>
      <Attachment waiting={identity} expectedFile={tool.file.token}/>
    </Modal>:tool?.enable?<EnableReplies connection={tool.enable} busy={busy} close={()=>setTool(null)}
      submit={()=>run(async()=>{
        await call('device.enableSend',{...tool.enable,confirm:true})
        window.dispatchEvent(new Event('nexus-devices'))
        setTool(null)
        notify('已开启回复，草稿未发送。',true)
      })}/>:tool?.online&&<OnlineSend item={tool.online} busy={busy} submit={submit} close={()=>setTool(null)}/>}
  </>
}

// Unlinked numbers have no thread or customer id. Bind the review to the
// observed inbox head and the receiving connection. Never use the legacy
// waiting composer's submit-on-Enter path in the direct workbench.
function DirectWaitingReply({role,account,phone,lastPendingId,page,latest,active,device,transfers,notify,refresh,quoted,setQuoted,enterSends}) {
  const {generation,draft:initial,draftFile,pendingReply,deliveryWarning}=page.composer
  const {latestPendingId,replyHead}=page
  const assistant=role==='assistant',label=privateLabel(role)
  const picker=useRef(),pickedAt=useRef()
  const identity={role,account,phone,generation,lastPendingId:lastPendingId||latestPendingId}
  const ref={role,account,generation,kind:'waiting',target:phone}
  const live=useRef(true),acting=useRef(false),approval=useRef(),epoch=useRef(0)
  const [tool,setTool]=useState(null)
  const [grant,setGrant]=useState(null)
  const [busy,setBusy]=useState(false)
  const [failure,setFailure]=useState(false)
  const transfer=transfers.pending.find(t=>t.account===account&&t.role===role)
  const sending=!!transfer&&!transfer.threadId&&transfer.phone===phone
  const [syncing,setSyncing]=useState(sending)
  const locked=busy||sending||syncing
  const drafts=useSharedDraft(args=>call('assistant.waitingDraft',{...identity,...args}),notify,()=>setFailure(true),
    changed=>{if(changed&&live.current)refresh().catch(e=>notify(e.message))},identity,undefined,true)
  const {draft,file,flush}=drafts
  const sender=activeSender(ref,device)
  const filesAllowed=sender&&device.media&&device.send&&device.sendFiles
  const issue=failure?'无法核实草稿，请复制文字后重新打开会话。':
    !sender?'请连接此会话的'+label+'账号后回复。':!latest?'请先返回最新消息。':
    page.unread?'请先阅读最新消息。':transfer?'此'+label+'账号正在发送，请稍候。':
    file&&!device.media?'本次连接未开启媒体附件。':''
  const ready=active&&!locked&&!issue&&!drafts.notice
  const canSubmit=ready&&!!(draft.trim()||file)
  const directText=!file&&!deliveryWarning&&!pendingReply
  const instant=assistant&&enterSends&&directText
  const context=useMemo(()=>({}),[account,phone,generation,latestPendingId,replyHead,active,latest,
    page.unread,pendingReply,deliveryWarning,device?.ticket,device?.approval,device?.phone,device?.media,
    sender,draft,file?.token,quoted?.id,!!drafts.notice])
  function close(){
    approval.current?.cancel()
    approval.current=null
    setTool(null)
  }
  useLayoutEffect(()=>{
    drafts.load(initial,draftFile)
    function stop(){epoch.current++;close();setGrant(null)}
    window.addEventListener('nexus-lock',stop)
    window.addEventListener('nexus-flush-workbench',stop)
    return ()=>{
      live.current=false
      approval.current?.cancel()
      window.removeEventListener('nexus-lock',stop)
      window.removeEventListener('nexus-flush-workbench',stop)
    }
  },[])
  useLayoutEffect(()=>{
    epoch.current++
    if(tool&&!busy){
      close()
      notify('连接、来信或草稿已变化，请重新核对。')
    }else if(!tool)approval.current?.cancel()
  },[context,device?.send,device?.sendFiles])
  async function reload(){
    const {composer}=await call('assistant.pending',identity)
    if(!live.current)return
    if(composer?.generation!==generation)throw Error('会话已变化，请重新打开。')
    drafts.load(composer.draft,composer.draftFile)
    if(!composer.draft&&!composer.draftFile)setQuoted(null)
    await refresh()
  }
  useLayoutEffect(()=>{
    if(sending){setSyncing(true);return}
    if(syncing)reload().catch(e=>{if(live.current){setFailure(true);notify(e.message)}})
      .finally(()=>{if(live.current)setSyncing(false)})
  },[sending])
  const previous=useRef(pendingReply)
  useLayoutEffect(()=>{
    if(previous.current&&!pendingReply&&!initial&&!draftFile&&drafts.clearDelivered())setQuoted(null)
    previous.current=pendingReply
  },[pendingReply])
  async function run(action){
    if(!ready||acting.current||document.hidden)return
    const at=epoch.current
    acting.current=true
    setBusy(true)
    try{
      if(await flush()===false||!live.current)return
      if(epoch.current!==at||tool&&tool.epoch!==at)throw Error('此会话已变化，请重新核对。')
      await action(at)
    }catch(e){
      if(live.current){close();notify(e.message)}
    }finally{acting.current=false;if(live.current)setBusy(false)}
  }
  const scope={role,account,generation,waiting:true,latestPendingId,replyHead,approval:device?.approval,...!latestPendingId&&{newChat:true}}
  function enable(at,files){
    setTool({epoch:at,files,enable:{...scope,ticket:device.ticket,phone:device.phone,peer:phone}})
  }
  function attachment(files){
    if(!ready||tool||pendingReply||quoted||file)return
    if(!device.media)return notify('本次连接未开启媒体附件。')
    if(!filesAllowed)return run(at=>enable(at,true))
    if(!files){pickedAt.current=epoch.current;picker.current.click();return}
    if(files.length!==1)return notify('每份草稿只能添加一个附件。')
    changeFile(files[0])
  }
  function changeFile(source){
    run(async at=>{
      const changes=source?{file:await attachmentData(source)}:{remove:true}
      if(!live.current||at!==epoch.current)return
      const saved=await call('assistant.waitingDraft',{...identity,...scope,...changes,text:draft,expectedDraft:draft,
        expectedFile:file?.token||'',connection:device.ticket,expectedSender:device.phone})
      if(!live.current)return
      drafts.setAttachment(saved.draftFile)
      await refresh()
      window.dispatchEvent(new Event('nexus-inbox-draft'))
    })
  }
  function prepare(from){
    if(tool||!canSubmit)return
    run(async at=>{
      if(!device.send||file&&!filesAllowed)return enable(at,!!file)
      const proof={...identity,...scope,connection:device.ticket,expectedDraft:draft,expectedFile:file?.token||'',quoteId:quoted?.id}
      const lease=transfers.coordinator.reserve({...ref,epoch:at})
      approval.current=lease
      const preview=await prepareReply(proof,device.phone,quoted)
      if(!live.current)return
      lease.check({...ref,epoch:epoch.current})
      checkPreview(proof,preview,device.phone,pendingReply,file)
      const item={proof,preview,approval:lease,directText}
      if(from==='enter'&&instant&&!preview.unconfirmedAt&&!preview.repeatAt)return deliver(at,item)
      setTool({epoch:at,online:item})
    })
  }
  function authorize(files){
    run(async at=>{
      const expires=Date.now()+8000
      const result=await call('device.enableSend',{...tool.enable,confirm:true,...files&&{sendFiles:true}})
      if(!live.current)return
      if(!activeSender(ref,result)||!result.send||!!result.sendFiles!==!!files||result.ticket!==device.ticket||
          result.phone!==device.phone||result.approval!==device.approval)
        throw Error('本次授权与当前'+label+'账号不一致，请重新核对。')
      close()
      if(files)notify('附件发送已开启，请选择附件或核对草稿。',true)
      else if(!pendingReply&&!deliveryWarning)setGrant({context,epoch:at,expires})
      else notify('已开启本次文字回复，请先核对手机上的发送结果。',true)
      window.dispatchEvent(new Event('nexus-devices'))
    })
  }
  useLayoutEffect(()=>{
    if(!grant)return
    if(context!==grant.context||grant.expires<=Date.now()){setGrant(null);return}
    if(device?.send&&!busy){
      setGrant(null)
      if(epoch.current===grant.epoch+1&&ready&&!tool)prepare()
      return
    }
    const timer=setTimeout(()=>{setGrant(null);notify('授权尚未同步，请核对连接。')},grant.expires-Date.now())
    return ()=>clearTimeout(timer)
  },[context,grant,device?.send,busy])
  async function deliver(at,item,verified,repeat){
    if(!device.send||item.approval!==approval.current||item.proof.connection!==device.ticket||
        item.proof.approval!==device.approval||item.proof.expectedDraft!==draft)
      throw Error('发送授权或草稿已改变，请重新核对。')
    checkPreview(item.proof,item.preview,device.phone,pendingReply,file)
    try{
      await item.approval.submitPrivate({...ref,epoch:at},async()=>{
        if(!item.preview.unconfirmedAt)return transfers.submit(item,repeat)
        const result=await sendOnce(item,verified)
        if(result.phase!=='resolved')throw Error('核对结果未能保存。')
        await reload()
        notify('已登记手机核对结果，没有发送消息。',true)
      })
    }catch(error){
      if(live.current)try{await reload()}catch{setFailure(true)}
      throw error
    }finally{if(live.current)close()}
  }
  function submit(verified,repeat){
    run(at=>deliver(at,tool.online,verified,repeat))
  }
  return <>
    <form class="compose" data-direct="" onSubmit={e=>e.preventDefault()} {...fileDrop(ready&&!file&&!quoted&&!pendingReply,attachment)}>
      <SendRoute from={label+' '+account+(device?.phone?' · '+device.phone:'')} to={phone}/>
      {quoted&&<div class="chat-draft-attachment chat-quote"><span>{quoted.body}</span>
        <button class="icon" type="button" disabled={locked} aria-label="取消在线引用" onClick={()=>setQuoted(null)}><X/></button>
      </div>}
      {file&&<div class="chat-draft-attachment">
        <button type="button" class="link chat-pending-file" onClick={()=>setTool({file})}><Paperclip/><span>{file.filename}</span></button>
        <button class="icon" type="button" aria-label="移除草稿附件" disabled={!ready||pendingReply} onClick={()=>changeFile(null)}><X/></button>
      </div>}
      {deliveryWarning&&!locked&&<div class="seat-warning" role="status">{deliveryWarning}</div>}
      {drafts.notice}
      <footer class="chat-reply-actions">
        <input hidden type="file" ref={picker} accept={fileTypes} onChange={e=>{
          const input=e.currentTarget
          if(pickedAt.current===epoch.current&&input.files.length)attachment(input.files)
          else if(input.files.length)notify('会话已变化，请重新选择附件。')
          input.value=''
        }}/>
        <button type="button" class="icon direct-attach" aria-label="添加附件" title="添加附件"
          disabled={!ready||!!file||!!quoted||pendingReply} onClick={()=>attachment()}><Paperclip/></button>
        <EmojiPicker disabled={locked||!sender||failure||pendingReply}/>
        <textarea aria-label="回复草稿" data-chat-draft="" rows="1" maxLength={16000} placeholder="输入文字消息"
          value={draft} readOnly={locked||!sender||failure||pendingReply} onBlur={flush}
          onPaste={pasteFiles(attachment)}
          onInput={e=>drafts.type(e.currentTarget.value)} onKeyDown={e=>{
            if(e.key==='Enter'&&!e.shiftKey&&!e.altKey&&!e.isComposing&&e.keyCode!==229){
              e.preventDefault()
              if(!e.repeat&&!grant)prepare('enter')
            }
          }}/>
        <VoiceNote hidden={!!draft.trim()||!!file||!!quoted||!!pendingReply} ready={ready&&!draft.trim()&&!file&&!quoted&&!pendingReply&&!tool}
          granted={!!filesAllowed} requestGrant={()=>attachment()} stage={attachment} notify={notify}/>
        <small role="status" class={!issue&&!grant&&device?.send&&!pendingReply?'direct-keys':''}>
          {issue||(grant?'正在核对发送授权…':!device.send?'仅接收 · 可开启本次文字回复':
          pendingReply?'仅登记手机核对结果，不会重新发送':
          instant?'回车直接发送 · Shift + 回车换行':'回车预览 · 核对后发送 · Shift + 回车换行')}</small>
        <button class="btn primary" type="button" aria-label="在线发送" aria-keyshortcuts="Enter Control+Enter Meta+Enter"
          data-round={device?.send&&!pendingReply?'':null} disabled={!canSubmit||!!grant} onClick={prepare}>
          <Send/><span>{!device?.send?'开启回复':pendingReply?'核对上次发送':'预览发送'}</span>
        </button>
      </footer>
    </form>
    {drafts.dialog}
    {tool?.file?<Modal title={tool.file.filename} close={close}><Attachment waiting={identity} expectedFile={tool.file.token}/></Modal>:
      tool?.enable?<EnableReplies direct enterSends={assistant&&enterSends} connection={tool.enable} busy={busy} close={close}
      media={tool.files} requireFiles={tool.files} upgrade={tool.files&&device?.send}
      previewText={!tool.files&&!deliveryWarning&&!pendingReply} submit={authorize}/>:
      tool?.online&&<OnlineSend item={tool.online} busy={busy} close={close} submit={submit}>
        {file&&tool.online.preview?.fileToken===file.token&&fileMime(file.filename)&&
          <Attachment waiting={identity} expectedFile={file.token} review/>}
      </OnlineSend>}
  </>
}

function WaitingThread({startChat,positions,item:{role='assistant',account,phone,lastPendingId,directoryGeneration},revision,active,setDrawer,go,openChat,notify,refresh,connections,transfers,login,demo,direct,enterSends,quotes}) {
  const frame=useChatWindow()
  const online=!demo&&!trial&&connections.rows.find(r=>r.role===role&&r.account===account)
  const restricted=online&&(online.knownOnly||online.phone===phone||online.peer&&online.peer!==phone)
  const device=!restricted&&online
  const [preview,setPreview]=useState(null)
  const [quoted,setQuoted]=useState(null)
  const boundary=useRef(0)
  const stop=useRef(false)
  const [scanning,setScanning]=useState(false)
  useLayoutEffect(()=>()=>{stop.current=true},[])
  const [position,setPosition]=useState({offset:0})
  const {offset}=position
  const [page,setPage]=useState(null)
  const [search,setSearch]=useState(false)
  const [text,setText]=useState('')
  const [direction,setDirection]=useState('')
  const [category,setCategory]=useState('')
  const scroller=useRef()
  const bottom=usePinnedEnd(scroller)
  const readingKey='waiting/'+account+'/'+phone
  useLayoutEffect(()=>{
    let live=true
    const through=!page?positions.current.get(readingKey)?.through||0:offset||!bottom.current?boundary.current:0
    const chosen=historyCategory(category)
    const timer=setTimeout(()=>call('assistant.pending',{account,phone,offset,lastPendingId,directoryGeneration,text,direction,through,
      kind:chosen.kind,media:chosen.media}).then(data=>{
      if(!live)return
      if(offset&&!data.rows.length)return move(0)
      boundary.current=through||data.latestPendingId
      setPage({...data,rows:data.rows.reverse(),newer:data.latestPendingId>boundary.current})
    }).catch(e=>{if(live)setPage({error:e.message})}),text?160:0)
    return ()=>{live=false;clearTimeout(timer)}
  },[account,phone,position,revision,text,direction,category])
  const landing=useRef(0)
  useLayoutEffect(()=>{
    if(!page||page.loading)return
    const target=landing.current
    landing.current=0
    if(target&&showMessage(scroller.current,target))return
    if(bottom.current)scroller.current.scrollTop=scroller.current.scrollHeight
  },[page])
  function move(step){
    bottom.current=true
    if(!step){boundary.current=0;positions.current.delete(readingKey)}
    setPage(old=>old&&{...old,loading:true})
    setPosition({offset:step?offset+step:0})
  }
  // The offset counts within the same frozen boundary as the pages themselves.
  function jumpTo(found){
    bottom.current=false
    landing.current=found.id
    if(text||direction||category){setText('');setDirection('');setCategory('')}
    setPage(old=>old&&{...old,loading:true})
    setPosition({offset:found.offset})
  }
  const linked=page?.linkedThread
  const latest=!offset&&!page?.newer&&!page?.loading&&!text&&!direction&&!category
  const compose=!direct&&page?.composer&&!page.deleted&&!demo&&!trial
  const localRead=direct&&role==='assistant'&&page?.composer&&!page.deleted&&!linked&&!demo&&!trial
  const thirdText=direct&&role==='third'&&!demo&&!trial&&page?.composer&&!page.deleted&&!linked
  const canReply=(thirdText||localRead)&&(page.composer.canReplyText||page.composer.canReplyFile)
  const sending=transfers.pending.some(t=>t.account===account&&t.phone===phone&&!t.threadId&&(!direct||t.role===role))
  const canPass=direct&&!demo&&!trial&&!linked&&!!page?.composer?.canSend&&!page.deleted
  const [forwarding,setForwarding]=useState(null)
  // Messages picked to be forwarded together. They stay picked while older pages are opened.
  const [picks,setPicks]=useState(null)
  const passable=row=>({...row,text:row.body,time:row.stamp})
  const [marking,setMarking]=useState(false)
  const canMark=direct&&!demo&&!trial&&!linked&&!!page?.canMark
  async function mark(op,messageId,value){
    if(marking)return
    setMarking(true)
    try{
      const {id,star,pin,pins}=await call('workbench.mark',{role,account,phone,waiting:true,generation:page.composer.generation,op,messageId,value})
      if(stop.current)return
      setPage(old=>old&&{...old,pins,rows:old.rows.map(row=>row.id===id?{...row,star,pin}:row)})
      if(historyCategory(category).kind===op)setPosition(old=>({...old}))
    }catch(e){if(!stop.current)notify(e.message)}
    finally{if(!stop.current)setMarking(false)}
  }
  async function locatePin(id){
    if(showMessage(scroller.current,id))return
    try{
      const through=page.latestPendingId,found=await call('assistant.pending',{account,phone,anchor:id,through})
      if(stop.current)return
      boundary.current=through
      jumpTo(found)
    }catch(e){if(!stop.current)notify(e.message)}
  }
  const chosen=picks&&picks.map(m=>{const row=page?.rows?.find(x=>x.id===m.id);return row?passable(row):m}).filter(m=>m.canForward).sort(byTime)
  useEffect(()=>{if(page&&!page.loading&&!canPass){setForwarding(null);setPicks(null)}},[page,canPass])
  const [review,setReview]=useState(null)
  const filing=useRef(null)
  const source=direct&&role==='assistant'&&active&&latest&&!linked&&!preview&&!sending&&
    page?.composer?.canSend&&!page.deleted&&device?.background&&device.transport==='device'&&
    device.engine==='baileys'&&device.phase==='online'&&!device.archiveWaiting&&
    device.generation===page.composer.generation&&device.phone&&device.ticket&&
    page.rows.findLast(row=>!row.outgoing&&!row.threadId&&!row.cleared&&row.external.startsWith('wa:'))
  const proof=source&&{account,role,phone,sourceId:source.id,latestPendingId:page.latestPendingId,
    ticket:device.ticket,approval:device.approval,generation:device.generation,expectedSender:device.phone}
  const filingKey=proof?JSON.stringify(proof):''
  useLayoutEffect(()=>{
    function discard(){filing.current=null;setReview(null)}
    discard()
    if(!filingKey)return
    window.addEventListener('nexus-lock',discard)
    return ()=>{filing.current=null;window.removeEventListener('nexus-lock',discard)}
  },[filingKey])
  function closeReview(){if(!filing.current)setReview(null)}
  async function fileContact(){
    if(!proof||!review||review.key!==filingKey||filing.current||stop.current)return
    filing.current=review
    setReview({...review,saving:true})
    try{
      const result=await call('workbench.fileContact',{...proof,name:review.name.trim(),confirm:true})
      if(stop.current||filing.current!==review)return
      openChat(result.threadId)
    }catch(e){
      if(stop.current||filing.current!==review)return
      setReview(null)
      notify(e.message)
    }finally{if(filing.current===review)filing.current=null}
  }
  useReadingPosition(positions,readingKey,scroller,!!page?.rows&&!offset&&!page.loading&&!text&&!direction&&!category,bottom,boundary.current)
  useLayoutEffect(()=>{
    if(sending&&latest){
      bottom.current=true
      scroller.current.scrollTop=scroller.current.scrollHeight
    }
  },[sending])
  useEffect(()=>{
    const pane=scroller.current
    if(!active||text||direction||category||page?.loading||!page?.unread||!compose&&!canReply&&!localRead||preview||!pane)return
    // Keep a pinned page eligible until the operator sees the newer arrivals.
    if(!offset&&page.newer&&(device?.autoRead||device?.phoneRead))return
    const visible=page.rows.filter(row=>row.unread).map(row=>row.id)
    if(!visible.length)return
    let reading=false
    function read(){
      const payload=latest?readPayload(device,pane,phone):{}
      if(reading||!payload||!atReadingEnd(pane))return
      reading=true
      call('assistant.waitingRead',{account,role,phone,visible,generation:page.composer.generation,latestPendingId:page.latestPendingId,...payload})
        .then(refresh).catch(e=>{reading=false;notify(e.message)})
    }
    return watchReading(read,pane)
  },[active,latest,page,preview,compose,canReply,text,direction,category,offset,device?.approval,device?.ticket,device?.phoneRead,device?.autoRead,device?.phase,device?.send,device?.archiveWaiting])
  useEffect(()=>{
    if(quoted&&page?.rows?.some(m=>m.id===quoted.id&&(!m.canQuote||m.body!==quoted.body))){
      setQuoted(null);notify('原消息已变化，引用已取消。')
    }
  },[page])
  async function scan(){
    if(scanning||!linked)return
    setScanning(true)
    try{
      const message=await scanConversation({threadId:linked,account,phone,lastPendingId},stop)
      if(stop.current)return
      await refresh()
      if(stop.current)return
      notify(message,true)
      go('enrich',{threadId:linked,account})
    }catch(e){if(!stop.current)notify(e.message)}
    finally{if(!stop.current)setScanning(false)}
  }
  const cardContact={role,account,phone,generation:page?.composer?.generation,unlinked:true,portraitId:page?.portraitId}
  const chatInfo=useChatCard(direct&&active&&!linked&&!page?.deleted&&device,cardContact)
  const peerTitle=<><h2 title={phone}>{chatInfo.card?.name||phone}</h2><Badge class="sender" data-account={account}>{privateLabel(role)} {account}</Badge></>
  const connected=device?.phase==='online'&&!device.archiveWaiting
  return <section class={direct?'chat-center direct-thread':'chat-center'} {...frame.attrs} onKeyDown={formatDraft}>
    {frame.grip}
    <header class="chat-bar">
      <button class="icon mobile-list" aria-label="会话列表" onClick={()=>setDrawer('list')}><List/></button>
      {direct&&!linked&&!page?.deleted&&<ChatCard key={readingKey} contact={cardContact} info={chatInfo}/>}
      {!direct&&!linked&&!page?.deleted&&page?.portraitId>0&&<ChatAvatar key={page.portraitId} label="查看待关联会话头像" notify={notify}
        contact={{account,phone,name:phone,unlinked:true,portraitId:page.portraitId,hasPhoto:true}}/>}
      {direct&&canReply?<>
        <div class="chat-peer"><div>{peerTitle}</div>
          <div><PeerPresence device={active&&!linked&&!page?.deleted&&device} contact={cardContact}/>
          <div class="chat-connection" data-live={connected}>
            {connected?device.send?'已连接 · 可发送':'已连接 · 仅接收':device?'正在恢复连接':'未连接'}
          </div></div>
        </div></>:<>{peerTitle}<small>{linked?'已关联':'待关联'}</small></>}
      {proof&&<button type="button" class="link" aria-label="建档并打开会话" title="可选，保存到客户中心"
        onClick={()=>setReview({key:filingKey,name:''})}>建档</button>}
      {direct&&!linked&&!page?.deleted&&<button type="button" class="icon" aria-label="核对客户" title="核对客户"
        onClick={()=>go('customers',{q:phone,tab:'主档'})}><Contacts/></button>}
      {frame.control}
      {!linked&&<button class="icon chat-find" aria-label="查找当前会话" aria-keyshortcuts="Control+F Meta+F" aria-expanded={search}
        onClick={()=>{setSearch(!search);if(text||direction||category){setText('');setDirection('');setCategory('');move(0)}}}><Search/></button>}
    </header>
    {search&&!linked&&<div class="chat-pending-search">
      <label class="find"><Search/><SearchInput autoFocus type="search" maxLength={120} aria-label="查找待关联消息"
        placeholder="搜索原文或消息编号" value={text} onInput={e=>{setText(e.currentTarget.value);move(0)}}/></label>
      <select class="control" aria-label="消息方向" value={direction} onChange={e=>{setDirection(e.currentTarget.value);move(0)}}>
        <option value="">全部消息</option><option value="in">对方发来</option><option value="out">我发出的</option>
      </select>
      <select class="control" aria-label="历史类别" value={category} onChange={e=>{setCategory(e.currentTarget.value);move(0)}}>
        {(direct?historyCategories:messageHistoryCategories).map(c=><option key={c.key} value={c.key}>{c.label}</option>)}
      </select>
      <small role="status">{page?.loading?'查找中…':(page?.total??0)+' 条'}</small>
      <JumpDate notify={notify} disabled={!page||page.loading} jump={jumpTo}
        find={day=>call('assistant.pending',{account,phone,day,through:boundary.current})}/>
    </div>}
    {!!page?.unread&&latest&&!!(device?.autoRead||device?.phoneRead)&&<ReadingGuide pane={scroller}/>}
    {picks&&canPass&&<ForwardSelection items={chosen} ready forward={()=>setForwarding(chosen)} cancel={()=>setPicks(null)}/>}
    {canMark&&!picks&&<PinnedMessages pins={page.pins} name={chatInfo.card?.name||phone} locate={locatePin} disabled={marking||!!page.loading}
      remove={pin=>mark('pin',pin.id,false)}>{pinText}</PinnedMessages>}
    <div class="messages" ref={scroller} inert={!!page?.loading} aria-busy={!!page?.loading}>
      {page?.total>offset+pendingSize&&<button class="link older" onClick={()=>move(pendingSize)}>更早的消息</button>}
      {page?.rows?.map((row,index)=>{
        const author=<span class="live-author" data-quiet={direct?'':null}>{row.outgoing?'我 · '+privateLabel(role)+' '+account:'对方 · '+phone}</span>
        const day=row.stamp.slice(0,10)
        const quotable=(compose||canReply&&!page.composer.pendingReply)&&device&&row.canQuote&&!page.composer.draftFile
        const quoteRow=()=>{setQuoted(row);if(!latest){setText('');setDirection('');setCategory('');move(0)}}
        const time=<time title={row.stamp}>{direct&&<BubbleMarks {...row} shared={sharedPin(page.pins,row.id)}/>}{direct?row.stamp.slice(11,16):(row.outgoing?'我':'对方')+' · '+row.stamp}
          {row.outgoing&&row.delivery&&<Receipt delivery={row.delivery}/>}
          {!direct&&quotable&&<button class="link" onClick={quoteRow}>引用回复</button>}</time>
        const media=direct&&bubbleMedia(row),forward=canPass&&row.canForward,checked=!!chosen?.some(x=>x.id===row.id)
        return <>{direct&&day!==page.rows[index-1]?.stamp.slice(0,10)&&<div class="date-rule">{dayLabel(day)}</div>}
          <div key={row.id} data-live-id={row.id} data-outgoing={row.outgoing} data-unread-live={!!row.unread} class={'message'+(row.outgoing?' outgoing':'')+(checked?' checked':'')}>
            {!direct&&author}
            {picks?forward&&<input type="checkbox" aria-label="选择消息" checked={checked}
              onChange={e=>setPicks(e.currentTarget.checked?[...chosen,passable(row)]:chosen.filter(x=>x.id!==row.id))}/>:
            direct&&(quotable||forward||canMark&&row.canMark)&&<span class="direct-actions">
              {forward&&<button type="button" class="icon" title="转发" aria-label="转发" onClick={()=>setForwarding([passable(row)])}><ArrowUpRight/></button>}
              {quotable&&<button type="button" class="icon" title="引用回复" aria-label="引用回复" onClick={quoteRow}><Undo/></button>}
              {canMark&&row.canMark&&<MarkButtons {...row} disabled={marking} mark={(op,value)=>mark(op,row.id,value)}/>}
            </span>}
            <div class={direct?'direct-bubble':null}>{direct&&author}
              {row.reply&&<ReplyQuote reply={row.reply} name={phone}
                locate={id=>showMessage(scroller.current,id)||notify('原消息不在当前页，请点「更早的消息」查找。')}/>}
              {media&&<BubbleMedia item={row} pinned={bottom} waiting={{account,phone}}/>}
              {row.filename&&!media&&<button class="link" onClick={()=>setPreview(row)}><Paperclip/>{row.filename}</button>}
              {row.privacyNotice?<PrivacyNotice value={row.body}/>:row.body!=='[附件]'||!row.filename?pollBody(row.poll,replyBody(row.reply,direct&&row.body?<MessageText text={row.body} source={{kind:'pending',id:row.id}} notify={notify}/>:row.body)):null}{direct&&time}
            </div>{!direct&&time}
          </div></>
      })}
      {sending&&latest&&<SendingBubble account={privateLabel(role)+' '+account} body={page?.composer?.draft} file={page?.composer?.draftFile?.filename}/>}
      {linked?<p class="empty" role="status">此会话已关联客户中心的同号档案。</p>:
        !page?.rows?.length&&<p class="empty" role="status">{page?.error||(!page?'正在读取消息…':
          text||direction||category?'没有匹配的消息':page.newChat?'还没有消息。':page.directoryOnly?
            direct?'已收到 WhatsApp 会话，历史消息尚未返回。':(device&&!device.archiveWaiting?'已收到 WhatsApp 会话，历史消息尚未返回。可以先发消息。':'历史消息尚未返回。连接'+privateLabel(role)+'后可以收发消息。'):
            '这组消息已移出待关联列表，请重新选择会话。')}</p>}
      {offset>0&&<button class="link older" onClick={()=>move(-pendingSize)}>较新的消息</button>}
    </div>
    {latest&&page?.unread&&page.total>pendingSize&&!page.rows.some(row=>row.unread)&&
      <button class="link chat-latest" onClick={()=>move(pendingSize)}>更早的消息中还有未读 · 查看</button>}
    {offset>0&&!page?.newer&&!linked&&<button class="link chat-latest" disabled={!!page?.loading} onClick={()=>move(0)}><ArrowDown/>当前为较早的消息 · 返回最新消息</button>}
    {page?.newer&&!linked&&<button class="link chat-latest" onClick={()=>move(0)}><ArrowDown/>有新增消息 · 查看最新</button>}
    {linked?<div class="chat-waiting chat-linked">
      {role==='assistant'&&!page.deleted&&lastPendingId>0&&<button class="link" disabled={scanning} onClick={scan}>{scanning?'正在检查问答…':'检查本会话补档'}</button>}
      <button class="btn primary" onClick={()=>openChat(linked)}>打开已关联会话<ArrowRight/></button>
    </div>:
    page?.deleted?<ReadOnlyDraft deleted draft={page.composer?.draft}/>:
    canReply?<DirectWaitingReply key={page.composer.generation} active={active&&!preview&&!review}
      {...{role,account,phone,lastPendingId,page,latest,device,transfers,notify,refresh,quoted,setQuoted,enterSends}}/>:
    direct?<div class="direct-pending">
      {thirdText?<ReadOnlyDraft reason="暂不可回复。请核对号码归属，并确认此三方账号已收到对方来信。" draft={page.composer.draft}/>:
        page?.composer?<ReadOnlyDraft reason={page.composer.canSend?'收到对方来信后即可回复，请核对当前账号的接收范围。':
          '号码归属或接收权限已变化，请核对后再回复。'} draft={page.composer.draft}/>:null}
      {startChat&&page?.composer?.canSend&&canStartChat(device)&&<button type="button" class="btn" onClick={()=>startChat({account,phone})}>核实号码后发消息</button>}
    </div>:
    compose?<WaitingComposer key={page.composer.generation}
      {...{role,account,phone,lastPendingId,directoryGeneration,page,latest,device,restricted,transfers,notify,refresh,login,go,quoted,setQuoted}}/>:
      page?.latestPendingId?<div class="chat-waiting">请在桌面工作区连接{privateLabel(role)}后回复</div>:null}
    {proof&&review?.key===filingKey&&<Modal title="核对号码并建档" close={closeReview}>
      <div class="mt-stack">
        <div>助理 <bdi>{account}</bdi>（<bdi dir="ltr">{device.phone}</bdi>）收到来自 <strong><bdi dir="ltr">{phone}</bdi></strong> 的私聊。</div>
        <div>确认后将新建客户档案，关联并打开此会话。不会发送消息。</div>
        <label class="field">客户姓名（可选）<input maxLength={120} placeholder="留空使用来信号码" disabled={review.saving}
          value={review.name} onInput={e=>setReview({...review,name:e.currentTarget.value})}/></label>
        <div class="form-actions">
          <button type="button" class="btn" disabled={review.saving} onClick={closeReview}>取消</button>
          <button type="button" class="btn primary" disabled={review.saving} onClick={fileContact}>{review.saving?'正在建档…':'确认建档并打开会话'}</button>
        </div>
      </div>
    </Modal>}
    {forwarding&&canPass&&<PrivateForward items={forwarding} {...{role,account,notify,openChat}} store={quotes} close={()=>setForwarding(null)} done={()=>setPicks(null)}
      from={{role,account,phone,generation:page.composer.generation,waiting:true}}
      more={!picks&&(()=>{setPicks(forwarding);setForwarding(null)})}/>}
    {preview&&<Modal title={preview.filename} close={()=>setPreview(null)}>
      <Attachment waiting={{account,phone}} id={preview.id}/>
    </Modal>}
  </section>
}

function ChatLogin({direct,role='assistant',account,generation,accountRevision,tryRestore=false,stoppedTicket,connections,close,go,refresh,notify,allRoles=false,overview=false}) {
  const [rows,setRows]=useState(null)
  const [adding,add]=useState(false)
  const [device,setDevice]=useState(null)
  const [error,setError]=useState('')
  useEffect(()=>{
    let live=true
    call('maintenance.accounts').then(async({rows})=>{
      if(!live)return
      if(allRoles){
        const eligible=rows.filter(r=>Object.hasOwn(boxNames,r.role)&&r.binding&&r.enabled&&r.scope==='all')
        // With every existing device online, the scan action is for a new
        // device. Never start pairing until the user confirms its scope.
        const allConnected=eligible.every(r=>connections.rows.some(c=>c.account===r.code))
        setRows(direct&&allConnected?[]:eligible)
        return
      }
      // A completed device.stop may still be visible until the next device.list poll.
      const available=rows.filter(r=>r.role===role&&r.binding&&r.enabled&&r.scope==='all'&&
        (!account||r.code===account)&&!connections.rows.some(c=>c.account===r.code&&c.ticket!==stoppedTicket))
      if(generation&&(available.length!==1||available[0].generation!==generation||
          accountRevision!=null&&available[0].revision!==accountRevision))setError('账号或连接已变化，请重新查看消息设置。')
      else if(available.length===1){
        const row=available[0]
        if(direct&&tryRestore&&account&&generation){
          const restored=await restoreInboxReceiver(call,{account,role,generation,revision:row.revision})
          if(!live)return
          if(restored){close();return}
        }
        setDevice(row)
      }
      else setRows(available)
    }).catch(e=>{if(live)setError(e.message)})
    return ()=>{live=false}
  },[])
  if(device)return <DeviceImport fromChat stayOnBoard={overview} row={device} {...{close,go,refresh,notify}}/>
  if(direct&&(adding||(!account&&rows?.length===0&&!error)))return <AddWhatsApp fromChat defaultRole={role} {...{close,go,refresh,notify}}/>
  if(allRoles)return <Modal title="关联设备" close={close}>
    <div class="mt-stack inbox-connect">
      <p>{direct?'选择账号继续登录。已连接的账号会保持在线。':'选择要接收消息的账号。每个账号只用一种连接，回复沿用收信账号。'}</p>
      {error?<p role="alert">{error}</p>:!rows?<p>正在读取账号…</p>:!rows.length?
        <p>请先在账号管理中绑定账号并授权接收。</p>:
        Object.entries(boxNames).map(([key,title])=>{
          const list=rows.filter(r=>r.role===key)
          return list.length>0&&<section key={key}><h3>{title}</h3>{list.map(r=>{
            const current=connections.rows.find(c=>c.account===r.code)
            return <button key={r.code} class="row" data-connect-account={r.code} disabled={!!current} onClick={()=>setDevice(r)}>
              <bdi>{r.nickname||r.binding} · {r.code}</bdi>
              <small>{current?'已有连接':r.transport==='device'?r.phoneTail?'继续登录 · 尾号 '+r.phoneTail:'扫码登录':'本机 WAHA'}</small>
            </button>
          })}</section>
        })}
      {direct&&<button class="btn primary" onClick={()=>add(true)}>添加 WhatsApp</button>}
      <button class="link" onClick={()=>{close();go('accounts',{tab:'accounts'})}}>管理账号和现有连接</button>
    </div>
  </Modal>
  return <Modal title="登录 WhatsApp" close={close}>
    {error?<p role="alert">{error}</p>:!rows?<p>正在读取账号…</p>:rows.length?
      rows.map(r=><button key={r.code} class="row" onClick={()=>setDevice(r)}>{boxNames[role]} {r.code} · {r.nickname||r.binding}</button>):
      <p>没有可连接的{boxNames[role]}账号。可在账号管理中查看已有连接或启用账号。</p>}
    <button class="link" onClick={()=>{close();go('accounts',{role,tab:'accounts'})}}>管理{boxNames[role]}账号</button>
  </Modal>
}

function InboxStatus({direct,role='assistant',account,connections,go,notify,demo,login,expandScope,showList,choose,hasChats}) {
  const matches=r=>r.role===role&&(!account||r.account===account)
  const rows=connections.rows.filter(matches),errors=connections.errors.filter(matches)
  return <section class="chat-center">
    <header class="chat-bar">
      <button class="icon mobile-list" aria-label="会话列表" onClick={showList}><List/></button>
      <h2>{account?privateLabel(role)+' '+account:boxNames[role]}</h2>
      <button class="link" onClick={choose}>切换收件箱</button>
    </header>
    <div class="empty-chat">
      <MessageIcon/>
      {hasChats?<button class="btn primary" onClick={showList}>请选择会话</button>:
        <h3>{rows.length?'等待 WhatsApp 私聊消息':'还没有私聊消息'}</h3>}
      {!demo&&!trial&&<>
        <p>{rows.some(r=>r.knownOnly||r.followCustomers||r.peer)?'要同步范围外的号码，请在对应账号下选择「切换到全部私聊」，重新核对身份和接收范围。':
          direct?'助理和三方接收私聊，客服和 VIP 接收群聊。选择会话后可核对账号并开启回复。':
          '确认账号和接收范围后，手机或 WAHA 返回的私聊会显示在会话列表中。按号码对照客户中心，未匹配号码也能在线回复，后续同号自动关联，不新建客户。'}</p>
        <ActiveConnections inChat connections={{rows,errors}} go={go} notify={notify} expandScope={expandScope}/>
        {!rows.length&&<button class="btn primary" onClick={login}>登录 WhatsApp 并同步私聊</button>}
      </>}
      <div class="chat-empty-actions">
        <button class="link" onClick={()=>go('accounts',{role,tab:'accounts'})}>账号管理</button>
        <button class="link" onClick={()=>go('groups')}>群组监控</button>
        {role==='assistant'&&<button class="link" onClick={()=>go('enrich',{tab:'import'})}>导入一对一私聊</button>}
      </div>
    </div>
  </section>
}

function InboxWelcome({showList,addAccount}) {
  const mac=/Mac/.test(navigator.platform)
  return <section class="empty-chat unified-welcome">
    <span class="inbox-art" aria-hidden="true">
      <svg viewBox="0 0 144 96" fill="none">
        <path d="M38 8h69a13 13 0 0 1 13 13v30a13 13 0 0 1-13 13H58L38 78V64a13 13 0 0 1-13-13V21A13 13 0 0 1 38 8Z"
          fill="var(--paper)" stroke="var(--border)" stroke-width="1.5"/>
        <rect x="37" y="21" width="29" height="29" rx="8" fill="var(--nav)"/>
        <g transform="translate(41 25)"><BrandMark size={21}/></g>
        <path d="M76 30h29m-29 10h18" stroke="var(--border)" stroke-linecap="round" stroke-width="4"/>
        <path d="M84 49h37a11 11 0 0 1 11 11v12a11 11 0 0 1-11 11v9l-14-9H84a11 11 0 0 1-11-11V60a11 11 0 0 1 11-11Z"
          fill="var(--bubble)" stroke="var(--rail)" stroke-width="3" stroke-linejoin="round"/>
        <g fill="white"><circle cx="93" cy="66" r="2.5"/><circle cx="103" cy="66" r="2.5"/><circle cx="113" cy="66" r="2.5"/></g>
      </svg>
    </span>
    <h2>选择会话开始处理</h2>
    <p>切换渠道或账号时，消息会保留原来的未读状态。</p>
    <div><button class="btn" onClick={showList}><Users/>浏览会话</button>
      {addAccount&&<button class="btn primary" onClick={addAccount}>添加 WhatsApp</button>}</div>
    <footer class="inbox-keys">
      <span><Kbd>{mac?'⌘':'Ctrl'} F</Kbd>搜索会话</span>
      <span><Kbd>{mac?'⌥':'Alt'} 1–4</Kbd>切换渠道</span>
    </footer>
  </section>
}

export function Chat(props) {
  const [web,setWeb]=useState(false)
  const lastWeb=useRef('')
  useLayoutEffect(()=>{setWeb(false)},[props.target])
  if(window.nexusWorkbenchMode==='direct'&&!trial)return <ChatInbox {...props} direct/>
  if(props.chromeChat)return props.active?<ChromeWorkspace {...props}/>:null
  if(!props.legacyWeb || !window.nexusWhatsAppWeb || props.demo || trial)return <ChatInbox {...props}/>
  const enabled=web&&props.active
  function enter(){
    lastWeb.current=props.target?.account||lastWeb.current||props.options?.seat_assistant||props.contacts.find(c=>c.threadId===props.person)?.account
    setWeb(true)
  }
  function back(account){
    setWeb(false)
    if(account)props.go('chat',{role:'assistant',account,synced:true})
  }
  return <div class="wa-shell" data-web={web}>
    {enabled&&<WebWorkbench {...props} initial={lastWeb.current} remember={code=>lastWeb.current=code} back={back}/>}
    <ChatInbox {...props} active={props.active&&!web} webSwitch={<WebSwitch open={enter} webSessions={props.webSessions}/>}/>
  </div>
}

function ChatInbox(props) {
  const {contacts,person,active,openChat,target} = props
  const [syncOpen,setSyncOpen]=useState(false)
  const [ownKey,showOwn]=useState(null)
  useEffect(()=>{if(!active)showOwn(null)},[active])
  useEffect(()=>{if(!active)setSyncOpen(false)},[active])
  const preferred=props.direct?'unified':props.options?.inboxView||'unified'
  const [overview,setOverview]=useState(()=>preferred==='board'&&!Object.keys(target||{}).length)
  const [unified,setUnified]=useState(()=>props.direct||preferred!=='board'&&!target?.role)
  const [filters,setFilters]=useState(()=>({
    account:props.direct&&!props.demo&&!Object.keys(target||{}).length?props.options?.directInbox?.account||'':'',
    query:'',filter:'all',limit:60
  }))
  const feedScroll=useRef(0),lastPreference=useRef(preferred)
  const [boardQuery,searchBoard]=useState('')
  const [board,redraw]=useState(0)
  const waitingFirst=useRef(new Set())
  const replies=useWaitingReplies(active&&!props.demo&&!trial,[props.revision,props.peerRevision,JSON.stringify(props.chatUnread),...Object.keys(boxNames).map(k=>intakeStamp(props.connections,k))].join('/'))
  const [roomId,setRoomId]=useState(0)
  const [roomAnchor,setRoomAnchor]=useState(0)
  function selectRoom(id,anchor=0){setRoomId(id);setRoomAnchor(anchor)}
  const thirdLink=useRef(null)
  const memory=useRef({})
  const positions=useRef(new Map())
  const [unlinked,setUnlinked]=useState(null)
  const [starting,setStarting]=useState(null)
  const [drawer,setDrawer] = useState('')
  const panels=useRef()
  const [collapsed,setCollapsed] = useState(!!props.direct)
  const [paused,setPaused]=useState(false)
  const {options={},configure}=props
  const [role,setRole]=useState(()=>Object.hasOwn(boxNames,options.chatInbox)?options.chatInbox:'assistant')
  const canGroup=props.direct&&!props.demo&&!trial
  const folders=usePrivateFolders({...props,active:canGroup&&active})
  const privateView=canGroup&&privateRole(role)&&!filters.allUnread
  const folder=useMemo(()=>privateView&&filters.folderId?
    folders.views.find(f=>f.id===filters.folderId)||{id:filters.folderId,name:'分组已失效',members:[],missing:true}
    :null,[privateView,filters.folderId,folders.views])
  const feed=useMemo(()=>({...filters,role,folder}),[filters,role,folder])
  const [thirdView,setLocalThird]=useState(null)
  // A grant may arrive after the workbench mounted. Keep an explicit local
  // history choice, but never cache the absence of an online account.
  const localThird=thirdView??(!props.thirdAccounts?.some(a=>a.authorized)&&
    !props.connections?.rows?.some(r=>r.role==='third')&&!contacts.some(c=>c.role==='third'))
  const privateBox=role==='assistant'||role==='third'&&!localThird
  const [seats,setSeats]=useState(()=>Object.fromEntries(Object.keys(boxNames).map(k=>
    [k,props.direct?(k===role?filters.account:''):options['seat_'+k]||''])))
  const [choose,setChoose]=useState(false)
  const [book,setBook]=useState(false)
  const [groupBook,showGroupBook]=useState(null)
  const [login,setLogin]=useState(false)
  const [connecting,connect]=useState(false)
  useEffect(()=>{if(!active)connect(false)},[active])
  const activeDraft=useRef(null)
  const [notes]=useState(()=>new Map())
  const [quotes]=useState(()=>new Map())
  const transfers=useReplyTransfers(props,quotes)
  const listView=useRef({})
  const shownInbox=useRef()
  function firstPage(){
    if(shownInbox.current===target)return
    shownInbox.current=target
    // A narrow window hides the inbox. Reveal it once after login, without
    // opening a conversation, marking it read or interrupting a draft.
    if(!panels.current?.querySelector('.people')?.offsetWidth&&!unlinked&&!drawer&&
      !document.querySelector('dialog[open]')&&!document.activeElement?.matches('[data-chat-draft]'))setDrawer('list')
  }
  const [jump,setJump]=useState(null)
  const [translation,setTranslation]=useState(true)
  const [translator,translate]=useState(null)
  const [applied,setApplied]=useState(null)
  function saved(result){
    if(result.messageId)setApplied(result)
    else translator.replace(result.value)
    translate(null)
    props.notify(!result.value?'已移除译文':!result.messageId?'已替换草稿，未发送':translation?'译文已保存在原文下':'译文已保存，点「显示译文」查看',true)
    props.refresh().catch(e=>props.notify(e.message))
  }
  const requested=useRef()
  const selected=contacts.find(c=>c.threadId===person)
  const current=privateBox&&!unlinked&&selected?.role===role&&(!seats[role]||selected.account===seats[role])?selected:null
  // Retain each device's last explicitly opened conversation, never its
  // editor instance, a send approval or an implicit first unread selection.
  const accountViews=useRef(new Map())
  const restoringView=useRef(null)
  const [returnInbox,setReturnInbox]=useState(null)
  const navigation=useRef(0)
  useLayoutEffect(()=>()=>{restoringView.current=null;navigation.current++},[active,target])
  const devices=props.direct?props.connections.rows.filter(r=>r.background&&Object.hasOwn(boxNames,r.role)):[]
  // If a connection is replaced during a slow write, a queued click must not
  // reopen the account or recipient that belonged to the previous connection.
  const deviceKeys=JSON.stringify(devices.map(accountViewKey))
  useLayoutEffect(()=>()=>{navigation.current++},[deviceKeys])
  const visibleAccount=unlinked?.account||current?.account||(!privateBox&&roomId?seats[role]:'')||filters.account
  const availableGroups=devices.filter(row=>row.role===role&&(role==='support'||role==='vip')&&row.phase==='online')
  const bookEntry=groupBook&&availableGroups.find(row=>accountViewKey(row)===groupBook.key&&row.approval===groupBook.approval)
  useLayoutEffect(()=>{
    if(groupBook&&(!active||groupBook.role!==role||!availableGroups.length||groupBook.key&&!bookEntry))
      showGroupBook(null)
  },[active,role,groupBook,bookEntry,availableGroups.length])
  function selectedView(){
    if(current)return {threadId:current.threadId,customer:current.id,phone:current.phone}
    if(unlinked)return {waiting:{role,account:unlinked.account,phone:unlinked.phone,
      directoryGeneration:unlinked.directoryGeneration,lastPendingId:unlinked.lastPendingId}}
    if(!privateBox&&roomId)return {roomId}
  }
  useLayoutEffect(()=>{
    if(!props.direct)return
    const keys=new Set(devices.map(accountViewKey))
    const views=accountViews.current
    if(restoringView.current&&!keys.has(restoringView.current.key))restoringView.current=null
    if(returnInbox?.key&&!keys.has(returnInbox.key)){
      navigation.current++
      setReturnInbox(null)
    }
    for(const key of views.keys())if(!keys.has(key))views.delete(key)
    const device=devices.find(row=>row.role===role&&row.account===visibleAccount)
    if(!device||paused)return
    const view=selectedView()
    if(view)views.set(accountViewKey(device),view)
  },[props.connections.rows,visibleAccount,role,current,unlinked,roomId,paused,privateBox,returnInbox])
  function switchAccount(row){
    if(row.role===role&&filters.account===row.account){
      // Choosing to stay supersedes any switch waiting for a draft write.
      navigation.current++
      setDrawer('')
      return
    }
    afterDraftSave(()=>{
      const saved=accountViews.current.get(accountViewKey(row))
      switchTo(row.role,row.account)
      restoreView(row,saved)
    })
  }
  function restoreView(row,saved){
    if(!saved)return
    if(row.role==='third'){setLocalThird(!!saved.roomId);thirdLink.current=null}
    if(saved.waiting)setUnlinked(saved.waiting)
    else if(saved.roomId)selectRoom(saved.roomId)
    else {
      const matches=c=>c.threadId===saved.threadId&&c.account===row.account&&c.role===row.role&&
        c.id===saved.customer&&c.phone===saved.phone
      if(contacts.some(matches))openChat(saved.threadId)
      else {
        // The active thread may have fallen outside the 60-row desktop snapshot.
        const pending=restoringView.current={key:accountViewKey(row)}
        call('workspace.snapshot',{threadId:saved.threadId,contactsOnly:true}).then(result=>{
          if(restoringView.current===pending&&result.contacts.some(matches))openChat(saved.threadId,true)
        }).catch(e=>{if(restoringView.current===pending)props.notify(e.message)})
          .finally(()=>{if(restoringView.current===pending)restoringView.current=null})
      }
    }
  }
  function clearSelection(){
    navigation.current++
    restoringView.current=null
    requested.current=null
    props.clearChat()
    selectRoom(0)
    setUnlinked(null)
    setDrawer('')
    setJump(null)
  }
  function resetFeed(){
    feedScroll.current=0
    setFilters({account:'',query:'',filter:'all',limit:60})
  }
  // Flush before replacing the editor so a failed write leaves the draft editable.
  async function afterDraftSave(move){
    if(!props.direct)return move()
    const token=++navigation.current
    const drafts=[]
    window.dispatchEvent(new CustomEvent('nexus-save-drafts',{detail:drafts}))
    if(!drafts.some(Boolean))return move()
    const cancel=()=>{navigation.current++}
    // Search starts a save from an input handler. Only later edits cancel it.
    window.addEventListener('input',cancel,true)
    try{
      const saved=await Promise.all(drafts)
      if(token!==navigation.current||document.querySelector('dialog[open]'))return
      if(saved.includes(false)){props.notify('草稿未保存，请先核对当前会话。');return}
      move()
    }catch(e){props.notify(e.message)}
    finally{window.removeEventListener('input',cancel,true)}
  }
  function switchChannel(key){
    afterDraftSave(()=>switchTo(key,''))
  }
  function showFolder(group,member){
    if(!group)return switchChannel(role)
    afterDraftSave(()=>{
      const key=member?.role||group.members[0]?.role||(privateRole(role)?role:'assistant')
      const account=member?.account||''
      switchTo(key,account,{temporary:true})
      setReturnInbox(null)
      setLocalThird(false)
      setFilters({folderId:group.id,account,query:'',filter:'all',limit:60})
    })
  }
  function selectPrivate(row){
    if(folder)return showFolder(folder,row)
    if(row.ticket)return switchAccount(row)
    patchFeed({account:row.account})
  }
  // Unread lists are temporary. Never persist their account, search or thread.
  function showUnread(key){
    afterDraftSave(()=>{
      const row=devices.find(r=>r.role===role&&r.account===visibleAccount)
      if(!returnInbox&&!overview&&(!filters.account||row)){
        setReturnInbox({role,filters,scroll:feedScroll.current,key:row&&accountViewKey(row),
          view:row&&!paused?selectedView():null})
      }
      switchTo(key||role,'',{temporary:true})
      setFilters({account:'',query:'',filter:'unread',limit:60,allUnread:!key})
    })
  }
  function backFromUnread(){
    afterDraftSave(()=>{
      const {role,filters,scroll,key,view}=returnInbox
      const row=devices.find(r=>accountViewKey(r)===key)
      setReturnInbox(null)
      if(key&&!row)return
      switchTo(role,view?row.account:filters.account,{temporary:true})
      setFilters(filters)
      feedScroll.current=scroll
      restoreView(row,view)
    })
  }
  function switchTo(next,account,{keepFeed=false,fromLogin=false,temporary=false}={}) {
    // A thread outside the workspace's first page may still be loading. A
    // newer explicit channel/account selection always supersedes that link.
    clearSelection()
    if(fromLogin||role!==next&&!filters.allUnread&&!folder||!keepFeed)resetFeed()
    setOverview(false)
    setUnified(props.direct||keepFeed)
    if(props.direct&&!keepFeed)setFilters(old=>({...old,account:account||''}))
    setChoose(false);setRole(next);setPaused(false)
    const patch={chatInbox:next}
    if(props.direct&&!props.demo&&!keepFeed){
      const selected=devices.find(r=>r.role===next&&r.account===account)
      // Never persist a thread, ticket, recipient or send authorization.
      patch.directInbox=selected?{role:next,account,generation:selected.generation}:null
    }
    if(account!=null){
      setSeats(old=>({...old,[next]:account}))
      patch['seat_'+next]=account
    }
    if(temporary||keepFeed&&(returnInbox||folder)&&!fromLogin)return
    setReturnInbox(null)
    configure(patch)
  }
  const seat={account:seats[role],setAccount:code=>switchTo(role,code)}
  useLayoutEffect(()=>{
    if(props.direct&&(target?.allUnread||Object.hasOwn(boxNames,target?.unreadRole))){
      showUnread(target.unreadRole)
    }else if(target?.threadId) {
      setOverview(false)
      if(props.direct)setUnified(true)
      // A link to a specific thread takes precedence over the saved account filter.
      const destination=contacts.find(c=>c.threadId===target.threadId)
      if(!filters.allUnread&&(!destination||destination.role!==role||filters.account&&filters.account!==destination.account))resetFeed()
      if(destination)setRole(destination.role||'assistant')
      setChoose(false);setUnlinked(null);setPaused(false);setDrawer('')
      requested.current=target.threadId
    } else if(Object.hasOwn(boxNames,target?.role)){
      if(target.role==='third'&&target.customerId){thirdLink.current=target;setLocalThird(true)}
      else if(target.role==='third'&&target.synced){thirdLink.current=null;setLocalThird(false)}
      if(target.synced||target.account)delete memory.current[target.role]
      switchTo(target.role,target.channelInbox?'':target.account,{keepFeed:!!target.channelInbox,fromLogin:!!target.channelInbox})
      if(['support','vip'].includes(target.role)&&target.account&&target.roomId&&(target.roomAnchor||target.syncAttempt))
        selectRoom(target.roomId,target.roomAnchor)
      if(['third','assistant'].includes(target.role)&&target.waitingReply&&target.waitingReply.account===target.account){
        if(target.role==='third')setLocalThird(false)
        setUnlinked({...target.waitingReply,role:target.role});setDrawer('')
      }
    }else{
      clearSelection()
      if(target?.syncCenter)setSyncOpen(true)
    }
  },[target])
  useLayoutEffect(()=>{
    if(lastPreference.current===preferred)return
    lastPreference.current=preferred
    clearSelection()
    setOverview(preferred==='board');setUnified(preferred!=='board')
  },[preferred])
  useLayoutEffect(()=>{
    if(!selected||requested.current!==selected.threadId)return
    requested.current=null
    const box=selected.role||'assistant'
    setRole(box)
    if(box==='third')setLocalThird(false)
    if(seats[box] && selected.account!==seats[box])setSeats(old=>({...old,[box]:''}))
  },[target,selected?.threadId])
  useLayoutEffect(()=>{
    if(!active)return
    function switchBox(e) {
      if(e.isComposing||e.keyCode===229||e.defaultPrevented)return
      if((e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&e.key.toLowerCase()==='f'){
        const input=document.activeElement?.closest('.live-column')?.querySelector('input')||
          document.querySelector('.live-overview .live-find input')
        if(input&&!document.querySelector('dialog[open]')){
          e.preventDefault()
          input.focus();input.select()
          return
        }
        const find=panels.current?.querySelector('.chat-find:enabled')||document.querySelector('.chat-seats .room-find:enabled')
        if(!find||find.closest('[inert]')||document.querySelector('dialog[open]'))return
        e.preventDefault()
        const field=find.matches('input')?find:panels.current.querySelector('.chat-pending-search input')
        if(field&&!field.offsetWidth&&field.closest('.unified-list'))setDrawer('list')
        else if(field){field.focus();field.select()}else find.click()
        return
      }
      if(!e.altKey||!['1','2','3','4'].includes(e.key)||document.querySelector('dialog[open],.drawer-on')) return
      const channel=Object.keys(boxNames)[Number(e.key)-1]
      e.preventDefault()
      if(props.direct)switchChannel(channel)
      else if(unified)patchFeed({role:channel})
      else switchTo(channel)
    }
    window.addEventListener('keydown',switchBox)
    return ()=>window.removeEventListener('keydown',switchBox)
  },[active,role,unified,filters.allUnread])
  useLayoutEffect(()=>{
    setDrawer('');setCollapsed(!!props.direct)
  },[active,person,role])
  useLayoutEffect(()=>{setLogin(false)},[active,role])
  useLayoutEffect(()=>{
    if(!active) return
    function escape(e) {
      if(e.key!=='Escape'||e.isComposing||e.keyCode===229||e.defaultPrevented||document.querySelector('dialog[open],.drawer-on')) return
      if(e.target.type==='search'&&e.target.value)return
      if(drawer)setDrawer('')
      else if(props.direct&&overview)changeMode('unified')
      else if(unified)clearSelection()
      else setPaused(true)
    }
    window.addEventListener('keydown',escape)
    return ()=>window.removeEventListener('keydown',escape)
  },[active,drawer,unified,overview])
  useLayoutEffect(()=>{
    const host=panels.current
    if(!drawer||!host)return
    const list=drawer==='list', previous=document.activeElement
    const covered=host.querySelectorAll(list?'.chat-center,.details':'.chat-center,.people')
    covered.forEach(el=>{el.inert=true})
    host.querySelector(list?'.people .find input':'.details .chat-bar .icon')?.focus({preventScroll:true})
    const size=new ResizeObserver(()=>{
      if(host.clientWidth>=(list?760:900))setDrawer('')
    })
    size.observe(host)
    return ()=>{
      size.disconnect()
      covered.forEach(el=>{el.inert=false})
      previous?.focus({preventScroll:true})
    }
  },[active,drawer])
  if (!active) return null
  function showList(){
    const list=panels.current?.querySelector('.people')
    if(!list)return
    if(!list.offsetWidth)setDrawer('list')
    else (list.querySelector('.person,.live-row')||list.querySelector('.find input'))?.focus()
  }
  const directory=()=>{setChoose(false);setBook(true)}
  const bookModal=book&&<Directory direct={props.direct} activeDraft={activeDraft} connections={!props.demo&&!trial?props.connections:null} accounts={props.accounts} seat={props.direct?filters.account:seats.assistant} close={()=>setBook(false)} go={props.go}
    enter={row=>{
      if(seats.assistant&&seats.assistant!==row.account)switchTo('assistant',row.account)
      setBook(false);setPaused(false);setDrawer('');setJump(row)
      openChat(row.threadId,true)
    }}/>
  const picker=choose&&<Modal title="切换收件箱" close={()=>setChoose(false)}>
    {Object.entries(boxNames).map(([key,label],i)=><button class="row" key={key} onClick={()=>switchTo(key)}>
      {label}<small>Alt + {i+1}</small></button>)}
    {privateBox&&!props.demo&&!trial&&<button class="row" onClick={()=>{setChoose(false);setLogin(true)}}>登录 WhatsApp 并同步私聊<MessageIcon/></button>}
    {role==='assistant'&&<button class="row" onClick={directory}>助理通讯录<Users/></button>}
    <button class="row" onClick={()=>{setChoose(false);props.go('accounts',{role,tab:'accounts'})}}>管理账号<Settings/></button>
  </Modal>
  const privateAccounts=role==='third'?(props.thirdAccounts||[]).map(a=>({name:'三方 '+a.code})):props.accounts
  function showWaiting(){
    // The toolbar counts all channels. Keep their queues in separate columns.
    setUnified(false)
    searchBoard('')
    waitingFirst.current=new Set(replies.roles)
    clearSelection()
    setOverview(true);redraw(n=>n+1)
  }
  function patchFeed(change){
    if(props.direct&&!change.role&&Object.hasOwn(change,'account')){
      if(!change.account)return switchChannel(role)
      const row=devices.find(r=>r.role===role&&r.account===change.account)
      if(row)return switchAccount(row)
      // An offline history filter has no verified device generation.
      return afterDraftSave(()=>{
        setReturnInbox(null)
        configure({directInbox:null})
        clearSelection()
        feedScroll.current=0
        setFilters(old=>({...old,limit:60,...change}))
      })
    }
    if(change.role){
      if(change.role!==role||filters.allUnread)switchTo(change.role,'',{keepFeed:!filters.allUnread})
      return
    }
    if(!change.limit){
      // Refresh results immediately but retain an unsaved editor on failure.
      afterDraftSave(clearSelection)
      feedScroll.current=0
    }
    setFilters(old=>({...old,limit:60,...change}))
  }
  function changeMode(value){
    if(value===(unified?'unified':overview))return
    // The direct board is temporary. Preserve the active thread and filters
    // until the user explicitly opens a different row.
    if(props.direct){setDrawer('');searchBoard('')}
    else clearSelection()
    setPaused(false)
    setOverview(value===true);setUnified(value==='unified')
  }
  const scanPrivate=()=>connect(folder?{folderId:folder.id}:'new')
  function chooseDirectory(row){
    showGroupBook({role,key:row?accountViewKey(row):'',approval:row?.approval})
  }
  function showDirectory(){
    const row=availableGroups.find(r=>r.account===visibleAccount)
    // A combined inbox never silently defaults to the first of several accounts.
    afterDraftSave(()=>chooseDirectory(row||(!visibleAccount&&availableGroups.length===1?availableGroups[0]:null)))
  }
  const startChat=props.direct&&privateBox&&!props.demo&&!trial?item=>setStarting(item):null
  // The dialog closes first. An unsaved draft can still keep the current chat open.
  function enterChat({role:owner,account,threadId,phone,generation},searched){
    afterDraftSave(()=>{
      setDrawer('');setJump(null)
      if(searched){feedScroll.current=0;setFilters(old=>({...old,limit:60,query:''}))}
      switchTo(owner,account,{keepFeed:!filters.account||filters.account===account})
      if(threadId)openChat(threadId,true)
      else{
        setUnlinked({role:owner,unlinked:true,account,phone,name:phone,lastPendingId:0,directoryGeneration:generation})
        // The same chat may already be open, still waiting for an answer from the other side.
        props.refresh().catch(e=>props.notify(e.message))
      }
    })
  }
  const directTools=props.direct?{
    newChat:startChat&&(()=>startChat({account:visibleAccount})),
    // A combined inbox never picks one of several accounts for the operator.
    chatWith:startChat&&!filters.allUnread?phone=>startChat({account:filters.account,phone,start:true}):null,
    groupDirectory:!trial&&availableGroups.length?showDirectory:null,
    rail:privateView&&<FolderRail model={folders} {...{role,folder}} account={visibleAccount} choose={selectPrivate}
      scan={scanPrivate} counts={props.accountUnread}/>,
    editFolder:()=>folders.edit(folder),
    member:code=>showFolder(folder,folder.members.find(a=>a.account===code)),
    returnLabel:returnInbox&&(returnInbox.view?'返回原会话':'返回原列表'),backFromUnread,
    connect:()=>connect(true),add:scanPrivate,sync:()=>setSyncOpen(true),
    demo:props.demo,allUnread:filters.allUnread,overview:()=>changeMode(true),
    manage:()=>props.go('accounts',{role,tab:'accounts'})
  }:null
  const inboxBar=<>{props.direct&&!overview&&<AccountTabs rows={devices} role={role} account={visibleAccount}
    profile={props.demo||trial?null:row=>showOwn(row?accountViewKey(row):'')}
    groups={privateView?folders.views:[]} group={folder} chooseGroup={showFolder}
    counts={props.accountUnread} select={folder?selectPrivate:switchAccount} allUnread={filters.allUnread} unread={props.chatUnread}
    channel={switchChannel} showUnread={()=>showUnread()} add={directTools.add}
    order={options.seatOrder} reorder={next=>configure({seatOrder:{...(options.seatOrder||{}),[role]:next}})}/>}
    {(!props.direct||overview)&&<InboxBar direct={props.direct} connect={props.demo||trial?null:()=>connect(true)} {...{role,overview,unified,boardQuery,searchBoard}}
    filterRole={role} switchTo={unified?key=>patchFeed({role:key}):switchTo}
    connections={props.connections} toggle={changeMode} localThird={localThird}
    switchThird={()=>{setDrawer('');setUnlinked(null);setLocalThird(!localThird);setPaused(false);switchTo('third','')}}
    chatUnread={props.chatUnread} go={props.go} webSwitch={props.webSwitch} replies={replies} showWaiting={showWaiting} openSync={()=>setSyncOpen(true)}/>}
    {syncOpen&&active&&<SyncCenter sends={syncOpen==='sends'} connections={props.connections} notify={props.notify} close={()=>setSyncOpen(false)}
      setup={props.direct?target=>{setSyncOpen(false);connect(target)}:null}
      enterSends={options.enterSends===true} setEnterSends={enabled=>configure({enterSends:enabled})}
      desktopAlerts={!!options.notifications}
      setDesktopAlerts={props.webAdmin?.state?.connected&&!props.webAdmin.state.graceEnded?null:enabled=>configure({notifications:enabled})}
      openThread={(id,messageId,customerId,account)=>{
        setSyncOpen(false);setJump(messageId?{threadId:id,messageId,customerId,account}:null);openChat(id,true)
      }}
      go={(...args)=>{setSyncOpen(false);props.go(...args)}} connect={()=>{setSyncOpen(false);connect(true)}}
      inspect={(key,account)=>{setSyncOpen(false);if(key==='third')setLocalThird(false);switchTo(key,account)}}/>}
    {active&&ownKey!==null&&<OwnAccount rows={devices} selected={ownKey} select={showOwn} close={()=>showOwn(null)}
      settings={()=>{showOwn(null);setSyncOpen(true)}} manage={row=>{showOwn(null);props.go('accounts',{tab:'accounts',role:row.role,code:row.account})}}/>}
    {active&&groupBook&&groupBook.role===role&&(!groupBook.key?
      <Modal title="选择群聊账号" close={()=>showGroupBook(null)}>
        {availableGroups.map(r=><button type="button" class="row" key={accountViewKey(r)} onClick={()=>chooseDirectory(r)}>
          {boxNames[role]} · {r.account}<small><bdi>{r.phone}</bdi></small>
        </button>)}
      </Modal>:bookEntry&&<SeatDirectory row={bookEntry} initial="" close={()=>showGroupBook(null)}
        open={id=>{showGroupBook(null);switchTo(role,bookEntry.account);selectRoom(id)}}/>)}
    {active&&starting&&startChat&&<NewChat key={role} role={role} rows={devices} {...starting} opened={item=>enterChat(item,starting.start)} close={()=>setStarting(null)}
      directory={role==='assistant'&&!starting.phone?directory:null}/>}
    {active&&folders.dialog&&<FolderEditor model={folders} done={showFolder}/>}
    {connecting&&active&&(connecting.folderId&&folder?.id===connecting.folderId?
      <AddWhatsApp {...props} fromChat defaultRole={role} folderName={folder.name} onFolderLogin={row=>folders.assign(folder.id,row)} close={()=>connect(false)}/>:
      connecting==='new'?<AddWhatsApp {...props} fromChat defaultRole={role} close={()=>connect(false)}/>:
      <ChatLogin {...props} role={role} allRoles={connecting===true} {...(connecting===true?{}:connecting)} overview={overview} close={()=>connect(false)}/>)}</>
  function openRow(key,row,account){
      setDrawer('');setJump(null)
      if(row?.marked&&props.direct&&!row.local&&privateRole(key))
        applyChatAction({...row,role:key},'unmark').catch(e=>props.notify(e.message))
      if(key==='assistant'||key==='third'&&!row?.local){
        if(key==='third'){setLocalThird(false);thirdLink.current=null}
        switchTo(key,account,{keepFeed:unified})
        if(row?.unlinked)setUnlinked(row)
        else if(row)openChat(row.threadId)
      }else{
        if(key==='third'){setLocalThird(true);thirdLink.current=null}
        switchTo(key,row?.account||account,{keepFeed:unified})
        if(row)selectRoom(row.id,row.groupTask?row.messageId:0)
      }
  }
  if(overview)return <div class="chat-workspace live-overview">{inboxBar}
    <LiveBoard key={board} {...props} {...{Preview,InboxTime,memory,waitingFirst}} lookup={boardQuery.trim()} loadPrivate={inbox} onSelect={openRow}/>
  </div>
  const unifiedList=unified&&<UnifiedInbox {...props} {...{Preview,InboxTime,directory,directTools}} params={feed} patch={patchFeed}
    memory={feedScroll} loadPrivate={inbox} onSelect={(...args)=>afterDraftSave(()=>openRow(...args))} openSync={props.demo||trial?null:()=>setSyncOpen('sends')}
    isCurrent={c=>c.role===role&&!paused&&(c.unlinked?unlinked?.account===c.account&&unlinked.phone===c.phone:
      c.threadId?current?.threadId===c.threadId:!privateBox&&roomId===c.id&&seat.account===c.account)}/>
  const workspace='chat-workspace'+(unified?' is-unified':'')+(props.direct?' direct-desk':'')
  const firstLogin=directTools&&!folder&&role==='assistant'&&!filters.account&&props.accounts&&!props.accounts.some(a=>a.name!=='监控号')&&
    <AddWhatsApp {...props} fromChat defaultRole="assistant" onRegistered={device=>setLogin({device})} other={directTools.add}/>
  const remembered=filters.account&&options.directInbox?.role===role&&options.directInbox.account===filters.account
    ?options.directInbox:null
  const emptyFeed=directTools?<DirectWelcome demo={props.demo} {...{showList,role,folder,firstLogin,remembered}} connections={props.connections} account={filters.account}
    allUnread={filters.allUnread} noticeRole={returnInbox&&filters.filter==='unread'&&!filters.allUnread&&role}
    backFromUnread={returnInbox?backFromUnread:null}
    unread={filters.allUnread?unreadTotal(props.chatUnread):props.chatUnread?.[role]}
    manage={directTools.manage} sync={directTools.sync} login={folder&&!filters.account?scanPrivate:()=>connect({role,account:filters.account,
      ...remembered&&{generation:remembered.generation,tryRestore:true}})}/>:unified&&<InboxWelcome showList={showList} addAccount={!props.demo&&!trial?()=>connect(true):null}/>
  if(!privateBox)return <div class={workspace} data-selected={!!roomId}>{inboxBar}{picker}{bookModal}
    <RoomDesk {...{unifiedList,emptyFeed,positions,thirdLink,notes,quotes,panels,drawer,setDrawer,role,id:roomId,roomAnchor,setId:selectRoom,switchTo}} {...props} {...seat} key={role+'/'+seat.account} choose={()=>setChoose(true)}/></div>
  return <div class={workspace} data-selected={!!(unlinked||current)&&!paused}>{inboxBar}
  <div ref={panels} class={'chat chat-private '+drawer+(collapsed||unlinked||paused||!current?' collapsed':'')} style={{
    '--people-size':options.peopleWidth?options.peopleWidth+'px':null,
    '--profile-size':options.profileWidth?options.profileWidth+'px':null
  }}>
    <Divider side="people" label="会话栏宽度" configure={configure}/>
    {current&&!paused&&!collapsed&&<Divider key={'profile/'+current.threadId+'/'+current.id} side="profile" label="客户资料宽度" configure={configure}/>}
    {drawer && <button class="chat-scrim" onClick={()=>setDrawer('')} aria-label="关闭浮层"/>}
    {translator&&<InlineTranslation item={translator} close={()=>translate(null)} saved={saved} go={props.go} notify={props.notify}/>}
    {login?.device?<DeviceImport {...props} fromChat row={login.device} close={()=>setLogin(false)}/>:
      login&&<ChatLogin {...props} role={role} account={login.account??seat.account} stoppedTicket={login.stoppedTicket} close={()=>setLogin(false)}/>}
    {picker}{bookModal}{unifiedList||<People firstPage={firstPage} expandScope={item=>{setDrawer('');setLogin(item)}} login={()=>{setDrawer('');setLogin(true)}} pendingReplies={transfers.pending} {...{translate,translation,unlinked,listView}} {...props} {...seat} key={role} role={role} accounts={privateAccounts} directory={directory} choose={()=>setChoose(true)} person={paused?null:current?.threadId}
      openWaiting={row=>{requested.current=null;setUnlinked(row);setPaused(false);setDrawer('')}}
      openChat={id=>{setJump(null);setPaused(false);setUnlinked(null);openChat(id);setDrawer('')}}/>}
    {unlinked&&unlinked.role===role&&!paused?<WaitingThread startChat={startChat} quotes={quotes} enterSends={options.enterSends===true} positions={positions} active={active&&!drawer&&!login&&!choose&&!book&&!starting} direct={props.direct} key={props.direct?JSON.stringify([role,unlinked.account,unlinked.phone,unlinked.directoryGeneration]):unlinked.account+'/'+unlinked.phone} item={unlinked} connections={props.connections} demo={props.demo} transfers={transfers} login={()=>setLogin({account:unlinked.account})} notify={props.notify} refresh={props.refresh} setDrawer={setDrawer} revision={props.revision} go={props.go}
      openChat={id=>{setUnlinked(null);openChat(id,true)}}/>:
      current&&!paused ? <Thread positions={positions} {...props} {...{transfers,translate,applied,translation,setTranslation,activeDraft,notes,quotes}} panel={props.panel||book||translator||!!connecting||!!syncOpen||!!login} drawer={drawer} key={props.direct?JSON.stringify([role,current.account,current.threadId,current.id,current.phone]):current.threadId+'/'+current.id} contact={current}
      jump={jump?.threadId===current.threadId?jump:null} consumed={()=>setJump(null)} setDrawer={setDrawer} setCollapsed={setCollapsed}/> :
      emptyFeed||<InboxStatus {...props} role={role} account={seat.account} hasChats={!!(contacts.length||props.waitingCount||props.directoryOnlyCount)}
        login={()=>setLogin(true)} expandScope={setLogin} showList={showList} choose={()=>setChoose(true)}/>}
  </div>
  </div>
}

function Divider({side,label,configure}) {
  const left=side==='people',min=left?230:255,dir=left?1:-1
  const handle=useRef(),drag=useRef()
  const panel=()=>handle.current.parentElement.querySelector(left?'.people':'.details')
  useLayoutEffect(()=>{
    const el=handle.current, target=panel()
    const size=new ResizeObserver(()=>el.setAttribute('aria-valuenow',target.offsetWidth))
    size.observe(target)
    return ()=>{size.disconnect();cancelAnimationFrame(drag.current?.frame)}
  },[])
  function resize(width,save=false) {
    const value=Math.max(min,Math.min(390,Math.round(width)))
    handle.current.parentElement.style.setProperty('--'+side+'-size',value+'px')
    if(save)configure({[side+'Width']:value})
  }
  return <button ref={handle} role="separator" aria-orientation="vertical" aria-valuemin={min} aria-valuemax="390"
    class={'chat-divider '+side+'-edge'} aria-label={label} title="拖动或使用左右方向键调整宽度"
    onKeyDown={e=>{
      if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();resize(panel().offsetWidth+dir*(e.key==='ArrowLeft'?-10:10),true)}
    }}
    onPointerDown={e=>{
      if(e.button!==0)return
      e.currentTarget.setPointerCapture(e.pointerId)
      const width=panel().offsetWidth
      drag.current={start:e.clientX,width,next:width}
    }}
    onPointerMove={e=>{
      const d=drag.current
      if(!d)return
      d.next=d.width+dir*(e.clientX-d.start)
      d.frame??=requestAnimationFrame(()=>{d.frame=null;resize(d.next)})
    }}
    onLostPointerCapture={()=>{
      const d=drag.current
      if(!d)return
      cancelAnimationFrame(d.frame)
      resize(d.next,true)
      drag.current=null
    }}/>
}

function fileDrop(allowed,stage) {
  return {
    onDragOver(e){
      if(!e.dataTransfer.types.includes('Files'))return
      e.preventDefault()
      e.dataTransfer.dropEffect=allowed?'copy':'none'
      e.currentTarget.toggleAttribute('data-drop',allowed)
    },
    onDragLeave(e){if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.removeAttribute('data-drop')},
    onDrop(e){
      e.currentTarget.removeAttribute('data-drop')
      if(!e.dataTransfer.types.includes('Files'))return
      e.preventDefault()
      stage(e.dataTransfer.files)
    }
  }
}
const pasteFiles=stage=>e=>{
  if(!e.clipboardData?.files.length)return
  e.preventDefault()
  stage(e.clipboardData.files)
}

const fileTypes='.png,.jpg,.jpeg,.webp,.mp3,.wav,.ogg,.mp4,.pdf,.txt,.xlsx'
async function attachmentData(file) {
  if(!file?.size||file.size>8388608)throw Error('请选择不超过 8 MiB 的非空附件。')
  if(!fileTypes.split(',').some(ext=>file.name.toLowerCase().endsWith(ext)))throw Error('支持的附件格式：'+fileTypes)
  return {filename:file.name,data:await fileBase64(file)}
}

function Attachment({threadId,id,expectedFile,customerId,account,scope,content,inline,pinned,room,waiting,review}) {
  const [file,setFile]=useState(null)
  const [error,setError]=useState('')
  const [zoom,setZoom]=useState(false)
  const preview=useRef()
  useLayoutEffect(()=>{
    const el=preview.current
    if(!inline||!el)return
    // Keep a growing preview visible unless the reader scrolled away.
    const pane=el.closest('.messages')
    const size=new ResizeObserver(()=>{
      // A picture that loads by itself may only extend the end being followed.
      if(pinned){
        if(pinned.current)pane.scrollTop=pane.scrollHeight
        return
      }
      const box=pane.getBoundingClientRect(),rect=el.getBoundingClientRect()
      if(rect.top>=box.top&&rect.top<=box.bottom+12&&rect.bottom>box.bottom)
        pane.scrollTop+=Math.min(rect.top-box.top,rect.bottom-box.bottom+8)
    })
    size.observe(el)
    return ()=>size.disconnect()
  },[file])
  useEffect(()=>{
    let live=true,url
    const source=content?Promise.resolve(content):room?room({op:'file',messageId:id}):
      waiting?call('assistant.waitingFile',{...waiting,id,expectedFile}):
      call('assistant.file',{threadId,id,customerId,account,...scope,draft:!!expectedFile,expectedFile})
    source.then(({filename,data})=>{
      if(!live)return
      const bytes=Uint8Array.fromBase64?.(data)??Uint8Array.from(atob(data),ch=>ch.charCodeAt(0))
      const mime=fileMime(filename)||'application/octet-stream'
      const blob=new Blob([bytes],{type:mime})
      url=URL.createObjectURL(blob)
      let preview=''
      if(mime==='text/plain'){
        const clipped=bytes.length>16384
        try{
          preview=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,16384),{stream:clipped})
          if(clipped)preview+='\n…（仅预览前 16 KiB）'
        }catch{preview='无法按 UTF-8 预览，可导出原文件查看。'}
      }
      setFile({url,blob,mime,filename,preview})
    }).catch(e=>{if(live)setError(e.message)})
    return ()=>{live=false;if(url)URL.revokeObjectURL(url)}
  },[threadId,id,expectedFile,content,scope?.generation])
  if(!file)return <small role={error?'alert':'status'}>{error||'正在读取附件'}</small>
  return <>
    <div ref={preview} class="chat-preview" onErrorCapture={()=>setError('无法预览此附件，请核对文件格式。')}>
      {error?<small role="alert">{error}</small>:<>
        {file.mime.startsWith('image')&&<button type="button" class="chat-enlarge" aria-label={'放大查看 · '+file.filename} onClick={()=>setZoom(true)}>
          <img class="chat-image" alt={file.filename} src={file.url}/>
        </button>}
        {file.mime.startsWith('audio')&&<audio controls preload="metadata" src={file.url} aria-label={file.filename}/>}
        {file.mime==='video/mp4'&&<video class="chat-image" controls playsInline preload="metadata" aria-label={file.filename} src={file.url}/>}
        {file.preview&&<pre class="chat-file-preview">{file.preview}</pre>}
      </>}
      {!content&&!review&&(!inline||room)&&!(pinned&&file.mime.startsWith('image'))&&<button class="link" onClick={()=>downloadFile(file.filename,file.blob,file.mime)}>{trial?'导出附件':'导出本机附件'}</button>}
    </div>
    {zoom&&<Photo title={file.filename} alt={file.filename} src={file.url} close={()=>setZoom(false)}>
      {pinned&&<button class="link" onClick={()=>downloadFile(file.filename,file.blob,file.mime)}>导出本机附件</button>}
    </Photo>}
  </>
}

function highlight(text,query) {
  const start=query?text.toLowerCase().indexOf(query.toLowerCase()):-1
  if(start<0)return text
  const end=start+query.length
  return <>{text.slice(0,start)}<mark>{text.slice(start,end)}</mark>{text.slice(end)}</>
}

function ChatSearch({threadId,forward,pick,targets=[],role,account,attachment,anyUnread,memory}) {
  const [filter,setFilter]=useState(memory?.current.filter||{})
  const input=useRef(),results=useRef(),pending=useRef(false)
  const query=filter.query||''
  const [page,setPage]=useState(null)
  const [error,setError]=useState('')
  useLayoutEffect(()=>{
    let live=true
    setError('')
    const timer=setTimeout(()=>call(forward?'workspace.snapshot':'assistant.history',{...filter,role,account,limit:50,threadId:forward?0:threadId,contactsOnly:true})
      .then(result=>{if(live)setPage({...result,filter,threadId,forward,role,account})})
      .catch(e=>{if(live){setPage(null);setError(e.message)}}),filter.query?150:0)
    return ()=>{live=false;clearTimeout(timer)}
  },[filter,threadId,forward,role,account])
  const shown=page&&page.threadId===threadId&&page.forward===forward&&page.role===role&&page.account===account?page:null
  const ready=shown?.filter===filter
  function apply(next){
    if(memory)memory.current={filter:next}
    pending.current=false
    setFilter(next)
  }
  const change=key=>e=>apply({...filter,[key]:e.currentTarget.value,offset:0})
  function openHit(){
    const list=results.current
    const hit=list.querySelector('[aria-current]')||list.querySelector('button')
    hit?.click()
  }
  function navigate(e){
    if(e.isComposing||e.keyCode===229||e.altKey||e.shiftKey||e.ctrlKey||e.metaKey)return
    const down=e.key==='ArrowDown',field=e.target===input.current
    if(field&&e.key==='Enter'){
      e.preventDefault()
      if(ready)openHit()
      else pending.current=true
    }else if(down||e.key==='ArrowUp'){
      e.preventDefault()
      if(!ready)return
      const current=field?results.current.querySelector('[aria-current]'):e.target
      const next=current?(down?current.nextElementSibling:current.previousElementSibling):
        (down?results.current.firstElementChild:results.current.lastElementChild)
      if(next?.matches('button'))next.focus()
      else input.current.focus()
    }
  }
  useLayoutEffect(()=>{
    if(!ready||forward)return
    const hit=results.current.querySelector('[aria-current]')
    hit?.scrollIntoView({block:'nearest'})
    if(memory.current.restore){memory.current.restore=false;hit?.focus({preventScroll:true})}
    if(pending.current){pending.current=false;openHit()}
  },[page,ready])
  return <>
    {forward?<SearchInput type="search" placeholder="查找目标会话" value={query} maxLength={240} onInput={change('query')}/>:
      <div class="find chat-history-find"><Search/>
        <SearchInput inputRef={input} role="searchbox" autoFocus placeholder="查找原文或译文" aria-label="查找原文、译文或附件名" value={query} maxLength={240}
          onKeyDown={navigate} onCompositionStart={()=>pending.current=false} onBlur={()=>pending.current=false} onInput={change('query')}/>
        <span role="status" aria-busy={!ready&&!error}>{shown?shown.total+' 条':error?'':'查找中…'}</span>
        {query&&<button aria-label="清空查找文字" onClick={()=>{apply({...filter,query:'',offset:0});input.current.focus()}}><X/></button>}
      </div>}
    {!forward&&<div class="toolbar">
      <input aria-label="开始日期" type="date" value={filter.from||''} onInput={change('from')}/>
      <input aria-label="截止日期" type="date" value={filter.to||''} onInput={change('to')}/>
      <select aria-label="历史类别" value={historyCategoryKey(filter)} onChange={e=>apply({...filter,...historyCategory(e.currentTarget.value),offset:0})}>
        {historyCategories.map(c=><option key={c.key} value={c.key}>{c.label}</option>)}
      </select>
      {(filter.from||filter.to||filter.kind)&&<button class="link" onClick={()=>{apply({});input.current.focus()}}><X/>清除条件</button>}
    </div>}
    {!forward&&filter.kind==='file'&&<div role="group" aria-label="附件类型" class="chat-media-filter">
      {Object.entries({'':['全部附件',Paperclip],...mediaTypes}).map(([key,[label,Icon]])=>
        <button key={key} aria-pressed={(filter.media||'')===key} onClick={()=>apply({...filter,media:key,offset:0})}>
          <Icon/>{label}
        </button>)}
    </div>}
    {error&&<p role="alert">{error}</p>}
    <div class="chat-results" ref={results} aria-busy={!ready&&!error} inert={!ready} onKeyDown={forward?null:navigate}>{forward?shown?.contacts.filter(c=>c.threadId!==threadId).map(c=>
      <button key={c.threadId} aria-pressed={targets.includes(c.threadId)} disabled={c.hasDraft||account&&(c.unread&&!anyUnread||!c.lastId)||attachment&&!c.phone} onClick={()=>pick(c)}>
        {targets.includes(c.threadId)&&<Check/>}{c.name} · {privateLabel(c.role)} {c.account}<small>{c.phone} {c.hasDraft?'已有草稿':account&&c.unread&&!anyUnread?'未读':account&&!c.lastId?'暂无消息':attachment&&!c.phone?'缺少号码':''}</small>
      </button>):
      shown?.rows.map(m=><button key={m.id} aria-current={memory.current.id===m.id?'true':null} onClick={()=>{memory.current.id=m.id;pick(m)}}>
        <small>{m.star&&<span role="img" aria-label="星标"><Star/></span>}{m.pin&&<span role="img" aria-label="置顶"><Pin/></span>}{m.stamp} · {m.outgoing?'回复':'来信'} {m.change&&changeLabel(m)+' · '}{m.external||'本机'}</small>
        {m.filename&&<FileLabel item={m} query={shown.filter.query}/>}
        {highlight(messageBody(m),shown.filter.query)}{m.translation&&<small>{highlight(m.translation,shown.filter.query)}</small>}
      </button>)}
      {shown&&(!shown.total||forward&&shown.total===1&&shown.contacts[0]?.threadId===threadId)&&<p>未找到匹配记录</p>}
    </div>
    {shown&&(shown.total>50||shown.filter.offset>0)&&<div inert={!ready}>
      <Pager offset={shown.filter.offset||0} total={shown.total} onChange={offset=>apply({...filter,offset})}/>
    </div>}
  </>
}

const reactionLabels={'👍':'赞','❤️':'爱心','😂':'大笑','😮':'惊讶','😢':'难过','🙏':'感谢','👏':'鼓掌'}
const onlineReactions=['👍','❤️','😂','😮','😢','🙏']
// Opens below the bubble, in the flow, so a short pane can never clip it.
// A choice only opens the preview. Nothing is sent from here.
function QuickReactions({current,choose,close}){
  const box=useRef()
  useLayoutEffect(()=>{
    box.current.scrollIntoView({block:'nearest'})
    box.current.querySelector('button').focus({preventScroll:true})
  },[])
  return <div ref={box} class="quick-reactions" role="group" aria-label="选择回应"
    onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();close()}}}>
    {onlineReactions.map(emoji=><button type="button" key={emoji} aria-pressed={current===emoji}
      aria-label={(current===emoji?'移除回应 ':'回应 ')+reactionLabels[emoji]} title={current===emoji?'移除回应':reactionLabels[emoji]}
      onClick={()=>choose(current===emoji?'':emoji)}>{emoji}</button>)}
  </div>
}

function ReactionPicker({online=false,current,busy,choose}){
  const items=online?onlineReactions:['👍','❤️','👏','🙏']
  return <div class="chat-reactions" role="group" aria-label={online?'在线回应':'仅本机可见的回应'}>
    <small>{online?'在线回应':'仅本机可见'}</small>
    {items.map(emoji=><button key={emoji} aria-label={reactionLabels[emoji]} title={reactionLabels[emoji]}
      aria-pressed={current===emoji} disabled={busy||online&&current===emoji} onClick={()=>choose(emoji)}>{emoji}</button>)}
    <button disabled={busy||!current} onClick={()=>choose('')}>移除回应</button>
  </div>
}

// Copy messages into the empty drafts of filed conversations on the same account. Nothing is sent here.
// from names the conversation they come from. One that is not filed yet has no threadId.
function PrivateForward({items,from,role,account,threadId,store,more,done,notify,openChat,close}){
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  // Null until the operator asks for several conversations. Otherwise one click is enough.
  const [several,setSeveral]=useState(null)
  const label=privateLabel(role),single=items.length===1
  const target=c=>({target:c.threadId,id:c.threadId,name:c.name,contact:c})
  async function forward(targets){
    if(busy)return
    setBusy(true);setError('')
    try{
      const [first,...rest]=items.map(m=>forwardItem(from,m))
      const result=await forwardEach(store,role+'/'+account,targets,async({target,contact:to})=>{
        await call('workbench.forward',{...from,...first.message,
          target:{threadId:to.threadId,customerId:to.id,version:to.version,phone:to.phone}})
        queueForwards(store,target,rest)
      })
      done();close()
      forwardNotice(result,rest.length,notify)
      openChat(result.first.id,true)
    }catch(e){setError(e.message)}
    finally{setBusy(false)}
  }
  function pick(c){
    if(!several)return forward([target(c)])
    setError('')
    try{setSeveral(toggleTarget(several,target(c)))}catch(e){setError(e.message)}
  }
  return <Modal title="转发消息" close={()=>{if(!busy)close()}}>
    <div class="as-form chat-actions">
      <ForwardItems items={items}/>
      {(more||!several)&&<div class="forward-options">
        {more&&<button class="link forward-more" disabled={busy} onClick={more}><List/>再选几条一起转发</button>}
        {!several&&<button class="link forward-more" disabled={busy} onClick={()=>setSeveral([])}><Users/>转发给多个会话</button>}
      </div>}
      <small>{several?'最多选择'+label+' '+account+' 的 '+targetLimit+' 个会话。'+(single?'内容':'第 1 条')+'会写入各自的空白草稿，再逐个打开核对发送。':
        '选择'+label+' '+account+(threadId?' 的另一个会话。':' 的已建档会话。')+(single?'内容会写入空白草稿并打开该会话，核对后再发送。':
        '共 '+items.length+' 条，逐条发送。第 1 条写入空白草稿并打开该会话，发出后自动放入下一条，每条都要核对。')}</small>
      <ChatSearch forward role={role} account={account} anyUnread attachment threadId={threadId} targets={several?.map(t=>t.target)} pick={pick}/>
      {several&&<ForwardTargets targets={several} busy={busy} submit={()=>forward(several)}
        remove={t=>{setError('');setSeveral(several.filter(x=>x!==t))}}/>}
      {error&&<p role="alert">{error}</p>}
    </div>
  </Modal>
}

function ChatTools({tool,generation,sendTicket,directRead,textOnlyDevice,contactsPaused,quote,fileScope,demo,go,openChat,insert,extra,contact,draft,notify,afterChange,close,setMulti,incoming,readOnly,historySearch,locate,flush,attachDraft,backfill,openTranslation,managePhrases,names,store}) {
  const {threadId,account,id:customerId,role='assistant'}=contact
  const label=privateLabel(role)
  const third=role==='third'
  const [tab,setTab]=useState(tool.tab||(tool.items?'selected':readOnly?'history':'home'))
  const [items,setItems]=useState(tool.items||[])
  const [targets,setTargets]=useState([])
  const [fileTarget,setFileTarget]=useState(null)
  const source=useRef({version:contact.version,lastId:contact.lastId,generation}).current
  const [text,setText]=useState('')
  const [file,setFile]=useState(null)
  const [received,setReceived]=useState(incoming)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const toolsPane=useRef()
  // Forwarding opens a window of its own, without this pane.
  useLayoutEffect(()=>toolsPane.current?movableTools(toolsPane.current):undefined,[])
  const message=items.length===1?items[0]:null
  const body=items.filter(m=>!m.filename).map(m=>m.text).join('\n')
  const ids=items.map(m=>m.id)
  const [access,setAccess]=useState('')
  const cleared=access==='cleared'
  const [remote,setRemote]=useState(null)
  const [review,setReview]=useState(null)
  const original=message&&{role:contact.role||'assistant',threadId,customerId,account,generation,version:contact.version,phone:contact.phone,
    messageId:message.id,expectedText:message.text}
  useEffect(()=>{
    setRemote(null)
    if(!sendTicket||!message||message.change==='revoke'||(!message.canQuote&&!message.filename))return
    let live=true
    call('send.changeStatus',original).then(r=>{if(live)setRemote(r)}).catch(()=>{})
    return ()=>{live=false}
  },[message,sendTicket,generation,contact.version,contact.phone])
  useLayoutEffect(()=>{
    if(readOnly||!items.length)return
    let live=true
    setAccess('')
    call('assistant.history',{threadId,selection:ids})
      .then(r=>{if(live)setAccess(r.access)}).catch(e=>{if(live)setError(e.message)})
    return ()=>{live=false}
  },[items,threadId,readOnly])
  const transferIssue=message?.filename&&(
    !fileTypes.split(',').some(ext=>message.filename.toLowerCase().endsWith(ext))?'此附件格式不支持转存。':
    !contact.phone?'请先核对来源客户的号码。':
    !extra.archive||!extra.media?'转存前请先为此'+label+'开启私聊和附件接收。':'')
  function show(key,initial=''){
    if(tab==='phrases'&&key!==tab){setFile(null);setReceived(incoming)}
    setError('');setText(initial);setTab(key)
  }
  async function run(action) {
    if(busy)return
    setBusy(true)
    try {await action()} catch(e) { setError(e.message) } finally {setBusy(false)}
  }
  function prepareChange(change,text=''){
    run(async()=>{
      const proof={...original,change,text}
      if(change==='read'){
        const [connection,approval]=sendTicket.split('/')
        Object.assign(proof,{connection,approval:Number(approval)})
      }
      const preview=await call('send.changePrepare',proof)
      setReview({proof,preview,sendTicket})
      show('confirmChange')
    })
  }
  // Each length is previewed again, and only the latest preview can be confirmed.
  const [pinLength,setPinLength]=useState(''),pinTurn=useRef(0)
  async function preparePin(length){
    const turn=++pinTurn.current
    setError('');setPinLength(length)
    try{
      const proof={...original,change:'pin',text:length}
      const preview=await call('send.changePrepare',proof)
      if(turn!==pinTurn.current)return
      setReview({proof,preview,sendTicket,turn})
      show('confirmChange')
    }catch(e){if(turn===pinTurn.current)setError(e.message)}
  }
  useEffect(()=>{if(tool.react!=null)prepareChange('react',tool.react)},[])
  function confirmChange(){
    run(async()=>{
      setError('')
      if(tab==='verifyChange'){
        await call('send.changeResolve',{...original,operation:remote.pending,confirm:true,verified:'failed'})
        notify('已解除本条消息的提交限制，未重新提交。',true)
      }else{
        const result=await sendOnce(review)
        if(result.phase!=='sent'){
          show('changeResult')
          setError(result.phase==='unknown'?'结果尚未确认。请先到手机核对，再打开这条消息的操作菜单。':result.error||'平台未接受本次变更。')
          return
        }
        notify(seen?'已提交已读回执。对方是否看到蓝钩取决于隐私设置。':'平台已确认'+actionLabel+'。',true)
      }
      close()
      await afterChange(null,'metadata')
    })
  }
  // A search result is not on the page yet, so open it there first.
  function selectMore(){
    if(!tool.items)return locate(message.id,true)
    setMulti(ids);close()
  }
  function change(op,value='',other={}) {
    run(async()=>{
      const updated=await call('assistant.message',{threadId,customerId,account,ids,op,value,...other})
      setMulti([]);close()
      if(op==='stage') {
        notify('附件已加入 '+fileTarget.name+' 的回复草稿，未发送。',true)
        return openChat(fileTarget.threadId,true)
      }
      if(op==='forwardSelected') {
        notify('已写入 '+targets.length+' 个会话的空白草稿，未发送',true)
        if(targets.length===1){openChat(targets[0],true);return}
      }
      await afterChange(updated,['pinThread','forwardSelected'].includes(op)?'metadata':true)
    })
  }
  function copy(value) {
    run(async()=>{
      if(!navigator.clipboard) throw new Error('请选中文字后复制。')
      await navigator.clipboard.writeText(value)
      setMulti([]);close();notify('已复制',true)
    })
  }
  const put=value=>run(()=>{insert(value);close()})
  const jump=(key,target)=>{close();go(key,target)}
  const assist=mode=>run(async()=>{
    if(mode==='翻译'&&!message&&await flush()===false)throw Error('请先核对草稿。')
    jump('assistant',{threadId,mode,...(message?{messageId:message.id}:{draft})})
  })
  function attach(source=file,receive=received,stage=false) {
    run(async()=>{
      const file=await attachmentData(source)
      if(stage)return attachDraft(file)
      await call('assistant.file',{threadId,customerId,account,...file,outgoing:!receive})
      close();await afterChange(null,'bottom')
    })
  }
  const preview=review?.preview
  const editing=preview?.change==='edit',reacting=preview?.change==='react',seen=preview?.change==='read',pinning=preview?.change==='pin',unpinning=preview?.change==='unpin'
  const stalePin=pinning&&review.turn!==pinTurn.current
  const actionLabel=seen?'回传已读':reacting?(preview.text?'在线回应':'移除回应'):pinning?'为所有人置顶':unpinning?'为所有人取消置顶':editing?'在线编辑':'在线撤回'
  const changing=['onlineEdit','confirmChange','verifyChange','changeResult'].includes(tab)
  const expired=tab==='confirmChange'&&review.sendTicket!==sendTicket
  const heading={onlineEdit:'在线编辑',confirmChange:editing?'核对修改':actionLabel,verifyChange:'核对上次变更',changeResult:'变更结果'}
  if(tab==='forwardTo')return <PrivateForward {...{items,role,account,threadId,store,notify,openChat,close}} more={message&&selectMore}
    from={{role,account,generation,threadId,customerId,phone:contact.phone}} done={()=>setMulti([])}/>
  return <Modal title={heading[tab]||contact.name+' · '+label+' '+account} close={()=>{if(!changing||!busy)close()}} wide={tab==='history'}>
    <div class="as-form chat-actions" ref={toolsPane}>
      {readOnly?<small>{directRead&&remote?'可回应、引用、复制或查找历史。自己发出的文字可限时编辑和撤回。':quote?'可查找历史、复制消息或引用回复。':'会话只读，可查找历史和复制消息。'}</small>:['home','history','phrases','status','lists','export'].includes(tab)&&<div class="chat-tool-nav">
        {Object.entries({home:'常用工具',history:'查找历史',phrases:'常用语和附件',status:third?'接收状态':'接收与翻译状态'}).map(([key,label])=>
          <button key={key} class="link" aria-pressed={key===tab} onClick={()=>show(key)}>{label}</button>)}
      </div>}
      {tab==='home'&&<>
        <div class="chat-buttons">
          <button class="btn" onClick={()=>change('pinThread')}><Pin/>{contact.pinned?'取消置顶会话':'置顶会话'}</button>
          <button class="btn" onClick={()=>{historySearch.current={filter:{kind:'file'}};show('history')}}><Paperclip/>媒体与文件</button>
          {!third&&<>
            <button class="btn" onClick={()=>jump('enrich',{threadId,account})}>智能补档 {extra.facts||''}</button>
            <button class="btn" onClick={()=>jump('enrich',{tab:'import',account})}>导入历史</button>
          </>}
          <button class="btn" onClick={()=>jump('customers',{customerId:contact.id})}>客户档案</button>
          {!third&&<>
            <button class="btn" onClick={()=>assist('会话摘要')}>摘要与建议</button>
            <button class="btn" onClick={()=>assist('翻译')}>翻译草稿</button>
          </>}
          <button class="btn" onClick={()=>show('lists')}>名单分类</button>
          <button class="btn" onClick={()=>show('export')}>导出账号记录</button>
          <button class="btn" onClick={()=>jump('customers',{tab:'文件'})}>客户导入导出</button>
          <button class="btn" onClick={()=>show('plan')}>批量准备草稿</button>
          {!incoming&&draft&&<button class="btn" onClick={()=>openTranslation()}>手工替换译稿</button>}
        </div>
        <small>用消息旁的更多按钮或右键可打开消息操作。{trial?'记录仅在云端临时保留。':'所有记录仅保存在本机。'}</small>
      </>}
      {tab==='plan'&&<DraftPlan {...{threadId,customerId,role,account,draft,afterChange,notify}}
        review={item=>run(async()=>{
          const {contacts}=await call('workspace.snapshot',{account,threadId:item.threadId,limit:1,contactsOnly:true})
          if(contacts[0]?.id!==item.id||contacts[0].version!==item.version||!contacts[0].hasDraft)
            throw Error('会话、客户或草稿已变化，请从通讯录重新核对。')
          close();openChat(item.threadId,true)
        })}/>}
      {tab==='lists'&&<ChatCategories customerId={contact.id} afterChange={afterChange}/>}
      {tab==='export'&&<ExportChat account={account} threadId={threadId}/>}
      {tab==='status'&&<>
        <h3>{label} {account} · 本地状态</h3>
        <small>这里只显示本机授权和接收记录。设备是否在线，请在账号管理中查看。</small>
        <div class="chat-buttons">
          <button class="btn" disabled={busy} onClick={()=>run(async()=>{
            const info=await call('assistant.tools',{threadId,customerId,account})
            await afterChange(info,false)
          })}>刷新本地状态</button>
          <button class="btn" onClick={()=>jump('accounts',{role,code:account,tab:'accounts'})}>管理{label}</button>
          <button class="btn" onClick={()=>jump('accounts',{code:account,tab:'logs'})}>当前{label}日志</button>
        </div>
        <p>私聊文字{extra.archive?'可以导入':'尚未允许导入'}，附件{extra.media?'可以接收':'尚未允许接收'}。</p>
        {!third&&<>
          <p>接收文件夹{extra.feed==='本机接收'?'正在使用':extra.feed==='已暂停'?'已暂停':'尚未设置'}。已记录 {extra.batches} 批，其中 {extra.failed} 批需要检查。</p>
          <p>{extra.model?'已授权 AI 分析此会话':'尚未授权 AI 分析此会话'}。翻译方式为「{extra.mode}」。分析与翻译不会代发消息。</p>
        </>}
        {!trial&&!demo&&!readOnly&&!textOnlyDevice&&(contactsPaused?<small>归档核对完成后可查询设备联系人和头像。</small>:<DeviceContact contact={contact}/>)}
        <button class="btn" onClick={()=>jump('automation',{tab:'batches',account})}>查看接收批次</button>
        {!third&&<>
          <button class="btn" onClick={()=>jump('enrich',{tab:'coverage',account})}>核对私聊记录</button>
          <button class="btn" onClick={()=>assist('会话摘要')}>查看助手与翻译</button>
        </>}
      </>}
      {tab==='history'&&<>
        <div class="chat-history-day">
          <span>跳到某一天</span>
          <JumpDate notify={notify} find={day=>call('assistant.history',{role,account,threadId,day})} jump={found=>locate(found.id)}/>
          {backfill&&<button class="link" onClick={()=>{close();backfill()}}>从手机补收</button>}
        </div>
        <ChatSearch threadId={threadId} memory={historySearch} pick={m=>{
          if(tool.tab==='history'||m.change==='revoke')return locate(m.id)
          setItems([m]);show('selected')
        }}/>
      </>}
      {tab==='record'&&<Voice busy={busy} online={!demo&&!trial} save={voice=>attach(voice,false)}
        stage={attachDraft&&((voice)=>attach(voice,false,true))}/>}
      {tab==='phrases'&&<>
        <h3>常用语 · {label} {account}</h3>
        <div class="chat-results">{extra.phrases?.map(p=><div key={p.id}>
          <button onClick={()=>put(fillPhrase(p.body,names))}><PhraseText body={p.body}/></button>
        </div>)}</div>
        <button class="btn" disabled={busy} onClick={managePhrases}>{extra.phrases?.length?'管理常用语':'添加常用语'}</button>
        <div class="toolbar"><h3>{trial?'临时附件':'本机附件'}</h3>{!trial&&<button class="link" onClick={()=>show('record')}>录制语音</button>}</div>
        <input type="file" accept={fileTypes} onChange={e=>setFile(e.currentTarget.files[0])}/>
        {file&&<small>{contact.name} · {contact.phone||'未填号码'} · {Math.ceil(file.size/1024)} KiB</small>}
        <small>图片、MP3、WAV、MP4、PDF、TXT 或 XLSX，单件不超过 8 MiB。{trial?'仅使用虚构资料，附件在云端临时保存。':'记录附件只保存到加密库，加入草稿后也不会自动发送。'}</small>
        <label><input type="checkbox" checked={received} onChange={e=>setReceived(e.currentTarget.checked)}/>记录为收到的附件</label>
        {!received&&attachDraft&&<button class="btn" disabled={!file||busy} onClick={()=>attach(file,false,true)}>加入当前回复草稿</button>}
        {received&&!extra.media?<button class="link" onClick={()=>third?jump('accounts',{role,code:account,tab:'accounts'}):assist('会话摘要')}>请在{third?'账号管理的私聊':'助理'}授权中开启附件接收</button>:
          <button class="btn primary" disabled={!file||busy} onClick={()=>attach()}>确认记录{received?'来信':'回复'}附件</button>}
      </>}
      {tab==='selected'&&<>
        {!tool.items&&<button class="link" onClick={()=>{historySearch.current.restore=true;show('history')}}><Undo/>返回查找结果</button>}
        {message?.filename?<><FileLabel item={message}/>{messageBody(message)&&<div class="as-preview">{messageBody(message)}</div>}</>:
          <div class="as-preview">{items.map(m=>m.text).join('\n')}</div>}
        {message?.filename&&<Attachment threadId={threadId} customerId={customerId} account={account} scope={fileScope} id={message.id}/>}
        <div class="chat-command-grid">
          {!items.some(m=>m.privacyNotice)&&<button onClick={()=>copy(items.map(m=>m.text).join('\n'))}><Copy/>复制原文</button>}
          {message&&!cleared&&<button onClick={()=>locate(message.id)}><MapPin/>定位原消息</button>}
          {message?.translation&&<button onClick={()=>copy(message.translation)}><Copy/>复制译文</button>}
          {!cleared&&quote&&message?.canQuote&&<button onClick={()=>quote(message)}><Undo/>在线引用回复</button>}
          {directRead&&!demo&&message&&!cleared&&canForward(message)&&<>
            <button onClick={()=>show('forwardTo')}><ArrowUpRight/>转发</button>
            <button onClick={selectMore}><List/>多选消息</button>
          </>}
          {readOnly||cleared||items.some(m=>m.privacyNotice)?<button onClick={()=>show('history')}><Search/>查找历史</button>:<>
          {!!body&&<button disabled={!!incoming} onClick={()=>put('> '+body.replaceAll('\n','\n> ')+'\n')}><Clipboard/>{message?.canQuote?'把原文插入草稿':'引用回复'}</button>}
          {message?.filename?<button disabled={!!transferIssue} onClick={()=>show('forwardFile')}><Paperclip/>转存附件为草稿</button>:
            <button disabled={!body} onClick={()=>show('forward')}><ArrowUpRight/>转发为草稿</button>}
          <button onClick={selectMore}><List/>多选消息</button>
          {message&&<>
            <button aria-pressed={message.star} onClick={()=>change('star')}><Star/>{message.star?'取消星标':'星标'}</button>
            <button aria-pressed={message.pin} onClick={()=>change('pin')}><Pin/>{message.pin?'取消置顶':'置顶消息'}</button>
            {!!body&&<button onClick={()=>openTranslation(message)}><Notebook/>录入译文</button>}
            {!third&&!!body&&<button onClick={()=>assist('翻译')}><Languages/>翻译请求</button>}
            {!message.outgoing&&!message.preserved&&<button onClick={()=>jump('business',{tab:'业务自述',customerId:contact.id,messageId:message.id,expectedText:message.text,kind:'跟票'})}><Briefcase/>标记业务自述</button>}
          </>}
          </>}
        </div>
        {!readOnly&&transferIssue&&<p>{transferIssue}</p>}
        {(!readOnly||directRead)&&!cleared&&message&&<>
          {!textOnlyDevice&&remote?.react&&!remote.pending&&<ReactionPicker online current={remote.myReaction} busy={busy} choose={v=>prepareChange('react',v)}/>}
          {!readOnly&&<ReactionPicker current={message.reaction} busy={busy} choose={v=>change('reaction',v)}/>}
        </>}
        {(!readOnly||directRead&&(remote?.pending||remote?.edit||remote?.revoke||remote?.pin))&&<div class="chat-record-tools">
          {remote&&(remote.pending?
            <button class="attention" onClick={()=>show('verifyChange')}><CircleAlert/>核对上次变更</button>:<>
              {remote.read&&!directRead&&<button disabled={busy||!sendTicket} onClick={()=>prepareChange('read')}><DoubleCheck/>回传已读</button>}
              {!textOnlyDevice&&remote.edit&&<button disabled={busy} onClick={()=>show('onlineEdit',message.text)}><Pencil/>在线编辑</button>}
              {directRead&&remote.pin&&<button disabled={busy||!sendTicket} onClick={()=>remote.pinned?prepareChange('unpin'):preparePin(defaultPin)}>
                <PinAll pinned={remote.pinned}/>{remote.pinned?'为所有人取消置顶':'为所有人置顶'}</button>}
              {!textOnlyDevice&&remote.revoke&&<button disabled={busy} onClick={()=>prepareChange('revoke')}><Undo/>在线撤回</button>}
            </>)}
          {!readOnly&&access==='local'&&message&&<>
            {!message.filename&&<button onClick={()=>show('edit',message.text)}>编辑回复</button>}
            <button onClick={()=>show('recall')}>本机撤回</button>
          </>}
          {readOnly?null:access==='evidence'?<small>已用于资料核对或业务记录，原文受保护。</small>:
            cleared?<small>所选消息已清理，请重新选择。</small>:
            access&&!remote?.pending&&<button class="attention" onClick={()=>show('delete')}>本机删除</button>}
        </div>}
      </>}
      {tab==='forwardFile'&&<>
        <div class="as-preview">附件 · {message.filename}</div>
        <p>{fileTarget?'核对下方收件人后，只保存草稿，不会发送。':'请选择'+label+' '+account+' 下已读且没有草稿的会话。'}</p>
        {!fileTarget?<ChatSearch forward role={role} attachment threadId={threadId} account={account} pick={setFileTarget}/>:<>
          <div class="chat-plan">
            <span>{fileTarget.name} · {fileTarget.phone}</span>
            <button class="link" disabled={busy} onClick={()=>{setFileTarget(null);show('forwardFile')}}>重选会话</button>
          </div>
          <label class="field">附件说明（选填）<textarea rows="3" maxLength={1024} value={text} onInput={e=>setText(e.currentTarget.value)}/></label>
          <button class="btn primary" disabled={busy||!!transferIssue} onClick={()=>change('stage',text,{
            target:fileTarget.threadId,targetCustomer:fileTarget.id,targetVersion:fileTarget.version,lastId:fileTarget.lastId,
            sourceFile:{...source,id:message.id,filename:message.filename}
          })}>确认转存草稿</button>
        </>}
        {transferIssue&&<p role="alert">{transferIssue}</p>}
      </>}
      {tab==='forward'&&<>
        <small>只会把所选文字放进空白草稿，不会发送。附件不参与转发。</small>
        <div class="as-preview">{body}</div>
        <ChatSearch forward role={role} threadId={threadId} targets={targets} pick={c=>setTargets(targets.includes(c.threadId)?
          targets.filter(id=>id!==c.threadId):[...targets,c.threadId])}/>
        {body.length>16000&&<p role="alert">文字超过 16,000 字，请减少所选消息。</p>}
        <button class="btn primary" disabled={busy||!targets.length||body.length>16000}
          onClick={()=>change('forwardSelected',body,{targets,ids:items.filter(x=>!x.filename).map(x=>x.id)})}>
          确认写入 {targets.length} 个草稿
        </button>
      </>}
      {changing&&<div class="chat-change-panel">
        <small>{label} {account} {review&&<bdi>{review.preview.sender}</bdi>}　<ArrowRight/>　{contact.name}　<bdi>{contact.phone}</bdi></small>
        {tab==='onlineEdit'?<>
          <label>修改后的消息<textarea autoFocus rows={4} maxLength={16000} value={text} onInput={e=>setText(e.currentTarget.value)}/></label>
          {sendTicket?<small>发出后 15 分钟内可编辑，修改后对方能看到编辑标记。</small>:
            <small role="status">连接暂不可用，可继续编辑，恢复后再核对。</small>}
          <div class="form-actions">
            <button class="btn" disabled={busy} onClick={()=>show('selected')}>取消</button>
            <button class="btn primary" disabled={busy||!sendTicket||!text.trim()||text.trim()===message.text} onClick={()=>prepareChange('edit',text.trim())}>核对修改</button>
          </div>
        </>:tab==='changeResult'?null:<>
          <div><small>原消息</small><div class="as-preview">{message.filename&&<FileLabel item={message}/>}{message.text}</div></div>
          {tab==='verifyChange'?<p>上次{remote?.pending?.startsWith('react:')?'在线回应':remote?.pending?.startsWith('pin:')?'置顶':remote?.pending?.startsWith('unpin:')?'取消置顶':remote?.pending?.startsWith('edit:')?'编辑':'撤回'}未收到确认。请先核对手机。仅在确认未生效时解除限制，此操作不会重新提交。</p>:
            seen?<p>仅为这条来信发送已读回执。对方可能看到蓝钩。{preview.direct?'仅支持当前连接近期同步的来信。':'仅支持 WAHA 的 NOWEB 和 GOWS 引擎。'}</p>:
            reacting?<div class="chat-reaction-review">
              <small>{!preview.text?'移除我在这条消息上的回应':preview.previous?'替换我的回应，对方可见':'回应这条消息，对方可见'}</small>
              <span>{preview.previous}{preview.previous&&preview.text&&<ArrowRight/>}{preview.text}</span>
            </div>:pinning?<PinLength value={pinLength} disabled={busy} choose={preparePin} replaces={!stalePin&&preview.replaces}/>:
            unpinning?<p>{unpinNote(false)}</p>:editing?<div><small>修改后</small><div class="as-preview revised">{review.preview.text}</div></div>:
            <p>将向平台申请为所有人撤回这条消息。对方可能已经看过，撤回后无法恢复。
              {!review.preview.direct&&'部分 WAHA 引擎可能只在本机删除，请在手机核对。'}</p>}
          {expired&&!busy&&<small role="status">连接已变化，{editing?'请返回修改后重新核对。':'请取消后重新打开消息操作。'}</small>}
          <div class="form-actions">
            <button class="btn" disabled={busy} onClick={close}>取消</button>
            {tab==='confirmChange'&&editing&&<button class="btn" disabled={busy} onClick={()=>show('onlineEdit',review.preview.text)}>返回修改</button>}
            <button class={'btn '+(seen||editing||pinning||reacting&&preview.text?'primary':'attention')} disabled={busy||expired||!sendTicket||stalePin||tab==='verifyChange'&&!remote?.pending} onClick={confirmChange}>
              {busy?'正在核对…':tab==='verifyChange'?'已在手机确认未生效':'确认'+actionLabel}
            </button>
          </div>
        </>}
      </div>}
      {tab==='edit'&&<>
        <textarea aria-label="修改内容" rows={5} maxLength={16000} value={text} onInput={e=>setText(e.currentTarget.value)}/>
        <button class="btn primary" disabled={busy} onClick={()=>change(tab,text)}>保存修改</button>
      </>}
      {['recall','delete'].includes(tab)&&<>
        <p>从当前工作区清除选中的 {items.length} 条消息及其附件，无法恢复。已用于核对的原文将受保护。</p>
        <button class="btn" disabled={busy} onClick={()=>change(tab)}>确认{tab==='recall'?'撤回':'删除'}</button>
      </>}
      {error&&<p role="alert">{error}</p>}
      {tab==='changeResult'&&<div class="form-actions"><button class="btn" onClick={close}>返回会话</button></div>}
    </div>
  </Modal>
}

function RoomDesk({direct,unifiedList,emptyFeed,thirdLink,positions,id,roomAnchor,setId,switchTo,chatUnread,refresh:refreshAll,notes,quotes,panels,drawer,setDrawer,role,target,choose,notify,go,revision,account:selected,setAccount,active,connections,demo}) {
  const [members,showMembers]=useState(null)
  const [hideInfo,collapseInfo]=useState(false)
  const [name,setName]=useState(null)
  const [query,setQuery]=useState('')
  const [data,setData]=useState(null)
  const account=selected||data?.account||''
  const [version,setVersion]=useState(0)
  const [filter,setFilter]=useState('')
  const [offset,setOffset]=useState(0)
  const [reload,setReload]=useState(0)
  const [error,setError]=useState('')
  const refresh=()=>{
    setVersion(v=>v+1)
    refreshAll().catch(e=>notify(e.message))
  }
  const privateChat=role==='third'
  const [catalog,setCatalog]=useState(null)
  const online=!privateChat&&!demo&&!trial
  const row=online?connections.rows.find(r=>r.role===role&&r.account===account):null
  const pending=row&&seatPending(row)
  const manage=()=>go('accounts',{role,code:account,tab:'accounts',connect:true})
  const directory=initial=>setCatalog({ticket:row.ticket,initial})
  // A pending create or directory request may finish after switching accounts.
  const mounted=useRef(true)
  useLayoutEffect(()=>()=>{mounted.current=false},[])
  function pick(id){
    if(!mounted.current)return
    if(privateChat)thirdLink.current=null
    setId(id);setDrawer('')
  }
  function open(next){
    pick(next);setQuery('');setFilter('');setOffset(0);setCatalog(null)
    setReload(x=>x+1);refresh()
  }
  useEffect(()=>{
    let live=true
    setName(null);setCatalog(null);setQuery('');setOffset(0);setFilter('')
    if(privateChat&&target?.customerId&&target.account===selected&&target===thirdLink.current) call('desk.people',{id:target.customerId}).then(rows=>{
      if(live)setQuery(rows[0]?.phone||'')
    }).catch(e=>notify(e.message))
    return ()=>{live=false}
  },[target])
  useLayoutEffect(()=>{
    let live=true
    const timer=setTimeout(()=>call('assistant.rooms',{role,query,filter,offset,account,includeDeleted:true}).then(result=>{
      if(!live)return
      if(offset&&!result.rooms.length)return setOffset(offset-200)
      setData({...result,query,filter,offset})
    }).catch(e=>{if(live){setData(old=>old&&{...old,query,offset,filter,rooms:[],more:false});notify(e.message)}}),query?140:0)
    return ()=>{live=false;clearTimeout(timer)}
  },[selected,query,filter,offset,version,revision])
  const seat=data?.accounts.find(x=>x.code===account)
  const rooms=data?.filter===filter?data.rooms:null
  const ready=!!rooms&&data.query===query&&data.offset===offset
  const room=data?.rooms.find(r=>r.id===id)
  const roomType=privateChat?'联系人':'群聊'
  // Resolving the default account is part of this request. Only the user's
  // selection can change its scope while an Enter or arrow key is pending.
  const {field,move}=useInboxKeys(ready,JSON.stringify([role,selected,query,filter,offset]))
  return <div ref={panels} class={'chat chat-seats '+drawer} data-room={id&&seat?'open':null} data-info-hidden={hideInfo}>
    {drawer&&<button class="chat-scrim" onClick={()=>setDrawer('')} aria-label="关闭浮层"/>}
    {unifiedList||<aside class="people" onKeyDown={move}>
      <header class="chat-bar"><button class="chat-switch" onClick={choose}>{boxNames[role]}<ChevronDown/></button>
        <button class="link" onClick={()=>go('accounts',{role,tab:'accounts'})}>账号管理</button></header>
      <div class="chat-filter"><select class="control" aria-label="当前账号" value={account} onChange={e=>setAccount(e.currentTarget.value)}>
        {data&&!seat&&account&&<option value={account}>{account}（不可用）</option>}
        {data?.accounts.map(a=><option key={a.code} value={a.code}>{a.nickname?a.nickname+' · ':''}{a.code}{a.deleted?'（已删除，仅历史）':!a.enabled?'（已停用）':''}</option>)}
      </select></div>
      {!direct&&online&&seat?.enabled&&<div class="seat-access">
        <span>{!row?'仅本机':pending||row.watching.length+' 个群接收中'}</span>
        {row?<button class="link" onClick={()=>directory('')}><Users/>在线群目录</button>:
          <button class="link" onClick={manage}>连接账号<ArrowRight/></button>}
      </div>}
      <label class="find"><Search/><SearchInput type="search" {...field} aria-label={'搜索'+roomType} placeholder={'搜索'+roomType} maxLength={120}
        title={'名称或 #会话编号 · '+field.title} value={query} onInput={e=>{setOffset(0);setQuery(e.currentTarget.value)}}/></label>
      <div class="chat-filter">
        <select class="control" value={filter} aria-label="最近会话筛选" onChange={e=>{setOffset(0);setFilter(e.currentTarget.value)}}>
          <option value="">全部会话</option><option value="draft">有草稿</option><option value="unread">有未读</option>
        </select>
        <button class="link" onClick={()=>{setReload(x=>x+1);refresh()}}>刷新记录</button>
      </div>
      <div class="chat-matches" inert={!ready} aria-busy={!ready}>
      {rooms?.map(r=><button key={r.id} class="person" aria-current={r.id===id?'true':null} onClick={()=>ready&&pick(r.id)}>
        {privateChat?<span class="avatar" aria-hidden="true"><User/></span>:<GroupPicture group={r} className="avatar"/>}
        <span><span class="chat-row-title"><strong>{r.title||r.name}</strong><InboxTime stamp={r.last}/></span>
          {r.jid&&<small title={r.jid}>
            {r.deliveryWarning?<b class="draft-label">{r.needsReview?'待核对':'发送失败'}</b>:
              row?.watching.includes(r.id)&&<b class="seat-watching">{pending||'接收中'}</b>}
            {r.name!==r.title&&r.name!==r.jid?r.name+' · ':''}<bdi>{r.jid}</bdi>
          </small>}
          <Preview row={r} draft={r.draft} peer={privateChat?'对方':r.sender||'群成员'}/>
        </span>
        {r.unread>0&&<i aria-label={'未读 '+r.unread}>{r.unread}</i>}
      </button>)}
      {rooms?.length===0&&(filter||data.query)&&<p class="empty">没有符合条件的会话</p>}
      {rooms&&(offset>0||data.more)&&<footer>
        <button class="link" disabled={!offset} onClick={()=>setOffset(offset-200)}>上一页</button>
        <span>{offset+1} – {offset+rooms.length}</span>
        <button class="link" disabled={!data.more} onClick={()=>setOffset(offset+200)}>下一页</button>
      </footer>}
      </div>
      {!direct&&seat?.enabled&&<footer><button class="link" onClick={()=>{setName(query);setError('')}}>新建{roomType}</button></footer>}
      {name!==null&&<Modal title={'新建本地'+roomType} close={()=>setName(null)}>
        <form class="as-form" onSubmit={async e=>{
          e.preventDefault()
          try {
            const next=await call('assistant.room',{role,account,op:'create',name})
            pick(next.id);setName(null);setQuery('');setFilter('');setOffset(0);refresh()
          } catch(e){setError(e.message)}
        }}>
          <label class="field">{privateChat?'三方联系人或号码':'群名或群标识'}<input value={name} maxLength={120} required onInput={e=>setName(e.currentTarget.value)}/></label>
          <small>仅保存在 {account} 下，不创建客户，不进入补档和助理分析。</small>
          {error&&<p role="alert">{error}</p>}
          <button class="btn primary" disabled={!name.trim()}>保存会话</button>
        </form>
      </Modal>}
    </aside>}
    {catalog&&active&&seat?.enabled&&row?.ticket===catalog.ticket&&<SeatDirectory row={row} initial={catalog.initial} open={open} close={()=>setCatalog(null)}/>}
    {id&&seat?<RoomThread openRoom={open} go={go} positions={positions} notes={notes} quotes={quotes} key={role+account+'-'+id+'-'+roomAnchor} {...{role,account,id,roomAnchor,notify,refresh,reload,setDrawer,row,directory,manage,revision,showMembers,hideInfo,collapseInfo}}
      liveUnread={data.rooms.find(r=>r.id===id)?.unread} active={active&&!drawer} direct={direct} enabled={seat.enabled&&!direct} deleted={seat.deleted}/>:
      emptyFeed||<div class="empty-chat"><MessageIcon/><h2>{boxNames[role]}</h2>
        <p>{direct?(privateChat?'选择已接收的会话查看消息。当前渠道只读。':'选择正在接收的群，可单独开启本次连接的文字回复。'):row?.allRooms?'已自动接收全部群聊，选择群后查看消息。':row?'从在线群目录选择要接收的群，或打开本机会话。':seat?'选择本机会话。历史与草稿按账号独立保存。':'先添加独立账号，再记录本机会话。'}</p>
        <button class="btn" onClick={()=>go('accounts',{role,tab:'accounts'})}>管理{boxNames[role]}账号</button>
      </div>}
    {!!id&&seat&&!hideInfo&&<aside class="live-info">
      <header>{privateChat?'会话资料':'群聊资料'}<button class="icon" aria-label="收起会话资料" onClick={()=>collapseInfo(true)}><X/></button></header>
      <div class="live-identity">{privateChat?<User/>:<GroupPicture group={room} className=""/>}<strong>{room?.title||room?.name||'#'+id}</strong>
        <small>{boxNames[role]} · {account}</small></div>
      <dl>
        <dt>接收状态</dt><dd>{!seat.enabled?'已停用':row?.watching.includes(id)?pending||'接收中':'仅本机'}</dd>
        <dt>发送权限</dt><dd>{direct?(row?.fileRooms?.includes(id)?'已授权本群文字和附件':row?.textRooms?.includes(id)?'已授权本群文字回复':'当前只读'):seat.enabled&&row?.watching.includes(id)&&row.send&&!pending?'已授权':'仅本地记录'}</dd>
      </dl>
      {!privateChat&&members?.id===id&&members.rows.length>0&&<details class="room-speakers" open>
        <summary>本页发言成员 · {members.rows.length}</summary>
        {members.rows.map(([name,count])=><div key={name}><span dir="auto">{name}</span><small>{count} 条</small></div>)}
      </details>}
      <header>各渠道未读</header>
      {Object.entries(boxNames).map(([key,label])=><button key={key} data-role={key} onClick={()=>switchTo(key)}>{label}<b>{chatUnread?.[key]||0}</b></button>)}
    </aside>}
  </div>
}

function RoomThread({direct,go,openRoom,positions,notes,quotes,role,account,id,roomAnchor,notify,refresh,enabled,deleted,reload,active,setDrawer,row,directory,manage,revision,liveUnread,showMembers,hideInfo,collapseInfo}) {
  const frame=useChatWindow()
  // Load a task directly at its source. Never render a live page first,
  // even if the question is on the most recent page.
  const [view,setView]=useState(()=>roomAnchor?{query:'',anchor:roomAnchor,pinned:true}:{query:'',offset:0})
  const [preview,setPreview]=useState(0)
  useEffect(()=>setPreview(0),[view])
  const {results,hit,...params}=view
  const {query,unreadOnly,kind='',media=''}=params
  const categoryKey=historyCategoryKey({kind,media})
  const hasFilter=!!(query||kind||media)
  const [page,setPage]=useState(null)
  useLayoutEffect(()=>{
    if(role==='third'||hideInfo)return
    const names=new Map()
    for(const m of page?.messages||[]){
      if(m.sender&&!m.outgoing)names.set(m.sender,(names.get(m.sender)||0)+1)
    }
    showMembers({id,rows:[...names].sort((a,b)=>b[1]-a[1])})
  },[page,id,role,hideInfo])
  const located=useRef(),search=useRef(),enter=useRef(false)
  const [searching,setSearching]=useState(false)
  useLayoutEffect(()=>{if(searching)search.current?.focus()},[searching])
  const {incoming,sender,setIncoming}=useIncoming(notes,{role,account,id})
  const [busy,setBusy]=useState(false)
  const box=useRef()
  const mounted=useRef(true)
  useLayoutEffect(()=>()=>{mounted.current=false},[])
  const [review,setReview]=useState(null)
  const [pendingUnread,defer]=useState(null)
  const deferred=pendingUnread!=null
  const [updates,sync]=useState(0)
  const watching=row?.watching.includes(id)
  const picker=useRef(),pictures=useRef(),editor=useRef()
  const [quoted,setQuoted]=useState(null)
  const quoteKey='room:'+id
  const directSeat=direct&&(role==='support'||role==='vip')
  const textProof=directSeat&&watching&&row.transport==='device'&&row.engine==='baileys'&&row.phase==='online'&&
    row.catalogReady&&row.generation===page?.generation&&page?.enabled&&page.jid&&row.phone?
    {ticket:row.ticket,generation:row.generation,approval:row.approval,expectedSender:row.phone,id,jid:page.jid,title:page.title}:null
  const textGrant=!!textProof&&row.textRooms?.includes(id)
  // One open reaction bar and one change dialog for the whole room.
  const [reacting,setReacting]=useState(0)
  const [changing,setChanging]=useState(null)
  const [forwarding,setForwarding]=useState(null)
  // Messages picked to be forwarded together. They stay picked while older pages are opened.
  const [picks,setPicks]=useState(null)
  const chosen=picks&&picks.map(m=>page?.messages.find(x=>x.id===m.id)||m).filter(m=>m.canForward).sort(byTime)
  const [inspecting,setInspecting]=useState(null)
  const [polling,setPolling]=useState(null)
  // A star or pin changes no message, so it is laid over this page until the next one arrives.
  const [marks,setMarks]=useState(null)
  const marked=marks?.page===page?marks:null
  useEffect(()=>{if(!textProof){setForwarding(null);setPicks(null)}},[!textProof])
  // A group draft holds text only. A forwarded file waits here as a reference until this group allows attachments.
  const carryKey='forward:'+id
  const [carried,setCarried]=useState(()=>quotes.get(carryKey)||null)
  function dropCarried(){quotes.delete(carryKey);setCarried(null)}
  useEffect(()=>{if(!textGrant)setReacting(0)},[textGrant])
  const draftProof=useRef(null)
  if(textGrant)draftProof.current=textProof
  const ticket=directSeat?(textGrant?row.ticket:null):watching&&row.send&&enabled&&page?.enabled?row.ticket:null
  const [selection,select]=useState(null)
  const fileGrant=directSeat?(textGrant&&row.fileRooms?.includes(id)?row.ticket:null):
    !direct&&watching&&row.send&&row.sendFiles?row.ticket:null
  const [access,setAccess]=useState(false)
  useEffect(()=>{if(!textGrant||fileGrant)setAccess(false)},[textGrant,fileGrant])
  const attachment=fileGrant&&selection?.ticket===fileGrant?selection.file:null
  useEffect(()=>{
    if(selection&&selection.ticket!==fileGrant)select(null)
    if(review&&(review.row.ticket!==row?.ticket||review.proof.file&&!fileGrant))setReview(null)
  },[fileGrant,selection,row?.ticket,review])
  const local=useLocalWrite()
  const request=args=>call('assistant.room',{role,account,id,...args})
  const [copyVersion,updateCopies]=useState(0)
  const drafts=useSharedDraft(async args=>{
    const stored=await request({op:'draft',...args,...(directSeat?draftProof.current:null)})
    if(stored.recovered)updateCopies(x=>x+1)
    return stored
  },notify,refresh,refresh,{role,account,id},copyVersion,directSeat)
  useLayoutEffect(()=>{
    if(!page)return
    if(quoted&&ticket===quoted.ticket&&!drafts.notice)quotes.set(quoteKey,{message:quoted,draft:drafts.draft})
    else{
      quotes.delete(quoteKey)
      if(quoted)setQuoted(null)
    }
  },[!!page,quoted,ticket,drafts.draft,!!drafts.notice])
  const readingKey=role+'/'+account+'/'+id
  const show=(query='',offset=0,unreadOnly=false,pinned=false,keepCategory=false)=>{
    const filter=keepCategory?{kind:params.kind||'',media:params.media||''}:{kind:'',media:''}
    if(!query&&!offset&&!unreadOnly&&!pinned&&!filter.kind)positions.current.delete(readingKey)
    setView({query,offset,unreadOnly,pinned,through:offset||pinned?page?.through||0:0,results:pinned?results:null,...filter})
  }
  function chooseCategory(key){
    setView({query,offset:0,unreadOnly:false,pinned:false,through:0,results:null,...historyCategory(key)})
  }
  const backfill=useDeviceHistory(enabled&&page?.enabled&&watching&&page.jid&&!seatPending(row)&&row,
    {id,jid:page?.jid},page?.title,anchor=>{setView({query:'',anchor,pinned:true});refresh()})
  const current=page?.view===view
  const offset=current?page.offset:view.offset||0
  const pending=page?.messages.filter(m=>m.unread)??[]
  const readableRoom=(enabled||direct)&&page?.enabled
  const localPage=direct?{generation:page?.generation,visible:pending.map(m=>m.id)}:null
  const latest=current&&!query&&!offset&&!unreadOnly&&!view.pinned&&!kind&&!media
  const atBottom=usePinnedEnd(box,latest)
  function locate(id){
    const {through}=page
    const filter={kind:params.kind||'',media:params.media||''}
    // The anchor is in the complete timeline, not the filtered result set.
    setView({query:'',anchor:id,pinned:true,through,results:{query,offset,through,hit:id,...filter}})
  }
  function reply(message){
    setQuoted({...message,ticket})
    setPreview(0)
    if(!latest)show()
    editor.current.focus()
  }
  function navigate(e){
    if(e.isComposing||e.keyCode===229||e.defaultPrevented||e.altKey||e.shiftKey||e.ctrlKey||e.metaKey)return
    const field=e.target===search.current
    if(!field&&e.target!==located.current&&!e.target.matches('.room-hit'))return
    if(e.key==='Escape'&&(results||hasFilter)){
      e.preventDefault()
      if(results)setView(results)
      else {show();search.current?.focus()}
    }else if(hasFilter&&field&&e.key==='Enter'){
      e.preventDefault()
      if(!current)enter.current=true
      else if(page.messages.length)locate(hit||page.messages[0].id)
    }else if(hasFilter&&(e.key==='ArrowDown'||e.key==='ArrowUp')){
      e.preventDefault()
      if(!current)return
      const buttons=Array.from(box.current.querySelectorAll('.room-hit'))
      const down=e.key==='ArrowDown'
      const index=field?(down?0:buttons.length-1):buttons.indexOf(e.target)+(down?1:-1)
      const target=buttons[index]||search.current
      target?.focus()
    }
  }
  const hiddenUnread=latest&&page.unread>pending.length
  const canSend=active&&!!ticket&&latest&&page.jid&&!seatPending(row)&&['online','syncing','waiting'].includes(row.phase)
  useEffect(()=>{
    if(review&&!review.outcome&&!busy&&!canSend)
      setReview({...review,outcome:'本次确认已失效，草稿已保留。恢复接收后请重新核对。'})
  },[review,busy,canSend])
  useEffect(()=>{
    // History stays pinned. Only fetch its unread count if the inbox filtered this room out.
    if(!active||!current||backfill.active||!latest&&liveUnread!=null)return
    let live=true
    request({}).then(r=>{
      const pane=box.current
      if(!live||!pane)return
      // The browser can deliver the scroll event after this promise resolves.
      // Inspect the existing page before replacing any rows or following new ones.
      const keepScroll=!!preview||!atBottom.current||pane.scrollHeight-pane.clientHeight-pane.scrollTop>4
      if(!latest||keepScroll&&r.through!==page.through)return defer(r.unread)
      defer(null);setPage({...r,view,keepScroll})
    }).catch(e=>{if(live)notify(e.message)})
    return ()=>{live=false}
  },[active,watching,revision,view,backfill.active])
  function type(text) {
    local.clear()
    if(incoming!==null) return setIncoming(text)
    drafts.type(text)
  }
  useLayoutEffect(()=>{
    let live=true
    const timer=setTimeout(()=>request(params).then(r=>{
      if(!live)return
      if(!page){
        const savedPosition=!query&&!offset&&!view.pinned&&!unreadOnly&&!kind&&!media&&positions.current.get(readingKey)
        if(savedPosition&&!r.messages.some(m=>m.id===savedPosition.id)){
          setView({query:'',anchor:savedPosition.id,pinned:true,through:r.through})
          return
        }
        drafts.load(r.draft)
        const saved=quotes.get(quoteKey)
        if(saved&&watching&&(!directSeat||row.textRooms?.includes(id))&&saved.message.ticket===row.ticket&&
            saved.draft===r.draft)setQuoted(saved.message)
      }
      defer(null);setPage({...r,view})
    }).catch(e=>{
      if(!live)return
      // A removed anchor must not leave the room stuck or implicitly mark
      // the replacement page read. Keep "返回最新" available for explicit entry.
      if(!page&&view.anchor)setView({query:'',pinned:true})
      notify(e.message)
    }),query?140:0)
    return ()=>{live=false;clearTimeout(timer)}
  },[view,enabled,reload,updates])
  useLayoutEffect(()=>{
    if(!current||backfill.active)return
    if(enter.current){
      enter.current=false
      if(hasFilter&&page.messages.length)return locate(page.messages[0].id)
    }
    if(view.anchor||hit){
      located.current?.scrollIntoView({block:'center'})
      // This page can arrive after someone has moved on to another field.
      const used=document.activeElement
      if(used===search.current||!used?.matches('input,textarea,select'))located.current?.focus({preventScroll:true})
      return
    }
    if(!latest){box.current.scrollTop=0;return}
    if(!page.keepScroll)box.current.scrollTop=box.current.scrollHeight
  },[page,current])
  useReadingPosition(positions,readingKey,box,latest,atBottom)
  useLayoutEffect(()=>{
    if(!active||preview||!latest||backfill.active)return
    if(!deferred&&(!readableRoom||!pending.length||hiddenUnread))return
    const el=box.current
    let reading=false
    const read=()=>{
      const payload=watching&&!deferred?readPayload(row,el):{}
      if(reading||!payload||!atReadingEnd(el))return
      reading=true
      if(deferred)return show()
      const last=Math.max(...pending.map(m=>m.id))
      request({op:'read',last,...payload,...localPage}).then(refresh).catch(e=>{reading=false;notify(e.message)})
    }
    return watchReading(read,el)
  },[page,current,enabled,backfill.active,deferred,active,preview,watching,row?.phoneRead,row?.autoRead,row?.approval,row?.ticket,row?.phase,row?.send])
  // Reading an arrival-ordered page is explicit. Track coverage here,
  // but only the confirmation button can advance its cursor.
  const readingPage=active&&current&&unreadOnly&&readableRoom&&pending.length>0
  const syncPage=readingPage&&watching&&!!(row.autoRead||row.phoneRead)
  useLayoutEffect(()=>{
    if(!syncPage||preview||backfill.active)return
    const pane=box.current
    return watchReading(()=>readPayload(row,pane),pane)
  },[syncPage,page,preview,backfill.active,row?.phoneRead,row?.ticket,row?.approval,row?.phase,row?.send])
  async function readPending() {
    if(!readingPage||busy||preview||backfill.active)return
    const mark=roomPageRead(watching?row:null,box.current,pending.map(m=>m.id))
    if(!mark){
      if(syncPage&&row.phase!=='online')return notify('连接恢复后再确认本页，未读已保留。')
      showUnread(box.current)
      return notify('本页还有未读位置，请读完后到页底确认。')
    }
    setBusy(true)
    try {
      await request({...mark,...localPage})
      show('',0,page.more);refresh()
    } catch(e){notify(e.message)} finally{setBusy(false)}
  }
  const text=incoming??drafts.draft
  const speakers=new Map()
  for(const m of page?.messages||[])if(!m.outgoing&&/^\+\d+$/.test(m.sender))speakers.set(m.sender,{phone:m.sender,name:m.author?.name||''})
  const mention=useMentionPicker({editor,enabled:directSeat&&canSend&&!busy&&!attachment&&incoming===null,recent:[...speakers.values()],
    scope:textGrant?{ticket:row.ticket,generation:row.generation,approval:row.approval,role,account,id,jid:page.jid}:null})
  // The direct composer shows one message: the file with the text below it.
  const withCaption=!!attachment&&(directSeat?!!text.trim():!!selection.caption)
  const caption=withCaption?text.trim():''
  const [submitting,setSubmitting]=useState(false)
  const invalidCaption=withCaption&&(!caption||caption.length>1024)
  const canSelect=(directSeat?textGrant:!!fileGrant)&&canSend&&incoming===null&&!busy&&!attachment&&!quoted
  const canAttach=!!fileGrant&&canSelect
  useEffect(()=>{
    if(!carried||!canAttach)return
    let live=true
    // Read the original again. A recall in the meantime has already removed its file.
    call('assistant.room',{role,account,id:carried.room,op:'file',messageId:carried.messageId}).then(file=>{
      if(!live)return
      if(file.filename!==carried.filename)throw Error('原附件已变化。')
      select({ticket:fileGrant,file});dropCarried()
    }).catch(e=>{if(live){dropCarried();notify('转发的附件未加入。'+e.message)}})
    return ()=>{live=false}
  },[carried,canAttach])
  const forwards=useForwardQueue(quotes,quoteKey,{notify,scope:role+'/'+account,open:openRoom,drafted:!busy&&!!(drafts.draft||attachment||carried),
    idle:!!textProof&&!!page&&incoming===null&&!busy&&!submitting&&!review&&!drafts.draft&&!drafts.notice&&!attachment&&!carried&&
      !quoted&&!page.needsReview&&!page.deliveryWarning,
    async take(item){
      setBusy(true)
      try{
        if(await drafts.flush()===false)throw Error('请先核对草稿。')
        const result=await call('workbench.forward',{...textProof,...item.from,...item.message,role,account,
          target:{id,jid:page.jid,title:page.title}})
        const file=result.filename&&{room:item.from.id,messageId:item.message.messageId,filename:result.filename}
        if(file)quotes.set(carryKey,file)
        const data=await request({})
        if(mounted.current){
          local.clear();drafts.load(data.draft)
          if(file)setCarried(file)
        }
        refresh()
        return data.draft
      }finally{if(mounted.current)setBusy(false)}
    }})
  async function stageFiles(files){
    if(!files.length||busy)return
    if(directSeat&&canSelect&&!fileGrant)return setAccess(true)
    if(!fileGrant)return
    if(quoted)return notify('请先取消在线引用，再添加附件。')
    if(attachment)return notify('请先移除现有群附件。')
    if(!canAttach)return notify('请先回到最新会话的回复草稿。')
    if(files.length!==1)return notify('每次只能添加一个群附件。')
    setBusy(true);notify('')
    try{
      const file=await attachmentData(files[0])
      if(mounted.current)select({ticket:fileGrant,file})
    }catch(e){notify(e.message)}
    finally{setBusy(false)}
  }
  const sending=useRef(false),sendEpoch=useRef(0)
  useLayoutEffect(()=>{sendEpoch.current++},[ticket,canSend,page?.jid,text,attachment,caption,quoted?.id,!!drafts.notice])
  async function prepare(){
    // Never send the caption of a forwarded file on its own.
    if(carried){if(textGrant&&!fileGrant)setAccess(true);return}
    if(sending.current||busy||review||!canSend||invalidCaption||incoming!==null||(!attachment&&!text.trim()))return
    const epoch=sendEpoch.current
    sending.current=true
    setBusy(true)
    try{
      if(await drafts.flush()===false||!mounted.current)return
      const proof={role,account,ticket:row.ticket,id,jid:page.jid,expectedDraft:text,through:page.through,allowUnread:true,quoteId:quoted?.id}
      if(directSeat)Object.assign(proof,textProof)
      if(attachment)proof.file={...attachment,caption}
      const preview=await call('seat.prepare',proof)
      if(!mounted.current)return
      if(epoch!==sendEpoch.current||preview.id!==id||preview.jid!==proof.jid)
        throw Error('连接、群聊或草稿已变化，未发送。')
      checkPreparedQuote(preview,quoted)
      // The list shown while typing can name a member who has no customer record.
      for(const m of preview.mentions||[])m.name||=mention.nameOf(m.phone)
      const item={proof,row,preview,other:page.needsReview&&!preview.unconfirmedAt}
      if(directSeat||preview.unconfirmedAt||item.other)setReview(item)
      else await deliver(item)
    }catch(e){notify(e.message);sync(x=>x+1)}
    finally{sending.current=false;setBusy(false)}
  }
  async function submit(verified){
    if(sending.current||busy||!canSend||review.row.ticket!==ticket)return
    if(directSeat&&(review.proof.approval!==row.approval||review.proof.title!==page.title||
      review.proof.jid!==page.jid||review.proof.expectedDraft!==text)) {
      setReview(null)
      return notify('连接、群聊或草稿已变化，请重新核对。')
    }
    sending.current=true
    setBusy(true)
    try{await deliver(review,verified)}
    finally{sending.current=false;setBusy(false)}
  }
  useLayoutEffect(()=>{
    if(submitting&&atBottom.current&&!deferred){
      box.current.scrollTop=box.current.scrollHeight
    }
  },[submitting])
  async function deliver(item,verified){
    try{
      if(!item.preview.unconfirmedAt)setSubmitting(true)
      const result=await submitSeat(item,verified).catch(e=>({error:e.message}))
      if(result.phase==='sent')forwardSent(quotes,quoteKey,role+'/'+account)
      refresh()
      if(!mounted.current)return
      if(['sent','checked_sent','checked_failed'].includes(result.phase)){
        setReview(null)
        if(result.phase!=='checked_failed'){select(null);setQuoted(null)}
        notify(result.phase==='sent'?'已提交群消息，送达和已读以平台回执为准。':'已登记手机核对结果，未发送消息。',true)
        const data=await request({})
        if(mounted.current){
          drafts.load(data.draft)
          // A reply while reading older messages must not jump over unseen rows.
          if(!atBottom.current||deferred)defer(data.unread)
          else setPage({...data,view})
          if(item.preview.unconfirmedAt)updateCopies(x=>x+1)
        }
      }else{
        sync(x=>x+1)
        const note=result.phase==='failed'?(item.proof.file?'未发出，附件仍在当前会话中。':'未发出，草稿已保留。'):item.preview.unconfirmedAt?'未能登记核对结果。':'请先在手机核对，不会自动重发。'
        setReview({...item,outcome:note+(result.error||'')})
      }
    }catch(e){notify('操作已完成，暂时无法刷新会话。'+e.message)}
    finally{if(mounted.current)setSubmitting(false)}
  }
  async function record(e) {
    e.preventDefault()
    if(directSeat||!text.trim()||busy||attachment||quoted)return
    setBusy(true)
    try {
      const outgoing=incoming===null
      const r=await drafts.record(local,outgoing,(expectedDraft,_,recoveryKey)=>request({op:'record',text,outgoing,sender,expectedDraft,recoveryKey,receiptOnly:true}))
      if(!r)return
      if(!outgoing)setIncoming(null)
      else if(page.needsReview)updateCopies(x=>x+1)
      show();refresh()
    } catch(e){ notify(e.message) } finally {setBusy(false)}
  }
  async function mark(op,message,value){
    if(busy)return
    setBusy(true)
    try{
      const {id:messageId,star,pin,pins}=await request({op,messageId:message.id,value,generation:page.generation})
      if(!mounted.current)return
      setMarks({page,pins,rows:{...marked?.rows,[messageId]:{star,pin}}})
      if(kind===op)sync(x=>x+1)
    }catch(e){notify(e.message)}
    finally{if(mounted.current)setBusy(false)}
  }
  const older=current&&!unreadOnly&&page.more&&<button class="link older" onClick={()=>show(query,offset+50,false,view.pinned,true)}>更早的消息</button>
  function pickedFile(e){
    stageFiles(e.currentTarget.files)
    e.currentTarget.value=''
  }
  const editorField=rows=><textarea ref={editor} {...mention.field} data-chat-draft={incoming===null?'':null} aria-label={incoming===null?'回复草稿':'来信原文'}
    placeholder={directSeat?'输入消息':incoming===null?'输入回复草稿':'录入来信原文'} rows={rows} value={text} maxLength={16000} readOnly={busy} aria-invalid={invalidCaption}
    onKeyUp={mention.follow} onClick={mention.follow}
    onKeyDown={e=>{
      mention.keyDown(e)
      if(e.key!=='Enter'||e.defaultPrevented||e.shiftKey||e.altKey||e.isComposing||e.keyCode===229)return
      if(incoming!==null||role==='third'||!page.jid)return
      e.preventDefault()
      if(e.repeat)return
      if(!canSend)return notify('当前群聊暂不可发送，草稿已保留。')
      prepare()
    }}
    onInput={e=>{type(e.currentTarget.value);mention.follow()}} onBlur={drafts.flush}
    onPaste={(fileGrant||directSeat)&&incoming===null?pasteFiles(stageFiles):null}/>
  // The same bubble as a private chat, with a name for each member.
  function roomBubble(m,i,all){
    const previous=all[i-1],day=m.time.slice(0,10)
    const newDay=day!==previous?.time.slice(0,10)
    if(m.notice)return <Fragment key={'notice-'+m.id}>
      {newDay&&<div class="date-rule">{dayLabel(day)}</div>}
      <div class="room-notice" title={m.time}>{noticeText(m)}</div>
    </Fragment>
    const find=page.view.query
    const media=bubbleMedia(m)
    const idle=!!ticket&&!backfill.active
    const forward=textProof&&m.canForward&&!backfill.active
    const {star,pin}=marked?.rows[m.id]||m,canMark=directSeat&&m.canMark&&!backfill.active
    const react=idle&&textGrant&&m.canReact,mine=ownReaction(m.reactions,account)
    const allPinned=sharedPin(page.pins,m.id)
    const modify=(change,text='')=>{setReacting(0);setChanging({message:m,change,text,previous:mine})}
    return <Fragment key={m.id}>
      {newDay&&<div class="date-rule">{dayLabel(day)}</div>}
      <div data-live-id={m.id} data-outgoing={m.outgoing} data-unread-live={!!m.unread}
        data-continued={!newDay&&!previous.notice&&previous.outgoing===m.outgoing&&previous.sender===m.sender?'':null}
        class={'message'+(m.outgoing?' outgoing':'')+(m.id===view.anchor?' chat-anchor':'')+(chosen?.some(x=>x.id===m.id)?' checked':'')}
        ref={m.id===view.anchor?located:null} tabIndex={m.id===view.anchor?-1:null}>
        {picks?forward&&<input type="checkbox" aria-label="选择消息" checked={chosen.some(x=>x.id===m.id)}
          onChange={e=>setPicks(e.currentTarget.checked?[...chosen,m]:chosen.filter(x=>x.id!==m.id))}/>:
        (forward||canMark||m.canInspect||idle&&(m.canQuote&&!attachment||react))&&<span class="direct-actions">
          {forward&&<button type="button" class="icon" title="转发" aria-label="转发" disabled={busy} onClick={()=>{setReacting(0);setForwarding([m])}}><ArrowUpRight/></button>}
          {idle&&m.canQuote&&!attachment&&<button type="button" class="icon" title="引用回复" aria-label="引用回复" disabled={busy} onClick={()=>reply(m)}><Undo/></button>}
          {react&&<button type="button" class="icon" title="回应" aria-label="回应" aria-expanded={reacting===m.id} disabled={busy}
            onClick={()=>setReacting(reacting===m.id?0:m.id)}><Smile/></button>}
          {react&&m.canEdit&&<button type="button" class="icon" title="编辑消息" aria-label="编辑消息" disabled={busy} onClick={()=>modify('edit')}><Pencil/></button>}
          {react&&m.canRevoke&&<button type="button" class="icon" title="为全群撤回" aria-label="撤回消息" disabled={busy} onClick={()=>modify('revoke')}><Recall/></button>}
          {react&&m.canPin&&<button type="button" class="icon" title={allPinned?'为全群取消置顶':'为全群置顶 · 全群可见'} aria-label={allPinned?'为全群取消置顶':'为全群置顶'} disabled={busy}
            onClick={()=>modify(allPinned?'unpin':'pin')}><PinAll pinned={allPinned}/></button>}
          {m.canInspect&&<button type="button" class="icon" title="消息详情 · 谁已送达和已读" aria-label="消息详情" onClick={()=>{setReacting(0);setInspecting(m)}}><Info/></button>}
          {canMark&&<MarkButtons {...{star,pin}} disabled={busy} mark={(op,value)=>mark(op,m,value)}/>}
        </span>}
        <div class="direct-bubble">
          {m.author&&!m.outgoing?<button class="live-author member-author" data-tone={senderTone(m.sender)} title={'查看客户档案 · '+m.sender}
            onClick={()=>go('customers',{customerId:m.author.id})}>
            {m.author.hasPhoto?<RowPortrait member key={m.author.id+'/'+m.author.version} contact={m.author}/>:
              <Avatar contact={{...m.author,avatar:avatarUrl(m.author.avatar)}}/>}
            <span>{highlight(m.author.name||m.sender,find)}</span>{m.author.name&&m.author.name!==m.sender&&<small>{highlight(m.sender,find)}</small>}
          </button>:<span class="live-author" data-quiet={m.outgoing||role==='third'?'':null} data-tone={m.outgoing?null:senderTone(m.sender)}>
            {m.outgoing?'我 · '+account:highlight(m.sender||'未核实成员',find)}</span>}
          {m.reply&&<ReplyQuote reply={m.reply} name={m.reply.sender} tone={senderTone(m.reply.sender||'')}
            locate={id=>showMessage(box.current,id)||locate(id)}/>}
          {m.filename&&(media?<BubbleMedia item={m} pinned={atBottom} room={request}/>:
            <button class="chat-attachment" aria-expanded={preview===m.id} onClick={()=>setPreview(preview===m.id?0:m.id)}>
              <FileLabel item={m} query={find}/><ChevronDown/>
            </button>)}
          {preview===m.id&&!media&&<Attachment room={request} id={m.id} inline/>}
          {m.change==='revoke'?<RevokedNote/>:m.poll?<MessagePoll poll={m.poll} inspect={()=>{setReacting(0);setPolling(m)}}/>:m.privacyNotice?<PrivacyNotice value={m.text}/>:replyBody(m.reply,messageBody(m)&&<MessageText text={messageBody(m)} source={{kind:'room',id:m.id}} find={find} notify={notify}
            mark={part=>m.mentions.length?<Mentioned text={part} mentions={m.mentions}>{rest=>highlight(rest,find)}</Mentioned>:highlight(part,find)}/>)}
          <time title={m.time} dateTime={m.time.replace(' ','T')}><BubbleMarks {...{star,pin}} shared={allPinned}/>{m.change==='edit'&&<span class="chat-change">已编辑</span>}{m.time.slice(11,16)}
            {m.outgoing&&m.delivery&&m.change!=='revoke'&&<Receipt delivery={m.delivery}/>}</time>
        </div>
        {react&&reacting===m.id&&<QuickReactions current={mine} close={()=>setReacting(0)} choose={emoji=>modify('react',emoji)}/>}
        <RoomReactions message={m} account={account}/>
        {(find||page.view.kind)&&<button class="link room-hit" ref={m.id===hit?located:null} onClick={()=>locate(m.id)}>查看上下文</button>}
        {!trial&&enabled&&page.enabled&&m.canMarkReply&&<GroupReplyActions {...{role,account,id,notify}}
          message={m} generation={page.generation} disabled={busy||!current}
          refresh={()=>{if(mounted.current){sync(x=>x+1);refresh()}}}/>}
      </div>
    </Fragment>
  }
  const tools=<>
    {role!=='third'&&page&&<SeatHistory {...{role,account,id,notify}} name={page.name} readOnly={!enabled||!page.enabled}
      done={()=>{show();refresh()}}/>}
    <label class="find"><Search/><SearchInput inputRef={search} class="room-find" type="search" aria-label="查找历史消息" aria-keyshortcuts="Control+F Meta+F"
      placeholder="查找历史消息" maxLength={240} value={query} title="Ctrl+F 查找发言人或原文，↑↓ 选择，Enter 查看上下文"
      onCompositionStart={()=>enter.current=false} onBlur={()=>enter.current=false} onInput={e=>{enter.current=false;show(e.currentTarget.value,0,false,false,true)}}/></label>
    <select class="control room-category" aria-label="历史类别" value={categoryKey} onChange={e=>chooseCategory(e.currentTarget.value)}>
      {(directSeat?historyCategories:messageHistoryCategories).map(c=><option key={c.key} value={c.key}>{c.label}</option>)}
    </select>
    <JumpDate notify={notify} disabled={!page||backfill.active} find={day=>request({op:'day',day})}
      jump={found=>setView({query:'',anchor:found.id,pinned:true})}/>
  </>
  const unread=liveUnread??pendingUnread??page?.unread
  const badge=unread>0&&<span role="status">{unread} 条未读</span>
  return <section class={direct?'chat-center direct-thread':'chat-center'} {...frame.attrs} onKeyDown={e=>{navigate(e);formatDraft(e)}} {...fileDrop(canSelect,stageFiles)}>
    {frame.grip}
    <header class="chat-bar">
      <button class="icon mobile-list" aria-label="会话列表" onClick={()=>setDrawer('list')}><List/></button>
      {direct&&role!=='third'&&page?<RoomCard key={readingKey} {...{page,role,account,id,row}}>
        <RoomPresence enabled={active!==false&&row?.peerStatus} {...{role,account}} proof={textProof}/>
      </RoomCard>:<>
        {role!=='third'&&page?.picture&&<GroupPicture group={page} className=""/>}
        <h2 title={page?.title}>{page?.title||page?.name}</h2>
      </>}<span class="status">{account} · #{id}</span>{frame.control}
      {hideInfo&&<button class="icon room-info-toggle" aria-label="展开会话资料" onClick={()=>collapseInfo(false)}><Users/></button>}
      {direct?<button class="icon chat-find" aria-label="查找当前会话" title="查找当前会话 · Ctrl+F" aria-keyshortcuts="Control+F Meta+F"
        aria-expanded={searching} onClick={()=>{if(searching&&(hasFilter||results))show();setSearching(!searching)}}><Search/></button>:tools}</header>
    {direct&&searching&&<div class="chat-pending-search">{tools}</div>}
    {role!=='third'&&!trial&&enabled&&page?.enabled&&page.jid&&<SeatStatus key={row?.ticket} {...{row,page,id,watching,directory,manage,notify}} backfill={!busy&&backfill.start}/>}
    {backfill.dialog}
    {changing&&<RoomChange key={changing.message.id+changing.change} target={changing} proof={textGrant?textProof:null} row={row}
      notify={notify} close={()=>setChanging(null)} changed={()=>{if(mounted.current){sync(x=>x+1);refresh()}}}/>}
    {inspecting&&<RoomReceipts key={inspecting.id} request={request} message={page?.messages.find(m=>m.id===inspecting.id)||inspecting} close={()=>setInspecting(null)}>
      {inspecting.filename&&<FileLabel item={inspecting}/>}
      {messageBody(inspecting)&&<div class="as-preview">{messageBody(inspecting)}</div>}
    </RoomReceipts>}
    {polling&&<PollVoters key={polling.id} request={request} message={polling} close={()=>setPolling(null)}/>}
    {picks&&textProof&&<ForwardSelection items={chosen} ready forward={()=>setForwarding(chosen)} cancel={()=>setPicks(null)}/>}
    {forwarding&&textProof&&<RoomForward {...{row,notify}} messages={forwarding} proof={textProof} close={()=>setForwarding(null)}
      store={quotes} open={openRoom} written={(target,filename)=>{
        const [first,...rest]=forwarding,from={id,jid:textProof.jid,title:textProof.title}
        if(filename)quotes.set('forward:'+target.id,{room:id,messageId:first.id,filename})
        queueForwards(quotes,'room:'+target.id,rest.map(m=>forwardItem(from,m)))
      }}>
      <ForwardItems items={forwarding}/>
      {!picks&&<button class="link forward-more" onClick={()=>{setPicks(forwarding);setForwarding(null)}}><List/>再选几条一起转发</button>}
    </RoomForward>}
    {backfill.link}
    {hiddenUnread&&readableRoom&&<button type="button" class="link seat-unread" onClick={()=>show('',0,true)}>按接收顺序查看 {page.unread} 条未读</button>}
    {!!pending.length&&!hiddenUnread&&latest&&watching&&!!(row?.autoRead||row?.phoneRead)&&<ReadingGuide pane={box}/>}
    {syncPage&&<button class="link read-guide" onClick={()=>showUnread(box.current)}>定位本页未读 · 读完后到页底确认</button>}
    {(offset>0||query||unreadOnly||view.pinned||kind||media)&&<div class="room-history">
      {hasFilter&&<small role="status">{current?((offset||page.more?'本页 ':'')+page.messages.length+' 条结果'+(page.total!=null?' / 共 '+page.total+' 条':'')):'查找中…'}</small>}
      {results&&<button class="link" onClick={()=>setView(results)}><Undo/>返回搜索结果</button>}
      {older}
      {current&&offset>0&&<button class="link" onClick={()=>show(query,offset-50,false,view.pinned,true)}>较新的消息</button>}
      <button class="link" aria-label="返回最新" onClick={()=>show()}><ArrowDown/>返回最新{badge}</button>
    </div>}
    {directSeat&&page&&!picks&&<PinnedMessages pins={marked?.pins||page.pins} locate={id=>showMessage(box.current,id)||locate(id)}
      disabled={busy} remove={page.enabled&&(pin=>mark('pin',pin,false))}>
      {pinText}
    </PinnedMessages>}
    <div class="messages" ref={box} aria-busy={!current} inert={!current}>
      {latest&&older}
      {direct?page&&roomTimeline(page.messages,page.notices).map(roomBubble):page?.messages.map(m=><div key={m.id} data-live-id={m.id} data-outgoing={m.outgoing} data-unread-live={!!m.unread} class={'message'+(m.outgoing?' outgoing':'')+(m.id===view.anchor?' chat-anchor':'')}
        ref={m.id===view.anchor?located:null} tabIndex={m.id===view.anchor?-1:null}>
        {m.author&&!m.outgoing?<button class="live-author member-author" title={'查看客户档案 · '+m.sender}
          onClick={()=>go('customers',{customerId:m.author.id})}>
          {m.author.hasPhoto?<RowPortrait member key={m.author.id+'/'+m.author.version} contact={m.author}/>:
            <Avatar contact={{...m.author,avatar:avatarUrl(m.author.avatar)}}/>}
          <span>{m.author.name||m.sender}</span>{m.author.name&&m.author.name!==m.sender&&<small>{m.sender}</small>}
        </button>:<span class="live-author">{m.outgoing?'我 · '+account:'对方 · '+(m.sender||'未核实成员')}</span>}
        <div>
          {m.filename&&<button class="chat-attachment" aria-expanded={preview===m.id}
            onClick={()=>setPreview(preview===m.id?0:m.id)}>
            <FileLabel item={m} query={page.view.query}/><ChevronDown/>
          </button>}
          {m.privacyNotice?<PrivacyNotice value={m.text}/>:highlight(messageBody(m),page.view.query)}
          {preview===m.id&&<Attachment room={request} id={m.id} inline/>}
        </div>
        {ticket&&m.canQuote&&!attachment&&incoming===null&&!backfill.active&&<button class="icon bubble-tools"
          title="在线引用回复" aria-label="在线引用回复" disabled={busy} onClick={()=>reply(m)}><Undo/></button>}
        <time>{highlight(m.sender,page.view.query)} · {m.time}{m.outgoing&&m.delivery&&<strong class="seat-delivery"><Receipt delivery={m.delivery}/></strong>}
          {(page.view.query||page.view.kind)&&<button class="link room-hit" ref={m.id===hit?located:null} onClick={()=>locate(m.id)}>查看上下文</button>}</time>
        {!trial&&enabled&&page.enabled&&m.canMarkReply&&<GroupReplyActions {...{role,account,id,notify}}
          message={m} generation={page.generation} disabled={busy||!current}
          refresh={()=>{if(mounted.current){sync(x=>x+1);refresh()}}}/>}
      </div>)}
      {submitting&&latest&&<SendingBubble account={account} body={attachment?caption:text} file={attachment?.filename}/>}
      {readingPage&&<button class="link older" disabled={busy||!!preview||backfill.active} onClick={readPending}>
        标记本页 {pending.length} 条已读{syncPage?'并同步到手机':'（仅本机）'}{page.more?'，继续阅读':''}
      </button>}
      {page&&!page.messages.length&&!(direct&&page.notices.length)&&<p class="empty">{page.view.unreadOnly?'暂无未读':page.view.query||page.view.kind?'没有匹配记录':'暂无消息'}</p>}
    </div>
    {deferred&&latest&&<button class="link chat-latest" aria-label="查看最新记录" onClick={()=>show()}><ArrowDown/>查看最新记录{badge}</button>}
    {latest&&!deferred&&<div class="chat-jump">
      <button class="icon" aria-label="回到底部" title="回到底部" onClick={()=>{box.current.scrollTop=box.current.scrollHeight}}><ArrowDown/></button>
    </div>}
    {quoted&&<ReplyBar message={quoted} name={' '+quoted.sender} disabled={busy}
      locate={()=>setView({query:'',anchor:quoted.id,pinned:true})}
      cancel={()=>{setQuoted(null);editor.current.focus()}}/>}
    {directSeat&&incoming===null&&forwards.view}
    {carried&&<div class="chat-draft-attachment" data-direct="">
      <FileLabel item={carried}/>
      <button type="button" class="icon" aria-label="取消转发附件" title="取消转发附件" onClick={dropCarried}><X/></button>
      <small role="status">{fileGrant?'返回最新消息后加入草稿':textGrant?'转发的附件尚未加入':'转发的附件尚未加入，请先开启本群回复'}</small>
      {textGrant&&!fileGrant&&<button type="button" class="link" onClick={()=>setAccess(true)}>开启附件发送</button>}
    </div>}
    {page && (textProof&&!textGrant?<SeatStatus key={[row.ticket,row.approval,id,page.jid,page.title].join('/')}
      row={row} page={page} textProof={textProof} notify={notify}/>:page.enabled && (enabled||textGrant) ? <form class="compose" onSubmit={record} data-direct={directSeat?'':null}>
      {ticket&&incoming===null&&<SendRoute from={account} to={(page.title||page.name)+' · #'+id}/>}
      {local.statusLine(record)}
      {page.deliveryWarning&&<div class="seat-warning" role="status">{page.deliveryWarning}</div>}
      {incoming===null&&drafts.copies()}
      {incoming===null && drafts.notice}
      {incoming!==null&&role!=='third'&&<input class="control" placeholder="群内发言人" value={sender} maxLength={120} required onInput={e=>setIncoming(incoming,e.currentTarget.value)}/>}
      {directSeat&&attachment&&<div class="chat-draft-attachment" data-direct="">
        <FileLabel item={attachment}/>
        <button type="button" class="icon" aria-label="移除群附件" title="移除群附件" disabled={busy} onClick={()=>select(null)}><X/></button>
        <small role="status" class={invalidCaption?'attention':''}>{caption?'说明 '+caption.length+' / 1024'+
          (caption.length>1024?' · 请缩短说明':/\.(mp3|wav|ogg)$/i.test(attachment.filename)?' · 音频将作为文件发送':''):'只发送附件 · 可在下方输入说明'}</small>
      </div>}
      {mention.view}
      {directSeat?<footer class="chat-reply-actions">
        {fileGrant&&<>
          <input type="file" hidden ref={picker} accept={fileTypes} aria-label="选择群附件" onChange={pickedFile}/>
          <input type="file" hidden ref={pictures} accept=".png,.jpg,.jpeg,.webp" aria-label="选择群图片" onChange={pickedFile}/>
          <button type="button" class="link direct-attach" aria-label="添加群图片" title="选择 PNG、JPG 或 WebP 图片，最大 8 MiB"
            disabled={!canSelect} onClick={()=>pictures.current.click()}><ImageIcon/></button>
        </>}
        <button type="button" class="link direct-attach" aria-label="添加群附件" disabled={!canSelect}
          title={!fileGrant?'授权在此群发送图片和文件':page.needsFileReview?'重新选择原文件以核对上次附件':'选择、粘贴或拖入附件，最大 8 MiB。切换会话后需重选。'}
          onClick={()=>fileGrant?picker.current.click():setAccess(true)}><Paperclip/></button>
        <EmojiPicker disabled={busy}/>
        {editorField(1)}
        <VoiceNote hidden={!!text.trim()||!!attachment||!!quoted} ready={canSelect&&!text.trim()}
          granted={!!fileGrant} requestGrant={()=>setAccess(true)} stage={stageFiles} notify={notify}/>
        <small role="status" class={canSend&&!page.deliveryWarning?'direct-keys':''}>{!canSend?'请返回最新消息再发送':(mention.addressed.length?'将提醒 '+mention.addressed.join('、')+' · ':'')+'回车预览 · 确认后发送至全群'}</small>
        <button class="btn primary" type="button" data-round={page.needsReview||page.deliveryWarning?null:''}
          aria-keyshortcuts="Enter Control+Enter Meta+Enter" aria-label="在线发送" disabled={busy||!canSend||invalidCaption||!attachment&&!text.trim()}
          title={latest?'以 '+account+' 发送至 '+page.title:'请先返回最新记录'} onClick={prepare}>
          <Send/><span>{page.needsReview?'核对上次发送':page.deliveryWarning?'重新发送':'预览发送'}</span>
        </button>
      </footer>:<>
      {editorField(3)}
      {fileGrant&&!quoted&&incoming===null&&<input type="file" hidden ref={picker} accept={fileTypes} aria-label="选择群附件"
        onChange={e=>{stageFiles(e.currentTarget.files);e.currentTarget.value=''}}/>}
      {attachment?<div class="seat-file">
        <FileUp/>
        <div><strong>{attachment.filename}</strong>
          <label class="seat-caption"><input type="checkbox" checked={withCaption} disabled={busy}
            onChange={e=>select({...selection,caption:e.currentTarget.checked})}/>将回复草稿作为附件说明</label>
          <small role="status" class={invalidCaption?'seat-caption-error':''}>{!withCaption?'仅发送附件，保留文字草稿。':
            !caption?'请在上方输入说明。':caption.length+' / 1024 字'+(caption.length>1024?'，请缩短说明。':/\.(mp3|wav|ogg)$/i.test(attachment.filename)?' · 音频将作为文件发送':'')}</small>
        </div>
        <button type="button" class="icon" aria-label="移除群附件" disabled={busy} onClick={()=>select(null)}><X/></button>
        <button type="button" class="btn chat-send" disabled={busy||!canSend||invalidCaption} aria-label="发送附件" title={latest?'发送附件至 '+page.title:'请先返回最新记录'} onClick={prepare}>{page.needsFileReview?'核对上次附件':'发送附件'}</button>
      </div>:<div class="chat-reply-actions">
        {fileGrant&&!quoted&&incoming===null&&<button type="button" class="link" title="选择、粘贴或拖入附件，可附说明，最多 8 MiB。切换会话后需重选。" disabled={busy||!canSend} onClick={()=>picker.current.click()}>
          <FileUp/>{page.needsFileReview?'核对上次附件':'群附件'}
        </button>}
        {!directSeat&&!quoted&&<button type="button" class="link" disabled={busy} onClick={()=>{local.clear();setIncoming(incoming===null?'':null)}}>
          {incoming===null?<><Notebook/>记录来信</>:<><X/>取消来信</>}
        </button>}
        <small>{trial?'云端临时记录，不外发':incoming!==null?'仅本机记录来信':directSeat?(canSend?'回车预览 · 确认后发送至全群':'请返回最新消息再发送'):canSend?'回车发送 · Shift + 回车换行':page.jid?'暂停发送 · 记录仅保存在本机':'仅本机，不外发'}</small>
        {!directSeat&&!quoted&&<button class={canSend&&incoming===null?'btn':'btn primary'} title="仅保存记录，不会发给对方" disabled={busy||!text.trim()}>{incoming===null?'记录回复':'保存来信'}</button>}
        {(textGrant||!directSeat&&watching&&row.send)&&incoming===null&&<button class="btn chat-send" type="button"
          aria-keyshortcuts="Enter Control+Enter Meta+Enter" aria-label={page.needsFileReview||!page.deliveryWarning?'在线发送':undefined}
          title={latest?'以 '+account+' 发送至 '+page.title:'请先返回最新记录'} disabled={busy||!text.trim()||!canSend} onClick={prepare}>
          <Send/>{page.needsFileReview?'发送':page.needsReview?'核对上次发送':page.deliveryWarning?'重新发送':'发送'}
        </button>}
      </div>}
      </>}
    </form>:<ReadOnlyDraft draft={drafts.draft} incoming={incoming} deleted={deleted}
      reason={direct?(role==='third'?'三方历史当前只读，可查找和复制消息。':'仅在线设备直连且正在接收的群可开启回复。'):null}/>)}
    {access&&textProof&&<RoomReplyAccess files {...{row,page,notify}} proof={textProof} close={()=>setAccess(false)}/>}
    {review&&active&&review.row.ticket===row?.ticket&&<SeatSend {...{busy,submit}} item={review} close={()=>setReview(null)}>
      {review.proof.file&&!/\.(pdf|xlsx)$/i.test(review.proof.file.filename)&&<Attachment content={review.proof.file}/>}
    </SeatSend>}
    {drafts.dialog}
  </section>
}

function ExportChat({account,threadId}) {
  const [count,setCount]=useState(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [result,setResult]=useState(null)
  const stop=useRef(false)
  useEffect(()=>()=>{stop.current=true},[])
  async function prepare() {
    setBusy(true);setError('');setCount(0);setResult(null);stop.current=false
    const parts=['[']
    let after=0,max=0,total=0
    try {
      do {
        const page=await call('assistant.export',{threadId,after,max})
        if(stop.current)return
        max=page.max;after=page.after
        if(page.rows.length) {
          parts.push(new Blob([total?',':'',JSON.stringify(page.rows).slice(1,-1)]))
          total+=page.rows.length;setCount(total)
        }
      } while(after)
      if(total)setResult(new Blob([...parts,']'],{type:'application/json'}))
    } catch(e) {setError(e.message)} finally {setBusy(false)}
  }
  return <>
    <h3>导出助理 {account} 的会话</h3>
    <p>范围为此助理全部在档、未排除客户的本机消息。包含原文、译文、消息索引、来源编号及附件名称和大小。不会导出草稿、已清理记录和附件内容。</p>
    <small>导出文件为未加密 JSON，请妥善保管。关闭窗口可停止准备。</small>
    {error&&<p role="alert">{error}</p>}
    {count!==null&&!error&&<p role="status">{busy?'正在整理':'已准备'} {count} 条</p>}
    {result?<button class="btn primary" onClick={()=>downloadFile('助理会话-'+threadId+'.json',result,result.type)}>下载记录</button>:
      <button class="btn" disabled={busy} onClick={prepare}>准备导出</button>}
  </>
}

function ChatCategories({customerId,afterChange}) {
  const [lists,setLists]=useState([])
  const [name,setName]=useState('')
  const [error,setError]=useState('')
  const load=()=>call('assistant.lists',{customerId}).then(setLists)
  useEffect(()=>{load().catch(e=>setError(e.message))},[])
  async function change(item) {
    setError('')
    try {
      const list=item?.id||(await call('customers.category',{op:'create',name})).id
      await call('customers.category',{op:item?.member?'remove':'add',list,ids:[customerId]})
      setName('');await load();await afterChange(null,'metadata')
    } catch(e) {setError(e.message)}
  }
  return <>
    <small>可加入多个客户名单。名单随客户档案共享，各助理的消息和草稿仍然独立。</small>
    <div class="chat-results">{lists.map(x=><button key={x.id} aria-pressed={x.member} onClick={()=>change(x)}>
      {x.member&&<Check/>}{x.name}{x.member?' · 点击移出':' · 点击加入'}
    </button>)}</div>
    <input placeholder="新名单名称" maxLength={80} value={name} onInput={e=>setName(e.currentTarget.value)}/>
    <button class="btn" disabled={!name.trim()} onClick={()=>change(null)}>创建并加入名单</button>
    {error&&<p role="alert">{error}</p>}
  </>
}

function movableTools(pane) {
  const dialog=pane.closest('dialog'),header=dialog.querySelector('header')
  header.title='拖动调整位置，双击还原'
  const position=(x,y)=>{
    Object.assign(dialog.style,{margin:'0',left:Math.max(0,Math.min(innerWidth-dialog.offsetWidth,x))+'px',
      top:Math.max(0,Math.min(innerHeight-dialog.offsetHeight,y))+'px'})
  }
  const contain=()=>{if(dialog.style.margin) position(dialog.offsetLeft,dialog.offsetTop)}
  const inside=e=>{
    if(e.target!==dialog)return
    const r=dialog.getBoundingClientRect()
    if(e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom)e.stopImmediatePropagation()
  }
  dialog.addEventListener('click',inside,true)
  const resize=new ResizeObserver(contain)
  resize.observe(dialog)
  window.addEventListener('resize',contain)
  header.ondblclick=()=>dialog.removeAttribute('style')
  header.onpointerdown=e=>{
    if(e.button!==0||e.target.closest('button'))return
    const rect=dialog.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top
    header.setPointerCapture(e.pointerId)
    header.onpointermove=ev=>{if(header.hasPointerCapture(ev.pointerId))position(ev.clientX-x,ev.clientY-y)}
  }
  return ()=>{ resize.disconnect();window.removeEventListener('resize',contain);dialog.removeEventListener('click',inside,true) }
}

function DraftPlan({threadId,customerId,role,account,draft,afterChange,notify,review}) {
  const [body,setBody]=useState(draft)
  const [translated,setTranslated]=useState({text:'',original:draft})
  const translation=translated.text
  const stale=!!translation.trim()&&translated.original!==body
  const [file,setFile]=useState(null)
  const [loading,setLoading]=useState(false)
  const [error,setError]=useState('')
  const [targets,setTargets]=useState([])
  const [status,setStatus]=useState({})
  const [preview,setPreview]=useState(false)
  const saved=targets.filter(c=>status[c.threadId]==='已存为草稿').length
  const select=contact=>setTargets(targets.some(t=>t.threadId===contact.threadId)?
    targets.filter(t=>t.threadId!==contact.threadId):[...targets,contact])
  async function stage(contact) {
    const key=contact.threadId
    setStatus(s=>({...s,[key]:'保存中'}))
    try {
      await call('assistant.message',{threadId,customerId,account,op:'stage',target:key,targetCustomer:contact.id,targetVersion:contact.version,
        lastId:contact.lastId,value:translation.trim()||body.trim(),file})
      setStatus(s=>({...s,[key]:'已存为草稿'}))
    } catch(e){setStatus(s=>({...s,[key]:e.message}));return}
    await afterChange(null,'metadata').catch(()=>notify('已保存，请重新打开会话查看草稿。',true))
  }
  return <>
    <small>仅限{privateLabel(role)} {account} 的已读会话。请逐个核对，确认后只保存草稿，不会发送。</small>
    {preview?<>
      <small>已存 {saved} / {targets.length} 份。全部保存后可逐条打开核对，也可从通讯录的“待处理草稿”继续。</small>
      {(body||translation)&&<div class="as-preview">{body}{translation.trim()&&<><hr/>将保存下面的译文{'\n'}{translation}</>}</div>}
      {file&&<p>草稿附件 · {file.filename} · {Math.ceil(file.size/1024)} KiB</p>}
      {targets.map(c=>{
        const state=status[c.threadId]
        return <div class="chat-plan" key={c.threadId}>
          <span>{c.name} · {c.phone}</span>
          {state==='已存为草稿'||state==='保存中'?<>
            <small>{state}</small>
            {saved===targets.length&&<button class="btn" onClick={()=>review(c)}>打开这份草稿</button>}
          </>:<>
            <button class="btn" onClick={()=>stage(c)}>{state?'重试保存':'确认保存草稿'}</button>
            {state&&<small role="alert">{state}</small>}
          </>}
        </div>
      })}
      {!Object.keys(status).length&&<button class="btn" onClick={()=>setPreview(false)}>修改计划</button>}
    </>:<>
      <label class="field">原文<textarea maxLength={16000} value={body} onInput={e=>setBody(e.currentTarget.value)}/></label>
      <label class="field">手工译文（填写后使用译文）<textarea maxLength={16000} value={translation}
        onInput={e=>setTranslated({text:e.currentTarget.value,original:body})}/></label>
      {stale?<small role="alert">原文已修改，请核对或清空旧译文。
        <button class="link" onClick={()=>setTranslated({...translated,original:body})}>已核对，沿用译文</button></small>:
        <small>需要逐份翻译时，请先保存原文，再打开对应会话点「翻译草稿」。</small>}
      <label class="field">可选附件（每份草稿一件，最多 8 MiB）
        <input type="file" accept={fileTypes} disabled={loading} onChange={async e=>{
          const item=e.currentTarget.files[0]
          e.currentTarget.value=''
          if(!item)return
          setError('');setFile(null)
          if(!item.size||item.size>8388608)return setError('请选择不超过 8 MiB 的非空文件。')
          setLoading(true)
          try {setFile({filename:item.name,size:item.size,data:await fileBase64(item)})}
          catch(err){setError(err.message)}finally{setLoading(false)}
        }}/>
      </label>
      {file&&<p>{file.filename} <button class="link" onClick={()=>setFile(null)}>移除附件</button></p>}
      {error&&<small role="alert">{error}</small>}
      <ChatSearch forward role={role} threadId={threadId} account={account} targets={targets.map(t=>t.threadId)} pick={select}/>
      <button class="btn primary" disabled={loading||stale||(!file&&!body.trim())||!targets.length} onClick={()=>setPreview(true)}>预览 {targets.length} 个草稿</button>
    </>}
  </>
}
