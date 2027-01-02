import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setImmediate as flush} from 'node:timers/promises';
import {deskReceipts} from './receipts.mjs';

const peer='12025550123@s.whatsapp.net',phone='+12025550123',group='12345678@g.us';
function setup(groupChat=false,options={}){
    const state={cutoff:0,live:true,allowed:true,token:'first',packets:[]};
    const socket={ev:new EventEmitter(),ws:new EventEmitter(),
        user:{id:'12025550121:2@s.whatsapp.net',lid:'8888:3@lid'},
        signalRepository:{lidMapping:{getPNForLID:async jid=>jid==='9999@lid'?peer:undefined}}};
    const selfAddress=jid=>['12025550121@s.whatsapp.net','8888@lid'].includes(jid);
    const handlers=deskReceipts({socket,groupChat,live:()=>state.live,watch:jid=>jid===group?state.token:null,
        selfAddress,disputed:{has:id=>id===state.disputed},active:()=>state.live,
        selected:(jid,token)=>state.live && token===state.token,
        emit:(event,row)=>state.packets.push({event,...row}),
        receiving:()=>true,includes:value=>value===phone,
        allowed:async()=>state.allowed,archive:{permits:(_peer,_alias,at)=>{
            assert(!groupChat,'room receipts must not inspect the archive index');
            return state.allowed && (!at || at>state.cutoff);
        }},
        includeArchived:()=>state.archived,...options});
    state.replay=handlers.replayChange;
    const key={fromMe:true,id:'a',remoteJid:groupChat?group:peer};
    state.change=(update,fields={})=>socket.ev.emit('messages.update',[{key:{...key,...fields},update}]);
    state.update=(status,fields)=>state.change({status},fields);
    state.batch=rows=>socket.ev.emit('messages.update',rows);
    state.mapping=socket.signalRepository.lidMapping;
    state.member=(userJid,times,fields)=>socket.ev.emit('message-receipt.update',[{key:{...key,...fields},receipt:{userJid,...times}}]);
    state.upsert=(messages,type='notify')=>socket.ev.emit('messages.upsert',{messages,type});
    state.raw=(attrs,ids=[])=>socket.ws.emit('CB:receipt',{tag:'receipt',attrs:{from:group,recipient:peer,
        type:'read',id:key.id,participant:'8888:1@lid',t:'1730000001',...attrs},
        content:[{tag:'list',content:ids.map(id=>({tag:'item',attrs:{id}}))}]});
    state.server=()=>socket.ws.emit('CB:ack,class:message',{attrs:{class:'message',id:key.id,from:key.remoteJid}});
    return state;
}

test('a receipt must identify the active, authorized private conversation and an outgoing message',async ()=>{
    const s=setup();
    s.server();
    await flush();
    s.update(3,{remoteJid:'9999:4@lid'});
    await flush();
    s.update(4);
    s.update(5);
    s.update(0);
    s.update(4,{fromMe:false});
    s.update(4,{remoteJid:group});
    s.update(4,{remoteJid:'12025550128@s.whatsapp.net'});
    s.update(4,{remoteJid:'9999@lid',remoteJidAlt:'12025550129@s.whatsapp.net'});
    s.update(4,{remoteJid:'55555@lid'});
    s.update('4');
    s.update(7);
    await flush();
    s.allowed=false;
    s.update(4);
    await flush();
    s.allowed=true;
    s.update(4);
    s.live=false;
    await flush();
    assert.deepEqual(s.packets.filter(p=>p.event!=='desktop-self-read'),[1,2,3,4,-1].map(ack=>({event:'desktop-ack',phone,ack,id:'a',outgoing:true})));
    assert.deepEqual(s.packets.filter(p=>p.event==='desktop-self-read'),[{event:'desktop-self-read',id:'a',phone,outgoing:false}]);
});

test('a read of an incoming private message requires explicit READ, a verified peer and a current grant',async ()=>{
    const s=setup();
    const read=(id,fields={},status=4)=>s.update(status,{fromMe:false,id,...fields});
    for(const status of [3,5,'4',true,null])read('not-read',{},status);
    for(const id of ['','bad id','a@b','a'.repeat(161),'A'.repeat(64)])read(id);
    read('wrong',{fromMe:null});
    read('participant',{participant:peer});
    read('self',{remoteJidAlt:'8888@lid'});
    read('wrong-peer',{remoteJid:'9999@lid',remoteJidAlt:'12025550122@s.whatsapp.net'});
    read('unconfirmed-alt',{remoteJidAlt:'9998@lid'});
    read('lid',{remoteJid:'9999:1@lid',remoteJidAlt:peer});
    await flush();
    read('disputed',{remoteJid:'9999@lid'});
    s.disputed='9999@lid';
    read('alt',{remoteJidAlt:'9999@lid'});
    await flush();
    s.allowed=false;
    read('outside');
    await flush();
    s.allowed=true;
    read('closed');
    s.live=false;
    await flush();
    assert.deepEqual(s.packets,[{event:'desktop-self-read',id:'lid',phone,outgoing:false}]);
});

test('a stalled incoming read lookup cannot block unrelated updates or revive after disconnection',async ()=>{
    const s=setup(),pending=Promise.withResolvers();
    s.mapping.getPNForLID=()=>pending.promise;
    s.batch([
        {key:{remoteJid:'9999@lid',fromMe:false,id:'stuck'},update:{status:4}},
        {key:{remoteJid:peer,fromMe:false,id:'next'},update:{status:4}},
        {key:{remoteJid:peer,fromMe:true,id:'sent'},update:{status:3}}
    ]);
    await flush();
    assert.deepEqual(s.packets.map(p=>p.id).sort(),['next','sent']);
    s.live=false;pending.resolve(peer);
    await flush();
    assert.equal(s.packets.length,2);
});

test('only an explicit self member read of an incoming group message can clear that exact id',async ()=>{
    const s=setup(true);
    const incoming={fromMe:false,participant:'8888:1@lid'};
    const own={readTimestamp:1730000001};
    s.raw({id:'first'});
    s.member('8888@lid',own,{...incoming,id:'first'});
    s.token='second';
    s.raw({});
    s.update(4,incoming);
    s.member(peer,own,{...incoming,participant:peer});
    s.member('8888@lid',own,{...incoming,participant:peer});
    s.member('8888@lid',own,{fromMe:false});
    s.member('8888@lid',{receiptTimestamp:1730000001},incoming);
    s.member('8888@lid',{readTimestamp:true},incoming);
    s.member('8888@lid',{readTimestamp:[1]},incoming);
    s.member('8888@lid',own,{...incoming,id:'g'.repeat(141)});
    s.member('8888@lid',own,incoming);
    await flush();
    assert.deepEqual(s.packets,[{event:'desktop-self-read',id:'a',jid:group,token:'second',outgoing:false}]);
});

test('a group read needs the original read/read-self frame with matching time, participant, id and watch token',async ()=>{
    const s=setup(true),member='8888@lid';
    const receipt=(id,readTimestamp=1730000001)=>s.member(member,{readTimestamp},{fromMe:false,participant:member,id});
    receipt('no-frame');
    for(const type of ['sender','played','retry',undefined]){
        const id='not-read-'+type;
        s.raw({type,id});receipt(id);
    }
    s.raw({id:'changed'});s.token='reselected';receipt('changed');
    s.raw({id:'wrong-time'});receipt('wrong-time',1730000002);
    s.raw({id:'wrong-peer',from:'12345679@g.us'});receipt('wrong-peer');
    s.raw({id:'wrong-person',participant:peer});receipt('wrong-person');
    s.raw({id:'no-direction',recipient:undefined});receipt('no-direction');
    s.raw({id:'read',type:'read-self'},['second']);
    receipt('read');receipt('second');receipt('second');
    await flush();
    assert.deepEqual(s.packets.map(p=>p.id),['read','second']);
});

test('out-of-order frames for the same room message preserve the exact read evidence consumed by the SDK',async ()=>{
    const s=setup(true),at=1730000001;
    for(const t of [at,at-1]){
        s.raw({id:'from-phone',t:String(t)});
        s.raw({id:'from-member',recipient:undefined,participant:peer,t:String(t)});
    }
    // The SDK can coalesce updates. Only the first frame survives here.
    for(const readTimestamp of [at+1,at,at]){
        s.member('8888@lid',{readTimestamp},{fromMe:false,participant:'8888@lid',id:'from-phone'});
        s.member(peer,{readTimestamp},{participant:peer,id:'from-member'});
    }
    await flush();
    assert.deepEqual(s.packets.map(p=>[p.event,p.id]),[
        ['desktop-self-read','from-phone'],['desktop-ack','from-member']
    ]);
});

test('the first buffered reader may use our other verified device address',async()=>{
    const s=setup(true),participant='8888:1@lid',who='12025550121@s.whatsapp.net';
    for(const [id,actor] of [['own',participant],['foreign',peer],['missing',undefined]]){
        s.raw({id,participant:who});
        s.member(who,{readTimestamp:1730000001},{id,participant:actor,fromMe:false});
    }
    await flush();
    assert.deepEqual(s.packets,[{event:'desktop-self-read',id:'own',jid:group,token:'first',outgoing:false}]);
});

test('folded group receipts require raw evidence and advance anonymously once for the correct direction',async()=>{
    const s=setup(true),stamp=1730000001;
    const row=(id,receipt={},fields={})=>({
        key:{remoteJid:group,id,fromMe:true,participant:'8888@lid',...fields},
        userReceipt:[{userJid:peer,readTimestamp:stamp,...receipt}]
    });
    const raw=(id,type='read')=>s.raw({id,participant:peer,recipient:undefined,type:type==='delivered'?undefined:type});
    raw('stale');s.token='next';
    for(const id of ['read','wrong-reader','wrong-id','wrong-time','foreign','inbound','other-room','malformed','strong'])raw(id);
    for(const type of ['played','sender','read-self','delivered'])raw(type,type);
    raw('strong','delivered');
    const delivered={readTimestamp:undefined,receiptTimestamp:stamp};
    s.upsert([
        row('stale'),row('missing'),row('played'),row('sender'),row('read-self'),row('delivered'),
        row('wrong-reader',{userJid:'9999@lid'}),row('wrong-time',{readTimestamp:stamp+1}),
        row('foreign',{},{participant:peer}),row('inbound',{},{fromMe:false}),row('malformed',{readTimestamp:[stamp]}),
        row('other-room',{},{remoteJid:'987654321@g.us'}),row('missing-delivery',delivered),
        row('read'),row('read'),row('delivered',delivered),row('strong',{receiptTimestamp:stamp})
    ],'append');
    s.member(peer,{readTimestamp:stamp},{participant:peer,id:'read'});
    await flush();
    assert.deepEqual(s.packets,[['read',3],['delivered',2],['strong',3]].map(([id,ack])=>({
        event:'desktop-ack',id,ack,outgoing:true,jid:group,token:'next'
    })));
});

test('member delivery and read are anonymous, exclude self, and expire when the group is reselected',async ()=>{
    const s=setup(true);
    s.server();
    s.member(peer,{receiptTimestamp:1});
    s.raw({recipient:undefined,participant:'9999@lid',t:'2'});
    s.member('9999@lid',{readTimestamp:2},{participant:'9999@lid'});
    for(let i=0;i<400;i++)s.member(peer,{receiptTimestamp:1});
    s.member('8888@lid',{readTimestamp:2});
    s.member('12025550121@s.whatsapp.net',{readTimestamp:2});
    s.member(peer,{});
    s.update(4);
    s.update(3,{remoteJid:peer});
    s.update(2,{remoteJid:'9999999@g.us'});
    await flush();
    s.token='invalidated';
    s.raw({recipient:undefined,participant:peer,t:'3'});
    s.member(peer,{readTimestamp:3},{participant:peer});
    s.token='second';
    await flush();
    assert.deepEqual(s.packets,[1,2,3].map(ack=>({event:'desktop-ack',jid:group,token:'first',ack,id:'a',outgoing:true})));
    s.member(peer,{receiptTimestamp:4});
    await flush();
    assert.equal(s.packets.length,4);
    assert.deepEqual(s.packets.at(-1),{event:'desktop-ack',jid:group,token:'second',ack:2,id:'a',outgoing:true});
});

test('an outgoing group read needs the same participant and a real read frame on this watch',async ()=>{
    const s=setup(true),at=1730000001;
    const raw=(id,fields={},ids=[])=>s.raw({id,recipient:undefined,participant:peer,...fields},ids);
    const high=(id,participant=peer,readTimestamp=at)=>s.member(peer,{readTimestamp},{id,participant});
    high('missing');
    for(const type of ['sender','played','retry','read-self',undefined]){
        raw('not-read',{type});
        high('not-read');
    }
    raw('stale');
    s.token='next';
    high('stale');
    raw('wrong-time');high('wrong-time',peer,at+1);
    raw('wrong-who',{participant:'9999@lid'});high('wrong-who');
    raw('wrong-direction',{recipient:peer});high('wrong-direction');
    raw('mixed');high('mixed','9999@lid');
    raw('valid',{},['second']);high('valid');high('second');high('second');
    await flush();
    assert.deepEqual(s.packets,['valid','second'].map(id=>({event:'desktop-ack',jid:group,token:'next',ack:3,id,outgoing:true})));
});

test('a seat names each member with the same evidence as the anonymous status',async ()=>{
    const s=setup(true,{memberReceipts:true}),stamp=1730000001,third='12025550127@s.whatsapp.net',opaque='4321@lid';
    const named=()=>s.packets.filter(p=>p.event==='group-receipt').map(({event,...p})=>p);
    const row=(identity,number,read,at,id='a',token='first')=>({jid:group,token,id,identity,phone:number,read,at});
    s.mapping.getPNForLID=async jid=>({'9999@lid':'12025550123:7@s.whatsapp.net','5555@lid':'12025550121@s.whatsapp.net'})[jid];
    s.member(peer,{receiptTimestamp:stamp});
    s.member('9999@lid',{receiptTimestamp:stamp+1});
    s.member(opaque,{receiptTimestamp:stamp+2});
    // Ourselves, a read without its stanza, a missing time and another group.
    s.member('8888@lid',{receiptTimestamp:stamp});
    s.member('5555@lid',{receiptTimestamp:stamp});
    s.member(third,{readTimestamp:stamp},{participant:third});
    s.member(third,{});
    s.member(third,{receiptTimestamp:stamp},{remoteJid:'987654321@g.us'});
    s.raw({recipient:undefined,participant:opaque,t:String(stamp+3)});
    s.member(opaque,{readTimestamp:stamp+3},{participant:opaque});
    await flush();
    assert.deepEqual(named(),[row(peer,phone,false,stamp),row('9999@lid',phone,false,stamp+1),
        row(opaque,'',false,stamp+2),row(opaque,'',true,stamp+3)]);
    assert.deepEqual(s.packets.filter(p=>p.event==='desktop-ack').map(p=>p.ack),[2,3]);
    assert(s.packets.every(p=>p.event!=='desktop-ack' || !('identity' in p || 'phone' in p)));

    // Receipts folded into our own echo keep every member, not only the strongest.
    s.packets.length=0;
    s.raw({id:'echo',participant:peer,recipient:undefined});
    s.raw({id:'echo',participant:third,recipient:undefined,type:undefined});
    s.upsert([{key:{remoteJid:group,id:'echo',fromMe:true,participant:'8888@lid'},userReceipt:[
        {userJid:peer,readTimestamp:stamp},{userJid:third,receiptTimestamp:stamp},{userJid:opaque,readTimestamp:stamp}]}]);
    await flush();
    assert.deepEqual(named(),[row(peer,phone,true,stamp,'echo'),row(third,'+12025550127',false,stamp,'echo')]);

    // A number that arrives after the group was reselected names nobody.
    s.packets.length=0;
    const slow=Promise.withResolvers();
    s.mapping.getPNForLID=()=>slow.promise;
    s.member(opaque,{receiptTimestamp:stamp},{id:'late'});
    await flush();
    s.token='second';
    slow.resolve(third);
    await flush();
    assert.deepEqual(named(),[]);

    const plain=setup(true);
    plain.member(peer,{receiptTimestamp:stamp});
    await flush();
    assert.deepEqual(plain.packets.map(p=>p.event),['desktop-ack']);
});

const at=1730000001;
const edit=(message,messageTimestamp=at)=>({message:{editedMessage:{message}},messageTimestamp});
const revoke={message:null,messageStubType:1};
function deferredPeer(){
    const waiting=new Set();
    const s=setup(false,{canSync:()=>true,waitForNumber:(alias,run)=>{
        const job={alias,retry(value){
            if(!waiting.delete(job))return;
            clearTimeout(job.statusTimer);
            run(value);
        }};
        waiting.add(job);
        return job;
    }});
    s.release=value=>{for(const job of waiting)job.retry(value);};
    return s;
}

test('stalled status mappings release the batch and history, late evidence applies once in order',async()=>{
    const s=deferredPeer(),slow=Promise.withResolvers();
    s.mapping.getPNForLID=()=>slow.promise;
    const alias='9999@lid',key={remoteJid:alias,id:'original',fromMe:false};
    s.batch([
        {key:{...key,id:'sent',fromMe:true},update:{status:3}},
        {key,update:edit({conversation:'live'})},
        {key,update:revoke},
        {key:{remoteJid:peer,id:'next',fromMe:true},update:{status:4}}
    ]);
    let drained=false;
    const history=s.replay({key:{...key,id:'history'},...edit({conversation:'history'})},'history');
    history.then(()=>{drained=true;});
    for(let i=0;i<5;i++)await flush();
    assert.equal(drained,true);
    assert.deepEqual(s.packets.map(p=>p.id),['next']);
    s.release(peer);await flush();
    slow.resolve(peer);await flush();
    assert.deepEqual(s.packets.map(p=>[p.id,p.change??p.ack]),[
        ['next',3],['sent',2],['history','edit'],['original','edit'],['original','revoke']
    ]);
});

test('a mapping event arriving during SDK lookup wins once and cannot revive a stale grant',async()=>{
    for(const stop of ['allowed','denied','disputed','closed']){
        const s=deferredPeer(),slow=Promise.withResolvers(),remoteJid='9999@lid';
        s.mapping.getPNForLID=()=>slow.promise;
        s.update(3,{remoteJid});
        if(stop==='denied')s.allowed=false;
        if(stop==='disputed')s.disputed=remoteJid;
        if(stop==='closed')s.live=false;
        s.release(peer);
        await flush();await flush();
        assert.equal(s.packets.length,stop==='allowed'?1:0,stop);
        slow.resolve(peer);await flush();
        assert.equal(s.packets.length,stop==='allowed'?1:0,stop);
    }
});

test('a late cache hit retries only the local status lookup, never an expired or changed scope',async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    for(const stop of ['allowed','expired','disputed']){
        const s=deferredPeer(),remoteJid='9999@lid';
        let calls=0;
        s.mapping.getPNForLID=async()=>++calls===1?undefined:peer;
        s.update(3,{remoteJid});
        await flush();await flush();
        assert.deepEqual(s.packets,[]);
        if(stop==='expired')s.release('');
        if(stop==='disputed')s.disputed=remoteJid;
        t.mock.timers.tick(12000);
        await flush();
        assert.equal(s.packets.length,stop==='allowed'?1:0,stop);
        s.release(peer);await flush();
        assert.equal(s.packets.length,stop==='allowed'?1:0,stop);
    }
});

test('a full mapping queue still admits cache hits without blocking unrelated acknowledgements',async()=>{
    const s=setup(false,{waitForNumber:()=>false});
    const pending=Promise.withResolvers();
    s.mapping.getPNForLID=alias=>alias==='1111@lid'?pending.promise:Promise.resolve(peer);
    const item=(id,remoteJid)=>({key:{id,remoteJid,fromMe:true},update:{status:3}});
    s.batch([item('stalled','1111@lid'),item('cached','9999@lid'),item('next',peer)]);
    await flush();await flush();
    assert.deepEqual(s.packets.map(p=>p.id),['cached','next']);
    pending.resolve(peer);await flush();
    assert.equal(s.packets.length,2);
});

test('an old restricted edit cannot enter a later all-conversations grant',async()=>{
    let full=false;
    const s=setup(false,{canSync:()=>full,readGrant:()=>{
        const original=full;return ()=>original===full;
    },waitForNumber:()=>assert.fail('unauthorized deferred body')});
    const pending=Promise.withResolvers();
    s.mapping.getPNForLID=()=>pending.promise;
    s.change(edit({conversation:'old'}),{remoteJid:'9999@lid',fromMe:false});
    full=true;
    pending.resolve(peer);await flush();
    assert.deepEqual(s.packets,[]);
});

test('private edits and revocations use the original id, sender and authorized address',async ()=>{
    const s=setup(),contextInfo={quotedMessage:{conversation:'private quote'}};
    s.change(edit({extendedTextMessage:{text:'new',contextInfo}}),{fromMe:false,remoteJid:'9999:2@lid',remoteJidAlt:peer});
    await flush();
    s.change({...edit({conversation:'sent'}),status:4});
    await flush();
    s.change({...revoke,key:{remoteJid:peer,id:'control',fromMe:false}},{fromMe:false});
    await flush();
    s.allowed=false;
    s.change(revoke);
    await flush();
    s.archived=true;
    s.change(revoke);
    await flush();
    const source={event:'desktop-change',phone,id:'a'};
    assert.deepEqual(s.packets,[
        {...source,outgoing:false,change:'edit',at,body:'new'},
        {event:'desktop-ack',phone,id:'a',outgoing:true,ack:3},
        {...source,outgoing:true,change:'edit',at,body:'sent'},
        {...source,outgoing:false,change:'revoke',at:0},
        {...source,outgoing:true,change:'revoke',at:0,archived:true}
    ]);
});

test('unverified private changes cannot escape their connection, scope or content type',async ()=>{
    const s=setup(),room=setup(true),text={conversation:'rejected'};
    for(const fields of [{fromMe:1},{id:'bad id'},{participant:peer},{remoteJid:group},
        {remoteJid:'12025550129@s.whatsapp.net'},{remoteJid:'9999@lid',remoteJidAlt:'12025550129@s.whatsapp.net'}])
        s.change(edit(text),fields);
    for(const message of [{conversation:'  '},{conversation:'x'.repeat(16001)},{imageMessage:{caption:'photo'}},
        {conversation:'bad\0text'},{...text,messageContextInfo:{messageAssociation:{associationType:2}}},
        {...text,viewOnceMessage:{}},{extendedTextMessage:{contextInfo:{quotedMessage:text}}},
        {extendedTextMessage:{text:'hidden',contextInfo:{expiration:86400}}},
        {extendedTextMessage:{text:'hidden',contextInfo:{expiration:'86400'}}},
        {extendedTextMessage:{text:'hidden',viewOnce:true}}])s.change(edit(message));
    s.change({...edit(text),ephemeralDuration:86400});
    s.change({...edit(text),isViewOnce:true});
    for(const invalid of [null,0,-1,1.5,NaN,true,at*1000])s.change(edit(text,invalid));
    s.change({message:null});
    s.change({...edit(text),messageStubType:2});
    s.change({...revoke,messageStubType:132});
    s.change({...revoke,key:{remoteJid:peer,fromMe:false}});
    room.change(edit(text));
    room.change(revoke);
    await flush();
    s.cutoff=at;
    s.change(edit(text));
    await flush();
    s.change(revoke);
    s.live=false;
    await flush();
    assert.deepEqual(s.packets,[]);
    assert.deepEqual(room.packets,[]);
});
