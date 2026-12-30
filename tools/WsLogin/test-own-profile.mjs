import test from 'node:test';
import assert from 'node:assert/strict';
import {ownProfile} from './contact.mjs';

const phone='+12025550132',jid=phone.slice(1)+'@s.whatsapp.net';
const cmd={connectionId:'session-A',request:'a'.repeat(32)};

function setup(){
    const replies=[],calls=[];
    let current={phone,name:'Lin'};
    const socket={
        async profilePictureUrl(peer,size){calls.push([peer,size]);return undefined;},
        async fetchStatus(peer){
            calls.push([peer]);
            return [{id:'another@s.whatsapp.net',status:{status:'not me'}},{id:jid,status:{status:'In a meeting'}}];
        },
        async query({attrs}){
            assert.equal(attrs.type,'get');
            assert.equal(attrs.xmlns,'privacy');
            calls.push(['privacy']);
            return {content:[{tag:'privacy',content:[
                {tag:'category',attrs:{name:'last',value:'none'}},
                {tag:'category',attrs:{name:'groupadd',value:'contact_blacklist'}},
                {tag:'category',attrs:{name:'profile',value:'unexpected'}},
                {tag:'category',attrs:{name:'internal',value:'all'}}]}]};
        }
    };
    const request=ownProfile(socket,{connectionId:cmd.connectionId,active:()=>!!current,
        identity:()=>current,emit:(state,packet)=>replies.push({state,...packet})});
    return {replies,calls,request,socket,set:value=>{current=value;}};
}

test('profile reads use the owner only and whitelist privacy keys and values',async()=>{
    const {request,replies,calls}=setup();
    for(const extra of [{connectionId:'stale'},{jid},{phone},{request:'bad'}])await request({...cmd,...extra});
    assert.deepEqual(calls,[]);
    await request(cmd);
    assert.deepEqual(calls,[[jid,'preview'],[jid],['privacy']]);
    assert.deepEqual(replies,[{state:'desktop-self',phone,name:'Lin',request:cmd.request,
        about:'In a meeting',data:'',privacy:{last:'none',groupadd:'contact_blacklist'}}]);
});

test('close, request replacement, disconnect and identity changes discard late profile replies',async()=>{
    for(const action of ['close','replace','disconnect','switch']){
        const {request,replies,set}=setup();
        const flight=request(cmd);
        if(action==='close')request({...cmd,cancel:true});
        if(action==='disconnect')set(null);
        if(action==='switch')set({phone:'+12025550133',name:'Other'});
        if(action==='replace')await request({...cmd,request:'b'.repeat(32)});
        await flight;
        assert.deepEqual(replies.map(r=>r.request),action==='replace'?['b'.repeat(32)]:[]);
    }
});

test('unavailable categories do not leak unrelated statuses or fake privacy defaults',async()=>{
    const {request,replies,socket}=setup();
    socket.query=async()=>{throw Error('offline')};
    socket.fetchStatus=async()=>[{id:'someone-else',status:{status:'never'}}];
    await request(cmd);
    assert.equal(replies[0].name,'Lin');
    assert.equal(Object.hasOwn(replies[0],'about'),false);
    assert.deepEqual(replies[0].privacy,{});
});
