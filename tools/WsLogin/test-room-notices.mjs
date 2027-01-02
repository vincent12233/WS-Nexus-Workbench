import assert from 'node:assert/strict';
import test from 'node:test';
import {mentionTargets,roomMentions,roomNotices} from './room-notices.mjs';

const jid='120363000000001@g.us';
const own=({identity,phone})=>identity==='4242@lid' || phone==='+12025550199' || identity==='12025550199@s.whatsapp.net';
const member=(jid,extra)=>({tag:'participant',attrs:{jid,...extra}});
const node=(content,attrs)=>({tag:'notification',attrs:{type:'w:gp2',from:jid,id:'event',t:'1730000000',...attrs},content:[].concat(content)});
const admin={participant:'31@lid',participant_pn:'12025550101@s.whatsapp.net'};
const boss={identity:'31@lid',phone:'+12025550101'};
const guest={identity:'32@lid',phone:'+12025550102'};
const joining=member('32@lid',{phone_number:'12025550102@s.whatsapp.net'});
const only=(...args)=>{const rows=roomNotices(node(...args),jid,own);assert.equal(rows.length,1);return rows[0];};

test('group events keep who acted and who was affected',()=>{
    assert.deepEqual(only({tag:'add',content:[joining]},admin),
        {id:'event/0',at:1730000000,actor:boss,kind:'add',people:[guest],total:1});
    for(const attrs of [{},{participant:'32@lid'},{participant_pn:'12025550102@s.whatsapp.net'}])
        assert.equal(only({tag:'add',content:[joining]},attrs).kind,'join');
    assert.equal(only({tag:'add',attrs:{reason:'invite'},content:[joining]},admin).kind,'join');
    assert.equal(only({tag:'remove',content:[joining]},admin).kind,'remove');
    assert.equal(only({tag:'remove',content:[joining]},{participant:'32@lid'}).kind,'leave');
    for(const kind of ['promote','demote','leave'])assert.equal(only({tag:kind,content:[joining]},admin).kind,kind);
    // An address of this seat never leaves the helper as somebody else's number.
    assert.deepEqual(only({tag:'promote',content:[member('4242@lid')]},admin).people,[{me:true}]);
    assert.deepEqual(only({tag:'subject',attrs:{subject:'  新群名\n二 '}},{participant:'4242:7@lid'}),
        {id:'event/0',at:1730000000,actor:{me:true},kind:'subject',text:'新群名 二'});
    for(const kind of ['description','announcement','not_announcement','locked','unlocked'])assert.equal(only({tag:kind},admin).kind,kind);
    assert.deepEqual(roomNotices(node([{tag:'subject',attrs:{subject:'一'}},{tag:'locked'}]),jid,own).map(r=>r.id),['event/0','event/1']);
});

test('damaged or unrelated events are ignored and large ones are bounded',()=>{
    const mixed=only({tag:'add',content:[member('bad'),joining,joining,member('33@lid',{phone_number:'x'})]},admin);
    assert.deepEqual([mixed.people,mixed.total],[[guest],1]);
    const many=only({tag:'add',content:Array.from({length:70},(_,i)=>member(1000+i+'@lid'))},admin);
    assert.deepEqual([many.people.length,many.total],[50,70]);
    for(const content of [{tag:'add',content:[member('bad')]},{tag:'add'},{tag:'subject',attrs:{subject:' '}},
        {tag:'subject',attrs:{subject:'x'.repeat(121)}},{tag:'invite',attrs:{code:'secret'}},{tag:'toString'},null])
        assert.deepEqual(roomNotices(node([content],admin),jid,own),[]);
    const far=String(Math.floor(Date.now()/1000)+90000);
    for(const attrs of [{from:'987654321@g.us'},{type:'picture'},{id:''},{id:'a b'},{id:5},{t:'soon'},{t:'1000000000'},{t:far}])
        assert.deepEqual(roomNotices(node({tag:'locked'},attrs),jid,own),[]);
    for(const value of [undefined,null,{},{tag:'notification'}])assert.deepEqual(roomNotices(value,jid,own),[]);
});

test('only addressed numbers of the text become mentions',()=>{
    const context={mentionedJid:['32@lid','12025550101:3@s.whatsapp.net','4242@lid','55@lid',null,{},'x@lid']};
    assert.deepEqual(roomMentions('@32 @12025550101，@4242 @77 @5500',context,own),
        [{token:'32'},{token:'12025550101',phone:'+12025550101'},{token:'4242',me:true}]);
    for(const [body,value] of [['@32',undefined],['@32',{}],['@32',{mentionedJid:'32@lid'}],['@321',context],['32',context],[null,context]])
        assert.equal(roomMentions(body,value,own),undefined);
});

test('a mention is only sent to a current member whose number is in the text',async()=>{
    let asked=0;
    const socket={async groupMetadata(id){asked++;return {id,participants:[{id:'32@lid',phoneNumber:'12025550102@s.whatsapp.net'},
        {id:'12025550101@s.whatsapp.net'},null]};}};
    assert.deepEqual(await mentionTargets(socket,jid,'@12025550102 @12025550101',['+12025550102','+12025550101']),
        ['12025550102@s.whatsapp.net','12025550101@s.whatsapp.net']);
    await assert.rejects(mentionTargets(socket,jid,'@12025550103',['+12025550103']),/left/);
    await assert.rejects(mentionTargets({async groupMetadata(){return {id:'987654321@g.us',participants:[]};}},jid,'@12025550102',['+12025550102']));
    const count=asked;
    for(const [text,phones] of [['@120255501020',['+12025550102']],['12025550102',['+12025550102']],['@12025550102',[]],
        ['@12025550102',['+12025550102','+12025550102']],['@12025550102',['12025550102']],['@12025550102','+12025550102']])
        await assert.rejects(mentionTargets(socket,jid,text,phones),/invalid/);
    assert.equal(asked,count);
});
