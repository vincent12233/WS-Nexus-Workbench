import assert from 'node:assert/strict';
import {createCipheriv,createHash,createHmac} from 'node:crypto';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {groupText} from './desktop-history.mjs';
import {pollCard,pollVote,storedVotes} from './polls.mjs';
import {ephemeralPlaceholder,privateText,viewOncePlaceholder} from './private-chat.mjs';
import {deskReceipts} from './receipts.mjs';

// Synthetic people only.
const phone='+12025550123',peer='12025550123@s.whatsapp.net',other='12025550127@s.whatsapp.net',group='123456789@g.us';
const me='12025550121@s.whatsapp.net',mine='8888@lid',secret=new Uint8Array(32).fill(7),stamp=1730000001;
const flush=()=>new Promise(resolve=>setTimeout(resolve,5));
const poll=(fields={})=>({name:'周五去哪里',options:['海边','山上','不去'].map(optionName=>({optionName})),selectableOptionsCount:1,...fields});
const sealed={encPayload:new Uint8Array(20).fill(3),encIv:new Uint8Array(12).fill(4)};
const hash=name=>createHash('sha256').update(name).digest();

test('a poll keeps its question, choices and secret beside an unchanged text',()=>{
    const message={pollCreationMessageV3:poll(),messageContextInfo:{messageSecret:secret}};
    const key={remoteJid:peer,id:'p',fromMe:false},item={key,messageTimestamp:stamp,message};
    const card={name:'周五去哪里',options:['海边','山上','不去'],max:1,secret:Buffer.from(secret).toString('base64')};
    const row=privateText(item,peer,'');
    assert.equal(row.body,'周五去哪里');
    assert.deepEqual(row.poll,card);
    const room=groupText({...item,key:{remoteJid:group,id:'p',fromMe:false,participant:peer}},true,()=>false);
    assert.equal(room.body,'[投票，请在手机上查看]');
    assert.deepEqual(room.poll,card);

    // The secret can also stand on the outer row, and a later client wraps the poll once more.
    const wrapped={pollCreationMessageV4:{message:{pollCreationMessage:poll({selectableOptionsCount:0})}},messageContextInfo:{messageSecret:secret}};
    assert.deepEqual(privateText({...item,message:wrapped},peer,'').poll,{...card,max:0});
    assert.deepEqual(pollCard({message:{},messageSecret:secret},{pollCreationMessage:poll()}),card);
    assert.equal(pollCard({message:{}},{pollCreationMessage:poll()}).secret,undefined);
    assert.equal(pollCard({message:{},messageSecret:new Uint8Array(31)},{pollCreationMessage:poll()}).secret,undefined);

    // An unusable poll is only a text. A limited one stays closed.
    for(const fields of [{name:''},{options:[]},{options:[{optionName:'同名'},{optionName:'同名'}]},{options:[{optionName:' '}]},
        {options:Array.from({length:33},(_,i)=>({optionName:'选项'+i}))},{options:[{optionName:'长'.repeat(301)}]}])
        assert.equal(pollCard(item,{pollCreationMessage:poll(fields)}),undefined);
    for(const [limited,body] of [[{pollCreationMessage:poll({contextInfo:{expiration:86400}})},ephemeralPlaceholder],
        [{viewOnceMessage:{message:{pollCreationMessage:poll()}}},viewOncePlaceholder]]){
        const closed=privateText({...item,message:limited},peer,'');
        assert.equal(closed.body,body);
        assert(!JSON.stringify(closed).includes('海边'));
    }
});

test('a vote is passed on sealed, and only when its packet is whole',()=>{
    const target={remoteJid:group,id:'p',fromMe:true},item={key:{remoteJid:group,id:'v',fromMe:false,participant:peer},
        messageTimestamp:stamp,message:{pollUpdateMessage:{pollCreationMessageKey:target,vote:sealed,senderTimestampMs:stamp*1000+5}}};
    assert.deepEqual(pollVote(item),{target,mine:false,at:stamp*1000+5,
        iv:Buffer.from(sealed.encIv).toString('base64'),payload:Buffer.from(sealed.encPayload).toString('base64')});
    const update=fields=>({...item,message:{pollUpdateMessage:{...item.message.pollUpdateMessage,...fields}}});
    assert.equal(pollVote(update({senderTimestampMs:undefined})).at,stamp*1000);
    for(const broken of [update({vote:undefined}),update({vote:{...sealed,encIv:new Uint8Array(11)}}),
        update({vote:{...sealed,encPayload:new Uint8Array(15)}}),update({vote:{...sealed,encPayload:new Uint8Array(5000)}}),
        update({pollCreationMessageKey:undefined}),{...item,messageStubType:1},{...item,message:{}}])assert.equal(pollVote(broken),undefined);

    const row=(fromMe,selectedOptions)=>({pollUpdateMessageKey:{fromMe,participant:peer},vote:{selectedOptions},senderTimestampMs:stamp*1000});
    assert.deepEqual(storedVotes({pollUpdates:[row(false,[hash('海边')]),row(true,[]),row(false,[new Uint8Array(3)]),{}]})
        .map(({mine,chosen})=>[mine,chosen]),[[false,[hash('海边').toString('base64')]],[true,[]]]);
    assert.deepEqual(storedVotes({}),[]);
});

function setup(groupChat,options={}){
    const state={live:true,token:'first',packets:[],numbers:{'9999@lid':'12025550123:7@s.whatsapp.net'},aliases:{[peer]:'9999:2@lid'}};
    const socket={ev:new EventEmitter(),ws:new EventEmitter(),user:{id:'12025550121:2@s.whatsapp.net',lid:'8888:3@lid'},
        signalRepository:{lidMapping:{getPNForLID:async jid=>state.numbers[jid],getLIDForPN:async jid=>state.aliases[jid]}}};
    const handlers=deskReceipts({socket,groupChat,live:()=>state.live,active:()=>state.live,watch:jid=>jid===group?state.token:null,
        selfAddress:jid=>[me,mine].includes(jid),disputed:new Set(),selected:(jid,token)=>state.live && token===state.token,
        emit:(event,row)=>state.packets.push({event,...row}),receiving:()=>true,includes:value=>value===phone,allowed:async()=>!state.archived,
        archive:{permits:()=>!state.archived},includeArchived:()=>state.archived,memberReceipts:groupChat,...options});
    return Object.assign(state,handlers);
}
const packet=(key,target,fields={})=>({key:{id:'v',...key},messageTimestamp:stamp,
    message:{pollUpdateMessage:{pollCreationMessageKey:{id:'p',...target},vote:sealed,senderTimestampMs:stamp*1000,...fields}}});
const seal={iv:Buffer.from(sealed.encIv).toString('base64'),payload:Buffer.from(sealed.encPayload).toString('base64')};

test('a group vote names both sides by every verified address',async()=>{
    const s=setup(true),row=fields=>({event:'desktop-vote',jid:group,token:'first',id:'p',at:stamp*1000,...seal,...fields});
    s.vote(packet({remoteJid:group,fromMe:false,participant:'9999:4@lid'},{remoteJid:group,fromMe:true}));
    s.vote(packet({remoteJid:group,fromMe:false,participant:'777@lid'},{remoteJid:group,fromMe:false,participant:peer}));
    s.vote(packet({remoteJid:group,fromMe:true},{remoteJid:group,fromMe:false,participant:other}));
    // Another group, ourselves under somebody else's name and a poll without an author.
    s.vote(packet({remoteJid:'987654321@g.us',fromMe:false,participant:peer},{fromMe:true}));
    s.vote(packet({remoteJid:group,fromMe:false,participant:mine},{fromMe:true}));
    s.vote(packet({remoteJid:group,fromMe:false,participant:peer},{fromMe:false}));
    await flush();
    assert.deepEqual(s.packets,[
        row({outgoing:true,mine:false,identity:'9999@lid',phone,voters:['9999@lid',peer],creators:[me,mine]}),
        row({outgoing:false,mine:false,identity:'777@lid',phone:'',voters:['777@lid'],creators:[peer,'9999@lid']}),
        row({outgoing:false,mine:true,voters:[me,mine],creators:[other]})]);

    // Reselecting the group while a number is being looked up drops the vote.
    s.packets.length=0;
    const slow=Promise.withResolvers();
    s.numbers={get '777@lid'(){return slow.promise;}};
    s.vote(packet({remoteJid:group,fromMe:false,participant:'777@lid'},{fromMe:true}));
    await flush();
    s.token='second';slow.resolve(other);
    await flush();
    assert.deepEqual(s.packets,[]);

    const monitor=setup(true,{memberReceipts:false});
    monitor.vote(packet({remoteJid:group,fromMe:false,participant:peer},{fromMe:true}));
    monitor.embedded({key:{remoteJid:group,id:'p',fromMe:true},pollUpdates:[{pollUpdateMessageKey:{fromMe:false,participant:peer},
        vote:{selectedOptions:[]},senderTimestampMs:stamp*1000}]},{jid:group,token:'first'});
    await flush();
    assert.deepEqual(monitor.packets,[]);
});

test('a private vote follows the scope of its conversation',async()=>{
    const s=setup(false),row=fields=>({event:'desktop-vote',phone,id:'p',at:stamp*1000,...seal,...fields});
    await s.replayChange(packet({remoteJid:'9999:1@lid',fromMe:false},{fromMe:true}),'notify');
    await s.replayChange(packet({remoteJid:peer,fromMe:true},{fromMe:false}),'notify');
    await s.replayChange(packet({remoteJid:other,fromMe:false},{fromMe:true}),'notify');
    await flush();
    assert.deepEqual(s.packets,[row({outgoing:true,mine:false,voters:['9999@lid',peer],creators:[me,mine]}),
        row({outgoing:false,mine:true,voters:[me,mine],creators:[peer,'9999@lid']})]);
    s.packets.length=0;s.archived=true;
    await s.replayChange(packet({remoteJid:peer,fromMe:false},{fromMe:true}),'notify');
    assert.deepEqual(s.packets.map(p=>p.archived),[true]);
    s.packets.length=0;s.live=false;
    await s.replayChange(packet({remoteJid:peer,fromMe:false},{fromMe:true}),'notify');
    assert.deepEqual(s.packets,[]);
});

test('history brings the votes that the phone had already opened',async()=>{
    const votes=[{pollUpdateMessageKey:{fromMe:false,participant:'9999@lid'},vote:{selectedOptions:[hash('山上')]},senderTimestampMs:stamp*1000},
        {pollUpdateMessageKey:{fromMe:true},vote:{selectedOptions:[]},senderTimestampMs:stamp*1000+1}];
    const chosen=[hash('山上').toString('base64')],base={event:'desktop-vote',id:'p',outgoing:true};
    const s=setup(true);
    s.embedded({key:{remoteJid:group,id:'p',fromMe:true},pollUpdates:votes},{jid:group,token:'first',history:true});
    await flush();
    assert.deepEqual(s.packets,[{...base,jid:group,token:'first',mine:false,at:stamp*1000,identity:'9999@lid',phone,chosen},
        {...base,jid:group,token:'first',mine:true,at:stamp*1000+1,chosen:[]}]);
    const p=setup(false);
    p.embedded({key:{remoteJid:peer,id:'p',fromMe:true},pollUpdates:votes},{phone,archived:true});
    p.embedded({key:{remoteJid:other,id:'p',fromMe:true},pollUpdates:votes},{phone:'+12025550127'});
    assert.deepEqual(p.packets,[{...base,phone,archived:true,mine:false,at:stamp*1000,chosen},{...base,phone,archived:true,mine:true,at:stamp*1000+1,chosen:[]}]);
});

// The desktop opens votes itself. This is the construction that its scenarios seal with, checked
// here against the SDK, so that both sides follow the platform's scheme rather than each other.
test('a vote sealed for the desktop scenarios opens with the SDK',async()=>{
    const {decryptPollVote}=await import('@whiskeysockets/baileys');
    const mac=(key,data)=>createHmac('sha256',key).update(data).digest();
    const id='P1',iv=Buffer.alloc(12,5),names=['海边','山上'];
    const key=mac(mac(Buffer.alloc(32),secret),id+peer+mine+'Poll Vote\x01');
    const box=createCipheriv('aes-256-gcm',key,iv).setAAD(Buffer.from(id+'\0'+mine));
    const text=Buffer.concat(names.flatMap(name=>[Buffer.from([10,32]),hash(name)]));
    const encPayload=Buffer.concat([box.update(text),box.final(),box.getAuthTag()]);
    const context={pollCreatorJid:peer,pollMsgId:id,pollEncKey:secret,voterJid:mine};
    assert.deepEqual(decryptPollVote({encPayload,encIv:iv},context).selectedOptions.map(value=>Buffer.from(value)),names.map(hash));
    assert.throws(()=>decryptPollVote({encPayload,encIv:iv},{...context,voterJid:me}));
});
