import assert from 'node:assert/strict';
import test from 'node:test';
import {EventEmitter} from 'node:events';
import {monitorProfiles} from './contact.mjs';
import {membershipNotice,readRoster} from './members.mjs';

const jid='123456789@g.us';
const participant=(attrs)=>({tag:'participant',attrs});
const lid=participant({jid:'219@lid'});
const linked=participant({jid:'218@lid',phone_number:'12025550101@s.whatsapp.net'});
const response={tag:'iq',content:[{tag:'group',attrs:{id:'123456789',size:'2'},content:[lid,linked]}]};
const notice={tag:'notification',attrs:{type:'w:gp2',from:jid,id:'test',t:'1000'},content:[{tag:'add',content:[linked,lid]}]};
test('single-group roster; LID never becomes a telephone number',async()=>{
    const roster=await readRoster(async q=>{assert.equal(q.attrs.to,jid);return response},jid);
    assert.deepEqual(roster.people,[{identity:'219@lid',phone:''},{identity:'218@lid',phone:'+12025550101'}]);
    assert.equal(roster.complete,true);
});
test('partial roster and wrong group',async()=>{
    assert.equal((await readRoster(async()=>({content:[{...response.content[0],attrs:{id:jid,size:'5'}}]}),jid)).complete,false);
    await assert.rejects(readRoster(async()=>response,'999999999@g.us'));
});

test('desktop roster keeps completeness only after a single verified self exclusion and an exact raw count',async()=>{
    const self=person=>person.identity===lid.attrs.jid;
    const read=(content,size,opts={})=>readRoster(async()=>({content:[{tag:'group',attrs:{id:jid,size},content}]}),
        jid,{withRoles:true,exclude:self,confirmedSelf:self,...opts});
    const full=await read([lid,linked],'2');
    assert.equal(full.complete,true);
    assert.deepEqual(full.people.map(p=>p.phone),['+12025550101']);
    for(const size of ['1','3',undefined])assert.equal((await read([lid,linked],size)).complete,false);
    assert.equal((await read([lid,linked],'2',{confirmedSelf:undefined})).complete,false);
    assert.equal((await read([lid,linked],'2',{exclude:()=>true,confirmedSelf:()=>true})).complete,false);
    assert.equal((await read([lid,linked],'2',{confirmedSelf:()=>false})).complete,false);
    const unresolved=participant({jid:'888@lid'});
    assert.equal((await read([lid,linked,unresolved],'3')).complete,false);
    const duplicate=participant({jid:'889@lid',phone_number:linked.attrs.phone_number});
    assert.equal((await read([lid,linked,duplicate],'3')).complete,false);
});
test('scoped participant metadata uses inline portraits only',async()=>{
    const people=[participant({...linked.attrs,notify:' 昵称 ',photo:'data:image/png;base64,AA=='}),
        participant({...lid.attrs,photo:'https://external.invalid/picture'})];
    const roster=await readRoster(async()=>({content:[{...response.content[0],content:people}]}),jid);
    assert.equal(roster.people[0].name,'昵称');
    assert.equal(roster.people[0].photo,people[0].attrs.photo);
    assert.ok(!('photo' in roster.people[1]));
});
test('does not access content of private or other group notifications',()=>{
    for(const [tag,from] of [['message',jid],['notification','98765432@g.us']]){
        assert.deepEqual(membershipNotice({tag,attrs:{from,type:'w:gp2'},get content(){throw Error('out of scope')}},jid),[]);
    }
});
test('membership types and stable source, ignores admin promotions',()=>{
    assert.deepEqual(membershipNotice(notice,jid).map(x=>x.kind),['进群','进群']);
    for(const [tag,expected] of [['remove','退群'],['leave','退群'],['promote',undefined]])
        assert.equal(membershipNotice({...notice,content:[{tag,content:[lid]}]},jid)[0]?.kind,expected);
    assert.deepEqual(membershipNotice(notice,jid),membershipNotice(notice,jid));
});

test('a removal requires a distinct actor on a verified address, including the LID alternate',()=>{
    const actor='12025550102@s.whatsapp.net',other='12025550103@s.whatsapp.net';
    const removed=(attrs,target=linked)=>membershipNotice({...notice,attrs:{...notice.attrs,...attrs},
        content:[{tag:'remove',content:[target]}]},jid)[0]?.removed;
    assert.equal(removed({participant:actor,participant_pn:other}),undefined);
    assert.equal(removed({participant:actor,participant_lid:linked.attrs.jid}),undefined);
    assert.equal(removed({participant:actor},lid),undefined);
    assert.equal(removed({participant:actor,participant_lid:'999@lid'},lid),true);
    assert.equal(removed({participant:'999@lid',participant_pn:linked.attrs.phone_number}),undefined);
    assert.equal(removed({participant:actor}),true);
});

test('unattributed or incomparable remove events stay distinct from voluntary departures',()=>{
    const event=(attrs={},target=linked,tag='remove')=>membershipNotice({...notice,attrs:{...notice.attrs,...attrs},
        content:[{tag,content:[target]}]},jid)[0];
    const actor='12025550102@s.whatsapp.net';
    for(const row of [event(),event({participant:'invalid'}),event({participant:actor},lid),
        event({participant:actor,participant_pn:linked.attrs.phone_number})]){
        assert.equal(row.kind,'退群');
        assert.equal(row.unknown,true);
        assert.equal(row.removed,undefined);
    }
    for(const row of [event({},linked,'leave'),event({participant:linked.attrs.jid}),
        event({participant:linked.attrs.phone_number}),event({participant:lid.attrs.jid},lid)]){
        assert.equal(row.kind,'退群');
        assert.equal(row.unknown,undefined);
        assert.equal(row.removed,undefined);
    }
    assert.equal(event({participant:actor}).removed,true);
    assert.equal(event({participant:actor}).unknown,undefined);
    assert.equal(event({},linked,'add').unknown,undefined);
    // The same participant cannot have both unknown and confirmed reasons in one notification.
    let issue=false;
    assert.deepEqual(membershipNotice({...notice,content:['remove','leave'].map(tag=>({tag,content:[linked]}))},
        jid,()=>{issue=true}),[]);
    assert.equal(issue,true);
});

test('malformed roster cannot authorize mass departures; partial counts remain non-authoritative',async()=>{
    const roster=(size,content)=>readRoster(async()=>({content:[{tag:'group',attrs:{id:jid,size},content}]}),jid);
    for(const size of ['', ' ',false,'0e0','0x0']){
        assert.equal((await roster(size,[])).complete,false);
    }
    await assert.rejects(roster('0',Buffer.from('invalid')));
    assert.equal((await roster('0',[])).complete,true);
});

test('use available labels, never put a number or control text in the member name',async()=>{
    for(const field of ['pushName','pushname','verifiedName','verified_name','participant_username','username']){
        const attrs={...linked.attrs,name:'+12025550101',notify:'bad\nname',[field]:' 测试昵称 '};
        const event=membershipNotice({...notice,content:[{tag:'add',content:[participant(attrs)]}]},jid);
        assert.equal(event[0].name,'测试昵称');
    }
    const people=Array.from({length:6},(_,i)=>participant({jid:'1202555010'+i+'@s.whatsapp.net',
        name:'x'.repeat(121),photo:'data:image/png;base64,'+'A'.repeat(1024*1024)}));
    const roster=await readRoster(async()=>({content:[{...response.content[0],content:people}]}),jid);
    assert.equal(roster.people.length,6);
    assert(roster.people.every(p=>!p.name));
    assert(Buffer.byteLength(JSON.stringify(roster))<5*1024*1024);
});


test('rosters and notices reject contradictory member addresses before using inline profiles',async()=>{
    const pn=linked.attrs.phone_number,other='12025550102@s.whatsapp.net';
    const row=attrs=>participant({...attrs,notify:'昵称',photo:'data:image/png;base64,AA=='});
    const roster=attrs=>readRoster(async()=>({content:[{...response.content[0],content:[row(attrs)]}]}),jid);
    const join=attrs=>membershipNotice({...notice,content:[{tag:'add',content:[row(attrs)]}]},jid);
    for(const attrs of [
        {jid:pn,phone_number:other},{jid:pn,lid:'218@lid',phone_number:other},
        {...linked.attrs,lid:'999@lid'},{jid:pn,phone_number:'218@lid'},{jid:'218@lid',lid:pn}
    ]){
        await assert.rejects(roster(attrs),/invalid member identity/);
        assert.throws(()=>join(attrs),/invalid member identity/);
    }
    for(const attrs of [
        {jid:'12025550101:4@s.whatsapp.net',phone_number:pn,lid:'218@lid'},
        {...linked.attrs,lid:'218:7@lid'}
    ]){
        const [person]=(await roster(attrs)).people;
        assert.deepEqual(person,{identity:'218@lid',phone:'+12025550101',name:'昵称',photo:'data:image/png;base64,AA=='});
        assert.deepEqual(join(attrs)[0],{jid,at:1000,source:'test',kind:'进群',...person});
    }
});

test('monitor originals require a current watched member and never survive a departure',async t=>{
    const socket={ev:new EventEmitter(),ws:new EventEmitter()},packets=[];
    const profiles=monitorProfiles(socket,{selected:()=>true,own:()=>false,emit:(state,data)=>packets.push({state,...data})});
    const token='a'.repeat(32),identity=linked.attrs.jid,phone='+12025550101';
    const command={request:'d'.repeat(32),jid,token,identity,phone,name:false,photo:true,customerPortrait:true};
    const sizes=[];
    socket.profilePictureUrl=async(id,size)=>{sizes.push([id,size]);return 'https://pps.whatsapp.net/picture';};
    const payload=Buffer.alloc(512*1024+1);
    let throttled=false;
    t.mock.method(globalThis,'fetch',async()=>new Response(payload,{status:throttled?429:200}));
    profiles.prune(new Map([[jid,token]]),true);
    await profiles.lookup(command);
    assert.equal(packets.pop().result,'unavailable');
    profiles.observe(jid,token,{identity,phone},true);
    await profiles.lookup({...command,customerPortrait:false});
    assert.equal(packets.pop().data,'');
    await profiles.lookup(command);
    assert.equal(packets.pop().data,payload.toString('base64'));
    assert.deepEqual(sizes,[[linked.attrs.phone_number,'preview'],[linked.attrs.phone_number,'image']]);
    throttled=true;
    await profiles.lookup(command);
    assert.equal(packets.pop().retryPhoto,'limited');
    const gate=Promise.withResolvers();
    socket.profilePictureUrl=()=>gate.promise;
    const read=profiles.lookup(command);
    profiles.observe(jid,token,{identity,phone,kind:'退群',at:200});
    gate.resolve('https://pps.whatsapp.net/picture');
    await read;
    assert.deepEqual(packets,[]);
    profiles.close();
});

test('a late sender name requires consistent participant, phone and LID for the current member',async()=>{
    const socket={ev:new EventEmitter(),ws:new EventEmitter()},packets=[];
    const profiles=monitorProfiles(socket,{selected:()=>true,own:()=>false,emit:(state,data)=>packets.push({state,...data})});
    const identity='123@lid',phone='+12025550101',pn=linked.attrs.phone_number,other='12025550102@s.whatsapp.net';
    const header=attrs=>socket.ws.emit('CB:message',{attrs:{from:jid,notify:'公开昵称',...attrs},
        get content(){throw Error('message body must not be read');}});
    const inputs=[
        {participant:identity,participant_lid:'999@lid'},
        {participant:'999@lid',participant_pn:pn},
        {participant:pn,participant_lid:'999@lid'},
        {participant:identity,participant_pn:other},
        {participant:identity,participant_lid:pn},
        {participant:other,participant_lid:identity},
        {participant:pn,participant_lid:identity,participant_pn:other}
    ];
    const valid=[{participant:'123:3@lid',participant_lid:identity,participant_pn:pn},
        {participant:pn,participant_lid:'123:4@lid',participant_pn:'12025550101:2@s.whatsapp.net'}];
    for(const [i,attrs] of [...inputs,...valid].entries()){
        const token=String(i+1).repeat(32);
        const command={request:'a'.repeat(32),jid,token,identity,phone,photo:false,name:true};
        profiles.prune(new Map([[jid,token]]),true);
        profiles.observe(jid,token,{identity,phone},true);
        await profiles.lookup(command);
        assert.equal(packets.pop().name,'');
        header(attrs);
        if(i<inputs.length){
            header(valid[0]);
            socket.ev.emit('contacts.update',[{id:pn,notify:'旧名'}]);
            assert.deepEqual(packets,[]);
            await profiles.lookup(command);
            assert.equal(packets.pop().result,'unavailable');
        }else assert.deepEqual(packets.splice(0),[{state:'group-profile-name',jid,token,identity,phone,name:'公开昵称'}]);
    }
    profiles.close();
});

test('a delayed join or roster cannot revive a departed member across phone and LID addresses',async()=>{
    const phone='+12025550101',pn=linked.attrs.phone_number,identity=linked.attrs.jid,token='d'.repeat(32);
    const peer={identity,phone},byNumber={identity:pn,phone},byAlias={identity,phone:''};
    for(const leave of [peer,byNumber,byAlias]){
        const socket={ev:new EventEmitter(),ws:new EventEmitter()},packets=[];
        const profiles=monitorProfiles(socket,{selected:()=>true,own:()=>false,emit:(state,data)=>packets.push({state,...data})});
        profiles.prune(new Map([[jid,token]]),true);
        const join=(at,name)=>profiles.observe(jid,token,{...peer,kind:'进群',at,name});
        const departed=at=>profiles.observe(jid,token,{...leave,kind:'退群',at});
        const ask=async()=>{
            await profiles.lookup({request:'a'.repeat(32),jid,token,...peer,photo:false,name:true});
            return packets.pop();
        };
        join(100,'先前姓名');departed(200);
        profiles.observe(jid,token,peer,true);
        assert.equal((await ask()).result,'unavailable');
        join(100,'过时姓名');join(200,'时间不明');
        assert.equal((await ask()).result,'unavailable');
        join(300,'新姓名');departed(200);
        assert.equal((await ask()).name,'新姓名');
        departed(300);
        assert.equal((await ask()).result,'unavailable');
        profiles.close();
    }
});

test('all contact cards in a batch must agree before supplementing a group member name or portrait',async()=>{
    const pn=linked.attrs.phone_number,identity=linked.attrs.jid,phone='+12025550101',token='e'.repeat(32);
    const matching={id:identity,phoneNumber:pn,notify:'姓名'};
    for(const wrong of [
        {id:identity,phoneNumber:'12025550102@s.whatsapp.net'},
        {id:pn,lid:'999@lid'},
        {id:'999@lid',phoneNumber:pn},
        {id:'12025550102@s.whatsapp.net',lid:identity},
        {id:pn,isBlocked:true}
    ])for(const rows of [[wrong,matching],[matching,wrong]]){
        const socket={ev:new EventEmitter(),ws:new EventEmitter()},packets=[];
        const profiles=monitorProfiles(socket,{selected:()=>true,own:()=>false,emit:(state,data)=>packets.push({state,...data})});
        profiles.prune(new Map([[jid,token]]),true);
        const command={request:'a'.repeat(32),jid,token,identity,phone,photo:false,name:true};
        profiles.observe(jid,token,{identity,phone},true);
        await profiles.lookup(command);
        assert.equal(packets.pop().name,'');
        socket.ev.emit('contacts.update',rows);
        assert.deepEqual(packets,[]);
        await profiles.lookup(command);
        assert.equal(packets.pop().result,'unavailable');
        profiles.close();
    }
});
