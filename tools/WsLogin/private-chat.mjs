import {pollCard} from './polls.mjs';
import {pinLength,sendPin} from './pins.mjs';

// Only the selected one-to-one conversation crosses the native application's stdio boundary.
const base=jid=>typeof jid==='string'?jid.replace(/:\d+(?=@)/,''):'';
export const ephemeralPlaceholder='[限时消息未保存]';
export const viewOncePlaceholder='[一次性内容未保存]';
export function privacyPlaceholder(kind){
    return kind==='view-once'?viewOncePlaceholder:kind==='ephemeral'?ephemeralPlaceholder:'';
}
// Something arrived that the desktop cannot show as text. Say what it was and nothing of its
// content: a shared number, place or poll choice must never be read as the sender's own words.
// A poll's question and choices travel beside the text, as a field of their own.
const cards={contactMessage:'名片',contactsArrayMessage:'名片',locationMessage:'位置',liveLocationMessage:'实时位置',
    pollCreationMessage:'投票',pollCreationMessageV2:'投票',pollCreationMessageV3:'投票',pollCreationMessageV4:'投票',pollCreationMessageV5:'投票',
    groupInviteMessage:'群邀请',eventMessage:'活动',productMessage:'商品',orderMessage:'订单'};
export function cardPlaceholder(message){
    const field=Object.keys(cards).find(name=>message?.[name] && typeof message[name]==='object');
    return field?`[${cards[field]}，请在手机上查看]`:'';
}
// A ringing private call, as an item of its chat. The desktop cannot answer it, and the event that ends
// it does not say whether it was missed or taken on the phone, so only the call itself is recorded.
// A group call names the caller's own address and must not appear in that private chat.
const calls={voice:'语音来电',video:'视频来电'};
export function callItem(call){
    const chat=call?.chatId,pn=base(call?.callerPn),at=Math.floor(call?.date?.getTime?.()/1000);
    if(call?.status!=='offer' || call.isGroup || call.groupJid || !/^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/.test(chat) ||
        typeof call.id!=='string' || !/^[\w.-]{1,120}$/.test(call.id) || !Number.isSafeInteger(at) || at<=0)return;
    return {key:{remoteJid:chat,id:call.id,fromMe:false,
        ...chat.endsWith('@lid') && /^[1-9]\d{6,14}@s\.whatsapp\.net$/.test(pn) && {remoteJidAlt:pn}},
        messageTimestamp:at,message:{},desktopCall:call.isVideo?'video':'voice'};
}
// WebMessageInfo.ephemeralStartTimestamp can be a protobuf Long. Its inherited
// zero and the chat setting timestamp alone do not imply disappearing content.
function positive(value){
    if(value==null || typeof value==='boolean')return false;
    try{return Number(value)>0;}catch{return true;}
}
const once=value=>value?.viewOnce===true || value?.isViewOnce===true;
const timed=value=>positive(value?.ephemeralDuration) || positive(value?.ephemeralStartTimestamp) ||
    positive(value?.contextInfo?.expiration);

// Visit only the current envelope and its immediate content fields. Do not
// descend through contextInfo.quotedMessage or inspect its timer or payload.
export function privacyKind(item,message){
    if(once(item) || once(message) || message?.viewOnceMessage || message?.viewOnceMessageV2 ||
        message?.viewOnceMessageV2Extension)return 'view-once';
    let expires=timed(item)||timed(message);
    if(message && typeof message==='object')for(const [key,field] of Object.entries(message)){
        if(key==='contextInfo'|| !field || typeof field!=='object' || Array.isArray(field))continue;
        if(once(field))return 'view-once';
        expires ||= timed(field);
    }
    return expires?'ephemeral':'';
}
// A linked-device echo may wrap the original payload. Only open wrappers
// addressed to this conversation. Never descend into quoted or view-once data.
function parseContent(item,peer,lid){
    if(item.messageStubType)return;
    let message=item.message;
    let kind='';
    for(let depth=0;message && depth<5;depth++){
        if(message.protocolMessage || message.editedMessage)return;
        const sent=message.deviceSentMessage;
        if(sent && (!item.key?.fromMe || !base(sent.destinationJid)))return;
        const relation=message.messageContextInfo?.messageAssociation;
        if(relation && relation.associationType!==1)return; // MEDIA_ALBUM only
        const target=base(sent?.destinationJid??relation?.parentMessageKey?.remoteJid);
        if(target && target!==peer && target!==base(lid))return;
        const visibility=privacyKind(item,message);
        if(visibility==='view-once')return {kind:visibility};
        if(visibility)kind=visibility;
        const inner=sent ?? message.ephemeralMessage ?? message.documentWithCaptionMessage ??
            message.associatedChildMessage ?? message.pollCreationMessageV4;
        if(!inner)return {message,kind};
        message=inner.message;
    }
    return kind?{kind}:undefined;
}

export function privateMessage(item,peer,lid){
    const parsed=parseContent(item,peer,lid);
    return parsed?.kind?{kind:parsed.kind}:parsed;
}

// The SDK's own send result is compared in memory to the confirmed local
// draft. Never return an incoming restricted payload for that purpose.
export function privateContent(item,peer,lid){
    const parsed=parseContent(item,peer,lid);
    if(parsed?.kind && (parsed.kind!=='ephemeral' || item.key?.fromMe!==true))return;
    return parsed?.message;
}

// The id of the message this one replies to. Never read the quoted text or the
// author: the desktop shows its own stored copy. A status or another chat is not a reply here.
export function replyKey(item,message,same){
    const context=Object.values(message??{}).find(field=>field && typeof field==='object' && field.contextInfo?.stanzaId)?.contextInfo;
    const id=context?.stanzaId;
    if(typeof id!=='string' || id.length>160 || id===item.key?.id || /[\s@\p{Cc}\p{Cs}]|^[A-F0-9]{64}$/u.test(id) ||
        context.remoteJid && !same(base(context.remoteJid)))return;
    return id;
}

export const validEmoji=text=>typeof text==='string' && (text==='' || /^(?:\p{RGI_Emoji}|\p{Extended_Pictographic})$/v.test(text));

// A reaction's key describes its author. The enclosing key identifies the original message.
export function privateReaction(key,reaction){
    const actor=reaction?.key,at=Number(reaction?.senderTimestampMs);
    const addresses=[base(key?.remoteJid),base(key?.remoteJidAlt)],alternate=base(actor?.remoteJidAlt);
    if(!key || key.participant || typeof key.fromMe!=='boolean' || actor?.participant || typeof actor?.fromMe!=='boolean' ||
        !base(actor.remoteJid) || !addresses.includes(base(actor.remoteJid)) ||
        alternate.endsWith('@s.whatsapp.net') && !addresses.includes(alternate) ||
        !Number.isSafeInteger(at) || at<=0 || !validEmoji(reaction.text))return;
    return {mine:actor.fromMe,emoji:reaction.text,at};
}

export function privateAck(item){
    // Protobuf may expose an inherited default of 0 (ERROR) without a real status.
    if(item.key.fromMe && Object.hasOwn(item,'status') && Number.isInteger(item.status) && item.status>=0 && item.status<=5)
        return item.status-1;
}

// A local SDK result can be pending. Never use a control payload, another
// message's text or an explicit error to confirm a text submission.
export function matchesSentText(item,peer,text){
    const message=privateContent(item,peer,''),at=Number(item.messageTimestamp);
    return Number.isSafeInteger(at) && at>0 && privateAck(item)!==-1 &&
        (message?.conversation || message?.extendedTextMessage?.text)===text;
}

export function privateText(item,peer,lid) {
    const key=item?.key;
    const address=base(key?.remoteJid), alt=base(key?.remoteJidAlt);
    if(address!==peer && !(address.endsWith('@lid') && (address===lid || alt===peer)))return;
    if(alt.endsWith('@s.whatsapp.net') && alt!==peer)return;
    if(typeof key.id!=='string' || !key.id || key.id.length>160 || typeof key.fromMe!=='boolean')return;
    const parsed=privateMessage(item,peer,lid);
    if(!parsed)return;
    const at=Number(item.messageTimestamp);
    if(!Number.isSafeInteger(at) || at<=0)return;
    if(parsed.kind)
        return {phone:'+'+peer.split('@')[0],key:key.id,body:privacyPlaceholder(parsed.kind),outgoing:key.fromMe,at,ack:privateAck(item)};
    const message=parsed.message;
    if(!message)return;
    // Preserve only visible text. Never turn cards, coordinates, poll choices
    // or a quoted message into something attributed to the current speaker.
    const template=message.templateMessage;
    const poll=message.pollCreationMessage ?? message.pollCreationMessageV2 ??
        message.pollCreationMessageV3 ?? message.pollCreationMessageV5;
    const shown=message.conversation || message.extendedTextMessage?.text ||
        message.buttonsResponseMessage?.selectedDisplayText || message.listResponseMessage?.title ||
        message.templateButtonReplyMessage?.selectedDisplayText || message.interactiveResponseMessage?.body?.text ||
        message.interactiveMessage?.body?.text || message.buttonsMessage?.contentText || message.listMessage?.description ||
        (template?.hydratedTemplate??template?.hydratedFourRowTemplate)?.hydratedContentText ||
        message.locationMessage?.comment || message.liveLocationMessage?.caption || message.groupInviteMessage?.caption || poll?.name;
    const body=typeof shown==='string' && shown.trim()?shown:
        calls[item.desktopCall]?`[${calls[item.desktopCall]}，请在手机上查看]`:cardPlaceholder(message);
    if(typeof body!=='string' || !body.trim() || body.length>65536)return;
    const replyTo=replyKey(item,message,jid=>jid===peer || !!lid && jid===lid);
    const card=pollCard(item,message);
    return {phone:'+'+peer.split('@')[0],key:key.id,body,outgoing:key.fromMe,at,ack:privateAck(item),
        ...replyTo && {replyTo},...card && {poll:card},
        ...item.desktopReactions && {reactions:item.desktopReactions}};
}

export function privateChannel(phone,seed,emit,active,autoBackfill=()=>true,permits=()=>true,remember,onRead) {
    if(!/^\+[1-9]\d{6,14}$/.test(phone))throw Error('invalid conversation');
    const peer=phone.slice(1)+'@s.whatsapp.net';
    let lid='',socket,oldest=seed??null,requested='',loading=false,historyTimer,online=false;
    // WhatsApp keys captured for recent messages, so a read receipt uses the same JID the message arrived on.
    const keys=remember?null:new Map();
    const same=value=>!!value && (base(value)===peer || (lid && base(value)===lid));
    const status=value=>{if(active())emit('private-history',{phone,result:value});};
    function record(item,notify=false,archiveGrant){
        const row=privateText(item,peer,lid);
        if(!row || !active())return;
        if(!permits(peer,lid,row.at)){
            if(!archiveGrant?.(phone,item.key))return;
            row.archived=true;
        }
        const key=item.key;
        if(remember)remember(phone,key,row.at,!notify);
        else{
            if(keys.size>=512)keys.delete(keys.keys().next().value);
            keys.set(row.key,{remoteJid:base(key.remoteJid)||peer,id:key.id,...(key.participant?{participant:key.participant}:{})});
        }
        emit('private-text',{...row,notify});
        onRead?.(item,row);
        if(!oldest || oldest.at>row.at)oldest={key:row.key,at:row.at,outgoing:row.outgoing};
        return row;
    }
    async function history(){
        if(!online || !oldest || loading || !active() || !permits(peer,lid,oldest.at))return;
        loading=true;
        try{
            requested=await socket.fetchMessageHistory(50,{remoteJid:peer,fromMe:oldest.outgoing,id:oldest.key},oldest.at*1000);
            if(!active())return;
            status('requested');
            historyTimer=setTimeout(()=>{loading=false;requested='';status('timeout');},45000);
            historyTimer.unref();
        }catch{loading=false;requested='';status('error');}
    }
    return {
        matches:same,
        ignore(jid,me){return !(same(jid) || (me && [me.id,me.lid].some(id=>id && base(id)===base(jid))));},
        allowHistory(msg,onDemand){return !!requested && msg.syncType===onDemand && msg.peerDataRequestSessionId===requested;},
        attach(sock){socket=sock;},
        messages(messages,verifiedLid,notify=false){
                if(verifiedLid)lid=base(verifiedLid);
                if(!active())return;
                const hadAnchor=!!oldest;
                for(const item of messages)record(item,notify);
                if(!hadAnchor && oldest && autoBackfill())void history();
        },
        historyBatch(batch){
                if(!active() || !requested || batch.peerDataRequestSessionId!==requested)return;
                clearTimeout(historyTimer);requested='';loading=false;
                const prior=oldest?.at;
                for(const item of batch.messages??[])record(item);
                if((batch.messages?.length??0)>=50 && oldest?.at<prior)void history();
                else status('returned');
        },
        async open(){
            if(online)return;
            online=true;
            try{lid=base(await socket.signalRepository.lidMapping.getLIDForPN(peer));}catch{/* PN addressing remains available. */}
            if(!active())return;
            if(oldest && autoBackfill())await history();else if(!oldest)status('anchor');
        },
        close(){online=false;clearTimeout(historyTimer);},
        async change(cmd){
            const {id,originalId,text,emoji,outgoing}=cmd;
            const reacting=cmd.action==='desktop-react',pinning=cmd.action==='desktop-pin';
            if(!online || !active() || cmd.phone!==phone || typeof id!=='string' || !/^[A-F0-9]{32}$/.test(id) ||
                typeof originalId!=='string' || !originalId || originalId===id || originalId.length>160 || /[@\s\p{Cc}]/u.test(originalId) ||
                (pinning ? typeof outgoing!=='boolean' || !pinLength(cmd.seconds) : reacting ? typeof outgoing!=='boolean' || !validEmoji(emoji) :
                    typeof text!=='string' || text.length>16000 || text.includes('\0') || text && !text.trim()))throw Error('invalid change');
            const key={remoteJid:peer,fromMe:reacting||pinning?outgoing:true,id:originalId};
            if(pinning)return sendPin(socket,key,id,cmd.seconds,attrs=>!attrs.participant && same(attrs.from),()=>{cmd.dispatched=true;});
            const at=Date.now();
            const content=reacting?{react:{key,text:emoji,senderTimestampMs:at}}:
                text?{text,edit:key,linkPreview:null}:{delete:key};
            // Register before relay. sendMessage resolves locally even when the server rejects a late edit.
            cmd.dispatched=true;
            const [ack,sent]=await Promise.all([socket.waitForMessage(id,20000),socket.sendMessage(peer,content,{messageId:id})]);
            const attrs=ack?.attrs,body=sent?.message,control=reacting?body?.reactionMessage:body?.protocolMessage;
            const matches=(k,target,fromMe)=>k?.id===target && k.fromMe===fromMe && k.remoteJid===peer && !k.participant;
            if(ack?.tag!=='ack' || attrs?.class!=='message' || attrs.id!==id || attrs.error || attrs.participant || !same(attrs.from) ||
                !matches(sent?.key,id,true) || !matches(control?.key,originalId,reacting?outgoing:true) ||
                (reacting ? control.text!==emoji || Number(control.senderTimestampMs)!==at : control.type!==(text?14:0) ||
                    text && (control.editedMessage?.conversation || control.editedMessage?.extendedTextMessage?.text)!==text))
                throw Error('unconfirmed change');
            return reacting?at:Number(sent.messageTimestamp);
        },
        async command(cmd,archiveGrant,desktopPrivate=false,authorized=()=>true){
            if(!online || !active() || cmd.phone!==phone)throw Error('conversation unavailable');
            if(cmd.action==='history'){if(cmd.anchor && (!oldest || cmd.anchor.at<oldest.at))oldest=cmd.anchor;if(oldest)await history();else status('anchor');return;}
            if(cmd.action==='read'){
                if(desktopPrivate || !Array.isArray(cmd.ids) || cmd.ids.length<1 || cmd.ids.length>100 ||
                    !cmd.ids.every(id=>typeof id==='string' && id.length>0 && id.length<=160))throw Error('invalid read');
                await socket.readMessages(cmd.ids.map(id=>keys.get(id) ?? {remoteJid:peer,id}));
                // Acknowledge only after WhatsApp accepted the receipt, so the pending batch is not dropped early.
                if(active() && typeof cmd.id==='string' && cmd.id.length<=64)emit('private-read',{id:cmd.id});
                return;
            }
            if(cmd.action!=='send' || typeof cmd.id!=='string' || !/^[A-F0-9]{32}$/.test(cmd.id) || typeof cmd.text!=='string' ||
                !cmd.text.trim() || cmd.text.length>16000 || cmd.text.includes('\0'))throw Error('invalid send');
            const options={messageId:cmd.id},quote=cmd.quote;
            if(quote!=null){
                if(!desktopPrivate || typeof quote.id!=='string' || !quote.id || quote.id.length>160 || /[@\s\p{Cc}]/u.test(quote.id) ||
                    typeof quote.outgoing!=='boolean' || typeof quote.text!=='string' || !quote.text.trim() ||
                    quote.text.length>16000 || quote.text.includes('\0') || Object.keys(quote).length!==3)throw Error('invalid quote');
                options.quoted={key:{remoteJid:peer,id:quote.id,fromMe:quote.outgoing},message:{conversation:quote.text}};
            }
            // From here on the request may have reached WhatsApp, so a failure is reported as unconfirmed rather than unsent.
            cmd.dispatched=true;
            const sent=await socket.sendMessage(peer,{text:cmd.text},options);
            if(!active())return;
            if(!authorized() || sent?.key?.id!==cmd.id || sent.key.fromMe!==true ||
                !matchesSentText(sent,peer,cmd.text))throw Error('unconfirmed send');
            if(quote){
                const ref=sent.message?.extendedTextMessage?.contextInfo;
                const author=base(ref?.participant);
                if(ref?.stanzaId!==quote.id || ref.quotedMessage?.conversation!==quote.text ||
                    ref.remoteJid && !same(ref.remoteJid) ||
                    ref.participant && (!author || (quote.outgoing
                        ? ![socket.user?.id,socket.user?.lid].some(id=>base(id)===author)
                        : !same(author))))throw Error('unconfirmed quote');
            }
            if(!record(sent,false,archiveGrant))throw Error('unconfirmed send');
            if(autoBackfill() && !requested && oldest && oldest.key===sent.key.id)void history();
            emit('private-sent',{id:cmd.id});
        }
    };
}
