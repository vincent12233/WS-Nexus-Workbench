import { SearchInput } from './search-input.jsx'
import {useEffect,useLayoutEffect,useRef,useState} from 'preact/hooks'
import { ChartBars, FileUp, ChevronRight, Sliders, ArrowUpRight, Undo, TrendUp, Users, Notebook, Calendar } from './icons.js'
import { Page,Tabs,Modal,Pager,Empty,downloadWorkbook,exportWorkbook } from './modules.jsx'
import { call } from './api.js'
import './analytics.css'

export const reports=['业务走势','多维转化','客户分布','首次来源','群组覆盖','业务转化','群组入金明细','入金汇总','跟进进度','阶段流转','运营日报']
const dimensions=['城市','当前渠道','页面','助理','评级','阶段','负责人','热聊','来源群','首次来源','建档日期']
const details={
  '业务走势':'按日期统计业务登记笔数。选择一周查看该周原单。',
  '业务转化':'按登记日及当前状态统计，各行人数独立去重。',
  '多维转化':'建档和各项业务分别按客户去重。取消、撤销及未核实入金不计入。',
  '入金汇总':'每个币种单独汇总，只计入已核实金额。',
  '群组入金明细':'接粉按各群首次在群记录统计。业务原单只计入登记当日已知的首个来源群，时间并列或缺失时列入待归属。',
  '群组覆盖':'以最近记录为准。每个群内按客户去重，退出状态只取自已记录的群事件。',
  '首次来源':'按建档时留下的来源统计。未记录的历史来源不会按当前渠道推算。',
  '客户分布':'按建档日期筛选在用客户，空白资料归入未登记。',
  '跟进进度':'以计划跟进日期分组，无日期任务单列。',
  '阶段流转':'只记录实际发生且前后阶段明确的变动。',
  '运营日报':'优先显示逾期任务，再看热聊、A 级和未分配客户。'
}
const names={groupQuery:'群组',groupChannel:'群渠道',channel:'当前渠道',page:'页面',assistant:'助理',rating:'评级',phase:'阶段',owner:'负责人',group:'来源群',tier:'群组梯队',currency:'币种',status:'业务状态'}
const first={tab:reports[0],dimension:'当前渠道',weeks:8}
const groupReport='群组入金明细'
const groupMetrics=['接粉','报名','回表','开户','入金']
const moneyText=s=>s.replace(/\B(?=(\d{3})+\.)/g,',')
const shiftDate=(value,count)=>new Date(Date.parse(value+'T00:00:00Z')+86400000*count).toISOString().slice(0,10)
const delta=(current,previous)=>previous?
  (current>previous?'+':'')+((current-previous)*100/previous).toFixed(1)+'%':current?'前期为 0':'持平'
function today(){
  const date=new Date()
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-')
}

function ComparePeriod({q,data,dive}){
  const [other,load]=useState()
  const [busy,wait]=useState(false)
  const [error,warn]=useState('')
  const live=useRef(true)
  useEffect(()=>()=>{live.current=false},[])
  const length=Math.round((Date.parse(q.to)-Date.parse(q.from))/86400000)+1
  const valid=q.from&&q.to&&length>0&&length<=3660&&q.from>'0011-01-01'
  if(!valid)return null
  const previous={...q,from:shiftDate(q.from,-length),to:shiftDate(q.from,-1),offset:0,scroll:0}
  async function compare(){
    wait(true);warn('')
    try{
      const result=await call('analytics.read',previous)
      if(live.current)load(result.summary)
    }catch(e){if(live.current)warn(e.message)}
    finally{if(live.current)wait(false)}
  }
  const open=period=>dive({...period,detail:true,people:false,offset:0,scroll:0})
  return <section class="report-compare" aria-label="相邻日期对比">
    <div><strong>等长日期对比</strong><small>每期 {length} 天 · 相同筛选</small></div>
    {!other?<button class="btn" disabled={busy} onClick={compare}>{busy?'统计中…':'对比上一时段'}</button>:<>
      <button onClick={()=>open(previous)}><small>前期 · {previous.from} 至 {previous.to}</small>
        <strong>{other.records} 条</strong> · {other.people} 人 <ArrowUpRight/></button>
      <button onClick={()=>open(q)}><small>本期 · {q.from} 至 {q.to}</small>
        <strong>{data.summary.records} 条</strong> · {data.summary.people} 人 <ArrowUpRight/></button>
      <div><small>记录数变化</small><strong>{delta(data.summary.records,other.records)}</strong></div>
    </>}
    {error&&<small role="alert">{error}</small>}
  </section>
}

// Per-stage aggregates are not a funnel. Only the intersection of customer
// IDs within the same report filters may appear in a subsequent stage.
function ConversionFunnel({q,metrics,go}){
  const [steps,setSteps]=useState(null)
  const [focus,select]=useState(null)
  const [pending,wait]=useState(false)
  const [error,warn]=useState('')
  const active=useRef(true)
  useEffect(()=>()=>{active.current=false},[])
  const labels=['报名','有开户登记','有已核实入金']
  const stages=['报名','开户','入金']
  const tooMany=stages.some(k=>metrics[k]>300)
  async function calculate(){
    wait(true);warn('')
    try{
      const result=[]
      for(const metric of stages){
        const expected=metrics[metric]||0,seen=new Map()
        for(let offset=0;offset<expected;offset+=60){
          const page=await call('analytics.read',{...q,detail:true,people:true,metric,offset})
          if(!active.current)return
          if(page.total!==expected)throw Error('统计期间数据有变化，请刷新后重新计算。')
          for(const [id,name] of page.rows)if(+id>0)seen.set(id,{id,name})
        }
        if(seen.size!==expected)throw Error('客户范围有变化，请刷新后重新计算。')
        result.push(!result.length?[...seen.values()]:result.at(-1).filter(person=>seen.has(person.id)))
      }
      if(active.current)setSteps(result)
    }catch(e){if(active.current)warn(e.message)}
    finally{if(active.current)wait(false)}
  }
  return <section class="report-funnel">
    <header><div><strong>客户转化漏斗</strong>
      <small>以本期报名客户为起点，逐层取同一批客户。开户含办理中的登记，仅统计阶段覆盖，不推断先后顺序。</small></div>
      {!steps&&<button class="btn" disabled={pending||tooMany||!metrics.报名} onClick={calculate}>
        {pending?'正在核对…':'计算客户漏斗'}</button>}</header>
    {tooMany?<small>单阶段最多核对 300 位客户，请缩小日期或筛选范围。</small>:!metrics.报名&&<small>当前范围暂无报名记录。</small>}
    {error&&<small role="alert">{error}</small>}
    {steps?.map((stage,i)=><button key={labels[i]} class="report-step" disabled={!stage.length} onClick={()=>select(i)}>
      <span>{labels[i]}</span><i><b style={{width:100*stage.length/steps[0].length+'%'}}/></i>
      <strong>{stage.length} 人</strong><span>{!i?'起点':steps[i-1].length?(100*stage.length/steps[i-1].length).toFixed(1)+'%':'—'}</span>
    </button>)}
    {steps&&<small>百分比以紧邻的上一层为基数。点选有记录的阶段查看客户。</small>}
    {focus!==null&&<Modal title={labels[focus]+' · '+steps[focus].length+' 位客户'} close={()=>select(null)}>
      <div class="report-cohort">{steps[focus].map(person=><button key={person.id} class="row" onClick={()=>{
        select(null);go('customers',{customerId:+person.id})
      }}><span>{person.name} · #{person.id}</span><ChevronRight/></button>)}</div>
    </Modal>}
  </section>
}

function Weekly({series,choose}) {
  const [hover,setHover]=useState(null)
  const high=Math.max(1,...series.map(r=>r.high))
  const selected=series[hover]||series.at(-1)
  const previous=series[series.indexOf(selected)-1]
  const prior=previous?.days.slice(0,selected.days.length).reduce((sum,n)=>sum+n,0)
  const sum=series.reduce((s,w)=>s+w.total,0)
  const top=Math.max(...series.map(w=>w.total),1)
  const pos=n=>(high-n)*100/high+'%'
  return <><div class="report-pulse" aria-label="业务量对比">
    <div><small>{series.length} 周累计</small><strong>{sum} 笔</strong></div>
    <button onClick={()=>choose(selected)}><small>{selected.from} 至 {selected.to}</small><strong>{selected.total} 笔</strong> <ArrowUpRight/></button>
    <button disabled={!previous} onClick={()=>choose({from:previous.from,to:shiftDate(previous.from,selected.days.length-1)})}>
      <small>前一周同期 · {selected.days.length} 天</small><strong>{previous?prior+' 笔':'无前周'}</strong>
      {previous&&<span>{delta(selected.total,prior)}</span>}</button>
    <svg role="img" aria-label={'各周登记笔数 '+series.map(w=>w.total).join('、')} viewBox="0 0 168 48">
      <polyline fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinejoin="round"
        points={series.map((w,i)=>(6+i*156/(series.length-1))+','+(42-w.total/top*36)).join(' ')}/>
      {series.map((w,i)=><circle key={w.from} cx={6+i*156/(series.length-1)} cy={42-w.total/top*36}
        r={selected===w?4.2:2.7} fill="currentColor"><title>{w.from} · {w.total} 笔</title></circle>)}
    </svg>
  </div>
  <section class="report-week">
    <header><h2><TrendUp/>每周业务量</h2><small>每日笔数 · 周一至周日</small></header>
    <div class="week-caption">
      <span>{selected.from} — {selected.to}</span>
      {[['首日','open'],['最高','high'],['最低','low'],['末日','close'],['合计','total']].map(([label,key])=><span>{label}<b>{selected[key]}</b></span>)}
    </div>
    <div class="week-grid">
      {[0,.5,1].map(n=><div style={{top:pos(high*n)}}><small>{high*n}</small></div>)}
      {series.map((w,i)=><button key={w.from} data-down={w.close<w.open} aria-label={w.from+' 起 '+w.total+' 笔'}
        onMouseEnter={()=>setHover(i)} onFocus={()=>setHover(i)} onClick={()=>choose(w)}>
        <i style={{top:pos(w.high),bottom:100*w.low/high+'%'}}/><b style={{top:pos(Math.max(w.open,w.close)),height:Math.abs(w.open-w.close)*100/high+'%'}}/>
        <small>{w.from.slice(5).replace('-','/')}</small>
      </button>)}
    </div>
    <div class="week-days">{selected.days.map((n,i)=>{
      const date=shiftDate(selected.from,i)
      return <button key={i} title={date+' · 查看当日业务'} onClick={()=>choose({from:date,to:date})}>
        周{'一二三四五六日'[i]}<strong>{n}</strong></button>
    })}</div>
  </section></>
}

function SeriesSummary({data,drill,title}) {
  const rows=data.rows.slice(0,6)
  const high=Math.max(...rows.map(row=>Number(row[5])),1)
  return <div class="report-plot">
    <h2>{title} <small>{data.rows.length>rows.length?'前 '+rows.length+' 项 · ':''}记录数</small></h2>
    {rows.map(row=><button onClick={()=>drill(row)} title={row[0]+' · '+row[1]}>
      <span>{row[0]}{row[1]==='客户'?'':' · '+row[1]} {row[6]!==row[0]&&row[6]}</span>
      <i><b style={{width:100*row[5]/high+'%'}}/></i><strong>{row[5]}</strong></button>)}
  </div>
}

function GroupTable({data,q,dive,show,go,scroll,pending}) {
  const open=(group,metric,people=false,coin='')=>dive({
    ...q,detail:true,people,metric:metric==='待核对成员'?'':metric,currency:coin||q.currency,offset:0,scroll:0,
    groupId:group.id>0?group.id:q.groupId,unassigned:group.id===0,byGroup:true,
    groupTitle:group.name+(group.id>0?' · '+(group.key||'#'+group.id):''),
    identities:metric==='待核对成员',historic:group.id>0&&!group.current
  })
  const line=g=>{
    const title=g.name+(g.id>0?' #'+g.id:'')
    const number=(n,metric,people=true)=>n?<button class="link" aria-label={title+' · '+metric+' '+n+(people?' 人':metric==='入金'?' 笔':' 条')}
      onClick={()=>open(g,metric,people)}>{n}</button>:<span>0</span>
    return <tr key={g.id} class={g.id===0?'unassigned':''}>
      <td>{g.id>0&&g.current?<button class="link" onClick={()=>go('groups',{groupId:g.id,tab:'members'})}>{g.name}<ArrowUpRight/></button>:g.name}
        {g.id>0&&<small>#{g.id} {g.key} {!g.current&&'· 历史'}</small>}
        {g.id===0&&<button class="link" onClick={()=>open(g,'')}>核对原因<ChevronRight/></button>}</td>
      <td>{g.channel||'—'}</td>
      <td>{g.current?<button class={'link tier'+(g.tier?' set':'')} aria-label={'设置梯队 · '+title}
        onClick={()=>show(g)}>{g.tier||'设置梯队'}</button>:g.tier||'—'}</td>
      {groupMetrics.map((metric,i)=><td key={metric}>{number(g.counts[i],metric)}</td>)}
      <td>{number(g.deposits,'入金',false)}</td>
      <td>{Object.keys(g.amounts).length?Object.entries(g.amounts).map(([coin,s])=>
        <button key={coin} class="link group-amount" onClick={()=>open(g,'入金',false,coin)}>{coin} {moneyText(s)}</button>):'—'}</td>
      {data.pendingCount!=null&&<td>{number(g.pending,'待核对成员',false)}</td>}
    </tr>
  }
  return <div class="module-table report-groups" ref={scroll} inert={pending} aria-busy={pending}>
    <table><thead><tr><th>群组 / 标识</th><th>群渠道</th><th>梯队</th>
      {groupMetrics.map(key=><th key={key}>{key}人数</th>)}<th>入金笔数</th><th>已核实金额</th>
      {data.pendingCount!=null&&<th>待核对</th>}
    </tr></thead>
      <tbody>{data.rows.map(line)}</tbody>
      <tfoot>{line(data.totals)}</tfoot>
    </table>
  </div>
}

function Filter({value,apply,close}) {
  const [fields,set]=useState(value)
  const keys=['channel','page','assistant','rating','phase','owner','group']
  if(fields.tab===groupReport)keys.unshift('groupChannel','tier')
  if(['入金汇总','群组入金明细'].includes(fields.tab))keys.push('currency')
  if(['业务转化','业务走势'].includes(fields.tab))keys.push('status')
  return <Modal title="筛选统计范围" close={close}><form class="form-grid" onSubmit={e=>{e.preventDefault();apply(fields)}}>
    {keys.map(k=><label>{names[k]}<input maxLength={k==='tier'?48:120} placeholder="全部" value={fields[k]||''}
      onInput={e=>set({...fields,[k]:k==='currency'?e.currentTarget.value.toUpperCase():e.currentTarget.value})}/></label>)}
    <div class="form-actions"><button class="link" type="button" onClick={()=>apply({...first,tab:value.tab})}>清除筛选</button><button class="btn primary">应用</button></div>
  </form></Modal>
}

export function Analytics({active,revision,go,target,options,configure,notify}) {
  const [q,set]=useState(first)
  const [trail,remember]=useState([])
  const [result,load]=useState()
  const [busy,wait]=useState(false)
  const [error,fail]=useState('')
  const [panel,show]=useState()
  const scroll=useRef()
  const [groupText,editGroup]=useState('')
  useLayoutEffect(()=>editGroup(q.groupQuery||''),[q])
  const {tab,detail,identities,people,offset=0,row}=q
  const grouped=tab===groupReport
  const matrix=grouped&&!detail
  const {groupQuery,scroll:position,offset:pageOffset,...range}=q
  const scope=matrix?JSON.stringify([revision,range]):null
  const pending=!!(scope&&result?.scope===scope&&result.q!==q)
  const data=pending||result?.q===q?result.data:null
  const reset=key=>({...first,tab:key,threshold:options.threshold||1})
  const query=()=>matrix?{...q,matrix:true}:q
  useEffect(()=>{
    if(target.tab&&reports.includes(target.tab)){
      set({...reset(target.tab),...target})
      remember([])
    }
  },[target])
  useLayoutEffect(()=>{
    if(!active)return
    let live=true
    const changed=result?.q!==q
    wait(changed);fail('')
    call('analytics.read',query()).then(d=>{
      if(live){load({q,scope,data:d});wait(false)
        if(changed&&q.scroll!=null) requestAnimationFrame(()=>{if(scroll.current)scroll.current.scrollTop=q.scroll})
      }
    }).catch(e=>{if(live){fail(e.message);load(null);wait(false)}})
    return ()=>{live=false}
  },[active,revision,q])
  const change=patch=>set({...q,offset:0,scroll:0,...patch})
  const dive=value=>{
    remember([...trail,{...q,scroll:scroll.current?.scrollTop||0}]);set(value)
  }
  const back=()=>{set(trail.at(-1));remember(trail.slice(0,-1))}
  const drill=(r,people=false)=>dive({...q,detail:true,people,offset:0,scroll:0,
    row:r?{label:r[0],metric:r[1],gid:+r[2],currency:r[6]}:null})
  const select=(label,key,list)=><select aria-label={label} value={q[key]??''} onChange={e=>change({[key]:e.currentTarget.value})}>
    {list.map(item=><option value={item}>{item||'全部业务'}</option>)}</select>
  const weekly=tab==='业务走势'
  const metrics=grouped?groupMetrics:['新增','跟票','报名','开户','入金']
  const byGroup=tab==='群组覆盖'||grouped
  const money=['业务转化','群组入金明细','入金汇总','多维转化'].includes(tab)
  const save=async()=>{
    try {
      if(weekly)await exportWorkbook(tab,['开始日期','结束日期','首日','最高','最低','末日','笔数'],data.series.map(w=>[w.from,w.to,w.open,w.high,w.low,w.close,w.total]))
      else downloadWorkbook(tab+(identities?'待核对成员':detail?(q.metric||'')+(people?'客户':'明细'):'汇总'),(await call('analytics.export',query())).data)
    } catch(e){notify(e.message)}
  }
  const updateTier=async e=>{
    e.preventDefault()
    try{
      await call('analytics.tier',{groupId:panel.id,previous:panel.tier,value:new FormData(e.currentTarget).get('tier')})
      show(null);set({...q})
    }catch(e){fail(e.message);show(null)}
  }
  const records=money||tab==='跟进进度'
  const groupTitle={'入金汇总':'币种','客户分布':q.dimension,'首次来源':'首次来源','多维转化':q.dimension,
    '业务转化':'业务类型','群组覆盖':'群组','群组入金明细':'来源群','跟进进度':'跟进状态','阶段流转':'变更日期','运营日报':'优先级'}[tab]
  const cols=data?.columns?.map((label,i)=>({label:!detail&&i===0?groupTitle:label,i})).filter(({i})=>
    detail ? identities||people||(!(i===5&&!records)&&!(i>=9&&!money)) :
    !(i===2||i===8||i===6&&tab==='入金汇总'||i===3&&tab!=='群组入金明细'||i>=6&&!money||i===1&&['客户分布','首次来源','入金汇总'].includes(tab)))
  const figure=i=>!detail&&[4,5,7].includes(i)?'figure':undefined
  const gotoRecord=r=>{
    if(tab==='跟进进度')return go('tasks',{taskId:+r[5],tab:'全部任务'})
    const kind=tab==='业务转化'?row?.label:people?q.metric:r[7]
    go('business',{entryId:+r[people?7:5],customerId:+r[0],tab:kind==='回表'?'报名':kind,reportEntry:grouped})
  }
  function cell(r,i){
    if(identities)return r[i]||'—'
    if(detail && (i===0||!people&&i===5) && r[i]==='0')return '—'
    if(!detail){
      if(i===0)return <button class="link" onClick={()=>drill(r)}>{r[i]}{byGroup&&+r[2]>0&&<small>#{r[2]}</small>}<ChevronRight/></button>
      if(i===4||i===5)return <button class="link" onClick={()=>drill(r,i===4)}>{r[i]}</button>
    } else {
      if(i===1&&+r[0])return <button class="link" onClick={()=>go('customers',{customerId:+r[0]})}>{r[1]}<ArrowUpRight/></button>
      if((!people&&i===5||grouped&&people&&i===7&&q.metric)&&+r[i])
        return <button class="link" onClick={()=>gotoRecord(r)}>
          {grouped&&(people?q.metric:r[7])==='报名'?'核对回表 ':''}#{r[i]}<ArrowUpRight/></button>
    }
    if(money&&r[i]&&(detail?!people&&i===10:i===7))return <strong>{moneyText(r[i])}</strong>
    return r[i]||'—'
  }
  return <Page navigation={<Tabs value={tab} items={reports} onChange={v=>{remember([]);set(reset(v))}}/>}
    class="reports" icon={ChartBars} title="数据分析" actions={<>
    {trail.length>0&&<button class="btn" onClick={back}><Undo/>返回{trail.at(-1).tab}</button>}
    <button class="btn" disabled={busy||pending||!data} onClick={save}><FileUp/>导出全部结果</button></>}>
    <div class="toolbar">
      {!detail&&<>
        {weekly&&<select aria-label="统计周数" value={q.weeks} onChange={e=>change({weeks:+e.currentTarget.value})}>
          {[4,8,12].map(n=><option value={n}>近 {n} 周</option>)}</select>}
        {['业务走势','业务转化'].includes(tab)&&select('业务类型','kind',['','跟票','报名','开户','入金'])}
        {['客户分布','多维转化'].includes(tab)&&select('分析维度','dimension',dimensions)}
        {!weekly&&tab!=='运营日报'&&<>
          <input aria-label="统计开始日期" type="date" value={q.from||''} onChange={e=>change({from:e.currentTarget.value})}/>
          <small>至</small><input aria-label="统计结束日期" type="date" value={q.to||''} onChange={e=>change({to:e.currentTarget.value})}/>
          {[7,30].map(days=><button type="button" key={days} class="link" onClick={()=>change({from:shiftDate(today(),1-days),to:today()})}>近 {days} 日</button>)}
        </>}
        {tab==='运营日报'&&<label>逾期提醒阈值　<select value={q.threshold||1} onChange={e=>{const threshold=+e.currentTarget.value;configure({threshold});change({threshold})}}>
          {[1,2,3,5,7,14,30].map(n=><option value={n}>{n} 天</option>)}</select></label>}
        {matrix&&<form class="group-search" onSubmit={e=>{
          e.preventDefault();change({groupQuery:groupText.trim()})
        }}>
          <SearchInput name="groupQuery" type="search" placeholder="群名、群标识或 #编号" aria-label="查找群组" maxLength={180} value={groupText} onInput={e=>editGroup(e.currentTarget.value)}/>
          <button class="btn">查群</button>
        </form>}
        <button class="btn" onClick={()=>show('filter')}><Sliders/>更多筛选</button>
        {Object.keys(names).map(k=>q[k]&&<button class="link" onClick={()=>change({[k]:''})}>{names[k]} · {q[k]} ×</button>)}
        <button class="link" onClick={()=>set(reset(tab))}>重置</button>
      </>}
      {identities&&<strong>待核对成员 · 共 {data?.total??'…'} 条</strong>}
      {detail&&q.groupTitle&&<span>{q.groupTitle}</span>}
      {detail&&(q.from||q.to)&&<small>{q.from||'最早'} 至 {q.to||'最新'}</small>}
      {detail&&!identities&&<><strong>{row?[...new Set([row.label,row.metric,row.currency].filter(Boolean))].join(' · '):[q.metric||'全部记录',q.currency].filter(Boolean).join(' · ')}</strong>
        <button class="btn" onClick={()=>change({people:!people})}>{people?'查看逐笔明细':q.byGroup?'按群和客户去重':'按客户去重'}</button>
        {!!(row?.gid||q.groupId)&&!q.historic&&<button class="btn" onClick={()=>go('groups',{tab:'members',groupId:row?.gid||q.groupId})}>打开群名册</button>}
      </>}
    </div>
    <p class="report-note">
      {byGroup&&!identities&&<>已过滤当前监控号<button class="link" onClick={()=>go('groups',{tab:'exclusions'})}>排除名单<ArrowUpRight/></button>及全局排除号码。</>}
      {identities?'仅显示当前监控号下有来源标识、尚未关联号码的进群记录。每群按标识取最早一条，不计入客户数或入金。':details[tab]}
    </p>
    {error&&<p role="alert" class="attention">{error}</p>}
    {busy&&!pending?<Empty>正在统计…</Empty>:data?.series?<Weekly series={data.series}
      choose={w=>dive({...q,tab:'业务转化',from:w.from,to:w.to})}/>:data?.rows&&<>
      {!detail&&!pending&&!grouped&&tab!=='运营日报'&&<ComparePeriod key={JSON.stringify([q,revision])} {...{q,data,dive}}/>}
      {!detail&&<section class="report-summary" inert={pending}>
        <div class="report-metrics">
          <button onClick={()=>drill(null,true)}><Users/><span>去重客户</span><strong>{data.summary.people}</strong></button>
          <button onClick={()=>drill(null)}><Notebook/><span>记录总数</span><strong>{data.summary.records}</strong></button>
          {money&&<div><Calendar/><span>已核实币种</span><strong>{data.summary.currencies}</strong></div>}
        </div>
        {matrix?<div class="report-guide"><strong>{data.summary.groups} 个群组</strong>
          <span>点人数查客户，点金额查原单。各行合计包含跨群重复接粉。</span>
          <span>待核对标识不计入客户或业绩。</span></div>:
          !!data.rows.length&&<SeriesSummary data={data} drill={drill} title={groupTitle}/>}
      </section>}
      {data.metrics&&<div class="report-people" inert={pending}>
        <span>按业务去重</span>
        {metrics.map(metric=><button disabled={!data.metrics[metric]} class="link"
          onClick={()=>dive({...q,detail:true,people:true,metric,offset:0,scroll:0})}>
          {metric} <b>{data.metrics[metric]||0}</b> 人</button>)}
        {data.pendingCount!=null&&<button class="link" disabled={!data.pendingCount}
          onClick={()=>dive({...q,detail:true,identities:true,offset:0,scroll:0})}>待核对成员 <b>{data.pendingCount}</b> 条</button>}
      </div>}
      {tab==='多维转化'&&!detail&&data.metrics&&<ConversionFunnel key={JSON.stringify([q,revision])} q={q} metrics={data.metrics} go={go}/>}
      {data.rows.length?matrix?<GroupTable {...{q,data,dive,show,go,scroll,pending}}/>:<div class={'module-table'+(grouped&&detail&&!identities?' report-order':'')} ref={scroll}>
        <table><thead><tr>{cols.map(({label,i})=><th class={figure(i)}>{label}</th>)}<th>操作</th></tr></thead>
        <tbody>{data.rows.map(r=><tr>{cols.map(({i})=><td class={figure(i)}>{cell(r,i)}</td>)}
          <td><div class="row-actions">{identities?<button class="btn" onClick={()=>go('groups',{groupId:+r[1],tab:'identity',eventId:+r[6]})}>前往核对</button>:
            detail?+r[0]>0?<button class="btn" onClick={()=>go('tasks',{customerId:+r[0]})}>安排跟进</button>:'—':
            byGroup&&+r[2]?<button class="btn" onClick={()=>go('groups',{tab:'members',groupId:+r[2]})}>查看群</button>:
            <button class="btn" onClick={()=>drill(r)}>看明细</button>}</div></td>
        </tr>)}</tbody></table>
      </div>:<Empty>此范围内暂无记录</Empty>}
      <Pager pending={pending} offset={offset} total={data.total} limit={60} onChange={offset=>change({offset})}/>
    </>}
    {panel==='filter'?<Filter value={q} close={()=>show(null)} apply={v=>{change(v);show(null)}}/>:
      panel&&<Modal title={'群组梯队 · '+panel.name} close={()=>show(null)}>
        <form onSubmit={updateTier}><p>#{panel.id} {panel.key}　{panel.channel}</p>
          <label class="field">梯队名称<input name="tier" defaultValue={panel.tier} maxLength={48} placeholder="留空清除梯队"/></label>
          <div class="form-actions"><button class="btn primary">保存</button></div></form></Modal>}
  </Page>
}
