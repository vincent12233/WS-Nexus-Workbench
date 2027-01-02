import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {peerPresence,roomPresence} from './presence.mjs';

const connectionId='current',phone='+12025550123',other='+12025550124';
const jid=n=>n.slice(1)+'@s.whatsapp.net';
const request=n=>String(n).repeat(32);
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(t,patch={}){
    t.mock.timers.enable({apis:['setTimeout']});
    const ev=new EventEmitter(),calls=[],packets=[];
    const mode={active:true,ready:true,named:true,allowed:true,blocked:new Set(),disputed:new Set(),known:new Set([phone,other]),lids:{}};
    const socket={ev,
        sendPresenceUpdate:async type=>{calls.push(type);},
        presenceSubscribe:async id=>{calls.push('subscribe '+id);},
        signalRepository:{lidMapping:{getLIDForPN:async pn=>mode.lids[pn],
            getPNForLID:async lid=>Object.keys(mode.lids).find(pn=>mode.lids[pn]===lid)}},...patch};
    const helper=peerPresence(socket,{connectionId,emit:(state,data)=>packets.push({state,...data}),
        active:()=>mode.active,ready:()=>mode.ready,named:()=>mode.named,allowed:async()=>mode.allowed,
        permits:(a,b)=>!mode.blocked.has(a)&&!mode.blocked.has(b),includes:p=>mode.known.has(p),
        own:row=>row.phone==='+12025550121',trusted:lid=>!mode.disputed.has(lid)});
    const ask=(n,p=phone,watch=true)=>helper.watch({connectionId,request:request(n),phone:p,watch});
    async function update(id,row,key=id){ev.emit('presence.update',{id,presences:{[key]:row}});await tick();}
    return {t,mode,helper,ask,update,calls,packets,socket};
}

test('nothing is announced until a conversation asks, and closing it goes offline once',async t=>{
    const {ask,update,calls,packets}=fixture(t);
    await update(jid(phone),{lastKnownPresence:'available'});
    assert.deepEqual([calls,packets],[[],[]]);
    await ask(1);
    assert.deepEqual(calls,['available','subscribe '+jid(phone)]);
    await update(jid(phone),{lastKnownPresence:'composing'});
    await update(jid(phone),{lastKnownPresence:'unavailable',lastSeen:1800000000});
    await update(jid(phone),{lastKnownPresence:'unavailable',lastSeen:NaN});
    const base={state:'desktop-presence',connectionId,request:request(1),phone,result:'ok'};
    assert.deepEqual(packets,[{...base,presence:'composing',lastSeen:undefined},
        {...base,presence:'unavailable',lastSeen:1800000000},{...base,presence:'unavailable',lastSeen:undefined}]);
    // Someone else's stop cannot end this request.
    await ask(2,phone,false);
    await ask(1,phone,false);
    await update(jid(phone),{lastKnownPresence:'available'});
    assert.equal(packets.length,3);
    t.mock.timers.tick(2999);
    assert.equal(calls.at(-1),'subscribe '+jid(phone));
    t.mock.timers.tick(1);
    assert.equal(calls.at(-1),'unavailable');
    t.mock.timers.tick(60000);
    assert.equal(calls.length,3);
});

test('switching conversations keeps this account steady and drops the earlier contact',async t=>{
    const {ask,update,calls,packets}=fixture(t);
    await ask(1);
    await ask(1,phone,false);
    await ask(2,other);
    t.mock.timers.tick(60000);
    assert.ok(!calls.includes('unavailable'));
    await update(jid(phone),{lastKnownPresence:'available'});
    assert.equal(packets.length,0);
    await update(jid(other),{lastKnownPresence:'available'});
    assert.deepEqual(packets.map(p=>[p.request,p.phone]),[[request(2),other]]);
});

test('linked identities need a trusted mapping to the same number',async t=>{
    const {ask,update,mode,calls,packets}=fixture(t);
    await ask(1);
    mode.lids={[jid(phone)]:'42@lid',[jid(other)]:'43@lid'};
    mode.disputed.add('42@lid');
    await update('42@lid',{lastKnownPresence:'available'});
    mode.disputed.clear();
    await update('43@lid',{lastKnownPresence:'available'});
    await update('12345-67@g.us',{lastKnownPresence:'composing'},jid(phone));
    await update('42@lid',{lastKnownPresence:'available'},'43@lid');
    assert.equal(packets.length,0);
    await update('42:3@lid',{lastKnownPresence:'available'});
    assert.equal(packets.length,1);
    mode.disputed.add('42@lid');
    await update('42@lid',{lastKnownPresence:'composing'});
    assert.equal(packets.length,1);
    mode.disputed.clear();
    await ask(2);
    assert.deepEqual(calls.slice(-2),['subscribe '+jid(phone),'subscribe 42@lid']);
});

test('withdrawn, archived, unnamed and foreign requests never go online',async t=>{
    const {ask,update,mode,helper,calls,packets}=fixture(t);
    await ask(1,'+12025550121');
    await ask(1,'+12025550199');
    await ask(1,'12025550123');
    await helper.watch({connectionId:'old',request:request(1),phone,watch:true});
    await helper.watch({connectionId,request:'x',phone,watch:true});
    await helper.watch({connectionId,request:request(1),phone});
    mode.allowed=false;await ask(1);mode.allowed=true;
    mode.ready=false;await ask(1);mode.ready=true;
    mode.blocked.add(jid(phone));await ask(1);mode.blocked.clear();
    mode.named=false;await ask(1);mode.named=true;
    assert.deepEqual(calls,[]);
    assert.deepEqual(packets.map(p=>p.result),['unnamed']);
    await ask(3);
    mode.known.delete(phone);
    await update(jid(phone),{lastKnownPresence:'available'});
    assert.equal(packets.length,1);
    t.mock.timers.tick(3000);
    assert.equal(calls.at(-1),'unavailable');
});

test('a grant lost while going online is not subscribed, and a closed socket stays silent',async t=>{
    const gate=Promise.withResolvers(),sent=[];
    const {ask,helper,mode,calls,update,packets}=fixture(t,{sendPresenceUpdate:async type=>{sent.push(type);if(type==='available')await gate.promise;}});
    const first=ask(1);
    await tick();
    mode.blocked.add(jid(phone));
    gate.resolve();await first;
    assert.deepEqual(calls,[]);
    t.mock.timers.tick(3000);
    assert.deepEqual(sent,['available','unavailable']);
    mode.blocked.clear();
    await ask(2);
    helper.close();
    await update(jid(phone),{lastKnownPresence:'available'});
    t.mock.timers.tick(60000);
    assert.equal(packets.length,0);
    assert.deepEqual(sent,['available','unavailable','available']);
});

const room='123456789@g.us',token='t1';
function roomFixture(t,patch={}){
    t.mock.timers.enable({apis:['setTimeout']});
    const ev=new EventEmitter(),calls=[],packets=[];
    const mode={active:true,named:true,watch:new Map([[room,token]])};
    const socket={ev,
        sendPresenceUpdate:async type=>{calls.push(type);},
        presenceSubscribe:async id=>{calls.push('subscribe '+id);},
        signalRepository:{lidMapping:{getPNForLID:async lid=>lid==='42@lid'?jid(phone).replace('@',':0@'):null}},...patch};
    const helper=roomPresence(socket,{connectionId,emit:(state,data)=>packets.push({state,...data}),active:()=>mode.active,
        selected:(id,grant)=>mode.watch.get(id)===grant,own:row=>row.phone==='+12025550121' || row.identity==='99@lid',named:()=>mode.named});
    const ask=(n,id=room,grant=token,watch=true)=>helper.watch({connectionId,request:request(n),jid:id,token:grant,watch});
    async function update(rows,id=room){
        ev.emit('presence.update',{id,presences:Object.fromEntries(Object.entries(rows).map(([who,state])=>[who,{lastKnownPresence:state}]))});
        await tick();
    }
    return {mode,helper,ask,update,calls,packets,ev,t};
}

test('a group reports only members who write, with a verified number where there is one',async t=>{
    const {ask,update,calls,packets,ev}=roomFixture(t);
    await update({[jid(phone)]:'composing'});
    assert.deepEqual([calls,packets],[[],[]]);
    await ask(1);
    assert.deepEqual(calls,['available','subscribe '+room]);
    await update({'42:7@lid':'composing','43@lid':'recording',[jid(other)]:'available'});
    const base={state:'group-presence',connectionId,request:request(1),jid:room,token,result:'ok'};
    assert.deepEqual(packets.splice(0),[{...base,identity:'42@lid',phone,typing:'composing'},
        {...base,identity:'43@lid',phone:'',typing:'recording'},{...base,identity:jid(other),phone:other,typing:''}]);
    // Own devices, the group's online count, other groups and damaged rows stay out.
    await update({[jid('+12025550121')]:'composing','99@lid':'composing',[room]:'available','nobody':'composing'});
    await update({[jid(phone)]:'composing'},'987654321@g.us');
    await update({[jid(phone)]:'typing'});
    ev.emit('presence.update',{id:room});await tick();
    assert.equal(packets.length,0);
});

test('a slow number lookup cannot let an earlier signal arrive last or outlive its group',async t=>{
    let gate=Promise.withResolvers();
    const {ask,update,mode,calls,packets}=roomFixture(t,{signalRepository:{lidMapping:{getPNForLID:async()=>{await gate.promise;return null;}}}});
    await ask(1);
    await update({'42@lid':'composing'});
    await update({'42@lid':'available'});
    gate.resolve();await tick();
    assert.deepEqual(packets.splice(0).map(p=>p.typing),['composing','']);
    gate=Promise.withResolvers();
    await update({'42@lid':'composing'});
    mode.watch.clear();
    gate.resolve();await tick();
    assert.equal(packets.length,0);
    t.mock.timers.tick(3000);
    assert.equal(calls.at(-1),'unavailable');
});

test('a group outside the current watch, an unnamed account and foreign requests never go online',async t=>{
    const {ask,mode,helper,calls,packets}=roomFixture(t);
    await ask(1,'987654321@g.us');
    await ask(1,room,'old');
    await ask(1,room,'');
    await ask(1,jid(phone));
    await helper.watch({connectionId:'old',request:request(1),jid:room,token,watch:true});
    mode.named=false;await ask(1);mode.named=true;
    assert.deepEqual(calls,[]);
    assert.deepEqual(packets.map(p=>p.result),['unnamed']);
    await ask(2);
    await ask(1,room,token,false);
    t.mock.timers.tick(60000);
    assert.ok(!calls.includes('unavailable'));
    await ask(2,room,token,false);
    t.mock.timers.tick(3000);
    assert.equal(calls.at(-1),'unavailable');
});
