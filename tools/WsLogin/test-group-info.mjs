import assert from 'node:assert/strict';
import test from 'node:test';
import {groupInfo,groupInfoReader} from './group-info.mjs';

const jid='120363000000001@g.us',token='a'.repeat(32);
const request='1'.repeat(32);
const settle=()=>new Promise(resolve=>setImmediate(resolve));

function fixture(){
    return {
        id:jid,subject:'  售后群  ',desc:'第一行\n第二行',
        owner:'4242@lid',ownerPn:'12025550199@s.whatsapp.net',size:3,
        participants:[
            {id:'4242@lid',phoneNumber:'12025550199@s.whatsapp.net',admin:'superadmin'},
            {id:'12025550101@s.whatsapp.net',lid:'1001@lid',name:'Admin Name',username:'admin_user',admin:'admin'},
            {id:'12025550102@s.whatsapp.net',notify:'Member Name'}
        ],
        announce:true,restrict:false,memberAddMode:true,joinApprovalMode:false,
        ephemeralDuration:86400,creation:1700000000,linkedParent:'12345@g.us',
        inviteCode:'must-not-leak',imgUrl:'https://example.invalid/must-not-leak'
    };
}

test('group info keeps only a validated whitelist and maps owner/administrator roles',()=>{
    const data=groupInfo(fixture(),jid,({identity,phone})=>identity==='4242@lid'||phone==='+12025550199');
    assert.equal(data.id,jid);
    assert.equal(data.title,'售后群');
    assert.equal(data.description,'第一行\n第二行');
    assert.equal(data.owner,'4242@lid');
    assert.equal(data.ownerPhone,'+12025550199');
    assert.equal(data.size,3);
    assert.equal(data.complete,true);
    assert.equal(data.myRole,'owner');
    assert.equal(data.self,0);
    assert.deepEqual(data.members,[
        {identity:'4242@lid',phone:'+12025550199',name:'',username:'',role:'owner'},
        {identity:'1001@lid',phone:'+12025550101',name:'Admin Name',username:'admin_user',role:'admin'},
        {identity:'12025550102@s.whatsapp.net',phone:'+12025550102',name:'Member Name',username:'',role:'member'}
    ]);
    assert.equal(data.announce,true);
    assert.equal(data.restrict,false);
    assert.equal(data.memberAdd,true);
    assert.equal(data.joinApproval,false);
    assert.equal(data.ephemeral,86400);
    assert.equal(data.community,'12345@g.us');
    assert.equal(data.created,1700000000);
    assert(!Object.hasOwn(data,'inviteCode') && !Object.hasOwn(data,'imgUrl'));
});

test('group info rejects a mismatched or malformed snapshot instead of guessing',()=>{
    const mismatched=fixture();mismatched.id='120363000000002@g.us';
    assert.throws(()=>groupInfo(mismatched,jid));
    const duplicate=fixture();duplicate.size=4;
    duplicate.participants.push({id:'12025550102@s.whatsapp.net'});
    assert.throws(()=>groupInfo(duplicate,jid));
    const badIdentity=fixture();
    badIdentity.participants=[{id:'not-a-user',admin:'member'}];
    assert.throws(()=>groupInfo(badIdentity,jid));
    const tooMany=fixture();tooMany.participants=Array.from({length:4097},()=>({id:jid}));
    assert.throws(()=>groupInfo(tooMany,jid));
    const sizeMismatch=fixture();sizeMismatch.size=5;
    const partial=groupInfo(sizeMismatch,jid);
    assert.equal(partial.complete,false);
    assert.equal(partial.size,5);
    assert.equal(partial.members.length,3);
});

test('the reader requires a selected current grant and reports read failures without throwing',async()=>{
    let allowed=true,calls=0,metadata=fixture();
    const events=[];
    const reader=groupInfoReader({async groupMetadata(){
        calls++;
        return metadata;
    }},{selected:(id,t)=>allowed && id===jid && t===token,emit:(state,data)=>events.push({state,data}),own:()=>false});
    assert.equal(reader.read(jid,'b'.repeat(32),request),false);
    assert.equal(reader.read('bad@g.us',token,request),false);
    assert.equal(calls,0);
    assert.equal(reader.read(jid,token,request),true);
    await settle();
    assert.equal(calls,1);
    assert.equal(events.length,1);
    assert.equal(events[0].state,'group-info');
    assert.equal(events[0].data.ok,true);
    assert.equal(events[0].data.jid,jid);
    assert.equal(events[0].data.token,token);
    assert.equal(events[0].data.data.myRole,'');

    metadata={...fixture(),id:'120363000000002@g.us'};
    reader.read(jid,token,request);
    await settle();
    assert.equal(events.length,2);
    assert.equal(events[1].data.ok,false);
    assert(!Object.hasOwn(events[1].data,'data'));

    allowed=false;
    reader.read(jid,token,request);
    await settle();
    assert.equal(events.length,2);
});

test('a read that loses its grant before the platform reply emits nothing',async()=>{
    let allowed=true,release,events=[];
    const reader=groupInfoReader({groupMetadata:()=>new Promise(resolve=>{release=resolve;})},{
        selected:()=>allowed,emit:(state,data)=>events.push({state,...data})});
    reader.read(jid,token,request);
    allowed=false;
    release(fixture());
    await settle();
    assert.deepEqual(events,[]);
});

test('closing stops queued reads and ignores an in-flight reply',async()=>{
    let release,events=[],calls=0;
    const reader=groupInfoReader({groupMetadata:()=>{calls++;return new Promise(resolve=>{release=resolve;});}},{
        selected:()=>true,emit:(state,data)=>events.push({state,...data})});
    assert.equal(reader.read(jid,token,request),true);
    reader.close();
    assert.equal(reader.read(jid,token,request),false);
    release(fixture());
    await settle();
    assert.equal(calls,1);
    assert.deepEqual(events,[]);
});

test('only the latest uncancelled panel may receive a roster',async()=>{
    const replies=[],events=[];
    const reader=groupInfoReader({groupMetadata:()=>new Promise(r=>replies.push(r))},{
        selected:()=>true,emit:(state,data)=>events.push(data)});
    const other='2'.repeat(32);
    assert.equal(reader.read(jid,token),false);
    reader.read(jid,token,request);
    reader.read(jid,token,other);
    reader.cancel(request);
    replies[1](fixture());
    replies[0](fixture());
    await settle();
    assert.deepEqual(events.map(e=>e.request),[other]);
    reader.read(jid,token,request);
    reader.cancel(request);
    replies[2](fixture());
    await settle();
    assert.equal(events.length,1);
});
