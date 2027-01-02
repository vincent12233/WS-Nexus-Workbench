import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {proto} from '@whiskeysockets/baileys';
import {isPin,pinChange,pinLength,sendPin,storedPin} from './pins.mjs';
import {deskReceipts} from './receipts.mjs';

// Synthetic people only.
const phone='+12025550123',peer='12025550123@s.whatsapp.net',other='12025550127@s.whatsapp.net',group='123456789@g.us';
const me='12025550121@s.whatsapp.net',mine='8888@lid',stamp=1730000001,at=stamp*1000,week=604800,month=2592000;
const flush=()=>new Promise(resolve=>setTimeout(resolve,5));
const packet=(key,target,{type=1,seconds=week,...fields}={})=>({key:{id:'x',...key},messageTimestamp:stamp,message:{
    pinInChatMessage:{key:{id:'p',...target},type,senderTimestampMs:at},messageContextInfo:{messageAddOnDurationInSecs:seconds}},...fields});

test('a pin says which message, who and how long, and nothing else counts',()=>{
    const target={id:'p',fromMe:true},item=packet({remoteJid:peer,fromMe:false},{fromMe:true});
    assert.deepEqual(pinChange(item),{target,mine:false,at,seconds:week});
    // The same through the wire format, in which numbers are wide and absent fields are defaults.
    const wire=proto.WebMessageInfo.decode(proto.WebMessageInfo.encode(proto.WebMessageInfo.fromObject(item)).finish());
    const {target:key,...rest}=pinChange(wire);
    assert.deepEqual([key.id,key.fromMe,rest],['p',true,{mine:false,at,seconds:week}]);
    const closed={...item,message:{ephemeralMessage:{message:item.message}}};
    assert(isPin(item) && isPin(closed) && !isPin({message:{conversation:'置顶'}}) && !isPin({}));
    assert.deepEqual(pinChange(closed),{target,mine:false,at,seconds:week});
    const change=fields=>({...item,message:{...item.message,pinInChatMessage:{...item.message.pinInChatMessage,...fields}}});
    assert.equal(pinChange(change({type:2})).seconds,0);
    assert.equal(pinChange(change({senderTimestampMs:undefined})).at,at);
    for(const seconds of [null,0,-1,1e12])assert.equal(pinChange(packet({fromMe:true},{},{seconds})).seconds,month);
    for(const broken of [change({key:undefined}),change({type:0}),change({type:undefined}),{...item,messageStubType:1},{...item,key:{}},{}])
        assert.equal(pinChange(broken),undefined);
});

test('the history names a pin on the pinned message itself',()=>{
    const row=(key,fields={})=>({key:{remoteJid:group,id:'p',fromMe:false,participant:peer},
        pinInChat:{type:1,key,senderTimestampMs:at,messageAddOnContextInfo:{messageAddOnDurationInSecs:week},...fields}});
    const by={id:'x',fromMe:false,participant:other};
    assert.deepEqual(storedPin(row(by)),{by,at,seconds:week});
    // Without the pin's own packet nobody is named.
    for(const key of [undefined,{id:'p',fromMe:false},{id:'x'},{fromMe:true}])assert.equal(storedPin(row(key)).by,undefined);
    assert.equal(storedPin(row(by,{type:2})).seconds,0);
    assert.equal(storedPin(row(by,{messageAddOnContextInfo:undefined})).seconds,month);
    for(const empty of [row(by,{type:0}),row(by,{senderTimestampMs:0}),{key:{}},{pinInChat:null}])assert.equal(storedPin(empty),undefined);
});

function setup(groupChat,options={}){
    const state={live:true,token:'first',packets:[],numbers:{'9999@lid':'12025550123:7@s.whatsapp.net'}};
    const socket={ev:new EventEmitter(),ws:new EventEmitter(),user:{id:'12025550121:2@s.whatsapp.net',lid:'8888:3@lid'},
        signalRepository:{lidMapping:{getPNForLID:async jid=>state.numbers[jid],getLIDForPN:async()=>''}}};
    const handlers=deskReceipts({socket,groupChat,live:()=>state.live,active:()=>state.live,watch:jid=>jid===group?state.token:null,
        selfAddress:jid=>[me,mine].includes(jid),disputed:new Set(),selected:(jid,token)=>state.live && token===state.token,
        emit:(event,row)=>state.packets.push({event,...row}),receiving:()=>true,includes:value=>value===phone,allowed:async()=>!state.archived,
        archive:{permits:()=>!state.archived},includeArchived:()=>state.archived,memberReceipts:groupChat,...options});
    return Object.assign(state,handlers);
}

test('a private pin reads the key from the side of its sender and follows the scope',async()=>{
    const s=setup(false),row=fields=>({event:'desktop-pin',phone,id:'p',at,seconds:week,...fields});
    await s.replayChange(packet({remoteJid:'9999:1@lid',fromMe:false},{fromMe:true,remoteJid:me}),'notify');
    await s.replayChange(packet({remoteJid:peer,fromMe:false},{remoteJid:me}),'notify');
    await s.replayChange(packet({remoteJid:peer,fromMe:true},{fromMe:true}),'notify');
    await s.replayChange(packet({remoteJid:peer,fromMe:true},{fromMe:false},{type:2}),'history');
    await s.replayChange(packet({remoteJid:other,fromMe:false},{fromMe:true}),'notify');
    await flush();
    assert.deepEqual(s.packets,[row({outgoing:false,mine:false}),row({outgoing:true,mine:false}),
        row({outgoing:true,mine:true}),row({outgoing:false,mine:true,seconds:0})]);
    s.packets.length=0;s.archived=true;
    await s.replayChange(packet({remoteJid:peer,fromMe:false},{fromMe:true}),'notify');
    assert.deepEqual(s.packets,[row({archived:true,outgoing:false,mine:false})]);
    s.packets.length=0;s.live=false;
    await s.replayChange(packet({remoteJid:peer,fromMe:false},{fromMe:true}),'notify');
    assert.deepEqual(s.packets,[]);
});

test('a group pin names its sender and needs the present selection',async()=>{
    const s=setup(true),row=fields=>({event:'desktop-pin',jid:group,token:'first',id:'p',at,seconds:week,...fields});
    s.pin(packet({remoteJid:group,fromMe:false,participant:'9999:4@lid'},{remoteJid:group,fromMe:true}));
    s.pin(packet({remoteJid:group,fromMe:false,participant:'777@lid'},{participant:me}));
    s.pin(packet({remoteJid:group,fromMe:true},{fromMe:false,participant:other},{type:2}));
    // Another group, a key of another group, ourselves under somebody else's name and an unusable id.
    s.pin(packet({remoteJid:'987654321@g.us',fromMe:false,participant:peer},{}));
    s.pin(packet({remoteJid:group,fromMe:false,participant:peer},{remoteJid:'987654321@g.us'}));
    s.pin(packet({remoteJid:group,fromMe:false,participant:mine},{}));
    s.pin(packet({remoteJid:group,fromMe:false,participant:peer},{id:'x y'}));
    await flush();
    assert.deepEqual(s.packets,[row({outgoing:false,mine:false,identity:'9999@lid',phone}),
        row({outgoing:true,mine:false,identity:'777@lid',phone:''}),row({outgoing:false,mine:true,seconds:0})]);

    s.packets.length=0;
    const slow=Promise.withResolvers();
    s.numbers={get '777@lid'(){return slow.promise;}};
    s.pin(packet({remoteJid:group,fromMe:false,participant:'777@lid'},{}));
    await flush();
    s.token='second';slow.resolve(other);
    await flush();
    assert.deepEqual(s.packets,[]);

    const monitor=setup(true,{memberReceipts:false});
    monitor.pin(packet({remoteJid:group,fromMe:false,participant:peer},{}));
    await flush();
    assert.deepEqual(monitor.packets,[]);
});

test('a stored pin arrives with its own message',async()=>{
    const pinInChat={type:1,senderTimestampMs:at,messageAddOnContextInfo:{messageAddOnDurationInSecs:week}};
    const base={event:'desktop-pin',id:'p',outgoing:true,at,seconds:week},key={id:'p',fromMe:true};
    const s=setup(true),scope={jid:group,token:'first',history:true};
    s.embedded({key:{remoteJid:group,...key},pinInChat:{...pinInChat,key:{id:'x',fromMe:false,participant:'9999@lid'}}},scope);
    s.embedded({key:{remoteJid:group,...key},pinInChat},scope);
    await flush();
    assert.deepEqual(s.packets,[{...base,jid:group,token:'first',mine:false,identity:'9999@lid',phone},{...base,jid:group,token:'first'}]);
    const p=setup(false);
    p.embedded({key:{remoteJid:peer,...key},pinInChat:{...pinInChat,key:{id:'x',fromMe:true}}},{phone,archived:true});
    p.embedded({key:{remoteJid:peer,...key},pinInChat},{phone});
    p.embedded({key:{remoteJid:other,...key},pinInChat},{phone:'+12025550127'});
    assert.deepEqual(p.packets,[{...base,phone,archived:true,mine:true},{...base,phone}]);
});

test('the library builds the packet that a pin made here is checked against',async()=>{
    const {generateWAMessage}=await import('@whiskeysockets/baileys');
    const jid='12025550101@s.whatsapp.net',id='A'.repeat(32),key={remoteJid:jid,fromMe:false,id:'IN'};
    const socket=(change=sent=>sent)=>({waitForMessage:async()=>({tag:'ack',attrs:{class:'message',id,from:jid}}),
        sendMessage:async(to,content,options)=>change(await generateWAMessage(to,content,{...options,userJid:'12025550199@s.whatsapp.net'}))});
    for(const seconds of [86400,604800,2592000,0]){
        let wire;
        const at=await sendPin(socket(sent=>wire=sent),key,id,seconds,()=>true,()=>{});
        // What leaves here reads back as the same pin on the receiving side.
        assert.deepEqual(pinChange({...wire,key:{...wire.key,fromMe:false}}),{target:wire.message.pinInChatMessage.key,mine:false,at,seconds});
        assert.equal(wire.message.pinInChatMessage.key.id,'IN');
    }
    await assert.rejects(sendPin(socket(sent=>({...sent,key:{...sent.key,id:'B'.repeat(32)}})),key,id,0,()=>true,()=>{}));
    await assert.rejects(sendPin(socket(),key,id,0,()=>false,()=>{}));
    assert([0,86400,604800,2592000].every(pinLength) && ![1,-1,'86400',null].some(pinLength));
});
