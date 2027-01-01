// Chromium records Opus in WebM. WhatsApp voice notes are Opus in Ogg, and phones may not
// play anything else. Move the packets to the other container without encoding them again.

const masters=new Set([0x18538067,0x1F43B675,0x1654AE6B,0xAE,0xA0])
const broken=()=>new Error('invalid recording')

function webmPackets(data){
  const packets=[]
  let head=null,at=0
  const number=marked=>{
    const first=data[at]
    if(!first)throw broken()
    const length=Math.clz32(first)-23
    if(at+length>data.length)throw broken()
    let value=marked?first:first&(0xff>>length),unknown=!marked&&value===0xff>>length
    for(let i=1;i<length;i++){value=value*256+data[at+i];unknown&&=data[at+i]===0xff}
    at+=length
    return unknown?Infinity:value
  }
  while(at<data.length){
    const id=number(true),size=number(false)
    // A live recording leaves the size of its segment and clusters open. Walk through them.
    if(masters.has(id))continue
    const end=at+size
    // A recording stopped mid-block keeps everything before it.
    if(!(end<=data.length)){if(packets.length)break;throw broken()}
    if(id===0x63A2)head=data.slice(at,end)
    else if(id===0xA3||id===0xA1){
      number(false)
      if(data[at+2]&6||at+3>=end)throw broken()
      packets.push(data.subarray(at+3,end))
    }
    at=end
  }
  if(!packets.length||!head||String.fromCharCode(...head.subarray(0,8))!=='OpusHead')throw broken()
  return {head,packets}
}

// Samples at 48 kHz, from the first bytes of an Opus packet.
function duration(packet){
  const config=packet[0]>>3,code=packet[0]&3
  const frame=config<12?[480,960,1920,2880][config&3]:config<16?[480,960][config&1]:[120,240,480,960][config&3]
  return frame*(code===0?1:code<3?2:packet[1]&63)
}

const table=Uint32Array.from({length:256},(_,i)=>{
  let n=i<<24
  for(let bit=0;bit<8;bit++)n=n<<1^(n<0?0x04c11db7:0)
  return n
})
function page(packets,{flags,granule,serial,index}){
  const lacing=packets.flatMap(p=>[...Array(Math.floor(p.length/255)).fill(255),p.length%255])
  const bytes=new Uint8Array(27+lacing.length+packets.reduce((n,p)=>n+p.length,0)),view=new DataView(bytes.buffer)
  bytes.set([0x4f,0x67,0x67,0x53,0,flags])
  view.setBigUint64(6,BigInt(granule),true)
  view.setUint32(14,serial,true);view.setUint32(18,index,true)
  bytes[26]=lacing.length
  bytes.set(lacing,27)
  let at=27+lacing.length
  for(const packet of packets){bytes.set(packet,at);at+=packet.length}
  let sum=0
  for(const byte of bytes)sum=sum<<8^table[sum>>>24^byte]
  view.setUint32(22,sum>>>0,true)
  return bytes
}

/** @returns {{bytes:Uint8Array,seconds:number}} */
export function oggVoice(webm,serial=crypto.getRandomValues(new Uint32Array(1))[0]){
  const {head,packets}=webmPackets(webm)
  const text=new TextEncoder(),vendor=text.encode('WS Nexus')
  const tags=new Uint8Array(8+4+vendor.length+4)
  tags.set(text.encode('OpusTags'));new DataView(tags.buffer).setUint32(8,vendor.length,true);tags.set(vendor,12)
  const pages=[page([head],{flags:2,granule:0,serial,index:0}),page([tags],{flags:0,granule:0,serial,index:1})]
  let group=[],segments=0,granule=0
  const flush=last=>{
    pages.push(page(group,{flags:last?4:0,granule,serial,index:pages.length}))
    group=[];segments=0
  }
  for(const packet of packets){
    const needs=Math.floor(packet.length/255)+1
    if(needs>255)throw broken()
    if(group.length>=50||segments+needs>255)flush(false)
    group.push(packet);segments+=needs;granule+=duration(packet)
  }
  flush(true)
  const bytes=new Uint8Array(pages.reduce((n,p)=>n+p.length,0))
  let at=0
  for(const part of pages){bytes.set(part,at);at+=part.length}
  return {bytes,seconds:granule/48000}
}
