import {useLayoutEffect,useMemo,useRef,useState} from 'preact/hooks'
import {ArrowDown,ArrowRight,ArrowUp,CalendarCheck,ChartBars,Check,ChevronDown,Columns,EyeSlash,
  Float,Languages,Layout,Message,Messages,Monitor,Plus,Radio,Robot,RotateCcw,Sliders,Undo,User,X} from './icons.js'
import Grip from '~icons/tabler/grip-vertical'
import {chromeRoles as roles} from './web-sessions.js'
import {clamp,customerFields,fonts,layoutRole,loadGroup,modes,moveWidget,normalizeLayout,presetLimit,
  ranges,saveGroup,shortcuts,widgets} from './chrome-layout-model.js'
import './chrome-layout.css'

const icons={customer:User,followup:CalendarCheck,ai:Robot,translate:Languages,phrases:Messages,
  status:Radio,shortcuts:Layout,stats:ChartBars,split:Columns,pure:Message,float:Float,second:Monitor}
const labels={leftWidth:'账号栏宽度',rightWidth:'工具栏宽度',fontSize:'字号',radius:'圆角',padding:'间距'}
const modeHints={split:'将 Chrome 排在两栏之间',pure:'最大化 Chrome',float:'自由移动 Chrome 窗口',second:'在另一台显示器上打开 Chrome'}
const sides={left:'左栏',right:'右栏'}
const other=side=>side==='left'?'right':'left'
const fontsCSS={system:'inherit',yahei:'"Microsoft YaHei UI", "Microsoft YaHei", sans-serif',song:'SimSun, serif'}
const colors=['#4b50db','#007d70','#1b6cb8','#b5456d','#985315']

function layoutStyle(layout){
  const style={fontFamily:fontsCSS[layout.font]}
  for(const key of Object.keys(ranges))style['--cwl-'+key]=layout[key]+'px'
  if(layout.accent)style['--cwl-color']=layout.accent
  return style
}

function Views({value,choose,disabled}){
  return <div class="cwl-views" role="group" aria-label="聊天窗口排列">
    {Object.entries(modes).map(([key,title])=>{
      const Icon=icons[key]
      return <button key={key} title={modeHints[key]} aria-label={title} aria-pressed={key===value}
        disabled={disabled} onClick={()=>choose(key)}><Icon/><span>{title}</span></button>
    })}
  </div>
}

function Preview({layout}){
  const {mode,left,right,leftWidth,rightWidth}=layout
  const rail=items=><div>{items.map(id=>{
    const Icon=icons[id]
    return <i key={id}><Icon/></i>
  })}</div>
  return <div class="cwl-preview" data-mode={mode}>
    <div class="cwl-screen" aria-hidden="true" style={{'--left':Math.round(leftWidth/14)+'%','--right':right.length?Math.round(rightWidth/14)+'%':'0%'}}>
      <div class="cwl-illustration">
        <aside><b/><b/><b/>{rail(left)}</aside>
        <aside>{rail(right)}</aside>
      </div>
      <div class="cwl-chat"><Messages/>Chrome</div>
    </div>
    <small>{modeHints[mode]}</small>
  </div>
}

function Divider({side,width,resize,disabled}){
  const drag=useRef()
  const prop=side+'Width',direction=side==='left'?1:-1
  const [min,max]=ranges[prop]
  function start(e){
    if(disabled||e.button!==0)return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current={x:e.clientX,value:width,original:e.currentTarget.parentElement.style.getPropertyValue('--cwl-'+prop)}
  }
  function move(e){
    const state=drag.current
    if(!state)return
    state.value=clamp(prop,width+direction*(e.clientX-state.x))
    e.currentTarget.parentElement.style.setProperty('--cwl-'+prop,state.value+'px')
  }
  function finish(e){
    const state=drag.current
    drag.current=null
    if(!state)return
    e.currentTarget.parentElement.style.setProperty('--cwl-'+prop,state.original)
    if(state.value!==width)resize(prop,state.value)
  }
  return <button class="cwl-divider" role="separator" aria-orientation="vertical" aria-label={labels[prop]}
    disabled={disabled} aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
    onPointerDown={start} onPointerMove={move} onPointerCancel={()=>{if(drag.current)drag.current.value=width}}
    onLostPointerCapture={finish} title="拖动或使用左右方向键调整宽度"
    onKeyDown={e=>{
      if(!['ArrowLeft','ArrowRight'].includes(e.key))return
      e.preventDefault()
      resize(prop,clamp(prop,width+direction*(e.key==='ArrowLeft'?-10:10)))
    }}/>
}

function Widget({id,children}){
  const Icon=icons[id]
  const [folded,fold]=useState(false)
  return <section class="cwl-widget" data-widget={id}>
    <button class="cwl-title" aria-expanded={!folded} onClick={()=>fold(!folded)}>
      <Icon/><strong>{widgets[id]}</strong><ChevronDown/>
    </button>
    <div class="cwl-widget-body" hidden={folded}>{children}</div>
  </section>
}

function Choices({title,choices,values,onChange}){
  return <fieldset class="cwl-choices"><legend>{title}</legend>
    {Object.entries(choices).map(([id,label])=><label key={id}>
      <input type="checkbox" checked={values.includes(id)}
        onChange={e=>onChange(e.currentTarget.checked?[...values,id]:values.filter(k=>k!==id))}/>{label}
    </label>)}
  </fieldset>
}

function Appearance({layout,patch}){
  return <>
    <label class="cwl-setting">字体<select class="control" value={layout.font} onChange={e=>patch({font:e.currentTarget.value})}>
      {Object.entries(fonts).map(([id,text])=><option key={id} value={id}>{text}</option>)}
    </select></label>
    <div class="cwl-colors">
      {colors.map(color=><button key={color} style={{background:color}} title={color} aria-label={'强调色 '+color}
        aria-pressed={layout.accent===color} onClick={()=>patch({accent:color})}/>)}
      <input type="color" aria-label="自定义强调色" title="自定义强调色" value={layout.accent||colors[0]}
        onChange={e=>patch({accent:e.currentTarget.value})}/>
      <button class="link" onClick={()=>patch({accent:''})}>跟随主题</button>
    </div>
    {Object.entries(ranges).map(([key,[min,max]])=><label class="cwl-setting" key={key}>
      {labels[key]}<input type="range" min={min} max={max} value={layout[key]}
        onInput={e=>patch({[key]:Number(e.currentTarget.value)})}/><output>{layout[key]} px</output>
    </label>)}
    <small>外观仅应用于业务面板，WhatsApp 保留官方样式。</small>
  </>
}

function Presets({draft,update}){
  const [name,setName]=useState('')
  const {presets,current}=draft
  const trimmed=name.trim()
  const exists=presets.some(p=>p.name===trimmed)
  function copy(){
    if(!trimmed||(!exists&&presets.length>=presetLimit))return
    update({...draft,presets:[{name:trimmed,layout:current},...presets.filter(p=>p.name!==trimmed)]})
    setName('')
  }
  return <>
    <small>在本机为当前岗位保存最多 {presetLimit} 套布局。修改后请点「保存布局」。</small>
    <div class="cwl-row">
      <input class="control" aria-label="新布局名称" placeholder="输入预设名称" value={name} maxLength={24}
        onInput={e=>setName(e.currentTarget.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.isComposing)copy()}}/>
      <button class="btn" disabled={!trimmed||(!exists&&presets.length>=presetLimit)} onClick={copy}>
        {exists?'更新同名预设':'复制当前布局'}
      </button>
    </div>
    {presets.map(p=><div key={p.name} class="cwl-row">
      <strong>{p.name}</strong>
      <button class="btn" onClick={()=>update({...draft,current:p.layout})}>应用</button>
      <button class="icon" aria-label={'移除预设 '+p.name} onClick={()=>update({...draft,presets:presets.filter(v=>v!==p)})}><X/></button>
    </div>)}
  </>
}

// No live customer or account data in the drag surface. Keyboard users have
// the same four actions on every card, including moving to the opposite side.
function Arrange({layout,patch,side,drag}){
  const items=layout[side]
  const move=(id,target,index)=>patch(moveWidget(layout,id,target,index))
  function drop(e,index){
    e.preventDefault()
    e.stopPropagation()
    if(drag.current)move(drag.current,side,index)
    drag.current=null
  }
  const over=e=>{if(drag.current)e.preventDefault()}
  return <div class="cwl-arrange" onDrop={e=>drop(e)} onDragOver={over}>
    <header><strong>{sides[side]}</strong><small>{layout[side+'Width']} px</small></header>
    {side==='left'&&<div class="cwl-fixed">账号列表 <small>固定</small></div>}
    {items.map((id,i)=>{
      const Icon=icons[id],name=widgets[id]
      return <article key={id} class="cwl-widget" draggable onDragStart={e=>{
        drag.current=id
        e.dataTransfer.effectAllowed='move'
        e.dataTransfer.setData('application/nexus-widget',id)
      }} onDragEnd={()=>{drag.current=null}} onDragOver={over} onDrop={e=>drop(e,i)}>
        <div class="cwl-title"><Icon/><strong>{name}</strong><Grip/></div>
        <div class="cwl-controls">
          <button class="icon" title="上移" aria-label={'上移'+name} disabled={i===0} onClick={()=>move(id,side,i-1)}><ArrowUp/></button>
          <button class="icon" title="下移" aria-label={'下移'+name} disabled={i===items.length-1} onClick={()=>move(id,side,i+1)}><ArrowDown/></button>
          <button class="icon" title={'移至'+sides[other(side)]} aria-label={name+'移至'+sides[other(side)]}
            onClick={()=>move(id,other(side))}><ArrowRight style={{transform:side==='right'?'rotate(180deg)':''}}/></button>
          <button class="icon" title="隐藏组件" aria-label={'隐藏'+name} onClick={()=>move(id,null)}><EyeSlash/></button>
        </div>
      </article>
    })}
    <div class="cwl-target">拖放组件到{sides[side]}</div>
  </div>
}

function Editor({role,initial,save,cancel,busy}){
  const [history,setHistory]=useState([initial])
  const [tab,setTab]=useState('组件')
  const drag=useRef()
  const draft=history.at(-1),layout=draft.current
  const update=next=>setHistory([...history.slice(-50),next])
  const patch=change=>update({...draft,current:{...layout,...change}})
  const resize=(key,value)=>patch({[key]:value})
  const hidden=Object.keys(widgets).filter(id=>!layout.left.includes(id)&&!layout.right.includes(id))
  return <div class="cwl-editor" inert={busy} onKeyDown={e=>{if(e.key==='Escape'&&!e.isComposing)cancel()}}>
    <header class="cwl-top">
      <strong>{roles[role]} · 编辑布局</strong>
      <button class="link" disabled={history.length===1} onClick={()=>setHistory(history.slice(0,-1))}><Undo/>撤销</button>
      <button class="link" onClick={()=>update({...draft,current:normalizeLayout(null,role)})}><RotateCcw/>恢复默认</button>
      <button class="btn" onClick={cancel}>取消</button>
      <button class="btn primary" onClick={()=>save(draft)}><Check/>保存布局</button>
    </header>
    <div class="cwl-editor-body">
      <div class="cwl-canvas" style={layoutStyle(layout)}>
        <Arrange {...{layout,side:'left',patch,drag}}/>
        <Divider side="left" width={layout.leftWidth} resize={resize}/>
        <section class="cwl-inspector">
          <div class="cwl-views" role="group" aria-label="布局设置">
            {['组件','字段','外观','预设'].map(name=><button key={name} aria-pressed={name===tab} onClick={()=>setTab(name)}>{name}</button>)}
          </div>
          {tab==='组件'&&<>
            <Preview layout={layout}/>
            <Views value={layout.mode} choose={mode=>patch({mode})}/>
            <small>拖动卡片调整顺序和位置。在「外观」中调节栏宽。</small>
            <strong>可添加组件</strong>
            {!hidden.length&&<small>已显示所有组件。点击卡片上的隐藏按钮后可在这里找回。</small>}
            {hidden.map(id=><div class="cwl-row" key={id}>
              <span>{widgets[id]}</span>
              {Object.keys(sides).map(side=><button class="btn" aria-label={widgets[id]+'添加到'+sides[side]} key={side}
                onClick={()=>patch(moveWidget(layout,id,side))}><Plus/>{sides[side]}</button>)}
            </div>)}
          </>}
          {tab==='字段'&&<>
            <Choices title="客户资料字段" choices={customerFields} values={layout.fields} onChange={fields=>patch({fields})}/>
            <Choices title="常用操作按钮" choices={shortcuts} values={layout.actions} onChange={actions=>patch({actions})}/>
          </>}
          {tab==='外观'&&<Appearance {...{layout,patch}}/>}
          {tab==='预设'&&<Presets {...{draft,update}}/>}
        </section>
        <Divider side="right" width={layout.rightWidth} resize={resize}/>
        <Arrange {...{layout,side:'right',patch,drag}}/>
      </div>
    </div>
  </div>
}

export function ChromeLayout({role,options,configure,lead,accounts,connected,selected,renderCenter,renderWidget}){
  role=layoutRole(role)
  const saved=options.chromeLayouts
  const group=useMemo(()=>loadGroup(saved,role),[saved,role])
  const layout=group.current
  const [edit,start]=useState(null)
  const [busy,setBusy]=useState(false)
  const [error,warn]=useState('')
  const [showTools,toggle]=useState(null)
  const [width,setWidth]=useState(0)
  const host=useRef()
  useLayoutEffect(()=>{
    setWidth(host.current.clientWidth)
    const observer=new ResizeObserver(([entry])=>setWidth(entry.contentRect.width))
    observer.observe(host.current)
    return ()=>observer.disconnect()
  },[])
  useLayoutEffect(()=>{start(null);toggle(null);warn('')},[role])
  const editing=edit?.role===role
  const pure=layout.mode==='pure'&&!!(connected??selected)
  const compact=width<layout.leftWidth+layout.rightWidth+(layout.mode==='split'?630:280)
  const tools=!pure&&layout.right.length>0&&(showTools??!compact)
  const overlay=tools&&compact
  // A compact tool pane takes the native window's place. Changing accounts
  // must reveal the newly selected chat even within the same role.
  useLayoutEffect(()=>{if(compact)toggle(null)},[selected?.code,selected?.generation])
  const cancel=()=>{start(null);warn('')}
  async function save(next){
    if(busy)return
    if(editing&&JSON.stringify(edit.group)!==JSON.stringify(group))return warn('布局已在其他窗口更新。请取消后重新编辑。')
    setBusy(true)
    try{
      if(!await configure({chromeLayouts:saveGroup(saved,role,next)}))return warn('未能保存布局，请重试。')
      if(editing)toggle(null)
      cancel()
    }catch(e){warn(e.message)}
    finally{setBusy(false)}
  }
  const patch=changes=>save({...group,current:{...layout,...changes}})
  const resize=(key,value)=>patch({[key]:value})
  function cards(side){
    const ids=layout[side]
    const available=ids.filter(id=>(connected??selected)||id==='shortcuts'||id==='stats')
    return <>
      {available.length<ids.length&&side===(tools?'right':'left')&&<div class="cwl-welcome">
        <User/><strong>客户工具</strong>
        <small>选中账号后，可手动查询客户，或开启客户联动，按聊天中可见的完整号码匹配档案。</small>
      </div>}
      {available.map(id=><Widget key={id} id={id}>{renderWidget(id,layout)}</Widget>)}
    </>
  }
  return <section class="cwl" ref={host} aria-label="Chrome 聊天工作空间">
    {error&&<p class="cwl-error" role="alert">{error}</p>}
    {editing&&<Editor role={role} initial={edit.group} {...{busy,save,cancel}}/>}
    <div class="cwl-work" hidden={editing}>
      <header class="cwl-top">
        <div class="cwl-lead">{lead}</div>
        <Views value={layout.mode} choose={mode=>patch({mode})} disabled={busy}/>
        {!pure&&!!layout.right.length&&<button class="btn" aria-label="客户工具栏" aria-expanded={tools}
          title={overlay?'收起工具，回到聊天':tools?'收起工具':'展开工具'} onClick={()=>toggle(!tools)}>
          <Sliders/><span>{tools?'收起工具':'展开工具'}</span>
        </button>}
        <button class="btn" aria-label="编辑布局" title="编辑布局" disabled={busy} onClick={()=>{warn('');start({role,group})}}>
          <Layout/><span>编辑布局</span>
        </button>
      </header>
      <div class="cwl-surface" data-color={!!layout.accent} style={layoutStyle(layout)}>
        <div class="cwl-canvas" data-pure={pure} data-tools={tools} data-overlay={overlay}>
          <aside class="cwl-left" hidden={pure}>
            <div class="cwl-accounts">{accounts}</div>
            {!!layout.left.length&&<div class="cwl-stack">{cards('left')}</div>}
          </aside>
          {!pure&&<Divider side="left" width={layout.leftWidth} resize={resize} disabled={busy}/>}
          <div class="cwl-center" hidden={overlay}>{renderCenter({mode:layout.mode,editing:editing||overlay})}</div>
          {tools&&!overlay&&<Divider side="right" width={layout.rightWidth} resize={resize} disabled={busy}/>}
          <aside class="cwl-stack cwl-right" hidden={!tools}>{cards('right')}</aside>
        </div>
      </div>
    </div>
  </section>
}
