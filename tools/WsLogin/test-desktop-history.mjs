import assert from 'node:assert/strict';
import test from 'node:test';
import {desktopHistory,groupText} from './desktop-history.mjs';

const connectionId='initial',jid='123456789@g.us',token='f'.repeat(32);
const command={connectionId,action:'desktop-history',jid,token,request:'1'.repeat(32),
    anchor:{at:1730000000,key:'A',outgoing:true}};
const info={syncType:6,peerDataRequestSessionId:'peer-operation'};
function setup(){
    const results=[];
    const history=desktopHistory({
        connectionId,onDemand:6,emit:(state,body)=>results.push({state,...body}),active:()=>true,
        groupChat:true,selected:(room,grant)=>room===jid && grant===token,
        ownMember:({identity})=>identity==='1002@lid',
        archive:{permits:()=>assert.fail('room history must not inspect the archive index')},
        allowed:async()=>assert.fail('room history uses the current watch, not a private scope')
    });
    const socket={fetchMessageHistory:async()=>info.peerDataRequestSessionId};
    return {results,history,socket};
}

test('group text unwraps addressed echoes and keeps only genuine server status',()=>{
    const sample={key:{remoteJid:jid,id:'echo',fromMe:true},messageTimestamp:1730000000,
        message:{deviceSentMessage:{destinationJid:jid,message:{ephemeralMessage:{message:{conversation:'phone'}}}}}};
    const read=item=>groupText(item,true);
    assert.deepEqual(read({...sample,status:2}),{author:'我',body:'phone',outgoing:true,id:'echo',at:1730000000,ack:1});
    assert.equal(read(Object.assign(Object.create({status:0}),sample)).ack,undefined);
    for(const status of [0,1,2,3,4,5])assert.equal(read({...sample,status}).ack,Math.min(1,status-1));
    assert.equal(read({...sample,message:{deviceSentMessage:{...sample.message.deviceSentMessage,destinationJid:'789@g.us'}}}),undefined);
    for(const wrap of ['viewOnceMessageV2Extension','viewOnceMessage','protocolMessage','editedMessage']){
        assert.equal(read({...sample,message:{[wrap]:{},conversation:'hidden'}}),undefined);
    }
});

test('group text accepts alternate-only senders without trusting a conflicting or unverified number',()=>{
    const peer='12025550101@s.whatsapp.net';
    const read=key=>groupText({key:{remoteJid:jid,id:'in',fromMe:false,...key},status:4,
        message:{ephemeralMessage:{message:{ephemeralMessage:{message:{conversation:'hi'}}}}},messageTimestamp:1730000000},true);
    assert.equal(read({participantAlt:'12025550101:4@c.us'}).author,peer);
    assert.equal(read({participant:'33:4@lid',participantAlt:peer}).author,'33@lid');
    assert.equal(read({participant:peer}).ack,undefined);
    assert.equal(read({participant:'invalid',participantAlt:peer}),undefined);
    assert.equal(read({participant:peer,participantAlt:'12025550102@s.whatsapp.net'}).author,peer);
});

test('history returns one bounded page of authorized text even with extra, invisible or stale records',async()=>{
    const {history,results,socket}=setup();
    await history.command(command,socket);
    const row=(id,extra)=>({key:{remoteJid:jid,id,fromMe:false,participant:'1001@lid'},
        message:{extendedTextMessage:{text:id}},messageTimestamp:1729999999,...extra});
    const messages=[
        {key:{remoteJid:'not-selected@g.us',id:'other'},get message(){throw Error('private body accessed');}},
        row('A'),row('newer',{messageTimestamp:1730000001}),row('archived-period',{messageTimestamp:1728000000}),
        row('stub',{messageStubType:12}),row('view',{message:{conversation:'hidden',viewOnceMessage:{}}}),
        row('too-long',{message:{conversation:'z'.repeat(16001)}}),
        ...Array.from({length:51},(_,i)=>row('valid'+i))
    ];
    await history.receive({...info,chats:[{id:jid,archived:true}],messages},socket);
    assert.deepEqual(results.map(r=>[r.state,r.result,r.texts.length]),[['desktop-history','returned',50]]);
    assert.deepEqual(results[0].texts.map(row=>row.id),['archived-period',...Array.from({length:49},(_,i)=>'valid'+i)]);
    assert(!history.allow(info));
});

test('manual room history carries the same scoped attention signals as live text',async()=>{
    const {history,results,socket}=setup();
    await history.command(command,socket);
    const contextInfo={mentionedJid:['1002@lid'],participant:'1002:4@lid',stanzaId:'mine',remoteJid:jid};
    const make=(id,ctx)=>({key:{remoteJid:jid,id,fromMe:false,participant:'1001@lid'},messageTimestamp:1729999999,
        message:{extendedTextMessage:{text:id,contextInfo:ctx}}});
    await history.receive({...info,messages:[make('reply',contextInfo),make('foreign',{...contextInfo,remoteJid:'123456@g.us'}),
        make('invalid',{participant:'1002@lid',stanzaId:[],mentionedJid:'1002@lid'})]},socket);
    assert.deepEqual(results[0].texts.map(row=>[row.id,row.mentionsMe,row.quotedOwnId]),[
        ['reply',true,'mine'],['foreign',undefined,undefined],['invalid',undefined,undefined]]);
});

test('a delayed phone reply belongs to the expired operation, never to automatic archive replay',async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const {history,results,socket}=setup();
    await history.command(command,socket);
    assert(history.allow(info));
    t.mock.timers.tick(45000);
    assert(history.owns(info));
    assert(!history.allow(info));
    await history.receive({...info,messages:[]},socket);
    assert.deepEqual(results.map(r=>[r.result,r.texts.length]),[['timeout',0]]);
});

test('a manual private page rejects a stale local alias when the phone maps it elsewhere',async()=>{
    const phone='+12025550101',results=[];
    const history=desktopHistory({
        connectionId,onDemand:6,emit:(_,body)=>results.push(body),active:()=>true,
        groupChat:false,includes:value=>value===phone,archive:{permits:()=>true,
            link(){assert.fail('conflicting alias must not reach archive');}},allowed:async()=>true
    });
    const socket={fetchMessageHistory:async()=>info.peerDataRequestSessionId,
        signalRepository:{lidMapping:{getLIDForPN:async()=>'38@lid'}}};
    await history.command({...command,phone},socket);
    await history.receive({...info,lidPnMappings:[{lid:'38@lid',pn:'12025550102@s.whatsapp.net'}],
        messages:[{key:{id:'held',remoteJid:'38:1@lid'},messageTimestamp:1729999999,message:{conversation:'private'}}]},socket);
    assert.deepEqual(results.map(r=>[r.result,r.texts]),[['unavailable',[]]]);
});

test('a repeated room text cannot crowd the recovery boundary out of a 50-text page',async()=>{
    const {history,results,socket}=setup();
    await history.command(command,socket);
    const row=(id,status)=>({key:{remoteJid:jid,id,fromMe:true},messageTimestamp:1729999999,
        message:{conversation:id},status});
    const messages=[row('repeat',1),row('repeat',2),...Array.from({length:49},(_,i)=>row('m'+i,1))];
    await history.receive({...info,messages},socket);
    const [page]=results;
    assert.equal(page.result,'returned');
    assert.equal(page.texts.length,50);
    assert.equal(page.texts.at(-1).id,'m48');
    assert.equal(page.texts[0].ack,1);
});

test('a room page with different authors for one key cannot certify the recovery boundary',async()=>{
    const {history,results,socket}=setup();
    await history.command(command,socket);
    const messages=['1001@lid','1003@lid'].map(participant=>({
        key:{remoteJid:jid,id:'same',fromMe:false,participant},
        messageTimestamp:1729999999,message:{conversation:'same'}
    }));
    await history.receive({...info,messages},socket);
    assert.deepEqual(results.map(r=>[r.result,r.texts]),[['unavailable',[]]]);
});

test('a canceled private history lookup cannot mutate the archive index',async()=>{
    const phone='+12025550101',effects=[],lookup=Promise.withResolvers();
    const history=desktopHistory({
        connectionId,onDemand:6,emit:()=>effects.push('reply'),active:()=>true,
        groupChat:false,includes:value=>value===phone,
        archive:{permits:()=>true,link(){effects.push('link');}},allowed:async()=>true
    });
    const socket={fetchMessageHistory:async()=>info.peerDataRequestSessionId,
        signalRepository:{lidMapping:{getLIDForPN:()=>lookup.promise}}};
    await history.command({...command,phone},socket);
    const receiving=history.receive({...info,messages:[{key:{id:'held',remoteJid:'38@lid'},
        messageTimestamp:1729999999,message:{conversation:'hidden'}}]},socket);
    history.cancel();
    lookup.resolve('38@lid');
    await receiving;
    assert.deepEqual(effects,[]);
});
