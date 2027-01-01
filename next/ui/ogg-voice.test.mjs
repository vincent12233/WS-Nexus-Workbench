import test from 'node:test'
import assert from 'node:assert/strict'
import {oggVoice} from './ogg-voice.mjs'

const text=s=>[...Buffer.from(s)]
const head=[...text('OpusHead'),1,1,0x38,1,0x80,0xbb,0,0,0,0,0]
const element=(id,body,size=[0x40|body.length>>8,body.length&255])=>[...id,...size,...body]
const open=[1,255,255,255,255,255,255,255]
const block=(body,flags=0x80)=>element([0xa3],[0x81,0,0,flags,...body])
const webm=(blocks,codec=head)=>Uint8Array.from([
  ...element([0x1a,0x45,0xdf,0xa3],[0x42,0x86,0x81,1]),0x18,0x53,0x80,0x67,...open,
  ...element([0x16,0x54,0xae,0x6b],element([0xae],element([0x63,0xa2],codec))),
  0x1f,0x43,0xb6,0x75,...open,...element([0xe7],[0]),...blocks.flat()])

function pages(bytes){
  const result=[],view=new DataView(bytes.buffer)
  for(let at=0;at<bytes.length;){
    assert.equal(Buffer.from(bytes.subarray(at,at+4)).toString(),'OggS')
    const lacing=[...bytes.subarray(at+27,at+27+bytes[at+26])],start=at+27+lacing.length
    const length=lacing.reduce((a,b)=>a+b,0),packets=[]
    let from=start,size=0
    for(const n of lacing){size+=n;if(n<255){packets.push(bytes.subarray(from,from+size));from+=size;size=0}}
    let sum=0
    for(let i=at;i<start+length;i++){
      sum=(sum^(i>=at+22&&i<at+26?0:bytes[i])<<24)>>>0
      for(let bit=0;bit<8;bit++)sum=(sum&0x80000000?sum<<1^0x04c11db7:sum<<1)>>>0
    }
    assert.equal(view.getUint32(at+22,true),sum)
    result.push({flags:bytes[at+5],granule:Number(view.getBigUint64(at+6,true)),index:view.getUint32(at+18,true),packets})
    at=start+length
  }
  return result
}

test('packets move from WebM to checked Ogg pages unchanged',()=>{
  // 20 ms CELT frames, one long packet that needs several lacing values, and one of 255 bytes.
  const packets=Array.from({length:120},(_,i)=>[0xf8,...Array(i===3?600:i===4?254:20).fill(i)])
  const {bytes,seconds}=oggVoice(webm(packets.map(p=>block(p))),7)
  const all=pages(bytes)
  assert.deepEqual([...all[0].packets[0]],head)
  assert.equal(Buffer.from(all[1].packets[0].subarray(0,8)).toString(),'OpusTags')
  assert.deepEqual(all.slice(2).flatMap(p=>p.packets.map(x=>[...x])),packets)
  assert.deepEqual(all.map(p=>p.index),all.map((_,i)=>i))
  assert.deepEqual(all.map(p=>p.flags),[2,...Array(all.length-2).fill(0),4])
  assert.equal(all.at(-1).granule,120*960)
  assert.equal(seconds,2.4)
})

test('packet durations follow the Opus header',()=>{
  const seconds=packet=>oggVoice(webm([block(packet)])).seconds
  assert.equal(seconds([0x08,1]),.02)
  assert.equal(seconds([0x18,1]),.06)
  assert.equal(seconds([0xf9,1]),.04)
  assert.equal(seconds([0xfb,3,1]),.06)
})

test('a cut last block is dropped and unusable recordings are refused',()=>{
  const whole=webm([block([0xf8,1]),block([0xf8,2,3,4])])
  assert.equal(oggVoice(whole.slice(0,-2)).seconds,.02)
  for(const bad of [new Uint8Array(),webm([]),webm([block([0xf8,1],0x82)]),webm([block([0xf8,1])],text('OtherHead'))])
    assert.throws(()=>oggVoice(bad),/invalid recording/)
})
