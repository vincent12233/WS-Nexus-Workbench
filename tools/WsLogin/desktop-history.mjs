import {batchNumbers} from './chat-history.mjs';
import {pollCard} from './polls.mjs';
import {roomMentions} from './room-notices.mjs';
import {cardPlaceholder,privateAck,privateMessage,privateText,privacyPlaceholder,replyKey} from './private-chat.mjs';

const plain=jid=>typeof jid==='string'?jid.replace(/:\d+(?=@)/,''):'';
const authorId=jid=>typeof jid==='string' && /^(?:[1-9]\d{6,14}@s\.whatsapp\.net|\d{1,22}@lid)$/.test(jid);
const isAlias=id=>/^\d{1,22}@lid$/.test(id);
const validId=id=>typeof id==='string' && id.length>0 && id.length<=160 && !/[\s@\p{Cc}]/u.test(id);

// Only the delivered payload's own context can address this seat. Do not
// inspect quoted text, nested mentions, display names or message bodies.
export function groupSignals(item,context,ownMember){
    const key=item.key;
    if(!ownMember || key?.fromMe!==false || !context || typeof context!=='object' || Array.isArray(context) ||
        typeof key.remoteJid!=='string' || !key.remoteJid.endsWith('@g.us') ||
        context.remoteJid!=null && context.remoteJid!=='' && context.remoteJid!==key.remoteJid)return;
    const self=value=>{
        if(typeof value!=='string' || value.length>64 || !/^(?:[1-9]\d{6,14}(?::\d{1,5})?@(?:s\.whatsapp\.net|c\.us)|\d{1,22}(?::\d{1,5})?@lid)$/.test(value))return false;
        return ownMember({identity:plain(value).replace(/@c\.us$/,'@s.whatsapp.net')});
    };
    if(self(key.participant) || self(key.participantAlt) || self(item.participant))return;
    const signals={};
    if(Array.isArray(context.mentionedJid) && context.mentionedJid.some(self))signals.mentionsMe=true;
    const id=context.stanzaId;
    // A 64-character uppercase hex key could also be the local digest of an
    // overlong key. It cannot identify one original on its own.
    if(self(context.participant) && validId(id) && id!==key.id && !/^[A-F0-9]{64}$|\p{Cs}/u.test(id))
        signals.quotedOwnId=id;
    return signals;
}

export function groupSender(item){
    // The alternate must never replace a present participant, even when the
    // alternate looks like a phone and the primary is an opaque LID.
    const sender=plain(item.key?.participant || item.participant || item.key?.participantAlt).replace(/@c\.us$/,'@s.whatsapp.net');
    if(authorId(sender))return sender;
}

// Keep live and historical group text under the same content and sender rules.
export function groupText(item,desktop,ownMember){
    const {id,participant,fromMe}=item.key??{};
    const author=fromMe?'我':desktop?groupSender(item):participant;
    const at=Number(item.messageTimestamp);
    if(!id || !author || !Number.isSafeInteger(at))return;
    if(desktop && (!validId(id) || typeof fromMe!=='boolean' || at<=0 || at>253402300799 ||
        (!fromMe && !authorId(author)) || item.messageStubType))return;
    const parsed=privateMessage(item,item.key?.remoteJid??'','');
    if(!parsed)return;
    if(parsed.kind){
        if(at<=0 || at>253402300799)return;
        const ack=desktop && fromMe?privateAck(item):undefined;
        return {id,author,body:privacyPlaceholder(parsed.kind),at,outgoing:!!fromMe,
            ...(ack!==undefined && {ack:Math.min(ack,1)})};
    }
    const message=parsed.message;
    const body=message?.conversation??message?.extendedTextMessage?.text??(desktop?cardPlaceholder(message):'');
    if(typeof body!=='string' || !body.trim() || body.length>65536)return;
    if(desktop && (body.length>16000 || body.includes('\0')))return;
    const context=message.conversation==null?message.extendedTextMessage?.contextInfo:undefined;
    const signals=desktop && groupSignals(item,context,ownMember);
    const mentions=desktop && ownMember && roomMentions(body,context,ownMember);
    // The SDK can merge another device's send status into its echo. Only a
    // confirmed member receipt can advance a group beyond server acceptance.
    const ack=desktop && fromMe?privateAck(item):undefined;
    const replyTo=desktop && replyKey(item,message,jid=>jid===item.key.remoteJid);
    const poll=desktop && pollCard(item,message);
    return {id,author,body,at,outgoing:!!fromMe,...signals,...replyTo && {replyTo},...mentions && {mentions},...poll && {poll},
        ...(ack!==undefined && {ack:Math.min(ack,1)})};
}

// The SDK cache may still be cold on a new socket. A slow local read must
// not hold all other conversations behind a single history request.
async function cachedAlias(job,socket){
    const deadline=Promise.withResolvers();
    const timer=setTimeout(deadline.resolve,1000).unref();
    job.release=deadline.resolve;
    try{
        const local=socket.signalRepository.lidMapping.getLIDForPN(job.peer);
        return plain(await Promise.race([local,deadline.promise]));
    }catch{return '';}
    finally{clearTimeout(timer);job.release=undefined;}
}

function mergeReplay(previous,row){
    if(previous.outgoing!==row.outgoing || previous.author!==row.author ||
        previous.at!==row.at || previous.body!==row.body)return false;
    // The desktop's MergeAck rule: only actual delivery/read beats a failure.
    if(row.ack!==undefined){
        const best=Math.max(previous.ack??row.ack,row.ack);
        previous.ack=best<2 && (previous.ack===-1 || row.ack===-1)?-1:best;
    }
    if(row.mentionsMe)previous.mentionsMe=true;
    if(row.replyTo)previous.replyTo??=row.replyTo;
    if(row.mentions)previous.mentions??=row.mentions;
    if(row.poll && !previous.poll?.secret)previous.poll=row.poll;
    if(row.quotedOwnId)previous.quotedOwnId??=row.quotedOwnId;
    if(row.reactions?.length){
        const latest=new Map(previous.reactions?.map(r=>[r.mine,r]));
        for(const r of row.reactions){
            const old=latest.get(r.mine);
            if(!old || r.at>old.at || r.at===old.at && !r.emoji)latest.set(r.mine,r);
        }
        previous.reactions=[...latest.values()];
    }
    return true;
}

// A request belongs to one socket and one approved conversation. The SDK returns
// a different ID for the peer operation. Only that ID can unlock its history.
export function desktopHistory({connectionId,emit,active,groupChat,includes,selected,readGrant,historyGuard,allowed,archive,includeArchived,onDemand,withReactions,remember,onRead,ownMember}){
    let pending;
    // A canceled or repeated page must never enter automatic private archive import.
    const manual=new Set();
    const owns=batch=>manual.has(batch.peerDataRequestSessionId);
    const granted=job=>active() && (groupChat?selected(job.jid,job.token):
        job.current?job.current():includes(job.phone));
    const permitted=(job,key,at=job.anchor.at)=>granted(job) && (groupChat || (job.scope.archived?
        includeArchived(job.phone,key):archive.permits(job.peer,key?.remoteJid??job.lid,at)));
    function finish(job,result,texts=[]){
        if(job!==pending)return;
        clearTimeout(job.timer);
        job.release?.();
        pending=undefined;
        if(result && active())emit('desktop-history',{...job.scope,result,texts});
    }
    function cancel(){if(pending)finish(pending);}
    function allow(msg){
        return !!pending?.session && msg.syncType===onDemand && msg.peerDataRequestSessionId===pending.session && permitted(pending);
    }
    async function command(cmd,socket){
        const {connectionId:id,request,phone,jid,token,anchor}=cmd;
        if(id!==connectionId || !active() || typeof request!=='string' || !/^[a-f0-9]{32}$/.test(request))return;
        if(cmd.action==='desktop-history-cancel'){
            if(pending?.scope.request===request)cancel();
            return;
        }
        if(pending?.scope.request===request)return;
        const scope=groupChat?{request,jid,token}:{request,phone};
        const peer=groupChat?jid:typeof phone==='string' && /^\+[1-9]\d{6,14}$/.test(phone) && phone.slice(1)+'@s.whatsapp.net';
        const job={peer,scope,phone,jid,token,anchor,current:groupChat?undefined:readGrant?.(phone),
            accept:groupChat?undefined:historyGuard?.()};
        if(pending || !peer || !granted(job) || !validId(anchor?.key) || typeof anchor.outgoing!=='boolean' ||
           !Number.isSafeInteger(anchor.at) || anchor.at<=0 || anchor.at>253402300799 ||
           (groupChat && !anchor.outgoing && !authorId(anchor.author))){
            emit('desktop-history',{...scope,result:'unavailable',texts:[]});
            return;
        }
        pending=job;
        job.timer=setTimeout(()=>finish(job,'timeout'),45000);
        job.timer.unref();
        try{
            if(!groupChat && !await allowed(peer,null,anchor.at)){
                if(!includeArchived?.(phone))return finish(job,'unavailable');
                scope.archived=true;
            }
            if(pending!==job || !permitted(job))return finish(job,'unavailable');
            const key={remoteJid:peer,fromMe:anchor.outgoing,id:anchor.key};
            if(groupChat && !anchor.outgoing)key.participant=anchor.author;
            const session=await socket.fetchMessageHistory(50,key,anchor.at*1000);
            if(typeof session!=='string' || !session || manual.has(session))return finish(job,'error');
            if(manual.size>=128)manual.delete(manual.values().next().value);
            manual.add(session);
            job.session=session;
        }catch{finish(job,'error');}
    }
    async function receive(batch,socket){
        const job=pending;
        if(!job || job.processing || batch.peerDataRequestSessionId!==job.session || !job.session)return;
        job.processing=true;
        try{
            if(!allow(batch))return finish(job,'unavailable');
            const peer=job.peer;
            const trusted=id=>!ownMember?.({identity:id}) && (!job.accept || job.accept({key:{remoteJid:id}}));
            let numbers;
            if(!groupChat && batch.messages?.some(m=>isAlias(plain(m?.key?.remoteJid)) || isAlias(plain(m?.key?.remoteJidAlt)))){
                const cached=await cachedAlias(job,socket);
                if(pending!==job || !granted(job))return finish(job,'unavailable');
                numbers=batchNumbers(batch);
                const phone=job.phone.slice(1);
                const candidates=new Set();
                for(const [lid,pn] of numbers)if(pn===phone && trusted(lid))candidates.add(lid);
                if(isAlias(cached) && trusted(cached)){
                    if(numbers.has(cached) && numbers.get(cached)!==phone)return finish(job,'unavailable');
                    candidates.add(cached);
                }
                if(candidates.size>1)return finish(job,'unavailable');
                [job.lid]=candidates;
                if(job.lid)archive.link(peer,job.lid);
            }
            if(pending!==job || !permitted(job) || !groupChat && !job.scope.archived && batch.chats?.some(c=>c.archived &&
                (plain(c.id)===peer || plain(c.pnJid)===peer || job.lid && plain(c.id)===job.lid)))
                return finish(job,'unavailable');
            const texts=[],items=[],seen=new Map();
            for(const item of batch.messages??[]){
                const key=item?.key;
                if(!key || !validId(key.id) || key.id===job.anchor.key || item.messageStubType)continue;
                let row;
                if(groupChat){
                    if(key.remoteJid!==peer)continue;
                    row=groupText(item,true,ownMember);
                }else{
                    const remote=plain(key.remoteJid),alt=plain(key.remoteJidAlt);
                    if(remote!==peer && !isAlias(remote) || alt.endsWith('@s.whatsapp.net') && alt!==peer)continue;
                    const alias=isAlias(remote)?remote:isAlias(alt)?alt:'';
                    if(alias && (alias!==job.lid || !trusted(alias))){
                        const other=numbers?.get(alias);
                        if(!other || other===job.phone.slice(1)){
                            // Do not close a gap just because both edges survived
                            // while a private text between them was withheld.
                            const at=Number(item.messageTimestamp);
                            if(Number.isSafeInteger(at) && at>0 && at<=job.anchor.at)job.scope.partial=true;
                        }
                        continue;
                    }
                    const original=item.reactions?.length && withReactions?await withReactions(item,peer):item;
                    if(pending!==job || !granted(job))return finish(job,'unavailable');
                    const parsed=privateText(original,peer,job.lid);
                    if(!parsed || parsed.body.length>16000 || parsed.body.includes('\0'))continue;
                    row={id:parsed.key,body:parsed.body,at:parsed.at,outgoing:parsed.outgoing,ack:parsed.ack,reactions:parsed.reactions,replyTo:parsed.replyTo,poll:parsed.poll};
                }
                if(!row || row.at>job.anchor.at || !permitted(job,key,row.at))continue;
                // A replay must not consume a slot and hide the recovery boundary.
                const previous=seen.get(row.id);
                if(previous){
                    if(!mergeReplay(previous.row,row))return finish(job,'unavailable');
                    if(groupChat && item.userReceipt?.length)items.push({item,at:row.at});
                    if(!groupChat && !row.outgoing){
                        // Prefer an actual phone key for later desktop reads.
                        // A folded phone read may be attached to the other copy.
                        if(plain(key.remoteJid)===peer)previous.entry.key=key;
                        if(Object.hasOwn(item,'status') && item.status===4)previous.entry.item=item;
                    }
                    continue;
                }
                const entry={key,item,at:row.at};
                seen.set(row.id,{row,entry});
                texts.push(row);
                items.push(entry);
                if(texts.length===50)break;
            }
            if(pending!==job || !permitted(job) || job.lid && !trusted(job.lid) ||
                job.scope.partial && !texts.length)return finish(job,'unavailable');
            items.forEach(({key,at})=>{if(key)remember?.(job.phone,key,at,true);});
            finish(job,'returned',texts);
            items.forEach(({item,at})=>onRead?.(item,{...job.scope,at,history:true}));
        }catch{finish(job,'error');}
    }
    return {command,receive,owns,allow,cancel,
        get expecting(){return !!pending && granted(pending);},
        recheck(){
            if(pending && (!granted(pending) || pending.session && !permitted(pending)))
                finish(pending,'unavailable');
        }
    };
}
