import test from 'node:test';
import assert from 'node:assert/strict';
import {
    ephemeralPlaceholder,privateChannel,privateContent,privateMessage,privateText,viewOncePlaceholder
} from './private-chat.mjs';
import {directHistory} from './chat-history.mjs';
import {desktopHistory,groupText} from './desktop-history.mjs';
import {mediaInbox} from './media.mjs';
import {liveGroupSpeech} from './members.mjs';

const phone='+12025550121',peer='12025550121@s.whatsapp.net',group='123456789@g.us';
const secret='不得保存的原文';
const timedText={extendedTextMessage:{text:secret,contextInfo:{expiration:86400,ephemeralSettingTimestamp:1900000000}}};
const timedMedia=caption=>({imageMessage:{caption,fileLength:1,fileSha256:Buffer.alloc(32),
    contextInfo:{expiration:86400}}});
const onceText={viewOnceMessage:{message:{conversation:secret}}};
const onceMedia={viewOnceMessage:{message:{imageMessage:{caption:secret,fileLength:1,fileSha256:Buffer.alloc(32)}}}};
const item=(id,message,at=1000)=>({key:{remoteJid:peer,id,fromMe:false},messageTimestamp:at,message});
const groupItem=(id,message,at=1000)=>({key:{remoteJid:group,id,fromMe:false,
    participant:'12025550101@s.whatsapp.net'},messageTimestamp:at,message});
const visible=row=>{assert(row);return row.body;};

test('direct private parsing hides expiring and one-time content but preserves ordinary wrappers',()=>{
    const parse=message=>privateText(item('content',message),peer,'');
    for(const [message,expected] of [
        [timedText,ephemeralPlaceholder],
        [{ephemeralMessage:{message:timedText}},ephemeralPlaceholder],
        [timedMedia(secret),ephemeralPlaceholder],
        [{ephemeralMessage:{message:timedMedia(secret)}},ephemeralPlaceholder],
        [{documentWithCaptionMessage:{message:{documentMessage:{...timedMedia(secret).imageMessage,fileName:'a.txt'}}}},ephemeralPlaceholder],
        [{associatedChildMessage:{message:{imageMessage:timedMedia(secret).imageMessage}},
            messageContextInfo:{messageAssociation:{associationType:1,parentMessageKey:{remoteJid:peer}}}},ephemeralPlaceholder],
        [{associatedChildMessage:{message:{imageMessage:{...timedMedia(secret).imageMessage,viewOnce:true}}},
            messageContextInfo:{messageAssociation:{associationType:1,parentMessageKey:{remoteJid:peer}}}},viewOncePlaceholder],
        [{viewOnceMessage:{message:{conversation:secret}}},viewOncePlaceholder],
        [{viewOnceMessageV2:{message:{extendedTextMessage:{text:secret}}}},viewOncePlaceholder],
        [{viewOnceMessageV2Extension:{message:{conversation:secret}}},viewOncePlaceholder],
        [{imageMessage:{caption:secret,fileLength:1,fileSha256:Buffer.alloc(32),viewOnce:true}},viewOncePlaceholder],
        [onceMedia,viewOncePlaceholder]
    ])assert.equal(visible(parse(message)),expected);
    assert(!JSON.stringify(parse(timedText)).includes(secret));
    assert.deepEqual(privateMessage(item('restricted',timedText),peer,''),{kind:'ephemeral'});
    assert.equal(privateContent(item('restricted',timedText),peer,''),undefined);
    assert(!JSON.stringify(parse(onceText)).includes(secret));
    assert.equal(visible(parse({conversation:'普通消息'})),'普通消息');
    assert.equal(visible(parse({ephemeralMessage:{message:{extendedTextMessage:{text:'普通包装'}}}})),'普通包装');
    assert.equal(visible(parse({extendedTextMessage:{text:'零期限',contextInfo:{expiration:0}}})),'零期限');
    // A quoted expiring or one-time message must not erase the normal outer reply.
    const outer=parse({extendedTextMessage:{text:'外层正常',contextInfo:{quotedMessage:{
        extendedTextMessage:{text:secret,contextInfo:{expiration:86400}}
    }}}});
    assert.equal(visible(outer),'外层正常');
    assert(!JSON.stringify(outer).includes(secret));
    const viewQuoted=parse({extendedTextMessage:{text:'外层正常',contextInfo:{quotedMessage:{viewOnceMessage:{message:{conversation:secret}}}}}});
    assert.equal(visible(viewQuoted),'外层正常');
    const echo=(message,destination=peer)=>({key:{remoteJid:peer,id:'echo',fromMe:true},messageTimestamp:1000,
        message:{deviceSentMessage:{destinationJid:destination,message}}});
    assert.equal(privateText(echo({ephemeralMessage:{message:timedText}}),peer,'').body,ephemeralPlaceholder);
    assert.equal(privateText(echo({viewOnceMessage:{message:{conversation:secret}}}),peer,'').body,viewOncePlaceholder);
    assert.equal(privateText(echo(timedText,'12025550122@s.whatsapp.net'),peer,''),undefined);
});

test('direct private live and backfill emit only safe placeholder rows',async()=>{
    const events=[];let requests=0;
    const channel=privateChannel(phone,null,(name,data)=>events.push({name,...data}),()=>true);
    channel.attach({signalRepository:{lidMapping:{getLIDForPN:async()=>''}},
        fetchMessageHistory:async()=>{requests++;return 'request-1';}});
    await channel.open();
    channel.messages([
        item('anchor',{conversation:'普通消息'},1000),
        item('live-timed',timedText,1000),
        item('live-once',onceText,1000)
    ]);
    const live=events.filter(e=>e.name==='private-text');
    assert.deepEqual(live.map(e=>[e.key,e.body]),[
        ['anchor','普通消息'],['live-timed',ephemeralPlaceholder],['live-once',viewOncePlaceholder]
    ]);
    for(let i=0;i<20&&!events.some(e=>e.name==='private-history'&&e.result==='requested');i++)
        await new Promise(resolve=>setImmediate(resolve));
    assert.equal(requests,1);
    assert(events.some(e=>e.name==='private-history'&&e.result==='requested'));
    channel.historyBatch({peerDataRequestSessionId:'request-1',messages:[
        item('old.timed',timedText,900),item('old.once',onceText,800),item('old.media',timedMedia(secret),700)
    ]});
    const all=events.filter(e=>e.name==='private-text');
    assert.deepEqual(all.slice(-3).map(e=>[e.key,e.body]),[
        ['old.timed',ephemeralPlaceholder],['old.once',viewOncePlaceholder],['old.media',ephemeralPlaceholder]
    ]);
    assert(!JSON.stringify(all).includes(secret));
    channel.close();
});

test('WebMessageInfo lifetime applies before opening text or preparing any file',()=>{
    const checks=[
        [{ephemeralDuration:86400},ephemeralPlaceholder],
        [{ephemeralDuration:'604800'},ephemeralPlaceholder],
        [{ephemeralStartTimestamp:{toString:()=> '1730000000'}},ephemeralPlaceholder],
        [{isViewOnce:true},viewOncePlaceholder]
    ];
    const inbox=mediaInbox(()=>assert.fail('protected attachment offered'),null,()=>true);
    for(const [fields,expected] of checks){
        const text={conversation:secret};
        const row=privateText({...item('code',text),...fields},peer,'');
        assert.equal(row.body,expected);
        assert.equal(groupText({...groupItem('code',text),...fields},true).body,expected);
        const image={imageMessage:{fileLength:1,fileSha256:Buffer.alloc(32),caption:secret}};
        inbox.offer({...item('photo',image),...fields},phone);
    }
    // A wrapped view-once from another destination still fails routing checks.
    const bad={...item('other',{...onceText,deviceSentMessage:{destinationJid:'1234567@s.whatsapp.net'}})};
    bad.key.fromMe=true;
    assert.equal(privateText(bad,peer,''),undefined);
    const normal={extendedTextMessage:{text:'reply',contextInfo:{ephemeralSettingTimestamp:12345,
        quotedMessage:{extendedTextMessage:{text:secret,contextInfo:{expiration:86400}}}}}};
    assert.equal(privateText({...item('reply',normal),ephemeralDuration:0,ephemeralStartTimestamp:0},peer,'').body,'reply');
});

test('direct private history import keeps placeholders and never offers the hidden attachment',async()=>{
    const rows=[],offers=[];
    await directHistory({messages:[
        item('plain',{conversation:'普通消息'}),item('timed',timedText),item('once',onceText),
        item('media',timedMedia(secret))
    ]},async()=>null,batch=>rows.push(...batch.texts),()=>true,()=>true,()=>true,undefined,
    {onMedia:item=>offers.push(item)});
    assert.deepEqual(rows.map(row=>[row.key,row.body]),[
        ['plain','普通消息'],['timed',ephemeralPlaceholder],['once',viewOncePlaceholder],['media',ephemeralPlaceholder]
    ]);
    assert.equal(offers.length,0);
    assert(!JSON.stringify(rows).includes(secret));
});

test('group realtime and manual backfill replace limited content and suppress hidden attention',async()=>{
    const incoming=(id,message)=>({...groupItem(id,message)});
    let attention=0;
    const own=()=>{attention++;return false;};
    for(const [message,expected] of [
        [timedText,ephemeralPlaceholder],
        [{ephemeralMessage:{message:timedText}},ephemeralPlaceholder],
        [timedMedia(secret),ephemeralPlaceholder],
        [onceText,viewOncePlaceholder],
        [onceMedia,viewOncePlaceholder],
        [{imageMessage:{caption:secret,fileLength:1,fileSha256:Buffer.alloc(32),viewOnce:true}},viewOncePlaceholder]
    ]){
        const before=attention;
        const row=groupText(incoming('limited',message),true,own);
        assert.equal(attention,before);
        assert.equal(row.body,expected);
        assert.equal(row.mentionsMe,undefined);
        assert.equal(row.quotedOwnId,undefined);
        assert(!JSON.stringify(row).includes(secret));
    }
    assert.equal(visible(groupText(incoming('plain',{conversation:'普通群消息'}),true,own)),'普通群消息');
    assert.equal(visible(groupText(incoming('wrapped',{ephemeralMessage:{message:{
        extendedTextMessage:{text:'普通包装'}
    }}}),true,own)),'普通包装');
    for(const [message,name] of [[{contactMessage:{displayName:secret,vcard:secret}},'名片'],[{locationMessage:{address:secret}},'位置'],
        [{pollCreationMessageV3:{name:secret,options:[{optionName:secret}]}},'投票']]){
        const before=attention,card=groupText(incoming('card',message),true,own);
        assert.equal(card.body,`[${name}，请在手机上查看]`);
        assert.equal(attention,before);
        // Only the poll itself may be kept, in a field that is never read as the sender's words.
        const {poll,...rest}=card;
        assert.deepEqual(poll,name==='投票'?{name:secret,options:[secret],max:0}:undefined);
        assert(!JSON.stringify(rest).includes(secret));
        assert.equal(groupText(incoming('card',message),false),undefined);
    }
    const beforeZero=attention;
    assert.equal(visible(groupText(incoming('zero',{extendedTextMessage:{text:'零期限',
        contextInfo:{expiration:0}}}),true,own)),'零期限');
    assert(attention>beforeZero);

    const results=[];const history=desktopHistory({
        connectionId:'c',onDemand:6,emit:(state,data)=>results.push({state,...data}),active:()=>true,
        groupChat:true,selected:()=>true,ownMember:()=>false,
        archive:{permits:()=>assert.fail('group history must not inspect archive')},
        allowed:async()=>assert.fail('group history must not inspect private scope')
    });
    const socket={fetchMessageHistory:async()=> 'peer-operation'};
    await history.command({connectionId:'c',action:'desktop-history',jid:group,token:'f'.repeat(32),
        request:'1'.repeat(32),anchor:{at:2000,key:'A',outgoing:true}},socket);
    await history.receive({syncType:6,peerDataRequestSessionId:'peer-operation',messages:[
        groupItem('backfill-timed',timedText,1900),groupItem('backfill-once',onceMedia,1800),
        groupItem('backfill-plain',{conversation:'补收普通群消息'},1700),
        groupItem('backfill-media',timedMedia(secret),1600)
    ]},socket);
    const page=results.find(result=>result.state==='desktop-history').texts;
    assert.deepEqual(page.map(row=>[row.id,row.body]),[
        ['backfill-timed',ephemeralPlaceholder],['backfill-once',viewOncePlaceholder],
        ['backfill-plain','补收普通群消息'],['backfill-media',ephemeralPlaceholder]
    ]);
    assert(!JSON.stringify(page).includes(secret));
});

test('attachment offers skip limited media in private and group rooms',async()=>{
    const events=[];let reads=0;
    const inbox=mediaInbox((type,data)=>events.push({type,...data}),async function*(){reads++;yield Buffer.alloc(1);},()=>true);
    const image={fileLength:1,fileSha256:Buffer.alloc(32)};
    const privateItem=(id,message)=>({key:{id,fromMe:false},messageTimestamp:99,message});
    inbox.offer(privateItem('timed',{ephemeralMessage:{message:{imageMessage:{...image,
        contextInfo:{expiration:86400}}}}}),phone);
    inbox.offer(privateItem('once',{viewOnceMessage:{message:{imageMessage:image}}}),phone);
    inbox.offer(privateItem('flag',{imageMessage:{...image,viewOnce:true}}),phone);
    inbox.offer(privateItem('ordinary',{imageMessage:image}),phone);
    assert.deepEqual(events.map(event=>[event.type,event.key]),[['private-media-offer','ordinary']]);
    assert.equal(reads,0);
    const room={jid:group,token:'f'.repeat(32)};
    inbox.offer(groupItem('group-timed',timedMedia(secret)),'',true,false,false,room);
    inbox.offer(groupItem('group-once',onceMedia),'',true,false,false,room);
    inbox.offer(groupItem('group-ordinary',{imageMessage:image},1000),'',true,false,false,room);
    assert.deepEqual(events.filter(event=>event.type==='group-media-offer').map(event=>event.id),['group-ordinary']);
});

test('monitor group speech also stores only placeholders for limited content',()=>{
    const incoming=message=>({key:{id:'one',remoteJid:group,participant:'12125550111:2@s.whatsapp.net',fromMe:false},
        messageTimestamp:1000,message});
    assert.equal(liveGroupSpeech(incoming(timedText),'notify').body,ephemeralPlaceholder);
    assert.equal(liveGroupSpeech(incoming(onceMedia),'notify').body,viewOncePlaceholder);
    assert.equal(liveGroupSpeech(incoming({ephemeralMessage:{message:{extendedTextMessage:{text:'普通包装'}}}}),'notify').body,'普通包装');
});
