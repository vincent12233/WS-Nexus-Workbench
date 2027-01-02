// The marks that WhatsApp itself draws: *bold*, _italic_, ~struck~, `code`, ```block```,
// lists and quotes. Only the display changes. The stored text, a copy and a send keep every mark.
const word=/[\p{L}\p{N}]/u
const styles={'*':'bold','_':'italic','~':'strike'}
const before=(text,at)=>at>0&&word.test(codeBefore(text,at))
const codeBefore=(text,at)=>/[\uDC00-\uDFFF]/.test(text[at-1])?text.slice(Math.max(0,at-2),at):text[at-1]
const after=(text,at)=>at<text.length&&word.test(String.fromCodePoint(text.codePointAt(at)))
const address=/(?:https?:\/\/|www\.)[^\s<>"'`\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65\u2018-\u201f]+/iy

// Only an ordinary web address. Anything else stays text.
export function webLink(written){
  // Chinese follows an address without a space. It is not part of a name that is already complete.
  let text=/^(?:https?:\/\/)?[a-z\d.-]+\.[a-z]{2,}(?=\p{Script=Han})/iu.exec(written)?.[0]||written
  for(;;){
    const last=text.at(-1)
    if(!last||!/[.,!?;:*_~)\]}]/.test(last))break
    if(last===')'&&text.split('(').length>=text.split(')').length)break
    text=text.slice(0,-1)
  }
  if(!text||text.length>2048)return null
  try{
    const url=new URL(/^www\./i.test(text)?'https://'+text:text)
    if(!/^https?:$/.test(url.protocol)||url.username||url.password||!/^[^.]+(\.[^.]+)+\.?$/.test(url.hostname)&&!url.hostname.startsWith('['))return null
    // Letters from another alphabet can imitate a known name, so show what is really opened.
    const disguised=/(^|\.)xn--/.test(url.hostname)
    // The core applies the same rule to the saved text before it opens anything.
    const opens=!disguised&&/^([a-z\d]([a-z\d-]*[a-z\d])?\.)+[a-z][a-z\d-]*[a-z\d]$/.test(url.hostname)&&
      !/\.(local|localhost|internal|lan|home|arpa)$/.test(url.hostname)
    return {text,href:url.href,host:url.hostname,disguised,opens}
  }catch{return null}
}

function inline(text,marks='*_~'){
  const nodes=[],none={}
  let plain=0,i=0
  function put(node,end){
    if(i>plain)nodes.push(text.slice(plain,i))
    nodes.push(node)
    plain=i=end
  }
  while(i<text.length){
    const ch=text[i]
    if(ch==='`'){
      const end=text.indexOf('`',i+1)
      if(end>i+1&&text.slice(i+1,end).trim()){put({type:'code',text:text.slice(i+1,end)},end+1);continue}
    }else if((ch==='h'||ch==='H'||ch==='w'||ch==='W')&&!/[A-Za-z0-9]/.test(text[i-1]||'')){
      address.lastIndex=i
      const link=webLink(address.exec(text)?.[0]||'')
      if(link){put({type:'link',...link},i+link.text.length);continue}
    }else if(marks.includes(ch)&&!none[ch]&&!before(text,i)&&text[i+1]!==ch&&/\S/.test(text[i+1]||' ')){
      let end=i+1
      do end=text.indexOf(ch,end+1)
      while(end>0&&(/\s/.test(text[end-1])||text[end-1]===ch||text[end+1]===ch||after(text,end+1)))
      // Whether a mark can close depends on its own neighbours, so one failed search is enough.
      if(end<0)none[ch]=true
      else{put({type:styles[ch],nodes:inline(text.slice(i+1,end),marks.replace(ch,''))},end+1);continue}
    }
    i++
  }
  if(plain<text.length)nodes.push(text.slice(plain))
  return nodes
}

/** Blocks of a message, or null when it is ordinary text that needs no special drawing. */
export function formatMessage(text){
  if(!/[*_~`]|https?:|www\.|^(?:>|- |\d+\. )/im.test(text))return null
  const lines=[[]]
  text.split(/```((?:(?!```)[\s\S])*\S(?:(?!```)[\s\S])*)```/).forEach((part,index)=>{
    if(index%2)return lines.at(-1).push({type:'code',text:part.replace(/^\n|\n$/g,'')})
    part.split('\n').forEach((line,n)=>{
      if(n)lines.push([])
      if(line)lines.at(-1).push(line)
    })
  })
  const blocks=[]
  let special=false
  for(const line of lines){
    let type='text',mark=''
    const start=typeof line[0]==='string'?/^(?:(>) ?|([*-]) (?=\S)|(\d{1,3}\.) (?=\S))/.exec(line[0]):null
    if(start&&(line[0].length>start[0].length||line.length>1)){
      type=start[1]?'quote':'item'
      mark=start[2]?'•':start[3]||''
      line[0]=line[0].slice(start[0].length)
    }
    const nodes=line.flatMap(part=>typeof part==='string'?inline(part):part)
    if(type!=='text'||nodes.some(node=>typeof node!=='string'))special=true
    const last=blocks.at(-1)
    if(type!=='item'&&last?.type===type)last.nodes.push('\n',...nodes)
    else blocks.push({type,...mark&&{mark},nodes})
  }
  return special?blocks:null
}

export function textParts(nodes){
  return nodes.flatMap(node=>typeof node==='string'?[node]:node.nodes?textParts(node.nodes):[node.text])
}

/** One line for a quote or a list preview, without the marks. */
export function plainMessage(text){
  const blocks=formatMessage(text)
  return blocks?blocks.map(b=>(b.mark?b.mark+' ':'')+textParts(b.nodes).join('')).join('\n'):text
}

/** Marks around the selected draft text, or null if there is nothing to mark. */
export function wrapSelection(value,start,end,mark){
  const raw=value.slice(start,end),inner=raw.trim()
  if(!inner||inner.includes('\n'))return null
  const from=start+raw.indexOf(inner)
  // The same keys take the marks away again.
  if(inner.length>mark.length*2&&inner.startsWith(mark)&&inner.endsWith(mark))
    return {start:from,end:from+inner.length,text:inner.slice(mark.length,-mark.length)}
  return {start:from,end:from+inner.length,text:mark+inner+mark}
}
