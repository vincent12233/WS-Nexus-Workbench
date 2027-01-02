import {privacyKind,validEmoji} from './private-chat.mjs';
import {groupSender} from './desktop-history.mjs';
import {edit,readableId} from './receipts.mjs';
import {mayPin,pinLength,sendPin} from './pins.mjs';

// Reactions, edits and recalls in a watched group. The packet that carries the
// change names its author. The nested key only names the original message.
const plain=value=>typeof value==='string'?value.replace(/:\d+(?=@)/,'').replace(/@c\.us$/,'@s.whatsapp.net'):'';
const identity=/^(?:[1-9]\d{6,14}@s\.whatsapp\.net|\d{1,22}@lid)$/;
const REVOKE=0,EDIT=14;

function whole(value,max){
    const number=value==null || typeof value==='boolean'?0:Number(value);
    return Number.isSafeInteger(number) && number>0 && number<=max?number:0;
}
const seconds=value=>whole(value,253402300799);
const milliseconds=value=>whole(value,253402300799999);

export function roomChange(item){
    const {remoteJid:jid,fromMe}=item?.key??{};
    const author=fromMe===true?'我':fromMe===false?groupSender(item):undefined;
    const sent=seconds(item?.messageTimestamp);
    if(!author || !sent || item.messageStubType)return;
    let message=item.message,withheld=privacyKind(item,message);
    for(let depth=0;message && depth<5;depth++){
        withheld ||= privacyKind(null,message) || message.ephemeralMessage;
        const inner=message.deviceSentMessage ?? message.ephemeralMessage ?? message.editedMessage;
        if(!inner)break;
        message=inner.message;
    }
    const {reactionMessage:reaction,protocolMessage:control}=message??{};
    const key=(reaction??control)?.key;
    if(!readableId(key?.id) || key.id===item.key.id || key.remoteJid && plain(key.remoteJid)!==jid)return;
    const change={id:key.id,author,outgoing:fromMe};
    if(reaction){
        const emoji=reaction.text??'';
        if(validEmoji(emoji))return {...change,change:'react',emoji,at:milliseconds(reaction.senderTimestampMs)||sent*1000};
    }else if(control.type===EDIT){
        // The new words of a disappearing message are withheld like the original.
        const next=!withheld && edit(control.editedMessage,seconds(Math.floor(Number(control.timestampMs)/1000))||sent,item);
        if(next)return {...change,change:'edit',body:next.body,at:next.at};
    }else if(control.type===REVOKE){
        // Anyone can claim to recall someone else's message. Only an admin may.
        const foreign=!fromMe && key.fromMe!==true && plain(key.participant)!==author;
        return {...change,change:'revoke',at:sent,...foreign && {admin:true}};
    }
}

// An offline edit is folded into its original before we see either of them.
// The control packet follows separately, so this row is only the current text.
export function foldedEdit(item){
    const message=item?.message?.editedMessage?.message;
    return message && !message.protocolMessage && edit(message,seconds(item.messageTimestamp),item)?{...item,message}:item;
}

// One short-lived answer per group: a burst of recalls is a single query.
export function groupAdmins(socket,now=()=>performance.now()){
    const known=new Map();
    return async (jid,author)=>{
        let entry=known.get(jid);
        if(!entry || entry.until<now()){
            if(known.size>=256)known.delete(known.keys().next().value);
            entry={until:now()+30000,list:Promise.resolve(socket.groupMetadata(jid)).then(meta=>{
                if(meta?.id!==jid || !Array.isArray(meta.participants))throw Error('group mismatch');
                return new Set(meta.participants.filter(row=>['admin','superadmin'].includes(row?.admin))
                    .flatMap(row=>[row.id,row.phoneNumber,row.lid].map(plain)).filter(Boolean));
            })};
            known.set(jid,entry);
        }
        try{return (await entry.list).has(author);}
        catch{if(known.get(jid)===entry)known.delete(jid);return false;}
    };
}

// The server can refuse a late edit after sendMessage has already resolved.
// Only its acknowledgement and the exact control packet confirm a change.
export async function sendRoomChange(socket,cmd,participant,dispatch,read,valid){
    const {jid,id,originalId,change,text,outgoing}=cmd,pinning=change==='pin' || change==='unpin';
    const seconds=change==='pin'?Number(text):0;
    if(!/^[A-F0-9]{32}$/.test(id) || !readableId(originalId) || originalId===id || typeof outgoing!=='boolean' ||
        (pinning || change==='react') && !outgoing && !identity.test(participant) ||
        (pinning?String(seconds||'')!==text || !pinLength(seconds) || !seconds!==(change==='unpin'):change==='react'?!validEmoji(text):
            !outgoing || (change==='edit'?typeof text!=='string' || !text.trim() || text.length>16000 || text.includes('\0'):
                change!=='revoke' || text!=='')))throw Error('invalid change');
    const key={remoteJid:jid,fromMe:outgoing,id:originalId,...!outgoing && {participant}};
    if(pinning){
        if(!await mayPin(socket,jid,read)){cmd.reason='admin';throw Error('admins only');}
        if(!valid())throw Error('group unavailable');
        return sendPin(socket,key,id,seconds,attrs=>attrs.from===jid,dispatch);
    }
    const at=Date.now();
    const content=change==='react'?{react:{key,text,senderTimestampMs:at}}:
        change==='edit'?{text,edit:key,linkPreview:null}:{delete:key};
    dispatch();
    const [ack,sent]=await Promise.all([socket.waitForMessage(id,20000),socket.sendMessage(jid,content,{messageId:id})]);
    const attrs=ack?.attrs,body=sent?.message,control=change==='react'?body?.reactionMessage:body?.protocolMessage;
    const target=control?.key;
    if(ack?.tag!=='ack' || attrs?.class!=='message' || attrs.id!==id || attrs.from!==jid || attrs.error ||
        sent?.key?.id!==id || sent.key.remoteJid!==jid || sent.key.fromMe!==true ||
        target?.id!==originalId || target.fromMe!==outgoing || target.remoteJid!==jid || !outgoing && target.participant!==participant ||
        (change==='react'?control.text!==text || Number(control.senderTimestampMs)!==at:
            control.type!==(change==='edit'?EDIT:REVOKE) ||
            change==='edit' && (control.editedMessage?.conversation || control.editedMessage?.extendedTextMessage?.text)!==text))
        throw Error('unconfirmed change');
    return change==='react'?at:Number(sent.messageTimestamp);
}
