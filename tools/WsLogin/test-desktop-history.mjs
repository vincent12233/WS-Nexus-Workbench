import assert from 'node:assert/strict';
import test from 'node:test';
import {desktopHistory,groupText} from './desktop-history.mjs';
import {viewOncePlaceholder} from './private-chat.mjs';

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
    for(const wrap of ['viewOnceMessageV2Extension','viewOnceMessage']){
        const row=read({...sample,message:{[wrap]:{},conversation:'hidden'}});
        assert.equal(row.body,viewOncePlaceholder);
        assert.equal(row.id,'echo');
    }
    for(const wrap of ['protocolMessage','editedMessage']){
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
    assert.deepEqual(results[0].texts.map(row=>row.id),['archived-period','view',...Array.from({length:48},(_,i)=>'valid'+i)]);
    assert.equal(results[0].texts.find(row=>row.id==='view').body,viewOncePlaceholder);
    assert(!results[0].texts.some(row=>row.body==='hidden'));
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

const phone='+12025550101',peer='12025550101@s.whatsapp.net',alias='38@lid';
function privatePage(getLIDForPN,extra={}){
    const results=[],links=[],reads=[],remembered=[];
    const history=desktopHistory({
        connectionId,onDemand:6,emit:(_,body)=>results.push(body),active:()=>true,groupChat:false,
        includes:p=>p===phone,allowed:async()=>true,archive:{permits:()=>true,link:(a,b)=>links.push([a,b])},
        remember:(_,key)=>remembered.push(key.id),onRead:item=>{if(item.status===4)reads.push(item.key.id);},...extra
    });
    const socket={fetchMessageHistory:async()=>info.peerDataRequestSessionId,signalRepository:{lidMapping:{getLIDForPN}}};
    const start=()=>history.command({...command,phone},socket);
    const receive=(messages,metadata)=>history.receive({...info,messages,...metadata},socket);
    return {start,receive,history,results,links,reads,remembered};
}
const original=(id,remoteJid=peer,fromMe=false,status)=>({
    key:{id,remoteJid,fromMe},message:{conversation:id},messageTimestamp:1729999999,status
});

test('a scoped page can use its own verified address pair before the SDK cache is populated',async()=>{
    const p=privatePage(async()=>null);
    await p.start();
    await p.receive([original('cold','38:4@lid'),original('other','77@lid'),original('known')],
        {lidPnMappings:[{lid:alias,pn:peer},{lid:'77@lid',pn:'12025550102@s.whatsapp.net'}]});
    assert.deepEqual(p.results[0].texts.map(m=>m.id),['cold','known']);
    assert.deepEqual(p.links,[[peer,alias]]);
    assert.ok(!p.results[0].partial);
});

test('a private replay across phone and LID keeps 50 distinct texts, its best ACK and read proof',async()=>{
    const p=privatePage(async()=>alias);
    await p.start();
    await p.receive([original('echo',alias,true,1),original('echo',peer,true,4),
        original('copy',peer,false,1),original('copy',alias,false,4),
        ...Array.from({length:48},(_,i)=>original('n'+i))]);
    const [result]=p.results;
    assert.equal(result.texts.length,50);
    assert.equal(result.texts.at(-1).id,'n47');
    assert.equal(result.texts[0].ack,3);
    assert.deepEqual(p.reads,['copy']);
    assert.equal(p.remembered.length,50);
});

test('a conflicting private replay cannot attest to the recovery boundary or send read hints',async()=>{
    const p=privatePage(async()=>alias);
    await p.start();
    await p.receive([original('edge',peer,false,4),{...original('edge',alias),message:{conversation:'different'}}]);
    assert.deepEqual(p.results.map(r=>[r.result,r.texts]),[['unavailable',[]]]);
    assert.deepEqual([...p.remembered,...p.reads],[]);
});

test('an unresolved address keeps the page partial even if a known live boundary was found',async()=>{
    const p=privatePage(async()=>null);
    await p.start();
    await p.receive([original('unverified',alias,false,4),original('edge')]);
    assert.equal(p.results[0].partial,true);
    assert.deepEqual(p.results[0].texts.map(m=>m.id),['edge']);
    assert.deepEqual(p.reads,[]);
});

test('a stalled local lookup cannot hold the session for 45 seconds or mutate a settled page',async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const late=Promise.withResolvers(),p=privatePage(()=>late.promise);
    await p.start();
    const receiving=p.receive([original('held',alias),original('edge')]);
    t.mock.timers.tick(1500);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(p.results.length,1);
    assert.equal(p.results[0].partial,true);
    assert.deepEqual(p.remembered,['edge']);
    late.resolve(alias);await receiving;
    assert.deepEqual(p.links,[]);
});

test('a disputed identity during a scoped lookup cannot be resurrected by its cached alias',async()=>{
    let valid=true;
    const late=Promise.withResolvers(),p=privatePage(()=>late.promise,{
        historyGuard:()=>item=>valid||item.key.remoteJid===peer
    });
    await p.start();
    const receiving=p.receive([original('stale',alias,false,4),original('edge')]);
    valid=false;late.resolve(alias);await receiving;
    assert.equal(p.results[0].partial,true);
    assert.deepEqual(p.remembered,['edge']);
    assert.deepEqual([...p.links,...p.reads],[]);
});

test('unidentified private rows never expose a body or a read hint, and known foreign rows stay out',async()=>{
    const p=privatePage(async()=>null);
    await p.start();
    const unknown={...original('unknown',alias,false,4),get message(){throw Error('not a verified peer');}};
    await p.receive([unknown,original('edge')]);
    assert.equal(p.results[0].result,'returned');
    assert.equal(p.results[0].partial,true);
    assert.deepEqual(p.remembered,['edge']);
    assert.deepEqual(p.reads,[]);
});

test('two phone aliases claiming one peer cannot overwrite the archive binding',async()=>{
    const p=privatePage(async()=>alias);
    await p.start();
    await p.receive([original('conflict','39@lid')],{lidPnMappings:[{lid:'39@lid',pn:peer}]});
    assert.equal(p.results[0].result,'unavailable');
    assert.deepEqual(p.links,[]);
});
