import test from 'node:test';
import assert from 'node:assert/strict';
import {ownProfile} from './contact.mjs';

const phone='+12025550132',jid=phone.slice(1)+'@s.whatsapp.net';
const connectionId='session-A';
const requestId=value=>String(value).padStart(32,'a').slice(0,32);

function setup({name='Lin',about='In a meeting',timeouts={}}={}){
    const replies=[],calls=[],updates=[];
    let current={phone,name},currentAbout=about,mode='ok',release=null;
    const delay=()=>new Promise(resolve=>{release=resolve;});
    const socket={
        async fetchStatus(peer){
            calls.push(['about',peer]);
            if(mode==='about-fail')throw Error('offline');
            if(mode==='about-hang')return delay();
            return [{id:jid,status:{status:currentAbout}}];
        },
        async updateProfileName(value){
            updates.push(['name',value]);
            if(mode==='hang')return delay();
            if(mode==='fail')throw Error('server rejected');
            if(mode!=='keep')current={...current,name:value};
        },
        async updateProfileStatus(value){
            updates.push(['about',value]);
            if(mode==='hang')return delay();
            if(mode==='fail')throw Error('server rejected');
            if(mode!=='keep')currentAbout=value;
        }
    };
    const request=ownProfile(socket,{connectionId,active:()=>!!current,identity:()=>current,
        emit:(state,packet)=>replies.push({state,...packet}),timeouts});
    return {replies,calls,updates,request,socket,
        set:value=>{current=value;},setAbout:value=>{currentAbout=value;},mode:value=>{mode=value;},
        release:()=>release?.()};
}
const edit=fields=>({action:'desktop-self-edit',connectionId,request:requestId(1),
    field:'name',before:'Lin',value:'New',...fields});
const tick=()=>new Promise(resolve=>setTimeout(resolve,80));

test('name and about edits target only the linked owner and require the previewed old value',async()=>{
    const a=setup();
    await a.request(edit());
    assert.deepEqual(a.calls.filter(c=>c[0]==='about'),[]);
    assert.deepEqual(a.updates,[['name','New']]);
    assert.deepEqual(a.replies,[{state:'desktop-self-edit',request:requestId(1),phone,field:'name',
        before:'Lin',value:'New',result:'accepted'}]);

    const b=setup();
    await b.request(edit({field:'about',before:'In a meeting',value:'Available',request:requestId(2)}));
    assert.deepEqual(b.updates,[['about','Available']]);
    assert.equal(b.replies[0].result,'accepted');
    assert.equal(b.replies[0].field,'about');
    assert.equal(b.replies[0].value,'Available');

    const c=setup();
    await c.request(edit({value:'  New Name  '}));
    assert.deepEqual(c.updates,[['name','New Name']]);
    assert.equal(c.replies[0].value,'New Name');

    const d=setup();
    await d.request(edit({field:'about',value:'',before:'In a meeting'}));
    assert.deepEqual(d.updates,[['about','']]);
    assert.equal(d.replies[0].value,'');
});

test('a changed identity or old name/about refuses the update',async()=>{
    const name=setup();
    name.set({phone,name:'Other'});
    await name.request(edit());
    assert.deepEqual(name.updates,[]);
    assert.equal(name.replies[0].result,'stale');
    assert.equal(name.replies[0].current,'Other');
    assert.equal(name.replies[0].field,'name');

    const about=setup();
    about.setAbout('Changed');
    await about.request(edit({field:'about',before:'In a meeting',value:'New'}));
    assert.deepEqual(about.updates,[]);
    assert.equal(about.replies[0].result,'stale');
    assert.equal(about.replies[0].current,'Changed');

    const offline=setup();
    offline.mode('about-fail');
    await offline.request(edit({field:'about',before:'In a meeting',value:'New'}));
    assert.deepEqual(offline.updates,[]);
    assert.equal(offline.replies[0].result,'unavailable');

    // A missing SDK method cannot pretend the update was accepted.
    const nosdk=setup();
    delete nosdk.socket.updateProfileName;
    await nosdk.request(edit());
    assert.deepEqual(nosdk.updates,[]);
    assert.equal(nosdk.replies[0].result,'unavailable');
});

test('only the owner identity and normalized name/about values can be edited',async()=>{
    for(const extra of [{connectionId:'stale'},{action:'desktop-self-read'},{request:'bad'},
        {phone},{jid},{id:'1'}]){
        const x=setup();
        await x.request(edit(extra));
        assert.deepEqual(x.updates,[],JSON.stringify(extra));
        assert.deepEqual(x.replies,[],JSON.stringify(extra));
    }
    for(const value of ['', 'x'.repeat(26), 'Lin\nNew', 'Lin\u0000', '\ud800', '\udc00',
        'x'.repeat(1025), null, 7, {name:'x'}]){
        const x=setup();
        await x.request(edit({value}));
        assert.deepEqual(x.updates,[],String(value));
        assert.equal(x.replies[0]?.result,'invalid',String(value));
    }
    for(const value of ['x'.repeat(140), 'A\nB', '\ud800']){
        const x=setup();
        await x.request(edit({field:'about',before:'In a meeting',value}));
        assert.deepEqual(x.updates,[],String(value));
        assert.equal(x.replies[0]?.result,'invalid',String(value));
    }
    for(const fields of [{field:'photo'},{field:'about',value:'x'.repeat(140)},
        {field:'name',value:'Lin'},{before:7},{before:'x'.repeat(257)}]){
        const x=setup();
        await x.request(edit(fields));
        assert.deepEqual(x.updates,[],JSON.stringify(fields));
        assert.equal(x.replies[0]?.result,'invalid',JSON.stringify(fields));
    }
    const longest=setup();
    await longest.request(edit({value:'名'.repeat(25)}));
    assert.equal(longest.updates[0][1],'名'.repeat(25));
    const longestAbout=setup();
    await longestAbout.request(edit({field:'about',before:'In a meeting',value:'简'.repeat(139)}));
    assert.equal(longestAbout.updates[0][1],'简'.repeat(139));
    const inactive=setup();
    inactive.set(null);
    await inactive.request(edit());
    assert.deepEqual(inactive.replies,[]);
    assert.deepEqual(inactive.updates,[]);
});

test('a new edit is not issued while one is in flight; duplicates are ignored',async()=>{
    const x=setup({timeouts:{edit:500}});
    x.mode('hang');
    const first=x.request(edit());
    await tick();
    assert.deepEqual(x.updates,[['name','New']]);
    await x.request(edit({request:requestId(1),value:'Again'}));
    assert.equal(x.updates.length,1);
    assert.equal(x.replies.length,0);
    await x.request(edit({request:requestId(2),value:'Second'}));
    assert.equal(x.updates.length,1);
    assert.equal(x.replies.length,1);
    assert.equal(x.replies[0].request,requestId(2));
    assert.equal(x.replies[0].result,'busy');
    x.release();
    await first;
    await tick();
    assert.equal(x.replies.length,2);
    assert.equal(x.replies[1].request,requestId(1));
    assert.equal(x.replies[1].result,'accepted');
    assert.equal(x.updates.length,1);
});

test('timeouts and errors report an unknown result once and are never retried',async()=>{
    const x=setup({timeouts:{edit:20}});
    x.mode('hang');
    await x.request(edit());
    await tick();
    assert.deepEqual(x.updates,[['name','New']]);
    assert.equal(x.replies.length,1);
    assert.equal(x.replies[0].result,'uncertain');
    assert.equal(x.replies[0].reason,'timeout');
    x.release();
    await tick();
    assert.equal(x.replies.length,1);
    assert.equal(x.updates.length,1);

    const y=setup();
    y.mode('fail');
    await y.request(edit({request:requestId(3)}));
    await tick();
    assert.equal(y.replies.length,1);
    assert.equal(y.replies[0].request,requestId(3));
    assert.equal(y.replies[0].result,'uncertain');
    assert.equal(y.replies[0].reason,'error');
    assert.equal(y.updates.length,1);

    const about=setup({timeouts:{about:20}});
    about.mode('about-hang');
    await about.request(edit({field:'about',before:'In a meeting',value:'New'}));
    await tick();
    assert.deepEqual(about.updates,[]);
    assert.equal(about.replies.length,1);
    assert.equal(about.replies[0].result,'unavailable');
});

test('a disconnect or identity switch during the SDK call suppresses a late result',async()=>{
    for(const action of ['disconnect','switch']){
        const x=setup({timeouts:{edit:500}});
        x.mode('hang');
        const flight=x.request(edit({request:requestId(4)}));
        if(action==='disconnect')x.set(null);
        else x.set({phone:'+12025550133',name:'Lin'});
        x.release();
        await flight;
        assert.deepEqual(x.replies,[],action);
        assert.equal(x.updates.length,1);
    }
});

test('only an explicit empty owner status can be replaced as blank',async()=>{
    for(const rows of [[],[{id:'5551234567@s.whatsapp.net',status:{status:'other'}}],
        [{id:jid}], [{id:jid,status:{}}], [{id:jid,status:{status:''}}],
        [{id:jid,status:{status:null}},{id:jid,status:{status:'old'}}]]){
        const x=setup();
        x.socket.fetchStatus=async()=>rows;
        await x.request({connectionId,request:requestId(1),field:'about'});
        assert.equal(Object.hasOwn(x.replies[0],'about'),false);
        await x.request(edit({request:requestId(2),field:'about',before:'',value:'new'}));
        assert.equal(x.replies[1].result,'unavailable');
        assert.deepEqual(x.updates,[]);
    }
    const x=setup({about:null});
    await x.request(edit({field:'about',before:'',value:'💬'.repeat(139)}));
    assert.equal(x.replies[0].result,'accepted');
    await x.request({connectionId,request:requestId(2),field:'about'});
    assert.equal(x.replies[1].about,'💬'.repeat(139));
    await x.request(edit({request:requestId(3),field:'about',before:x.replies[1].about,value:'New'}));
    assert.equal(x.replies[2].result,'accepted');
});

test('field checks skip unrelated lookups and a missing name cannot be overwritten',async()=>{
    const x=setup();
    x.socket.profilePictureUrl=x.socket.query=async()=>x.calls.push('another field');
    await x.request({connectionId,request:requestId(1),field:'name'});
    assert.deepEqual(x.calls,[]);
    await x.request({connectionId,request:requestId(2),field:'about'});
    assert.deepEqual(x.calls,[['about',jid]]);
    x.set({phone});
    await x.request(edit({request:requestId(3),before:''}));
    assert.equal(x.replies.at(-1).result,'unavailable');
    assert.deepEqual(x.updates,[]);
});

test('timeout does not allow overlapping profile writes until the SDK settles',async()=>{
    const x=setup({timeouts:{edit:20}});
    x.mode('hang');
    await x.request(edit());
    await tick();
    await x.request(edit({request:requestId(2),value:'Later'}));
    assert.deepEqual(x.replies.map(row=>row.result),['uncertain','busy']);
    assert.equal(x.updates.length,1);
    x.release();
    await tick();
    x.mode('ok');
    await x.request(edit({request:requestId(3),value:'Later'}));
    assert.deepEqual(x.replies.map(row=>row.result),['uncertain','busy','accepted']);
});
