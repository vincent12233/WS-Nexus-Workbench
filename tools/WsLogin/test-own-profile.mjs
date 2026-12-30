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
            assert.equal(attrs.to,'@s.whatsapp.net');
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

const category=(name,value)=>({tag:'category',attrs:{name,value}});
const prefs=(...content)=>({content:[{tag:'privacy',content}]});
const edit=(field,before,value)=>({...cmd,action:'desktop-self-edit',field,before,value});

test('only a fresh unambiguous audience can be changed, without contact exceptions or stale replies',async()=>{
    for(const response of [prefs(),prefs(category('profile','contact_blacklist')),
        prefs(category('profile','none'),category('profile','contacts')),
        prefs({...category('profile','contacts'),content:[{tag:'user'}]}),
        prefs(category('profile','contacts'),category('profile','contacts')),
        prefs(category('profile','unknown')),prefs(category('status','contacts'))]){
        const {socket,request,replies}=setup();
        let updates=0;
        socket.query=async()=>response;
        socket.updateProfilePicturePrivacy=async()=>{updates++;};
        await request(edit('profile','contacts','all'));
        assert.equal(updates,0);
        assert.equal(replies[0]?.result,'unavailable');
    }
    const {socket,request,replies}=setup();
    socket.query=async()=>prefs(category('profile','none'));
    const changes=[];
    socket.updateProfilePicturePrivacy=async value=>changes.push(value);
    await request(edit('profile','contacts','all'));
    assert.equal(replies[0]?.result,'stale');
    for(const bad of [edit('last','none','all'),edit('profile','none','contact_blacklist'),
        edit('status','contact_blacklist','none'),edit('profile','none',' all'),edit('readreceipts','none','all')]){
        await request(bad);
        assert.equal(replies.at(-1).result,'invalid');
    }
    assert.deepEqual(changes,[]);
});

test('account-level photo and about audiences use their respective SDK setters and freshly read values',async()=>{
    for(const [field,value] of [['profile','none'],['status','all'],['status','none']]){
        const {socket,request,replies,calls}=setup();
        let current='contacts';
        socket.query=async ({attrs})=>{
            calls.push(attrs.type);
            return prefs(category(field,current),category('last','all'));
        };
        socket.updateProfilePicturePrivacy=async v=>{calls.push(['profile',v]);current=v;};
        socket.updateStatusPrivacy=async v=>{calls.push(['status',v]);current=v;};
        await request({...cmd,field});
        assert.deepEqual(replies[0]?.privacy,{[field]:current});
        await request(edit(field,current,value));
        assert.equal(replies[1]?.result,'accepted');
        await request({...cmd,field});
        assert.deepEqual(replies[2]?.privacy,{[field]:value});
        assert.deepEqual(calls,['get','get',[field,value],'get']);
    }
});

test('an audience change must not reach the SDK after disconnect, cancellation or owner switch',async()=>{
    for(const action of ['cancel','disconnect','switch']){
        const {socket,request,set,replies}=setup();
        let release,writes=0;
        socket.query=()=>new Promise(resolve=>{release=resolve;});
        socket.updateStatusPrivacy=async()=>{writes++;};
        const pending=request(edit('status','contacts','all'));
        if(action==='cancel')request({...cmd,action:'desktop-self-edit',cancel:true});
        else set(action==='switch'?{phone:'+12025550155'}:null);
        release(prefs(category('status','contacts')));
        await pending;
        assert.equal(writes,0);
        assert.deepEqual(replies,[]);
    }
});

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
