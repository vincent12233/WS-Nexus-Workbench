// Local, deterministic comparison of a source and its translation. It never blocks a reviewed
// result and never contacts a service. Unknown notations are reported for a person to check.
const zeros=[0x660,0x6F0,0x7C0,0x966,0x9E6,0xA66,0xAE6,0xB66,0xBE6,0xC66,0xCE6,0xD66,0xDE6,0xE50,0xED0,0xF20,0x1040,0x17E0,0x1810,0xFF10]
const plain=text=>text.normalize('NFC').replace(/\p{Nd}/gu,char=>{
  const code=char.codePointAt(0)
  const zero=zeros.find(start=>code>=start&&code<start+10)
  return zero?String(code-zero):char
}).replace(/٬/g,',').replace(/٫/g,'.')

// These units change the written digits without changing the amount.
const scales=[
  [/^\s*(?:万亿|兆)/,1e12],[/^\s*(?:亿|億)/,1e8],[/^\s*(?:万|萬|만)/,1e4],[/^\s*千/,1e3],
  [/^\s*(?:lakhs?|lacs?)\b/i,1e5],[/^\s*लाख/,1e5],[/^\s*crores?\b/i,1e7],[/^\s*करोड़/u,1e7],
  [/^\s*(?:billions?|bn)\b/i,1e9],[/^\s*(?:millions?|mn|millones|milhões|juta)\b/i,1e6],[/^\s*triệu/i,1e6],
  [/^\s*(?:thousands?|k|ribu)\b/i,1e3],[/^\s*हज़?ार/,1e3],[/^\s*(?:nghìn|ngàn)/i,1e3]
].map(([pattern,scale])=>[new RegExp(pattern.source.normalize('NFC'),pattern.flags),scale])
const words=['零 zero','一 one jan january','两 二 two feb february','三 three mar march','四 four apr april','五 five may',
  '六 six jun june','七 seven jul july','八 eight aug august','九 nine sep sept september','十 ten oct october',
  '十一 eleven nov november','十二 twelve dec december'].map(row=>row.split(' '))

function readings(text,tail){
  const scale=scales.find(([pattern])=>pattern.test(tail))?.[1]||1
  const list=[]
  // 1,000 and 1.000 are both used for one thousand. Keep each valid reading.
  if(/^\d+(?:\.\d+)?$/.test(text)||/^\d{1,3}(?:,\d{2,3})*,\d{3}(?:\.\d+)?$/.test(text))list.push(text.replace(/,/g,''))
  if(/^\d+,\d+$/.test(text)||/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(text))list.push(text.replace(/\./g,'').replace(',','.'))
  if(!list.length)return [text]
  return list.map(value=>value.replace(/\D/g,'').length>15?value:String(Number((Number(value)*scale).toPrecision(15))))
}

const linkPattern=/(?:https?:\/\/|www\.)[\x21-\x7e]+/gi
const mailPattern=/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
function parts(value){
  let text=plain(value)
  const links=[]
  for(const pattern of [linkPattern,mailPattern]){
    if(pattern===mailPattern&&!text.includes('@'))continue
    text=text.replace(pattern,found=>{links.push(found.replace(/[.,;:!?)\]}'"]+$/,''));return ' '})
  }
  const numbers=Array.from(text.matchAll(/\d+(?:[.,]\d+)*/g),match=>({text:match[0],
    values:readings(match[0],text.slice(match.index+match[0].length))}))
  return {text:text.toLowerCase(),links,numbers}
}
const spelled=(number,text)=>number.values.some(value=>words[value]?.some(word=>/[a-z]/.test(word)?
  new RegExp('(?<![a-z])'+word+'(?![a-z])').test(text):text.includes(word)))
const unique=items=>Array.from(new Set(items))

function unmatched(source,target){
  // Keep the earliest unused position at the end of each stack. An ambiguous
  // amount can be indexed twice, but both readings share one consumed flag.
  const positions=new Map(),used=new Set()
  for(let i=target.length-1;i>=0;i--){
    for(const value of target[i].values){
      if(!positions.has(value))positions.set(value,[])
      positions.get(value).push(i)
    }
  }
  const missing=source.filter(number=>{
    let first=target.length
    for(const value of number.values){
      const stack=positions.get(value)
      if(!stack)continue
      while(stack.length&&used.has(stack.at(-1)))stack.pop()
      if(stack.length)first=Math.min(first,stack.at(-1))
    }
    if(first===target.length)return true
    used.add(first)
    return false
  })
  return [missing,target.filter((_,i)=>!used.has(i))]
}

export function translationIssues(source,translation){
  if(!source?.trim()||!translation?.trim())return []
  const from=parts(source),to=parts(translation)
  const issues=[]
  const lost=unique(from.links.filter(link=>!to.links.includes(link)))
  const added=unique(to.links.filter(link=>!from.links.includes(link)))
  if(lost.length)issues.push('译文缺少链接或邮箱 '+lost.join('、'))
  if(added.length)issues.push('译文多出链接或邮箱 '+added.join('、'))
  const [missing,rest]=unmatched(from.numbers,to.numbers)
  // Phone and card numbers may only be spaced differently.
  const digits=list=>list.map(number=>number.text.replace(/\D/g,'')).join('')
  if(missing.length&&digits(missing).length>6&&digits(missing)===digits(rest))return issues
  const unexplained=(numbers,text)=>{
    const seen=new Map()
    return unique(numbers.filter(number=>{
      const key=number.values.join('|')
      if(!seen.has(key))seen.set(key,spelled(number,text))
      return !seen.get(key)
    }).map(n=>n.text))
  }
  const absent=unexplained(missing,to.text),extra=unexplained(rest,from.text)
  if(absent.length)issues.push('原文数字未在译文中找到 '+absent.join('、'))
  if(extra.length)issues.push('译文多出数字 '+extra.join('、'))
  return issues
}
