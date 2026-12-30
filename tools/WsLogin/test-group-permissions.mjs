import test from 'node:test';
import assert from 'node:assert/strict';
import {groupInfoEditor} from './group-info.mjs';

const jid='120363000000001@g.us',token='a'.repeat(32);
const requestId=n=>String(n).padStart(32,'b').slice(0,32);
const selfJid='12025550101@s.whatsapp.net',selfPhone='+12025550101',ownerJid='12025550199@s.whatsapp.net';
const tick=()=>new Promise(resolve=>setTimeout(resolve,80));

function metadata(role,announce,restrict){
    const self={id:selfJid,phoneNumber:selfJid,admin:role==='owner'?'superadmin':role==='admin'?'admin':undefined};
    const other={id:'12025550102@s.whatsapp.net',phoneNumber:'12025550102@s.whatsapp.net'};
    const owner={id:ownerJid,phoneNumber:ownerJid,admin:'superadmin'};
    return {id:jid,subject:'权限群',desc:'',size:2,
        owner:role==='owner'?selfJid:ownerJid,ownerPn:role==='owner'?selfJid:ownerJid,
        participants:role==='owner'?[self,other]:[owner,self],
        announce,restrict,memberAddMode:false,joinApprovalMode:false,ephemeralDuration:null,creation:1700000000};
}

function setup({role='admin',announce=false,restrict=true,timeouts={}}={}){
    const replies=[],calls=[],updates=[];
    let state={role,announce,restrict},allowed=true,metaMode='ok',editMode='ok';
    let releaseMeta,releaseEdit;
    const socket={
        async groupMetadata(id){
            calls.push(['metadata',id]);
            if(metaMode==='fail')throw Error('offline');
            if(metaMode==='hang')return new Promise(resolve=>{releaseMeta=resolve;});
            if(metaMode==='mismatch')return {...metadata(state.role,state.announce,state.restrict),id:'120363000000002@g.us'};
            return metadata(state.role,state.announce,state.restrict);
        },
        async groupSettingUpdate(id,setting){
            updates.push([id,setting]);
            if(editMode==='hang')return new Promise(resolve=>{releaseEdit=resolve;});
            if(editMode==='fail')throw Error('rejected');
            if(setting==='announcement')state.announce=true;
            else if(setting==='not_announcement')state.announce=false;
            else if(setting==='locked')state.restrict=true;
            else if(setting==='unlocked')state.restrict=false;
        }
    };
    const editor=groupInfoEditor(socket,{selected:(id,t)=>allowed && id===jid && t===token,
        emit:(name,data)=>replies.push({state:name,...data}),
        own:({identity,phone})=>identity===selfJid||phone===selfPhone,timeouts});
    return {replies,calls,updates,editor,state,
        setSelected:value=>{allowed=value;},
        setState:patch=>Object.assign(state,patch),
        mode:(name,value)=>{if(name==='metadata')metaMode=value;else editMode=value;},
        releaseMeta:()=>releaseMeta?.(metadata(state.role,state.announce,state.restrict)),
        releaseEdit:()=>releaseEdit?.()};
}

function edit(editor,fields={}){
    return editor.edit(fields.jid??jid,fields.token??token,fields.request??requestId(1),
        fields.field??'announce',fields.before??false,fields.value??true,fields.role??'admin');
}

test('only the watched group and its current owner/admin can update the two supported settings',async()=>{
    for(const role of ['admin','owner']){
        for(const [field,before,value,setting] of [
            ['announce',false,true,'announcement'],['announce',true,false,'not_announcement'],
            ['restrict',false,true,'locked'],['restrict',true,false,'unlocked']
        ]){
            const x=setup({role,[field]:before});
            assert.equal(edit(x.editor,{field,before,value,role}),true);
            await tick();
            assert.deepEqual(x.updates,[[jid,setting]],JSON.stringify([role,field,before,value]));
            assert.equal(x.replies.length,1);
            assert.deepEqual({...x.replies[0],state:undefined},{
                state:undefined,jid,token,request:requestId(1),field,before,value,role,result:'accepted'});
        }
    }
});

test('a changed role or old setting is rejected before any update call',async()=>{
    for(const [role,expected] of [['member','admin'],['admin','owner'],['owner','admin']]){
        const x=setup({role,announce:false});
        edit(x.editor,{role:expected,before:false,value:true});
        await tick();
        assert.deepEqual(x.updates,[]);
        assert.equal(x.replies[0].result,'stale');
        assert.equal(x.replies[0].reason,'role');
    }
    for(const [field,current,before] of [['announce',true,false],['restrict',true,false],['restrict',false,true]]){
        const x=setup({[field]:current});
        edit(x.editor,{field,before,value:current});
        await tick();
        assert.deepEqual(x.updates,[]);
        assert.equal(x.replies[0].result,'stale');
        assert.equal(x.replies[0].current,current);
    }
    const unavailable=setup();
    unavailable.mode('metadata','fail');
    edit(unavailable.editor);
    await tick();
    assert.deepEqual(unavailable.updates,[]);
    assert.equal(unavailable.replies[0].result,'unavailable');
});

test('missing or ambiguous settings never trigger a guessed update',async()=>{
    const missing=setup();
    missing.mode('metadata','mismatch');
    edit(missing.editor);
    await tick();
    assert.deepEqual(missing.updates,[]);
    assert.equal(missing.replies[0].result,'unavailable');
    const absent=setup({announce:null,restrict:null});
    edit(absent.editor);
    await tick();
    assert.deepEqual(absent.updates,[]);
    assert.equal(absent.replies[0].result,'unavailable');
    assert.equal(absent.replies[0].reason,'missing');
    const noChange=setup();
    assert.equal(edit(noChange.editor,{before:true,value:true}),true);
    assert.deepEqual(noChange.calls,[]);
    assert.equal(noChange.replies[0].result,'invalid');
    assert.equal(noChange.replies[0].reason,'nochange');
});

test('bad targets, fields, values and roles are ignored without a platform call',async()=>{
    const x=setup();
    for(const fields of [
        {jid:'bad@g.us'},{jid:'123456789012345678901234@g.us'},{token:''},{request:'bad'},
        {field:'memberAdd'},{field:'subject'},{before:'false'},{value:1},{role:'member'},{role:'superadmin'}
    ])assert.equal(edit(x.editor,fields),false,JSON.stringify(fields));
    x.setSelected(false);
    assert.equal(edit(x.editor),false);
    await tick();
    assert.deepEqual(x.calls,[]);
    assert.deepEqual(x.updates,[]);
    assert.deepEqual(x.replies,[]);
});

test('a timeout or error reports uncertainty once and is never retried',async()=>{
    const x=setup({timeouts:{edit:30}});
    x.mode('edit','hang');
    assert.equal(edit(x.editor),true);
    await tick();
    assert.deepEqual(x.updates,[[jid,'announcement']]);
    assert.equal(x.replies.length,1);
    assert.equal(x.replies[0].result,'uncertain');
    assert.equal(x.replies[0].reason,'timeout');
    edit(x.editor,{request:requestId(9)});
    await tick();
    assert.equal(x.replies[1]?.result,'busy');
    assert.equal(x.updates.length,1);
    x.releaseEdit();
    await tick();
    assert.equal(x.replies.length,2);
    assert.equal(x.updates.length,1);
    x.mode('edit','ok');
    edit(x.editor,{request:requestId(10)});
    await tick();
    assert.equal(x.replies[2]?.result,'accepted');

    const failed=setup();
    failed.mode('edit','fail');
    edit(failed.editor,{request:requestId(2)});
    await tick();
    assert.equal(failed.replies.length,1);
    assert.equal(failed.replies[0].request,requestId(2));
    assert.equal(failed.replies[0].result,'uncertain');
    assert.equal(failed.replies[0].reason,'error');
    assert.equal(failed.updates.length,1);
});

test('cancellation while waiting for fresh metadata never reaches the group',async()=>{
    const x=setup();
    x.mode('metadata','hang');
    edit(x.editor);
    x.editor.cancel(requestId(1));
    x.releaseMeta();
    await tick();
    assert.deepEqual(x.updates,[]);
    assert.deepEqual(x.replies,[]);
});

test('ambiguous membership must not confer the first matching role',async()=>{
    const updates=[],replies=[];
    const editor=groupInfoEditor({
        async groupMetadata(){return metadata('member',false,true);},
        async groupSettingUpdate(...args){updates.push(args);}
    },{selected:()=>true,own:()=>true,emit:(_,reply)=>replies.push(reply)});
    edit(editor,{role:'owner'});
    await tick();
    assert.deepEqual(updates,[]);
    assert.equal(replies[0]?.result,'unavailable');
});

test('an in-flight edit rejects duplicates and replaces nothing with busy',async()=>{
    const x=setup({timeouts:{edit:500}});
    x.mode('edit','hang');
    const first=edit(x.editor,{request:requestId(3)});
    await tick();
    assert.equal(first,true);
    assert.equal(edit(x.editor,{request:requestId(3),value:false}),true);
    assert.equal(x.updates.length,1);
    assert.equal(x.replies.length,0);
    edit(x.editor,{request:requestId(4),value:false});
    assert.equal(x.updates.length,1);
    assert.equal(x.replies.length,1);
    assert.equal(x.replies[0].request,requestId(4));
    assert.equal(x.replies[0].result,'busy');
    x.releaseEdit();
    await tick();
    assert.equal(x.updates.length,1);
    assert.equal(x.replies.filter(r=>r.request===requestId(3)).length,1);
    assert.equal(x.replies.find(r=>r.request===requestId(3)).result,'accepted');
});

test('a lost grant, close or late metadata/update reply never emits a result',async()=>{
    for(const phase of ['metadata','update']){
        const x=setup({timeouts:{edit:500}});
        if(phase==='metadata'){
            x.mode('metadata','hang');
            edit(x.editor,{request:requestId(5)});
            x.setSelected(false);
            x.releaseMeta();
            await tick();
            assert.deepEqual(x.updates,[]);
        }else{
            x.mode('edit','hang');
            edit(x.editor,{request:requestId(6)});
            await tick();
            x.setSelected(false);
            x.releaseEdit();
            await tick();
            assert.equal(x.updates.length,1);
        }
        assert.deepEqual(x.replies,[],phase);
    }
    const closed=setup();
    closed.mode('metadata','hang');
    edit(closed.editor,{request:requestId(7)});
    closed.editor.close();
    closed.releaseMeta();
    await tick();
    assert.deepEqual(closed.replies,[]);
    assert.equal(edit(closed.editor,{request:requestId(8)}),false);
});
