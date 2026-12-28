import { useState, useEffect, useMemo } from 'preact/hooks'
import { Tag } from 'antd'
import { call, trial } from './api.js'
import { curveMonotoneX, line } from 'd3-shape'
import {
  Calendar, ChevronRight, ArrowUpRight, ArrowRight, Check, Monitor, CircleAlert, Sliders, ChartBars,
  Review, Messages, Users, Radio, Message, UserPlus, Files, History, Briefcase, MapPin, TrendUp, Clock, Groups
} from './icons.js'
import { NativeSelect, NativeSelectOption, Badge } from './ui.jsx'
import { RowPortrait, portraitKey, waitingInitials } from './chat-portrait.jsx'
import { WaitingChip, deliveryIssues, disconnected, loadWaiting, overdue, useWaitingList, waitLabel } from './waiting-replies.jsx'
import {GroupPicture} from './group-picture.jsx'
import {taskKey,reasonLabel,groupRow} from './group-replies.mjs'
import {queueScopes,scopeKey,trendScale} from './home-cards.mjs'
import {receiptConnection} from './account-health.mjs'
import './overview.css'

const events = {connection:Radio, group:Users, message:Message}
const fields = {city:MapPin, job:Briefcase, years:TrendUp}
const series = [
  {key:'created', name:'新建档案', Icon:UserPlus},
  {key:'enriched', name:'确认补档', Icon:Files}
]

export function Avatar({contact}) {
  return contact.avatar ? <img class="avatar" src={contact.avatar} alt=""/>
    : <span class="avatar initials" aria-hidden="true">{Array.from(contact.name)[0]}</span>
}

export function dayLabel(day) {
  const date = new Date(day+'T12:00:00')
  return date.getMonth()+1+' 月 '+date.getDate()+' 日，周'+'日一二三四五六'[date.getDay()]
}

export function Recent({go, openChat, activity, accounts, limit}) {
  if (!activity.length) return <p class="empty">暂无动态</p>
  return <div class="recent">{activity.slice(0,limit).map(([time, verb, detail, target], i)=>{
    const type = typeof target === 'number' ? 'message' : target
    const Icon = events[type] || History
    const account = accounts.find(a=>verb.includes(a.name)) || accounts.find(a=>a.gapMinutes)
    return <button key={i} onClick={() => type === 'message' ? openChat(target) :
      type === 'connection' ? go('account', account?.name) : type==='group'?go('groups'):go('maintenance',{tab:'logs'})}>
      <span class="axis" data-event={type}><Icon/></span>
      <span>{verb}<small>{detail}</small></span><time>{time}</time>
    </button>
  })}</div>
}

const shortDate = day => day.slice(5).replace('-','/')
const compact = new Intl.NumberFormat('zh-CN',{notation:'compact',maximumFractionDigits:1})

function Sparkline({rows,field}) {
  const values=rows.slice(-7).map(r=>r[field])
  const peak=Math.max(...values)
  if(!peak)return null
  const path=line().x((_,i)=>i*12).y(n=>25-n*22/peak).curve(curveMonotoneX)(values)
  return <svg class="kpi-spark" viewBox="0 0 72 28" aria-hidden="true">
    <path d={path+'V28 H0 Z'} fill="currentColor" opacity=".1"/>
    <path d={path} stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/>
  </svg>
}

function Chart({rows,go,visible,tick}) {
  const [cursor, setCursor] = useState(null)
  const days = rows.length
  const top = n => 100 - n*100/(tick*3)
  const pos = i => 100*i/(days-1)
  const [created, enriched] = useMemo(()=>{
    const draw = line().x((_,i)=>pos(i)).y(top).curve(curveMonotoneX)
    return series.map(s=>visible.includes(s.key)?draw(rows.map(row=>row[s.key])):null)
  },[rows,visible,tick])
  const day = cursor ?? days-1
  return <div class="chart" onMouseLeave={()=>setCursor(null)}>
    {[0,tick,2*tick,3*tick].map(n=><div key={n} class="gridline" style={{top:top(n)+'%'}}><span>{compact.format(n)}</span></div>)}
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="volume" x2="0" y2="1">
        <stop stop-color="var(--line)" stop-opacity=".22"/>
        <stop offset="1" stop-color="var(--line)" stop-opacity=".02"/>
      </linearGradient></defs>
      {created&&<path d={created+'V100 H0 Z'} fill="url(#volume)"/>}
      {created&&<path d={created} stroke="var(--line)" fill="none" stroke-width="3" vector-effect="non-scaling-stroke"/>}
      {enriched&&<path d={enriched} stroke="var(--warm)" stroke-dasharray="5 5" stroke-linecap="round" fill="none" stroke-width="2.5" vector-effect="non-scaling-stroke"/>}
    </svg>
    <div class="chart-hits">{rows.map(({day,created,enriched},i)=>
      <button key={day} style={{left:pos(i)+'%',width:(i===0 || i===days-1 ? 50 : 100)/(days-1)+'%'}}
        aria-label={shortDate(day)+' 建档 '+created+'，补档 '+enriched}
        onMouseEnter={()=>setCursor(i)} onFocus={()=>setCursor(i)} onBlur={()=>setCursor(null)}
        onClick={()=>go('analytics',{tab:'客户分布',detail:true,people:true,from:day,to:day})}>
        {(days<10 || i%2===0) && <time>{shortDate(day)}</time>}
      </button>)}</div>
    <div class={'guide'+(cursor===null?' end':'')} style={{left:pos(day)+'%'}}>
      {series.map(s=><i hidden={!visible.includes(s.key)} key={s.key} style={{top:top(rows[day][s.key])+'%'}}/>)}
      {cursor!==null && <div class={'hint'+(day>(days-1)/2?' left':'')}>
        <b>{shortDate(rows[day].day)}</b>
        {series.map(s=><div key={s.key}>{s.name}<b>{rows[day][s.key]}</b></div>)}
      </div>}
    </div>
  </div>
}

const channels={assistant:'助理',third:'三方',support:'客服',vip:'VIP'}

// The first four rows across all channels may contain none from the chosen
// account. Query the existing authorized queue directly without opening a chat.
function Waiting({go,openChat,connections,demo,waiting,display,active}) {
  const [selected,select]=useState('')
  const [page,setPage]=useState()
  const scopes=queueScopes(waiting.counts,demo?waiting.rows:null)
  const scope=scopes.find(c=>scopeKey(c)===selected)
  const {role,account}=scope||{}
  const enabled=active&&!demo&&!trial&&!display('waiting').hidden
  useEffect(()=>{
    if(!scope&&selected)select('')
    if(!enabled||!scope){setPage(undefined);return}
    let live=true
    const request=role==='vip'||role==='support'
      ? call('assistant.groupReplies',{role,account,limit:4}).then(data=>data.rows.map(groupRow))
      : loadWaiting({role,account},0).then(data=>data.rows.slice(0,4))
    request.then(rows=>{if(live)setPage({selected,rows:rows.filter(r=>scopeKey(r)===selected)})})
      .catch(e=>{if(live)setPage({selected,rows:[],error:e.message})})
    return ()=>{live=false}
  },[enabled,selected,role,account,waiting.counts])
  const filtered=enabled&&page?.selected===selected?page:null
  const view=!scope||demo?waiting:filtered
  const rows=demo&&scope?waiting.rows.filter(r=>scopeKey(r)===selected):view?.rows||[]
  const lateAccounts=scopes.filter(c=>overdue(c.minutes))
  const total=scope?.count??waiting.total
  const error=waiting.error||view?.error
  const behind=demo?[]:['assistant','third'].filter(r=>!role||r===role).flatMap(r=>
    disconnected(waiting.counts,connections,r,account).map(code=>channels[r]+' '+code))
  const open=row=>row.groupTask?go('chat',{role:row.role,account:row.account,roomId:row.id,roomAnchor:row.messageId}):row.unlinked?go('chat',{role:row.role,account:row.account,waitingReply:row}):openChat(row.threadId,true)
  return <section class="waiting" {...display('waiting')} aria-label="等待回复">
    <header><h2><Clock/>等待回复</h2>
      {waiting.ready&&<Badge variant="secondary">{total}</Badge>}
      {scopes.length>0&&<div class="period wait-picker">
        <Sliders/>
        <NativeSelect size="sm" aria-label="筛选待回复账号" value={scope?selected:''} onChange={e=>select(e.currentTarget.value)}>
          <NativeSelectOption value="">全部账号</NativeSelectOption>
          {scopes.map(s=><NativeSelectOption key={scopeKey(s)} value={scopeKey(s)}>{channels[s.role]} {s.account} · {s.count}</NativeSelectOption>)}
        </NativeSelect>
      </div>}
      <button class="link" onClick={()=>go('chat')}>全部会话<ArrowRight/></button></header>
    {error&&<p role="alert" class="attention">待回复读取失败，{waiting.ready?'以下结果可能不完整':'稍后自动重试'}：{error}</p>}
    {behind.length>0&&<p class="waiting-behind" role="status">{behind.join('、')} 未连接，按已收到的消息计算，请核对手机。</p>}
    {rows.slice(0,4).map(row=><button class="waiting-row" data-urgent={!!row.replyIssue||overdue(row.minutes)} key={row.groupTask?taskKey(row):row.role+row.account+row.phone+row.threadId} onClick={()=>open(row)}>
      {row.groupTask?<GroupPicture group={row} className="avatar"/>:(row.unlinked?row.portraitId>0:row.hasPhoto)?<RowPortrait key={portraitKey(row)} contact={row}/>:
        row.unlinked?waitingInitials(row.phone):<Avatar contact={row}/>}
      <span><strong><bdi>{row.name}</bdi><Tag>{channels[row.role]||'助理'} {row.account}</Tag>{row.unlinked&&<Tag>待关联</Tag>}</strong>
        <small dir="auto">{row.groupTask&&reasonLabel[row.reason]+' · '}{row.replyIssue?deliveryIssues[row.replyIssue]:row.change==='revoke'?'对方撤回了一条消息':row.preview||'附件或其他内容'}</small></span>
      {demo?<time>{row.time}</time>:<WaitingChip row={row}/>}
      <ChevronRight/>
    </button>)}
    {rows.length>0&&(total>4||lateAccounts.length>0||scope)&&<div class="queue-summary">
      {scope?<button class="link" onClick={()=>select('')}>查看全部账号</button>:
        lateAccounts.length>0&&<span><CircleAlert/>{lateAccounts.length} 个账号有消息已等至少 15 分钟</span>}
      {total>4&&<small>优先显示 {Math.min(4,rows.length)} 项，共 {total} 项</small>}
    </div>}
    {!rows.length&&!error&&<div class="desk-clear" role="status">{waiting.ready&&view?<><Check/><strong>暂无待回复</strong>
      <small>{scope?'此账号当前没有待处理消息':'私聊统计近 24 小时，群聊保留至处理完成'}</small></>:'正在读取…'}</div>}
  </section>
}
function LocalReceipts({go,active,revision,alerts,connections}) {
  const [report,set]=useState()
  useEffect(()=>{
    if(!active)return
    let live=true
    call('automation.sync').then(result=>{if(live)set(result)}).catch(e=>{if(live)set({error:e.message})})
    return ()=>{live=false}
  },[active,revision])
  const rows=(report?.accounts||[]).filter(r=>r.allowed||r.last||r.pending||r.missing||r.failed)
  const review=rows.filter(r=>r.missing||r.failed||r.pending)
  const sorted=review.concat(rows.filter(r=>!r.missing&&!r.failed&&!r.pending))
  return <section class="connections local-receipts">
    <header><h2><Radio/>账号同步</h2>{!!review.length&&<Badge variant="secondary">{review.length} 个待核对</Badge>}
      <button class="link" onClick={()=>go('automation',{tab:'sync'})}>接收核对<ChevronRight/></button></header>
    {connections.rows.length||connections.errors.length?<button class="row connection-summary" data-warning={!!connections.errors.length} onClick={()=>go('accounts')}>
      {connections.rows.length} 个后台连接{connections.errors.length?' · '+connections.errors.length+' 个已停止':''}<ChevronRight/>
    </button>:<p>仅统计本机接收的资料，未连接在线平台。</p>}
    {report?.error&&<p role="alert" class="attention">{report.error}</p>}
    {sorted.slice(0,6).map(r=>{
      const label=r.account?'助理 '+r.account:'监控号'
      const connection=receiptConnection(r,connections)
      const state={reconnecting:'正在重连',receiving:'后台接收',connecting:'正在连接'}[connection]||
        (!r.allowed||r.paused?'已暂停':!r.bound?'待绑定':!r.directory?'手动接收':report.background?'目录接收':'后台暂停')
      const detail=[r.missing?'缺 '+r.missing+' 条':'',r.failed?r.failed+' 批失败':'',r.pending?r.pending+' 待关联':''].filter(Boolean)
      return <button class="receipt-row" key={r.account} onClick={()=>go('automation',{tab:'sync',account:r.account})}>
        <span class="account-id" data-account={r.account}>{r.account?r.account.slice(0,1):<Monitor/>}</span>
        <span><strong>{r.nickname?r.nickname+' · ':''}{label}</strong>
          <small>{r.lastSuccess?'最近成功 '+r.lastSuccess:'暂无成功接收'}</small></span>
        <span class={'receipt-state'+(detail.length?' attention':'')} data-running={!detail.length&&connection==='receiving'}>{detail.join(' · ')||state}
          <small>{detail.length?state:r.streams?'已声明范围无缺号':'范围待确认'}</small></span>
        <ChevronRight/>
      </button>
    })}
    {sorted.length>6&&<button class="row" onClick={()=>go('automation',{tab:'sync'})}>查看全部 {sorted.length} 个账号<ChevronRight/></button>}
    {report&&!rows.length&&!report.error&&<button class="row add-account" onClick={()=>go('accounts')}><Radio/>添加本机账号<ChevronRight/></button>}
    <button class="row desk-batch" onClick={()=>go('automation',{tab:'batches'})}>
      <History/>最近接收
      <small>{alerts.latest?alerts.latest.stamp+' · 写入 '+alerts.latest.applied+' · 跳过 '+alerts.latest.skipped:'暂无接收记录'}</small><ChevronRight/>
    </button>
  </section>
}

function Connections({go,accounts}) {
  const online = accounts.filter(a=>a.online).length
  return <section class="connections">
    <header><h2><Radio/>账号同步</h2><Badge variant="secondary" class={online?'online-count':''}>{online} 个账号在线</Badge><small>示例 · 近 1 小时</small></header>
    {accounts.filter(a=>a.gapMinutes>0).map(a=>
      <button key={a.name} class="gap-note" onClick={()=>go('account',a.name)}>
        <History/><span>{a.name} {a.online?'已恢复连接':'尚未连接'}，{a.gapStart} 至 {a.gapEnd} 的消息待补回</span><ChevronRight/>
      </button>)}
    {accounts.map(({name,online,gapMinutes})=>{
      const letter = name.startsWith('助理 ') ? name.slice(-1) : null
      return <button class="connection" key={name} onClick={()=>go('account',name)}>
        <span class="account-id" data-account={letter}>{letter || <Monitor/>}</span>
        <span>{name}</span>{online ? <span class="online"><Check/>在线</span> : <span class="online disconnected">未连接</span>}
        <span class={'ticks'+(online?'':' disconnected')} aria-hidden="true">{gapMinutes>0 && <i style={{width:Math.min(gapMinutes/60*100,100)+'%'}}/>}</span>
        <small class={gapMinutes?'attention':''}>{gapMinutes ? <><CircleAlert/>缺 {gapMinutes} 分钟</> : online?'已同步':'未同步'}</small>
        <ChevronRight/>
      </button>
    })}
    {!accounts.length && <button class="row" onClick={()=>go('accounts')}><Radio/>添加本机账号<ChevronRight/></button>}
  </section>
}

function Plan({go,alerts,trend,customerCount,pendingCount,factCount,display,demo}) {
  const {days,overdue,visits,tasks,notices,failed,waiting,memberships}=alerts
  const today=trend.at(-1).day
  const recent=trend.slice(-7).map(t=>({...t,visits:visits.find(v=>v.day===t.day)?.count||0}))
  const peak=Math.max(1,...recent.map(r=>r.visits))
  const cards=[
    ['已到期',alerts.due,'tasks',{tab:'已到期'}],
    ['补档待审',factCount,'enrich',{tab:'facts'}],
    ['群组提醒',notices,'notices'],
    ['接收失败',failed,'automation',{tab:'batches',state:'失败',current:true}]
  ]
  return <>
    <section class="desk-agenda" {...display('agenda')}>
      <header><h2><Calendar/>近期跟进</h2><button class="link" onClick={()=>go('tasks',{tab:'待跟进'})}>跟进中心<ArrowRight/></button></header>
      <div class="agenda-days">
        <button data-due={overdue>0} onClick={()=>go('tasks',{tab:'已逾期'})}><small>已逾期</small><strong>{overdue}</strong></button>
        {Array.from({length:7},(_,i)=>{
          const d=new Date(today+'T12:00:00')
          d.setDate(d.getDate()+i)
          const day=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')
          return <button key={day} onClick={()=>go('tasks',{tab:'待跟进',from:day,to:day})}>
            <small>{i===0?'今日':shortDate(day)}</small><strong>{days.find(t=>t.day===day)?.count||0}</strong>
          </button>
        })}
      </div>
    </section>
    <section class="desk-summary" {...display('summary')}>
      <header><h2>工作摘要</h2>
        <button class="link" onClick={()=>go('customers')}><Users/>查看客户</button>
        <button class="link" onClick={()=>go('business')}>业务登记<ArrowRight/></button>
      </header>
      <div class="desk-counters">{cards.map(([label,count,key,target])=>
        <button key={key} data-due={count>0&&(key==='tasks'||key==='automation')} onClick={()=>go(key,target)}><small>{label}</small><strong>{count}</strong><ChevronRight/></button>)}</div>
      {demo&&<p class="desk-demo-note">当前临时工作区有 {customerCount} 位客户。点击图表中的日期查看当日记录。</p>}
      <div class="desk-visit"><button class="link" onClick={()=>go('analytics',{tab:'客户分布',from:recent[0].day,to:today})}>近七日新建 {recent.reduce((n,r)=>n+r.created,0)}</button>
        <button class="link" onClick={()=>go('tasks',{tab:'回访记录',from:recent[0].day,to:today})}>近七日回访 {recent.reduce((n,r)=>n+r.visits,0)}</button>
        {recent.map(r=><button title={r.day+' 回访 '+r.visits} aria-label={r.day+' 回访 '+r.visits} onClick={()=>go('tasks',{tab:'回访记录',from:r.day,to:r.day})}>
          <i style={{height:Math.max(3,r.visits*28/peak)}}/></button>)}
      </div>
      {[
        ['在用客户',customerCount,'customers',{tab:'主档'}],['待跟进',tasks,'tasks',{tab:'待跟进'}],
        ['资料待核对',pendingCount,'review',{tab:'待核对'}],['在群关系',memberships,'groups',{tab:'members'}],
        ['待关联私聊',waiting,'enrich',{tab:'pending'}],
        ['接收记录','查看批次','automation',{tab:'batches'}]
      ].map(([name,value,key,target])=><button class="row" onClick={()=>go(key,target)}>{name}<small>{value}</small><ChevronRight/></button>)}
    </section>
  </>
}

export function Overview(props) {
  const {go, queue, openChat, trend, accounts, groupCount, activity, contacts, pendingCount,options}=props
  const display=k=>({style:{order:options.cards.indexOf(k)},hidden:options.hidden.includes(k)})
  const [days,setDays] = useState(15)
  const [visible,setVisible]=useState(['created','enriched'])
  const today = trend.at(-1)
  const demoList=useMemo(()=>{
    const unread=contacts.filter(c=>c.unread&&c.threadId)
    return {ready:true,total:unread.length,oldest:0,counts:[],rows:unread.map(c=>({...c,role:c.role||'assistant'}))}
  },[contacts])
  const live=useWaitingList(props.active&&!props.demo&&!trial&&!options.hidden.includes('waiting'),
    [props.revision,props.peerRevision,JSON.stringify(props.chatUnread),JSON.stringify(props.connections.rows.map(r=>[r.account,r.phase,r.liveReceived,r.historyReceived]))].join('/'))
  const waiting=props.demo?demoList:trial?{...live,ready:true}:live
  const rows = useMemo(()=>trend.slice(-days),[trend,days])
  const stats=trendScale(rows,visible)
  const toggleSeries=key=>setVisible(visible.includes(key)
    ? series.filter(s=>s.key!==key).map(s=>s.key)
    : series.map(s=>s.key))
  return <div class="overview operations">
    <header class="page-heading">
      <h1>运行总览</h1><time>{dayLabel(today.day)}</time>
      {!options.hidden.includes('agenda')&&props.alerts.overdue>0&&
        <button class="due-now" onClick={()=>go('tasks',{tab:'已逾期'})}>
          <CircleAlert/>{props.alerts.overdue} 项跟进已逾期<ChevronRight/>
        </button>}
      <div class="module-actions">
        <button class="btn" onClick={()=>go('chat')}><Messages/>查看会话</button>
        <button class="btn primary" onClick={()=>go('customers',{tab:'新建客户'})}><UserPlus/>新建客户</button>
      </div>
    </header>
    <div class="headline-stats" hidden={options.hidden.includes('trend')}>
      <button class="waiting-total" data-late={overdue(waiting.oldest)} onClick={()=>go('chat')}>
        <span><Clock/>{props.chromeChat?'本机记录待回复':waiting.groupTotal?'待回复事项':'待回复会话'}</span><b>{waiting.ready?waiting.total:'—'}</b>
        <small>{!waiting.ready?waiting.error?'暂时无法读取':'正在读取':!waiting.total?'暂无待回复':props.demo?'打开消息工作台':'最久已等 '+waitLabel(waiting.oldest)}<ArrowRight/></small>
      </button>
      <button class="review-total" onClick={()=>go('review')}>
        <span><Review/>待核对资料</span><b>{pendingCount+props.factCount}</b><small>{pendingCount+props.factCount?'资料 '+pendingCount+' · 补档 '+props.factCount:'已全部处理'}</small>
      </button>
      <div class="metrics">
          {series.map(({key,name,Icon},i)=>{
            const delta = today[key]-trend.at(-2)[key]
            return <div key={key}>
              <span><Icon/>{i ? name : '今日建档'}</span>
              <div><strong title={today[key]}><button title={name+' · 今日 '+today[key]+'，近 7 天合计 '+trend.slice(-7).reduce((sum,r)=>sum+r[key],0)}
                onClick={()=>i?go('maintenance',{tab:'logs',category:'enriched',from:today.day,to:today.day}):go('analytics',{tab:'客户分布',detail:true,people:true,from:today.day,to:today.day})}>{compact.format(today[key])}</button></strong>
                <small data-delta={Math.sign(delta)}>{delta!==0?<><ArrowUpRight style={delta<0 ? {transform:'rotate(90deg)'} : null}/>{compact.format(Math.abs(delta))}<em>较昨日</em></>:'与昨日持平'}</small>
                <Sparkline rows={trend} field={key}/>
              </div>
            </div>
          })}
          <div><span><Groups/>监控群组</span><div><strong title={groupCount}><button onClick={()=>go('groups')}>{compact.format(groupCount)}</button></strong>
            <small>在群关系 {compact.format(props.alerts.memberships)}</small></div></div>
        </div>
    </div>
    <div class="overview-main">
      <Waiting {...props} {...{waiting,display}}/>
      <section class="trend" {...display('trend')} aria-label="客户趋势">
        <header class="trend-key">
          <h2><ChartBars/>客户趋势</h2>
          <div class="chart-legend" role="group" aria-label="切换趋势指标">
            {series.map(({key,name})=><button key={key} aria-pressed={visible.includes(key)}
              title={name+'合计 '+stats[key]+'，点击切换显示'}
              onClick={()=>toggleSeries(key)}>
              {name}<b>{compact.format(stats[key])}</b>
            </button>)}
          </div>
        <div class="period"><Calendar/>
          <NativeSelect size="sm" value={days} onChange={e=>setDays(+e.currentTarget.value)} aria-label="趋势时段">
            <NativeSelectOption value="15">近 15 天</NativeSelectOption>
            <NativeSelectOption value="7">近 7 天</NativeSelectOption>
          </NativeSelect>
        </div>
        </header>
        {rows.some(r=>r.created||r.enriched) ? <Chart key={days} rows={rows} go={go} visible={visible} tick={stats.tick}/> :
          <div class="chart empty-trend">
            <ChartBars/>
            <p>近 {days} 天暂无建档和补档记录</p>
            {!contacts.length && <button class="btn" onClick={()=>go('customers',{tab:'新建客户'})}><UserPlus/>新建第一位客户</button>}
          </div>}
      </section>
      <section class="inbox updates" {...display('inbox')}>
        <header><h2><Review/>待核对</h2><Badge variant="secondary">{pendingCount+props.factCount}</Badge>
          <button class="link" onClick={()=>go('review')}>全部<ArrowRight/></button></header>
        {queue.slice(0,3).map(c=>{
          const Field = fields[c.field]
          return <button key={c.threadId} class="review" onClick={()=>openChat(c.threadId)}>
            <Avatar contact={c}/>
            <div><strong>{c.name}</strong><time>{c.evidenceTime || c.time}</time>
              <div class="diff"><Field/>{c.label}<span>{c[c.field]||'未填写'}</span><ArrowRight/><b>{c.suggestion}</b></div>
            </div>
            <ChevronRight/>
          </button>
        })}
        {props.factCount>0&&<button class="row" onClick={()=>go('enrich',{tab:'facts'})}><Files/>智能补档建议<small>{props.factCount} 条</small><ChevronRight/></button>}
        {!props.factCount&&!queue.length && <div class="desk-clear"><Check/><strong>暂无待核对资料</strong><small>客户资料变更和补档建议将在这里显示</small></div>}
      </section>
      <Plan {...props} display={display}/>
    </div>
    <aside class="updates">
      <div {...display('connections')}>{props.demo?<Connections {...props}/>:<LocalReceipts {...props} active={props.active&&!options.hidden.includes('connections')}/>}</div>
      <section class="events" {...display('events')}>
        <header><h2>最近动态</h2><button class="link" onClick={()=>go('history')}>更多<ArrowRight/></button></header>
        <Recent go={go} openChat={openChat} activity={activity} accounts={accounts} limit={5}/>
        <div class="desk-progress">
          <header><h2>接收与分析</h2><button class="link" onClick={()=>go('automation',{tab:'batches'})}>批次<ArrowRight/></button></header>
          <p>{props.alerts.latest?'最近接收 · '+props.alerts.latest.stamp:'尚无本机接收批次'}</p>
          <button class="row" onClick={()=>go('enrich',{tab:'coverage'})}>已保存私聊<small>{props.alerts.saved} 条</small></button>
          <button class="row" onClick={()=>go('enrich',{tab:'done'})}>已核对补档<small>{props.alerts.processed} 条</small></button>
          <button class="row" onClick={()=>go('assistant')}>已收到分析答复<small>{props.alerts.analyzed} 条</small></button>
          {props.alerts.latest&&<p>录入 {props.alerts.latest.applied} 条，待关联 {props.alerts.latest.pending} 条，跳过 {props.alerts.latest.skipped} 条。{props.alerts.latest.reason}</p>}
        </div>
      </section>
    </aside>
  </div>
}
