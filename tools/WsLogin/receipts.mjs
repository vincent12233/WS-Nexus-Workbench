import {isPin,pinChange,storedPin} from './pins.mjs';
import {pollVote,storedVotes} from './polls.mjs';
import {privateReaction,privacyKind} from './private-chat.mjs';

// Baileys 7 WebMessageInfo.Status uses 0..5 from ERROR to PLAYED.
// The desktop stores -1..4 for outgoing messages. An incoming READ (4)
// concerns our own unread count and must never enter that acknowledgement path.
const base=value=>typeof value==='string'?value.replace(/:\d+(?=@)/,''):'';
const pn=/^[1-9]\d{6,14}@s\.whatsapp\.net$/;
const phoneFor=jid=>pn.test(jid)?'+'+jid.split('@')[0]:undefined;
const lid=/^\d{1,22}@lid$/;
const room=/^\d{5,20}(?:-\d{5,20})?@g\.us$/;
const validId=id=>typeof id==='string' && id.length>0 && id.length<=160 && !/[\s@\p{Cc}]/u.test(id);
// Same exclusions as the desktop. A digest stands in for an overlong ID
// only for local deduplication. It is never a message key on the phone.
export const readableId=id=>validId(id) && !/^[A-F0-9]{64}$/.test(id);
const incoming=key=>key?.fromMe===false && Object.hasOwn(key,'fromMe') && readableId(key.id);

function seconds(value){
    const at=Number(value);
    return typeof value!=='boolean' && Number.isSafeInteger(at) && at>0 && at<=253402300799?at:0;
}

export function edit(message,at,envelope){
    if(!message || !at || message.messageContextInfo?.messageAssociation ||
        Object.keys(message).some(k=>!['conversation','extendedTextMessage','messageContextInfo'].includes(k)))return;
    // An edit in a disappearing chat must not smuggle the new body into storage.
    if(privacyKind(envelope,envelope.message) || privacyKind(null,message))return;
    const body=message.conversation || message.extendedTextMessage?.text;
    if(typeof body==='string' && body.length<=16000 && !body.includes('\0') && body.trim())return {change:'edit',body,at};
}

// Baileys puts the original ID in the outer key. The nested key of a
// REVOKE stub (1) belongs to the control packet, not to the removed text.
function revision(key,update){
    if(!key || !update)return;
    if(update.messageStubType===1 && update.message===null){
        const actor=update.key;
        if(actor && (base(actor.remoteJid)!==base(key.remoteJid) || actor.fromMe!==key.fromMe || actor.participant))return;
        return {change:'revoke',at:0};
    }
    if(!update.messageStubType && update.message?.editedMessage)
        return edit(update.message.editedMessage.message,seconds(update.messageTimestamp),update);
}

export function deskReceipts({socket,emit,allowed,archive,includes,live,receiving,groupChat,memberReceipts=false,watch,selected,includeArchived,waitForNumber,checkPrivate,canSync,privateEcho,selfAddress,active,disputed,readGrant,
    listenRoomReceipts=listener=>socket.ws.prependListener?.('CB:receipt',listener)}){
    // Baileys 7 assigns readTimestamp to every group status other than
    // DELIVERY_ACK, including sender and played. Confirm live receipts with
    // the original stanza, even when folded into an upsert. Never emit here.
    // Keep other members' traffic separate so a busy group cannot evict
    // our own cross-device read evidence. Consume each frame at most once.
    const frames=new Map(),memberFrames=new Map(),deliveryFrames=new Map();
    // Several devices may read one message before Baileys flushes a single
    // update. A later frame must not overwrite the matching earlier evidence.
    const frameKey=(jid,token,id,who,at)=>jid+'/'+token+'/'+id+'/'+who+'/'+at;
    function consumeFrame(cache,key,token,who,at){
        const index=frameKey(key.remoteJid,token,key.id,who,at);
        const expires=cache.get(index);
        return cache.delete(index) && expires>performance.now();
    }
    // The desktop may hold offline nodes before SDK admission. Start the
    // 30-second evidence window at admission, under the renewed room token.
    if(groupChat)listenRoomReceipts(node=>{
        const attrs=node?.attrs;
        if(node?.tag!=='receipt' || !attrs || ![undefined,'read','read-self'].includes(attrs.type) || !active())return;
        const who=base(attrs.participant),recipient=base(attrs.recipient);
        if(!(pn.test(who) || lid.test(who)))return;
        const own=selfAddress(who),jid=room.test(attrs.from)?attrs.from:attrs.recipient;
        if(!room.test(jid))return;
        if(own){
            if(attrs.type===undefined)return;
            if(jid===attrs.from?!(pn.test(recipient) || lid.test(recipient)):!selfAddress(base(attrs.from)))return;
        }else if(attrs.type==='read-self' || attrs.recipient!==undefined || jid!==attrs.from)return;
        const token=watch(jid),at=seconds(attrs.t);
        if(!token || !selected(jid,token) || !at || !/^\d{1,12}$/.test(attrs.t))return;
        const expires=performance.now()+30000;
        function record(id){
            if(!readableId(id) || id.length>140)return;
            const cache=own?frames:attrs.type==='read'?memberFrames:deliveryFrames;
            const key=frameKey(jid,token,id,who,at);
            if(cache.size>=512 && !cache.has(key))cache.delete(cache.keys().next().value);
            cache.set(key,expires);
        }
        record(attrs.id);
        const list=node.content?.[0];
        if(list?.tag==='list' && Array.isArray(list.content))
            for(const entry of list.content.slice(0,511))if(entry?.tag==='item')record(entry.attrs?.id);
    });
    function receiptTime(value){
        return typeof value==='number' || typeof value?.toNumber==='function'?seconds(value):0;
    }
    function ownReceipt(receipt,key,token,history=false){
        const who=base(receipt?.userJid),at=receipt?.readTimestamp;
        if(!(pn.test(who) || lid.test(who)) || !selfAddress(who) || !receiptTime(at))return false;
        // A matched on-demand history page carries the phone's own stored
        // UserReceipt fields, without live receipt type conversion.
        if(history)return true;
        return consumeFrame(frames,key,token,who,seconds(at));
    }
    function sendRead(key,{phone,jid,token,archived,at}){
        if(!incoming(key) || !active() || !live())return;
        const fields={id:key.id,outgoing:false};
        if(groupChat){
            if(key.id.length>140 || !token || !selected(jid,token) ||
                jid!==key.remoteJid || !room.test(jid) || key.remoteJidAlt)return;
            return emit('desktop-self-read',{...fields,jid,token});
        }
        if(!phone || !includes(phone) || key.participant || key.participantAlt)return;
        const peer=phone.slice(1)+'@s.whatsapp.net',remote=base(key.remoteJid),other=base(key.remoteJidAlt);
        const alias=remote===peer?other:remote;
        if(!pn.test(peer) || !remote || remote!==peer && !lid.test(remote) ||
            other && (remote===peer?!lid.test(other):other!==peer) ||
            selfAddress(peer) || selfAddress(alias) || disputed.has(alias))return;
        if(archived?!includeArchived?.(phone,key):!archive.permits(peer,alias,at))return;
        return emit('desktop-self-read',{...fields,phone,...archived && {archived:true}});
    }
    // Invoke only for rows actually accepted by the live, media or history
    // importer. Use its exact verified destination and never a chat's counter.
    function embedded(item,scope){
        const key=item.key;
        openedVotes(item,scope);
        openedPin(item,scope);
        if(!incoming(key))return;
        if(groupChat){
            // Here participant is the *original author*, not the reader.
            const author=base(key.participant || item.participant);
            if(!(pn.test(author) || lid.test(author)) || selfAddress(author) || selfAddress(base(key.participantAlt)) ||
                !Array.isArray(item.userReceipt) ||
                !item.userReceipt.some(receipt=>ownReceipt(receipt,key,scope.token,scope.history)))return;
        }else if(!Object.hasOwn(item,'status') || item.status!==4)return;
        return sendRead(key,scope);
    }
    // Share a brief local lookup for a burst of statuses from the same phone.
    // A stalled mapping must not hold up other statuses or retain their keys.
    const readLookups=new Map();
    function readPeer(alias){
        if(readLookups.has(alias))return readLookups.get(alias);
        if(readLookups.size>=64)return;
        let timer;
        const lookup=Promise.race([
            socket.signalRepository.lidMapping.getPNForLID(alias),
            new Promise(resolve=>{timer=setTimeout(resolve,1000).unref();})
        ]).finally(()=>{clearTimeout(timer);readLookups.delete(alias);});
        readLookups.set(alias,lookup);
        return lookup;
    }
    async function probeStatus(alias,ref){
        if(!active() || disputed.has(alias))return;
        try{
            const peer=base(await readPeer(alias));
            if(pn.test(peer))ref.deref()?.retry(peer);
        }catch{/* The mapping event can still release the original job. */}
    }
    function statusPeer(alias){
        // Subscribe before lookup: mapping events can arrive in the same
        // turn. The existing 15s queue owns the payload, never the SDK call.
        const ready=Promise.withResolvers();
        const job=waitForNumber?.(alias,ready.resolve);
        if(!job)return job;
        const ref=new WeakRef(job);
        job.statusTimer=setTimeout(probeStatus,12000,alias,ref).unref();
        void probeStatus(alias,ref);
        return ready.promise;
    }
    // Each member of a large group can acknowledge the same message. Keep only
    // the strongest evidence per message for the current watch token.
    const members=new Map();
    async function report(key,status,member=false,change,grant=includeArchived,retry,current){
        const id=key?.id;
        const ack=key?.fromMe===true && Number.isInteger(status) && status>=0 && status<=5;
        const read=!groupChat && status===4 && incoming(key);
        if(!ack && !change && !read || !live() || typeof key?.fromMe!=='boolean' || !validId(id))return;
        if(change && privateEcho)key=privateEcho({key}).key;
        let jid=base(key.remoteJid);
        const fields=ack && {id,outgoing:true,ack:status-1};
        if(groupChat){
            const token=watch(jid);
            if(!token || !selected(jid,token) || (!member && status>2))return;
            const message=jid+'/'+token+'/'+id;
            if(member && members.get(message)>=status)return;
            if(!await allowed(jid) || !selected(jid,token))return;
            if(member){
                if(members.get(message)>=status)return;
                if(members.size>=256 && !members.has(message))members.delete(members.keys().next().value);
                members.set(message,status);
            }
            emit('desktop-ack',{...fields,jid,token});
            return;
        }
        if(key.participant || !receiving())return;
        let other=base(key.remoteJidAlt);
        if((change || read) && (selfAddress?.(jid) || selfAddress?.(other)))return;
        if(read){
            if(!current){
                current=readGrant?.()??active;
                // On reconnect the SDK can flush before the desktop renews
                // the same scope. A deferred mapping must keep its old grant.
                if(!current() && active() && await checkPrivate?.())current=readGrant?.()??active;
            }
            if(!current(phoneFor(base(retry))) || key.participantAlt || disputed.has(jid) || disputed.has(other))return;
            // A PN with an alternate LID needs the same verified pair as
            // the reverse form. Keep the original key for the desktop.
            if(pn.test(jid) && lid.test(other))[jid,other]=[other,jid];
        }
        let peer=jid;
        if(lid.test(jid)){
            if(disputed.has(jid))return;
            const mayDefer=!change?.body || canSync?.();
            let busy=false;
            if(retry===undefined && waitForNumber){
                const valid=current??readGrant?.()??active;
                if(valid())current=valid;
                const pending=current && mayDefer?statusPeer(jid):undefined;
                busy=pending===false;
                if(pending){
                    const resume=async value=>{
                        const mapped=base(value),phone=phoneFor(mapped);
                        if(!phone || other && other!==mapped || disputed.has(jid))return;
                        if(valid(phone))return report(key,status,false,change,grant,mapped,valid);
                        // The original message may already have refreshed the
                        // roster while this read was waiting for its address.
                        if(!read || !valid(phone,true) || !await checkPrivate?.(phone) || !valid(phone,true))return;
                        return report(key,status,false,change,grant,mapped,readGrant?.(phone)??active);
                    };
                    // Cache hits retain normal ordering. Slow lookups cannot
                    // block the next receipt or the serial history importer.
                    const value=await Promise.race([pending,new Promise(resolve=>setImmediate(resolve))]);
                    if(value!==undefined)return resume(value);
                    void pending.then(resume);
                    return;
                }
            }
            peer=base(retry);
            if(!peer && retry===undefined)try{
                // A full wait list still permits cache hits, but must not
                // turn each excess history row into a one-second stall.
                const local=readPeer(jid);
                peer=base(await (busy?Promise.race([local,new Promise(resolve=>setImmediate(resolve))]):local));
            }catch{/* Retry once on a later mapping. */}
            if(!peer && retry===undefined){
                // Only the all-conversations grant may defer an unresolved LID's text.
                if(busy || current && !current())return;
                if(!mayDefer || change?.body && !canSync?.())change=undefined;
                if(ack || change || read && current())waitForNumber?.(jid,value=>report(key,status,false,change,grant,value,current));
                return;
            }
            if(other && other!==peer)return;
        }else if(other && !lid.test(other) && other!==jid)return;
        const phone=phoneFor(peer);
        if(!phone)return;
        const inScope=()=>live() && includes(phone);
        const alias=jid===peer?other:jid;
        if(!inScope()){
            if(current && !current(phone) || !await checkPrivate?.(phone))return;
            if(current){
                if(!current(phone,true))return;
                current=readGrant?.(phone)??active;
            }
        }
        if(current && (!current(phone) || disputed.has(alias) || selfAddress(peer)))return;
        const regular=await allowed(peer,alias);
        if(!inScope() || current && (!current(phone) || disputed.has(alias)))return;
        const address={phone};
        if(!regular || !archive.permits(peer,alias)){
            if(!grant?.(phone,key))return;
            address.archived=true;
        }
        if(change?.voters || change?.seconds!==undefined){
            if(address.archived || archive.permits(peer,alias,Math.floor(change.at/1000)))
                emit(change.voters?'desktop-vote':'desktop-pin',{...address,id,outgoing:key.fromMe,...change});
            return;
        }
        if(ack)emit('desktop-ack',{...fields,...address});
        if(read && current(phone))sendRead(key,address);
        if(change){
            const reaction=change.mine!==undefined;
            if(address.archived || archive.permits(peer,alias,reaction?Math.floor(change.at/1000):change.at))
                return emit(reaction?'desktop-reaction':'desktop-change',{...address,id,outgoing:key.fromMe,...change});
        }
    }

    // Name the member only to a seat that asked for the details of its own
    // messages. One at a time, so that a stalled number never reorders them.
    let told=Promise.resolve();
    function tellMember(key,who,read,at){
        const jid=key.remoteJid,token=watch(jid);
        const valid=()=>active() && live() && token && selected(jid,token);
        if(!memberReceipts || !at || !readableId(key.id) || key.id.length>140 || !valid())return;
        told=told.then(async()=>{
            if(!valid() || !await allowed(jid))return;
            const number=pn.test(who)?who:base(await readPeer(who).catch(()=>''));
            if(valid() && !selfAddress(number))
                emit('group-receipt',{jid,token,id:key.id,identity:who,phone:phoneFor(number)??'',read,at});
        }).catch(()=>{});
    }

    // A vote is sealed for its poll and both people's addresses, and either side can use a
    // phone or an opaque one. Name every verified form and leave the opening to the desktop.
    async function otherAddress(id){
        try{
            if(lid.test(id))return base(await readPeer(id));
            const limit=Promise.withResolvers(),timer=setTimeout(limit.resolve,1000).unref();
            try{return base(await Promise.race([socket.signalRepository.lidMapping.getLIDForPN(id),limit.promise]));}
            finally{clearTimeout(timer);}
        }catch{return '';}
    }
    async function addresses(...known){
        const found=new Set(known.map(base));
        for(const id of [...found])found.add(await otherAddress(id));
        return [...found].filter(id=>pn.test(id) || lid.test(id)).slice(0,4);
    }
    const ownAddresses=()=>[socket.user?.id,socket.user?.lid].map(base).filter(Boolean);
    // The same order as the packets: a changed vote must not overtake the one that it replaces.
    let voted=Promise.resolve();
    function vote(item,grant){
        const row=pollVote(item),key=item.key;
        if(!row || !readableId(row.target.id) || row.target.id.length>140)return;
        const {target,mine,at,iv,payload}=row;
        if(groupChat){
            const jid=key.remoteJid,token=watch(jid),who=base(key.participant || item.participant || key.participantAlt);
            const valid=()=>active() && live() && token && selected(jid,token);
            if(!memberReceipts || !valid() || !mine && (!(pn.test(who) || lid.test(who)) || selfAddress(who)))return;
            return voted=voted.then(async()=>{
                if(!valid() || !await allowed(jid))return;
                const number=mine?'':pn.test(who)?who:await otherAddress(who);
                const voters=mine?ownAddresses():await addresses(who,key.participantAlt);
                const creators=target.fromMe?ownAddresses():await addresses(target.participant);
                if(valid() && creators.length && (mine || !selfAddress(number)))
                    emit('desktop-vote',{jid,token,id:target.id,outgoing:target.fromMe,mine,at,
                        ...!mine && {identity:who,phone:phoneFor(number)??''},iv,payload,voters,creators});
            }).catch(()=>{});
        }
        return voted=voted.then(async()=>{
            const peer=await addresses(key.remoteJid,key.remoteJidAlt),own=ownAddresses();
            // Report() verifies the conversation and its current scope.
            await report({remoteJid:key.remoteJid,remoteJidAlt:key.remoteJidAlt,id:target.id,fromMe:target.fromMe},null,false,
                {mine,at,iv,payload,voters:mine?own:peer,creators:target.fromMe?own:peer},grant);
        }).catch(()=>{});
    }
    // Votes that the phone had already opened travel inside the poll's own history row.
    function openedVotes(item,{phone,jid,token,archived}){
        const rows=storedVotes(item),{id,fromMe}=item.key??{};
        if(!rows.length || !readableId(id) || id.length>140 || typeof fromMe!=='boolean')return;
        if(!groupChat){
            if(!phone || !active() || !live() || !includes(phone))return;
            for(const {mine,at,chosen} of rows)
                emit('desktop-vote',{phone,...archived && {archived:true},id,outgoing:fromMe,mine,at,chosen});
            return;
        }
        const valid=()=>active() && live() && token && selected(jid,token);
        if(!memberReceipts || !valid())return;
        voted=voted.then(async()=>{
            for(const {key,mine,at,chosen} of rows){
                const who=base(key.participant || key.participantAlt);
                if(!mine && (!(pn.test(who) || lid.test(who)) || selfAddress(who)))continue;
                const number=mine?'':pn.test(who)?who:await otherAddress(who);
                if(!valid())return;
                if(mine || !selfAddress(number))emit('desktop-vote',{jid,token,id,outgoing:fromMe,mine,at,
                    ...!mine && {identity:who,phone:phoneFor(number)??''},chosen});
            }
        }).catch(()=>{});
    }
    // A pin for everyone, in the same order as the packets. A zero length takes the pin off again.
    function pin(item,grant){
        const row=pinChange(item),key=item.key;
        if(!row || !readableId(row.target.id) || row.target.id.length>140)return;
        const {target,mine,at,seconds}=row;
        if(groupChat){
            if(target.remoteJid && base(target.remoteJid)!==key.remoteJid)return;
            const outgoing=mine?target.fromMe===true:target.fromMe!==true && selfAddress(base(target.participant));
            return memberPin(key,{id:target.id,outgoing,at,seconds},{key,author:item.participant,mine});
        }
        const outgoing=mine===(target.fromMe===true);
        return voted=voted.then(()=>report({remoteJid:key.remoteJid,remoteJidAlt:key.remoteJidAlt,id:target.id,fromMe:outgoing},
            null,false,{mine,at,seconds},grant)).catch(()=>{});
    }
    // By is missing when the history does not say who pinned the message.
    function memberPin({remoteJid:jid},row,by,token=watch(jid)){
        const valid=()=>active() && live() && token && selected(jid,token);
        const who=by && !by.mine?base(by.key.participant || by.author || by.key.participantAlt):'';
        if(!memberReceipts || !valid() || by && !by.mine && (!(pn.test(who) || lid.test(who)) || selfAddress(who)))return;
        return voted=voted.then(async()=>{
            if(!valid() || !await allowed(jid))return;
            const number=pn.test(who)?who:who && await otherAddress(who);
            if(valid() && !(who && selfAddress(number)))
                emit('desktop-pin',{jid,token,...row,...by && {mine:by.mine},...who && {identity:who,phone:phoneFor(number)??''}});
        }).catch(()=>{});
    }
    function openedPin(item,{phone,jid,token,archived}){
        const row=storedPin(item),{id,fromMe}=item.key??{};
        if(!row || !readableId(id) || id.length>140 || typeof fromMe!=='boolean')return;
        const {by,at,seconds}=row,mine=by?.fromMe;
        if(groupChat)return memberPin({remoteJid:jid},{id,outgoing:fromMe,at,seconds},by && {key:by,mine},token);
        if(phone && active() && live() && includes(phone))
            emit('desktop-pin',{phone,...archived && {archived:true},id,outgoing:fromMe,...by && {mine},at,seconds});
    }

    // The SDK surfaces a successful server acknowledgement on the socket only.
    socket.ws.on('CB:ack,class:message',({attrs})=>{
        if(attrs?.class==='message' && !attrs.error && !attrs.participant)
            return report({remoteJid:attrs.from,id:attrs.id,fromMe:true},2);
    });
    socket.ev.on('messages.update',async rows=>{
        for(const {key,update} of rows){
            const status=update && Object.hasOwn(update,'status')?update.status:null;
            const change=!groupChat && revision(key,update);
            if(!groupChat && !change && status===4 && incoming(key))void report(key,status);
            else await report(key,status,false,change);
        }
    });
    function react(key,reaction,grant){
        const original=base(key?.remoteJid),author=base(reaction?.key?.remoteJid);
        if(author!==original){
            // If the phone uses the other address, require report() to verify the LID mapping.
            if(key?.remoteJidAlt && base(key.remoteJidAlt)!==author)return;
            const [alias,peer]=lid.test(author)?[author,original]:[original,author];
            if(!lid.test(alias) || !pn.test(peer))return;
            key={...key,remoteJid:alias,remoteJidAlt:peer};
        }else if(lid.test(original) && !key.remoteJidAlt && pn.test(base(reaction.key.remoteJidAlt))){
            // report() compares this claimed number against the local LID mapping.
            key={...key,remoteJidAlt:reaction.key.remoteJidAlt};
        }
        const row=privateReaction(key,reaction);
        if(row)return report(key,null,false,row,grant);
    }
    if(!groupChat)socket.ev.on('messages.reaction',async rows=>{
        for(const {key,reaction} of rows)await react(key,reaction);
    });
    function otherMember(who){
        const self=base(lid.test(who)?socket.user?.lid:socket.user?.id);
        return self!==who && !selfAddress(who) && (pn.test(who) && pn.test(self) || lid.test(who) && lid.test(self));
    }
    // Baileys can fold member receipts into the outgoing upsert, suppressing
    // message-receipt.update. Observe even a duplicate echo that the text
    // importer will skip. Neither its status nor its body is receipt evidence.
    if(groupChat)socket.ev.on('messages.upsert',({messages,type})=>{
        if(!active() || !['notify','append'].includes(type))return;
        for(const item of messages){
            const key=item?.key,jid=key?.remoteJid;
            if(key?.fromMe!==true || !readableId(key.id) || !room.test(jid) || key.remoteJidAlt ||
                !Array.isArray(item.userReceipt) ||
                [key.participant,key.participantAlt,item.participant].some(id=>id && !selfAddress(base(id))))continue;
            const token=watch(jid);
            if(!token || !selected(jid,token))continue;
            let status=0;
            for(const receipt of item.userReceipt){
                const who=base(receipt?.userJid);
                if(!otherMember(who))continue;
                // Untyped receipt stanzas are delivery only. A read needs
                // the same group's actual read stanza, sender, ID and time.
                const delivered=receiptTime(receipt.receiptTimestamp),read=receiptTime(receipt.readTimestamp);
                if(consumeFrame(deliveryFrames,key,token,who,delivered)){
                    status=Math.max(status,3);tellMember(key,who,false,delivered);
                }
                if(consumeFrame(memberFrames,key,token,who,read)){
                    status=4;tellMember(key,who,true,read);
                }
            }
            if(status)void report(key,status,true);
        }
    });
    if(groupChat)socket.ev.on('message-receipt.update',async rows=>{
        for(const {key,receipt} of rows){
            const who=base(receipt?.userJid);
            if(incoming(key)){
                // For a live receipt Baileys instead uses participant for the
                // reader. Never reuse it as the original message's author.
                const jid=key.remoteJid,token=watch(jid);
                // The buffer groups by chat, ID and direction, retaining
                // the first key. Our PN and LID may both read this message.
                if(!active() || !selfAddress(base(key.participant)) || key.participantAlt || !ownReceipt(receipt,key,token))continue;
                if(token && selected(jid,token) && await allowed(jid))sendRead(key,{jid,token});
                continue;
            }
            // The ack itself never carries an identity. See tellMember.
            if(!otherMember(who))continue;
            if(key?.fromMe!==true || !room.test(key.remoteJid) || key.remoteJidAlt ||
                key.participantAlt || key.participant && base(key.participant)!==who)continue;
            if(receipt.readTimestamp!=null){
                // The SDK can label sender or playback notifications as a
                // group read. Require the matching read stanza and grant.
                if(!readableId(key.id) || base(key.participant)!==who)continue;
                if(!consumeFrame(memberFrames,key,watch(key.remoteJid),who,receiptTime(receipt.readTimestamp)))continue;
                tellMember(key,who,true,receiptTime(receipt.readTimestamp));
                await report(key,4,true);
            }else if(receiptTime(receipt.receiptTimestamp)){
                tellMember(key,who,false,receiptTime(receipt.receiptTimestamp));
                await report(key,3,true);
            }
        }
    });

    // Baileys can fold messages.update into an upsert. A revoke overwrites
    // the original key, so recover its target from the offline control packet.
    function replayChange(item,type,grant){
        const {key,message}=item;
        if(!key || item.messageStubType)return;
        if(message?.reactionMessage){
            const {key:target,text,senderTimestampMs}=message.reactionMessage;
            if(!target || typeof target.fromMe!=='boolean' || target.participant)return;
            // The SDK normalizes live messages. Raw history may retain the sender's perspective.
            const original=key.fromMe===false && selfAddress?.(target.remoteJid)
                ?{...key,id:target.id,fromMe:!target.fromMe}:target;
            return react(original,{key,text,senderTimestampMs},grant);
        }
        if(message?.pollUpdateMessage)return vote(item,grant);
        if(isPin(item))return pin(item,grant);
        if(message.editedMessage)return report(key,Object.hasOwn(item,'status')?item.status:null,false,revision(key,item),grant);
        const protocol=message.protocolMessage,target=protocol?.key;
        if((type!=='append' && type!=='history') || target?.fromMe!==true || target.participant || !target.remoteJid)return;
        // ProtocolMessage.key is from the sender's perspective, unlike the outer key.
        const destination=base(target.remoteJid);
        if(destination!==base(key.remoteJid) && (key.fromMe || !selfAddress(destination)))return;
        const at=protocol.timestampMs?seconds(Math.floor(Number(protocol.timestampMs)/1000)):seconds(item.messageTimestamp);
        const change=protocol.type===0?{change:'revoke',at}:protocol.type===14 && edit(protocol.editedMessage,at,item);
        if(change)return report({...key,id:target.id},null,false,change,grant);
    }
    return {replayChange,embedded,vote,pin};
}
