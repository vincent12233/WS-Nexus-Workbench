import {once} from 'node:events';
import {Agent as HttpsAgent} from 'node:https';
import {createInterface} from 'node:readline';
import {makeSocket} from '@whiskeysockets/baileys/lib/Socket/socket.js';
import makeWASocket,{DEFAULT_CONNECTION_CONFIG,DisconnectReason,Browsers,proto} from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import pino from 'pino';
import {archiveGate,archiveSnapshot} from './archive.mjs';
import {openAuth,inboxIdentity,inboxPhone} from './auth.mjs';
import {findTargetGroup,joinedDirectory} from './directory.mjs';

import {createHash,randomUUID} from 'node:crypto';
import {batchNumbers,checkedHistory,conversationDirectory,directHistory} from './chat-history.mjs';
import {desktopHistory,groupSender,groupSignals,groupText} from './desktop-history.mjs';
import {deviceContacts,numberCheck,ownProfile,portraitData,monitorProfiles,groupPictures} from './contact.mjs';
import {deskReceipts,readableId} from './receipts.mjs';
import {isPin} from './pins.mjs';
import {peerPresence,roomPresence} from './presence.mjs';
import {foldedEdit,groupAdmins,roomChange,sendRoomChange} from './room-changes.mjs';
import {callItem,matchesSentText,privateChannel,privateContent,privateText,privateReaction} from './private-chat.mjs';
import {mediaInbox,sendMedia} from './media.mjs';
import {downloadContentFromMessage} from '@whiskeysockets/baileys';
import {readRoster,membershipNotice,liveGroupSpeech} from './members.mjs';
import {groupInfo as readGroup,groupInfoEditor,groupInfoReader} from './group-info.mjs';
import {mentionTargets,roomNotices} from './room-notices.mjs';

// Keep library diagnostics off the machine-readable channel, including during session rotation.
console.log=console.info=console.debug=(...args)=>console.error(...args);
const input=createInterface({input:process.stdin,terminal:false});
let draining;
const emit=(state,fields={})=>{
    const source=inboxIdentity(auth?.state.creds.me,socket?.user);
    const ready=process.stdout.write('WSN1 '+JSON.stringify({state,...fields,sourceIdentity:source,connectionId:desktopConnection??fields.connectionId})+'\n');
    if(!ready && (state==='private-media' || state==='group-media' || state==='group-picture' || state==='private-batch' || state==='private-directory' || state==='private-archive' || state==='private-chat-flags' || state==='desktop-reaction' || state==='desktop-change' || state==='desktop-vote' || state==='desktop-pin'))
        return draining??=once(process.stdout,'drain').finally(()=>{draining=undefined;});
};
let identifyOwner=false;
let desktopGroups=false,desktopPrivate=false,monitorActions=false,desktopConnection,privateHistoryWindow=0,requestHistory=false;
let monitorSocket=makeSocket;
const maxWatchGroups=5000;
let groupChat=false,allGroups=false,pinnedGroup='',mediaEnabled=false,privateMode=false,accountHistory=false,discover=false,scopes=[],control,targetTitle,watchSelection=new Map(),socket,timer,auth,stopped=false,revision=0,retries=0;
function stop(){
    if(stopped)return;
    stopped=true;
    clearTimeout(timer);
    socket?.end(undefined);
    input.close();
    process.exit(0);
}
function fail(state){if(!stopped)emit(state);stop();}
process.on('uncaughtException',()=>fail('failed'));
process.on('unhandledRejection',()=>fail('failed'));
input.on('close',stop);
const historyCooldown=15*60*1000;
// A helper belongs to one paired identity. Carry only retry intent across
// sockets, never the old request id, timer, history payload or authorization.
const maxRecoveryAttempts=2;
let lastHistoryReceived=0,recoverHistory=false,recoveryAttempt=0,historyStop='';
function resetRecovery(){
    recoverHistory=false;
    recoveryAttempt=0;
    historyStop='';
}

// Per request, count distinct numbered chunks only. A gap is evidence to
// recheck, not proof of lost messages (the SDK may coalesce notifications).
function historyTransfer(disputed){
    const chunks=new Set();
    let unresolved=0,conflict=false,liveGap=false;
    let first=Infinity,last=-1,overflow=false,progress=-1,content=false;
    return {
        noteContent(){content=true;},
        missingNumber(){unresolved++;},
        markLiveGap(){if(liveGap)return false;liveGap=true;return true;},
        markConflict(){conflict=true;},
        get currentConflict(){return conflict;},
        get numberConflict(){return conflict || disputed.size>0;},
        resolvedNumber(){unresolved--;},
        observe(batch){
            const {chunkOrder,progress:value}=batch;
            const previous=chunks.size,before=progress;
            if(Number.isSafeInteger(chunkOrder) && chunkOrder>=0 && !chunks.has(chunkOrder)){
                if(chunks.size<4096){
                    chunks.add(chunkOrder);
                    first=Math.min(first,chunkOrder);
                    last=Math.max(last,chunkOrder);
                }else overflow=true;
            }
            if(Number.isInteger(value) && value>=0 && value<=100)progress=Math.max(value,progress);
            return chunks.size>previous || progress>before;
        },
        get missingNumbers(){return unresolved>0 || this.numberConflict || liveGap;},
        get gap(){return this.missingNumbers || overflow || chunks.size>0 && last-first+1!==chunks.size;},
        get partial(){return this.gap || content || chunks.size>0 || progress>0;},
        get progress(){return progress;},
        get content(){return content;},
        get result(){
            if(this.gap)return '';
            if(progress===100)return content?'received':'empty';
            // Some phones return a single unnumbered batch without progress.
            return progress<0 && !chunks.size && content?'received':'';
        }
    };
}
function connect(restore){
    const connectionId=randomUUID();
    if(desktopGroups || desktopPrivate)desktopConnection=connectionId;
    const chats=new Map();
    // Only an explicit customer-center grant permits list changes on this socket.
    let known,rosterVersion=0,followCustomers=false;
    const inbox=privateMode || groupChat,roomInbox=desktopGroups && groupChat;
    // Desktop room traffic is authorized by a fresh directory and a per-room
    // watch. A phone's archive preference is never part of that grant.
    const archive=roomInbox?null:archiveGate(auth.archive(),auth.saveArchive,undefined,desktopPrivate,
        desktopPrivate?unclassifiedPeer:undefined);
    const inboxReady=()=>archive.ready || !!archiveGrant && active();
    function unclassifiedPeer(peer,alias){
        const number=privateNumber(peer);
        return number && archiveGrant?.covers('+'+number) && !selfAddress(peer) && !selfAddress(alias);
    }
    let groupFiles=false,groupFileRooms=new Set();
    // Either the whole connection or only this explicitly approved group.
    const sendsFiles=jid=>groupFiles || groupFileRooms.has(jid);
    let archiveWork,archiveRetry,finishArchiveAttempt,conversationList,refreshAfterKey=false;
    const firstArchiveAttempt=new Promise(resolve=>{finishArchiveAttempt=resolve;});
    const transportLive=()=>!stopped && socket===current;
    function archiveInScope(phone){
        return !!archiveGrant && active() && archiveGrant.covers(phone) &&
            !ownMember({identity:phone.slice(1)+'@s.whatsapp.net',phone});
    }
    function flushArchiveChanges(){
        if(!archive)return;
        const rows=archive.drain();
        if(!desktopPrivate || !archiveGrant || !transportLive() || !active())return;
        const chats=rows.filter(row=>archiveInScope(row.phone));
        if(chats.length)emit('private-archive',{snapshot:false,chats});
    }
    // Pin/mute metadata follows the same verified private grant and phone
    // scope as archive deltas; it never widens the authorized conversation list.
    function flushChatFlags(){
        if(!archive?.drainFlags || !desktopPrivate || !archiveGrant || !transportLive() || !active())return;
        const chats=archive.drainFlags().filter(row=>archiveInScope(row.phone));
        if(chats.length)emit('private-chat-flags',{chats});
    }
    function publishArchiveSnapshot(){
        if(!archive)return;
        // Snapshot is authoritative after the archive index is ready. Any
        // queued deltas are already reflected in it.
        archive.drain();
        if(!desktopPrivate || !archiveGrant || !active() || !transportLive())return;
        const chats=archive.archivedPhones().filter(archiveInScope).map(phone=>({phone,archived:true}));
        emit('private-archive',{snapshot:true,chats});
    }
    async function syncArchive(){
        if(!inbox || !archive || archive.ready || !transportLive())return;
        if(archiveWork)return archiveWork;
        clearTimeout(archiveRetry);
        archiveWork=(async()=>{
            try{
                const blocked=await archiveSnapshot(current,auth.state,live);
                if(!live())return;
                archive.snapshot(blocked);emit('archive-ready');
                publishArchiveSnapshot();
                flushChatFlags();
                void conversationList?.resume();
                if(!archiveGrant && canSync())void requestDirectory(true);
            }catch{
                if(live()){
                    if(!archiveGrant)emit('archive-wait');
                    archiveRetry=setTimeout(()=>void syncArchive(),30000);archiveRetry.unref();
                }
            }
        })().finally(()=>{
            archiveWork=undefined;finishArchiveAttempt();
            if(refreshAfterKey){refreshAfterKey=false;void syncArchive();}
        });
        return archiveWork;
    }
    async function allowed(jid,alt,at){
        if(roomInbox)return !!selected(jid,watchSelection.get(jid));
        if(desktopPrivate && (selfAddress(jid) || selfAddress(alt)))return false;
        archive.link(jid,alt);
        if(!inboxReady())await (archiveWork??firstArchiveAttempt);
        if(!transportLive())return false;
        if(archive.needsAlias(jid)){
            try{
                const mapping=current.signalRepository.lidMapping;
                archive.link(jid,jid.endsWith('@lid')?await mapping.getPNForLID(jid):await mapping.getLIDForPN(jid));
            }catch{/* Keep unresolved aliases out of collection. */}
        }
        // A message may resolve a previously anonymous archive header, even
        // when no further chat list update arrives on this connection.
        if(desktopPrivate && transportLive()){flushArchiveChanges();flushChatFlags();}
        return transportLive() && archive.permits(jid,alt,at);
    }
    let online=false,openedAt=0;
    let recentRequest=0,requestId='',requestSession='',responseTimer,bootstrapTimer,requestPending=false;
    let initialSync=false,canRecover=false,recoveryTimer,transfer,completed=false;
    // Keep only disputed alias IDs across verified same-account reconnects.
    // SDK mapping events may simply repeat a conflicting cached number.
    const disputed=new Set(restore?.disputed);
    // A later clean retry can clear a dispute, but must not revive an older
    // row already queued behind the desktop's history flow control.
    let conflictVersion=0;
    const conflictsAt=new Map();
    function historyGuard(){
        const version=conflictVersion;
        const trusted=jid=>!isLid(jid) || (!disputed.has(aliasId(jid)) && !(conflictsAt.get(aliasId(jid))>version));
        return item=>trusted(item.key?.remoteJid) && trusted(item.key?.remoteJidAlt);
    }
    let historyWork=Promise.resolve();
    const ht=proto.HistorySync.HistorySyncType;
    const canSync=()=>privateMode && !known && accountHistory && discover;
    const directoryType=type=>type!=null && [ht.INITIAL_BOOTSTRAP,ht.RECENT,ht.FULL].includes(type);
    // The SDK keeps the peer session id but can drop the request metadata on decoded history.
    const currentRequest=msg=>requestId && (msg.fullHistorySyncOnDemandRequestMetadata?.requestId
        ?msg.fullHistorySyncOnDemandRequestMetadata.requestId===requestId
        :desktopPrivate && requestSession && msg.peerDataRequestSessionId===requestSession);
    const directoryBusy=()=>!transportLive() || !online || !canSync() || (desktopPrivate && (awaitingGrant || restore)) ||
        requestPending || Date.now()-recentRequest<15000;
    const nextHistory=()=>Math.max(lastHistoryReceived+historyCooldown,
        auth.historyRequested()+historyCooldown*(recoverHistory?2**recoveryAttempt:1))-Date.now();
    function scheduleRecovery(missingLive=false,numberConflict=false){
        if(!recoverHistory || recoveryTimer || requestPending || !active() || !canSync() || restore || awaitingGrant)return;
        const delay=Math.max(0,nextHistory(),recentRequest+15000-Date.now());
        const conflict=numberConflict || disputed.size>0 || !!transfer?.numberConflict;
        const missing=missingLive || conflict || !!transfer?.missingNumbers;
        emit('private-sync',{result:'scheduled',attempt:recoveryAttempt+1,delaySeconds:Math.ceil(delay/1000),
            gap:missing || !!transfer?.gap,missingNumbers:missing,numberConflict:conflict});
        recoveryTimer=setTimeout(()=>{
            recoveryTimer=undefined;
            if(recoverHistory && active())void fetchDirectory(true);
        },delay);
        recoveryTimer.unref();
    }
    function queueRecovery(reason){
        if(!canRecover || recoveryAttempt>=maxRecoveryAttempts)historyStop=reason;
        recoverHistory=!historyStop;
    }
    function finishSync(result){
        if(!transportLive() || !canSync())return;
        const pending=requestPending;
        requestPending=false;clearTimeout(responseTimer);
        if(desktopPrivate){
            if(result==='received' || result==='empty'){
                completed=true;
                resetRecovery();
                auth.clearHistoryRetry();
                if(result==='received')lastHistoryReceived=Date.now();
            }else if(result==='declined' || result==='unsupported'){
                historyStop=result;recoverHistory=false;
                auth.clearHistoryRetry();
            }else if(pending){
                queueRecovery(result);
                if(recoverHistory){scheduleRecovery();return;}
            }
            if(!recoverHistory){clearTimeout(recoveryTimer);recoveryTimer=undefined;}
        }
        const missing=result==='partial' && transfer?.missingNumbers;
        emit('private-sync',missing?{result,gap:true,missingNumbers:true,numberConflict:transfer.numberConflict}:{result});
    }
    function waitForHistory(){
        clearTimeout(responseTimer);
        const attempt=requestId;
        responseTimer=setTimeout(()=>{
            if(attempt===requestId && requestPending)finishSync(transfer?.partial?'partial':'timeout');
        },45000);
        responseTimer.unref();
    }
    async function requestDirectory(automatic){
        if(directoryBusy())return;
        // Wait for a verified index or explicit consent covering both archive states.
        if(initialSync){
            if(!inboxReady())return;
            initialSync=false;
        }else if(automatic){
            // Reconnects may already be receiving unsolicited history.
            if(bootstrapTimer)return;
            bootstrapTimer=setTimeout(()=>{bootstrapTimer=undefined;void fetchDirectory(true);},30000);
            bootstrapTimer.unref();return;
        }
        await fetchDirectory(automatic);
    }
    async function fetchDirectory(automatic){
        if(automatic && recoveryTimer || directoryBusy() || !inboxReady())return;
        const started=recentRequest=Date.now();
        // Catch up incremental chat changes after each connection, including a brief reconnect.
        if(archive.ready)current.resyncAppState(['regular','regular_low','regular_high'],false).catch(()=>{
            // A directory refresh must not overwrite a desktop history request or its result.
            if(transportLive() && canSync() && started===recentRequest && !(desktopPrivate && (requestId || recoveryTimer || historyStop)))
                emit('private-sync',{result:'directory-error'});
        });
        if(automatic && desktopPrivate && historyStop){
            emit('private-sync',{result:historyStop});return;
        }
        if(automatic && nextHistory()>0){
            if(recoverHistory)scheduleRecovery();
            else if(desktopPrivate && !lastHistoryReceived)finishSync('recent');
            return;
        }
        clearTimeout(bootstrapTimer);bootstrapTimer=undefined;
        // Manual requests replace any timer and never retry on their own.
        canRecover=desktopPrivate && automatic;
        if(canRecover && recoverHistory)recoveryAttempt++;
        else resetRecovery();
        recoverHistory=false;
        transfer=desktopPrivate?historyTransfer(disputed):undefined;
        clearTimeout(recoveryTimer);recoveryTimer=undefined;
        const nextRetry=canRecover && recoveryAttempt<maxRecoveryAttempts?recoveryAttempt+1:0;
        auth.markHistoryRequested(Date.now(),nextRetry);
        requestPending=true;completed=false;
        const attempt=requestId=randomUUID();requestSession='';
        emit('private-sync',{result:'requested',attempt:recoveryAttempt});
        waitForHistory();
        try{
            const session=await current.sendPeerDataOperationMessage({
                peerDataOperationRequestType:proto.Message.PeerDataOperationRequestType.FULL_HISTORY_SYNC_ON_DEMAND,
                fullHistorySyncOnDemandRequest:{requestMetadata:{requestId},historySyncConfig:{fullSyncDaysLimit:90,storageQuotaMb:64}}
            });
            if(attempt===requestId && typeof session==='string')requestSession=session;
        }catch{if(attempt===requestId && requestPending)finishSync('error');}
    }
    const desktopChat=desktopPrivate || desktopGroups && groupChat;
    const includes=phone=>known?known.has(phone):discover || chats.has(phone);
    const isLid=jid=>/^\d{1,22}(?::\d+)?@lid$/.test(jid);
    const privateNumber=jid=>/^([1-9]\d{6,14})(?::\d+)?@s\.whatsapp\.net$/.exec(jid)?.[1];
    const active=()=>live() && online;
    let archiveGrant,waitForNumber,clearPrivate,checkPrivate,scopeVersion=0;
    const readGrant=phone=>{
        const archived=archiveGrant,version=scopeVersion,customers=known,enrollment=known?.get(phone);
        const roster=rosterVersion;
        return (resolved,checked=false)=>{
            if(!active() || restore || awaitingGrant || archived!==archiveGrant || version!==scopeVersion)return false;
            // Outbound operations are always bound to their original grant.
            if(phone)return includes(phone) && enrollment===known?.get(phone);
            if(customers===known)return true;
            if(!customers || !known || !resolved)return false;
            // A phone receipt may resolve its address after a roster refresh.
            // Compare that customer's enrollment, never just their presence.
            if(customers.has(resolved))return customers.get(resolved)===known.get(resolved);
            // Only a successful customer check may admit a new enrollment
            // from the next snapshot. A later removal/re-add cannot qualify.
            return checked && followCustomers && known.get(resolved)===roster+1;
        };
    };
    const onRead=desktopChat?(item,scope)=>embedded(item,scope):undefined;
    const includeArchived=(phone,key)=>archiveGrant?.(phone,key);
    // Keep only recent inbound keys on this socket. Never infer a read destination from a command.
    const inbound=new Map();
    let inboundCount=0;
    const forgetInbound=phone=>{
        inboundCount-=inbound.get(phone).size;
        inbound.delete(phone);
    };
    const remember=desktopPrivate?(phone,key,at,history=false)=>{
        if(key.fromMe!==false || !Object.hasOwn(key,'fromMe') || !readableId(key.id) ||
            key.participant && privateNumber(key.participant)!==phone.slice(1))return;
        const remoteJid=key.remoteJid.replace(/:\d+(?=@)/,'');
        const alias=[remoteJid,key.remoteJidAlt].find(isLid);
        if(!isLid(remoteJid) && privateNumber(remoteJid)!==phone.slice(1) ||
            alias && (selfAddress(alias) || disputed.has(aliasId(alias))))return;
        const keys=inbound.get(phone)??new Map();
        const prior=keys.get(key.id);
        if(prior){
            if(!history && prior.at===at && prior.remoteJid===remoteJid)prior.history=false;
            return;
        }
        if(history && (inboundCount>=16384 || !keys.size && inbound.size>=256))return;
        // VisibleReceipts can capture 512 keys before splitting into requests
        // of 50. Dropping the first request would also abort every later one.
        // Keep the previous 50-key limit for backfills. Even a same-second
        // historical delivery may never evict a live key.
        if(keys.size>=(history?50:512)){
            let oldest;
            for(const entry of keys){
                if(history && !entry[1].history)continue;
                if(!oldest || entry[1].at<oldest[1].at)oldest=entry;
            }
            if(!oldest || at<oldest[1].at)return;
            keys.delete(oldest[0]);
        }else inboundCount++;
        keys.set(key.id,{remoteJid,alias:alias && aliasId(alias),at,history});
        // Bound memory across conversations, evicting the least recently active.
        if(!history)inbound.delete(phone);
        inbound.set(phone,keys);
        if(inbound.size>256 || inboundCount>16384)forgetInbound(inbound.keys().next().value);
    }:undefined;
    let pendingRead,privacyQuery;
    // Only the privacy lookup is safe to retry. Do not let a canceled SDK query
    // overwrite the privacy cache after a new request chose read vs read-self.
    async function refreshReadPrivacy(granted,canceled){
        if(privacyQuery)await Promise.race([privacyQuery.catch(()=>{}),canceled]);
        for(let retry=0;;retry++){
            if(!granted())throw Error('read canceled');
            privacyQuery=current.fetchPrivacySettings(true).finally(()=>{privacyQuery=undefined;});
            let privacy;
            try{privacy=await Promise.race([privacyQuery,canceled]);}
            catch(error){
                if(retry || !granted())throw error;
                await Promise.race([new Promise(resolve=>setTimeout(resolve,250)),canceled]);
                continue;
            }
            if(!granted() || !['all','none'].includes(privacy?.readreceipts))throw Error('privacy unavailable');
            return;
        }
    }
    // readMessages sends a receipt. markRead syncs the chat state with our own phone.
    // Only update the range ending at an actual verified inbound key, never wall-clock time.
    async function syncRead(keys,entries,granted,mark,canceled,verifyAlias){
        if(!granted())throw Error('conversation changed');
        // Every call is for one room (group by sender) or one verified
        // private peer (group by original PN/LID). Keep control between
        // stanzas so a changed grant or alias can stop a partial batch.
        const batches=Map.groupBy(keys,key=>key.participant??key.remoteJid);
        let first=true;
        for(const batch of batches.values()){
            if(!first && verifyAlias)await verifyAlias();
            if(!granted())throw Error('conversation changed');
            await current.readMessages(batch);
            if(!granted())throw Error('conversation changed');
            first=false;
        }
        if(mark){
            // On first pairing the SDK may already deliver texts while the app
            // state key for chatModify is still arriving. Wait once, without
            // replaying the receipt or guessing whether a failed patch landed.
            if(!auth.state.creds.myAppStateKeyId){
                const ready=Promise.withResolvers();
                const changed=update=>{if(update.myAppStateKeyId)ready.resolve();};
                const timer=setTimeout(ready.resolve,4000).unref();
                current.ev.on('creds.update',changed);
                try{await Promise.race([ready.promise,canceled]);}
                finally{clearTimeout(timer);current.ev.off('creds.update',changed);}
                if(!granted() || !auth.state.creds.myAppStateKeyId)throw Error('chat sync unavailable');
            }
            const ordered=keys.map((key,i)=>({key,messageTimestamp:entries[i].at}))
                .sort((a,b)=>a.messageTimestamp-b.messageTimestamp);
            // markChatAsRead is indexed by JID. Never mix addresses in one
            // range, and apply the newest range last even for same-second ties.
            const ranges=[...Map.groupBy(ordered,row=>row.key.remoteJid).values()]
                .sort((a,b)=>ordered.indexOf(a.at(-1))-ordered.indexOf(b.at(-1)));
            for(const lastMessages of ranges){
                if(verifyAlias)await verifyAlias();
                if(!granted())throw Error('conversation changed');
                await current.chatModify({markRead:true,lastMessages},lastMessages[0].key.remoteJid);
                if(!granted())throw Error('conversation changed');
            }
        }
    }
    async function submitRead(cmd){
        const {phone,id,originalId,additionalIds=[]}=cmd;
        if(!desktopPrivate || cmd.jid!==undefined || cmd.token!==undefined || typeof phone!=='string' ||
            !/^\+[1-9]\d{6,14}$/.test(phone) || ownMember({phone}) || typeof id!=='string' || !/^[A-F0-9]{32}$/.test(id) ||
            !Array.isArray(additionalIds) || additionalIds.length>49)throw Error('invalid read');
        const ids=[originalId,...additionalIds];
        if(new Set(ids).size!==ids.length || ids.some(value=>value===id || !readableId(value)))throw Error('invalid read targets');
        const entries=ids.map(value=>inbound.get(phone)?.get(value));
        const peer=phone.slice(1)+'@s.whatsapp.net';
        if(entries.some(entry=>!entry?.remoteJid || entry.remoteJid!==peer && entry.remoteJid!==entry.alias))
            throw Error('mixed or unknown conversation');
        const aliases=new Set(entries.map(entry=>entry.alias).filter(Boolean));
        if(aliases.size>1)throw Error('conflicting addresses');
        const [alias]=aliases;
        const keys=ids.map((id,i)=>({remoteJid:entries[i].remoteJid,id,fromMe:false}));
        const currentGrant=readGrant(phone),canceled=Promise.withResolvers();
        const request={id,cancel(){request.stopped=true;canceled.resolve();}};
        const granted=()=>!request.stopped && currentGrant() && !ownMember({phone}) &&
            (!alias || !disputed.has(alias) && !selfAddress(alias)) &&
            keys.every((key,i)=>inbound.get(phone)?.get(key.id)===entries[i] &&
                (archive.permits(peer,alias,entries[i].at) || includeArchived(phone,key)));
        if(!granted())throw Error('unavailable conversation');
        if(attempted(id))return;
        if(pendingRead && !pendingRead.stopped)throw Error('read in progress');
        if(!firstAttempt(id))return;
        pendingRead=request;
        // A lock cannot recall a dispatched receipt, but must still cancel
        // the subsequent chat patch, even if readMessages is in flight.
        const timer=setTimeout(request.cancel,20000).unref();
        const checked=async operation=>{
            const result=await Promise.race([operation,canceled.promise]);
            if(!granted())throw Error('conversation changed');
            return result;
        };
        const verifyAlias=alias && (async()=>{
            if(privateNumber(await checked(lookup(alias)))!==phone.slice(1))throw Error('conversation changed');
        });
        try{
            if(verifyAlias)await verifyAlias();
            await refreshReadPrivacy(granted,canceled.promise);
            if(verifyAlias)await verifyAlias();
            if(!granted())throw Error('conversation changed');
            cmd.dispatched=true;
            await Promise.race([syncRead(keys,entries,granted,cmd.syncChat===true,canceled.promise,verifyAlias),canceled.promise]);
            if(!granted())throw Error('conversation changed');
            emit('private-read',{id,phone,originalId});
        }finally{
            clearTimeout(timer);
            if(pendingRead===request)pendingRead=undefined;
        }
    }
    const history=desktopChat?desktopHistory({connectionId,emit,active,groupChat,includes,selected,readGrant,historyGuard,
        allowed,archive,includeArchived,onDemand:ht.ON_DEMAND,remember,onRead,ownMember,
        withReactions:(item,peer)=>withReactions(item,peer,quickLookup)}):null;
    const selfAddress=jid=>typeof jid==='string' && jid && ownMember({identity:jid.replace(/:\d+(?=@)/,'')});
    // In linked-device echoes Baileys can put the sender's alias alongside
    // the recipient. Never learn a recipient mapping from our own address.
    function privateEcho(item){
        const key=item.key;
        if(key?.fromMe!==true || !selfAddress(key.remoteJidAlt))return item;
        return {...item,key:{...key,remoteJidAlt:undefined}};
    }
    const lookup=jid=>current.signalRepository.lidMapping.getPNForLID(jid);
    // Live optional metadata may use a local cache hit. A stuck SDK read
    // must not block a message or retain its body in a pending lookup.
    const quickLookup=lid=>Promise.race([lookup(lid),new Promise(resolve=>setImmediate(resolve))]);
    // Baileys can merge either participant's reaction into the original during history replay.
    async function withReactions(item,peer,resolve=lookup){
        if(!desktopPrivate || !Array.isArray(item.reactions))return item;
        const latest=new Map(),key=item.key;
        const original={...key,remoteJid:peer,remoteJidAlt:isLid(key.remoteJid)?key.remoteJid:undefined};
        for(const reaction of item.reactions){
            const address=reaction?.key?.remoteJid;
            if(isLid(address) && !original.remoteJidAlt){
                const lid=aliasId(address);
                if(disputed.has(lid))continue;
                try{
                    const mapped=await resolve(lid);
                    if(disputed.has(lid) || privateNumber(mapped)!==privateNumber(peer))continue;
                }catch{continue;}
                original.remoteJidAlt=lid;
            }
            const row=privateReaction(original,reaction);
            if(!row)continue;
            const previous=latest.get(row.mine);
            if(!previous || row.at>previous.at || row.at===previous.at && !row.emoji)latest.set(row.mine,row);
        }
        return latest.size?{...item,desktopReactions:[...latest.values()]}:item;
    }
    const privateBatch=batch=>desktopPrivate && batch.messages?.length
        ?{...batch,messages:batch.messages.map(privateEcho)}:batch;
    // All history listeners on this socket must use the same snapshot, even
    // if one of them waits for permissions or archive initialization.
    const pages=new WeakMap();
    const aliasId=value=>value.replace(/:\d+(?=@)/,'');
    function historyPage(raw){
        if(!desktopPrivate)return raw;
        if(!pages.has(raw)){
            const fresh=requestPending && currentRequest(raw) && !transfer?.currentConflict;
            pages.set(raw,checkedHistory(privateBatch(raw),disputed,fresh));
        }
        return pages.get(raw).batch;
    }
    let roomPeerJid;
    function ignoreJid(jid){
        if(monitorActions)return true; // Member changes use the separate raw notification listener.
        // Baileys 7 checks the envelope sender synchronously before queuing
        // an offline node. This one call admits no other traffic from self.
        if(roomPeerJid && jid===roomPeerJid){roomPeerJid=undefined;return false;}
        // The SDK checks the phone's address before decoding the actual peer.
        const approved=known??restore?.known;
        if((approved || history?.expecting) && selfAddress(jid))return false;
        // A LID can only be checked after resolving it to a phone in messages.upsert.
        if(approved){
            const phone=privateNumber(jid);
            return !isLid(jid) && !(phone && (followCustomers || restore?.followCustomers || approved.has('+'+phone)));
        }
        if(desktopPrivate && chats.size && isLid(jid))return false;
        if(privateMode)return !(discover && /^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/.test(jid)) &&
            !Array.from(chats.values()).some(c=>!c.ignore(jid,auth.state.creds.me));
        return !watchSelection.has(jid);
    }
    const create=(privateMode || groupChat || monitorActions)?makeWASocket:monitorSocket;
    // ws passes its own agent to https.request. Respect the host's explicit
    // HTTPS proxy and bypass list on this socket without changing global agents.
    const {https_proxy,HTTPS_PROXY,no_proxy,NO_PROXY}=process.env;
    const agent=https_proxy||HTTPS_PROXY
        ?new HttpsAgent({proxyEnv:{https_proxy,HTTPS_PROXY,no_proxy,NO_PROXY}})
        :DEFAULT_CONNECTION_CONFIG.agent;
    const current=create({...DEFAULT_CONNECTION_CONFIG,auth:auth.state,agent,
        browser:Browsers.windows('Desktop'),logger:pino({level:'silent'}),
        // Baileys serializes requireFullSync at QR registration, before the
        // phone's identity is known. Only the explicit first-pairing grant
        // negotiates it. Neither SDK filter below is opened by this flag.
        fireInitQueries:false,markOnlineOnConnect:false,syncFullHistory:requestHistory || canSync(),
        // Desktop sends already record the returned message. A synthetic append
        // could apply a private edit before its ACK or impersonate a phone echo.
        emitOwnEvents:desktopPrivate || roomInbox?false:DEFAULT_CONNECTION_CONFIG.emitOwnEvents,
        shouldSyncHistoryMessage:msg=>history?.owns(msg)?history.allow(msg):!!(canSync() && (directoryType(msg.syncType) || currentRequest(msg)) ||
            Array.from(chats.values()).some(c=>c.allowHistory(msg,ht.ON_DEMAND))),
        shouldIgnoreJid:ignoreJid,connectTimeoutMs:25000,keepAliveIntervalMs:15000});
    // Baileys requests its offline batch on preview and discards out-of-scope
    // frames before decoding. Login completes independently of the preview.
    // Hold the preview request until the initial scope is confirmed. An
    // opted-in registration can also receive encrypted self-sync envelopes
    // directly, before this preview. Never decrypt those before start.
    const pending=[],heldPhone=[];
    // Only an explicit all-room watch can ask for discovery. Keep the first
    // encrypted frames outside the SDK (no decode/ack) until both a newer
    // directory and a watch for this same socket prove group membership.
    let discoverRooms=false,catalogEpoch=0,discoveryTimer,nextDiscovery=0,joinBytes=0;
    const discoveryWindow=45000;
    // Keep only the latest overflow's epoch and deadline per JID, never
    // its payload, sender or message key. Use the same limit as a watch.
    const joining=[],missedJoins=new Map();
    const discoveryPending=()=>joining.length>0 || missedJoins.size>0;
    const unseenGroup=(jid,renewing=false)=>(discoverRooms || renewing) && typeof jid==='string' &&
        /^[0-9]{5,20}(?:-[0-9]{5,20})?@g\.us$/.test(jid) && !watchSelection.has(jid) &&
        (renewing?transportLive():active());
    function clearDiscovery(){
        clearTimeout(discoveryTimer);
        discoveryTimer=undefined;
        nextDiscovery=0;
        joining.length=joinBytes=0;
        missedJoins.clear();
    }
    // Both collections are ordered by arrival. A busy socket may process
    // the watch command before a delayed timer, so check deadlines inline too.
    function expireDiscovery(now){
        while(joining[0]?.expires<=now)joinBytes-=joining.shift().size;
        for(const [jid,miss] of missedJoins){
            if(miss.expires>now)break;
            missedJoins.delete(jid);
        }
    }
    function discoverGroup(){
        const now=performance.now();
        if(now>=nextDiscovery){
            emit('group-discovery');
            nextDiscovery=now+15000;
        }
        // Coalesce directory requests across all pending rooms, but never
        // shorten the lifetime of a later arrival to that of the first one.
        if(discoveryTimer || !discoveryPending())return;
        const wake=Math.min(nextDiscovery,joining[0]?.expires??Infinity,
            missedJoins.values().next().value?.expires??Infinity);
        discoveryTimer=setTimeout(()=>{
            discoveryTimer=undefined;
            expireDiscovery(performance.now());
            if(active() && discoverRooms && discoveryPending())discoverGroup();
            else clearDiscovery();
        },Math.ceil(wake-now)).unref();
    }
    function awaitGroup(jid,node,deliver,arrived){
        // A group joined while offline is absent from the old watch. On the
        // verified replacement socket keep only its encrypted envelope until
        // both the new directory and an explicit all-room watch arrive. Old
        // rooms still go through the separate offline renewal queue below.
        const renewing=restore?.allRooms && !restore.rooms.has(jid);
        if(!unseenGroup(jid,renewing) || node.attrs.recipient || node.attrs.category==='peer' ||
            !Array.isArray(node.content) || !node.content.some(p=>p?.tag==='enc' &&
                ArrayBuffer.isView(p.content) && p.content.byteLength))return false;
        const now=performance.now(),expires=(arrived??now)+discoveryWindow;
        if(expires<=now)return true;
        const epoch=renewing?0:catalogEpoch;
        expireDiscovery(now);
        const size=node.content.reduce((n,p)=>n+(ArrayBuffer.isView(p?.content)?p.content.byteLength:0),0);
        // Never feed an overflow or an expired, unconfirmed frame to the SDK.
        if(joining.length<128 && joinBytes+size<=8*1024*1024){
            joining.push({jid,deliver,epoch,size,expires});
            joinBytes+=size;
        }else{
            missedJoins.delete(jid);
            if(missedJoins.size<maxWatchGroups)missedJoins.set(jid,{epoch,expires});
        }
        if(!renewing && arrived===undefined)discoverGroup();
        return true;
    }
    function confirmDiscovery(enabled){
        discoverRooms=enabled;
        if(!enabled){clearDiscovery();return;}
        expireDiscovery(performance.now());
        for(const frame of joining.splice(0)){
            // A join notification can precede the server's directory update.
            // Keep encrypted frames only within the original 45-second window.
            // A listed group omitted from the renewed selection is out of scope.
            if(frame.epoch===catalogEpoch || !joined.has(frame.jid)){joining.push(frame);continue;}
            joinBytes-=frame.size;
            if(selected(frame.jid,watchSelection.get(frame.jid)))frame.deliver();
        }
        for(const [jid,{epoch}] of missedJoins){
            if(epoch===catalogEpoch || !joined.has(jid))continue;
            missedJoins.delete(jid);
            const token=watchSelection.get(jid);
            if(selected(jid,token))emit('group-discovery-gap',{jid,token});
        }
        if(!discoveryPending())clearDiscovery();
    }
    if(roomInbox){
        current.ev.on('groups.upsert',groups=>{
            if(Array.isArray(groups) && groups.some(g=>unseenGroup(g?.id)))discoverGroup();
        });
        current.ws.on('CB:notification,type:w:gp2',node=>{
            if(unseenGroup(node?.attrs?.from))discoverGroup();
        });
    }
    let offlineTimer,awaitingGrant=desktopPrivate && !restore,overflow=false;
    // The directory has no watches yet, including during room renewal.
    // Keep preview handling separate from message and receipt admission.
    let finishMonitorPreview;
    if(desktopGroups && (!restore || roomInbox)){
        const preview='CB:ib,,offline_preview';
        const listeners=current.ws.rawListeners(preview);
        if(listeners.length){
            let first;
            const hold=node=>{first??=node;};
            for(const listener of listeners)current.ws.off(preview,listener);
            current.ws.on(preview,hold);
            finishMonitorPreview=release=>{
                finishMonitorPreview=undefined;
                clearTimeout(offlineTimer);
                current.ws.off(preview,hold);
                if(!release || !active())return;
                // Restore the original once wrappers and rejection handling.
                for(const listener of listeners)current.ws.on(preview,listener);
                if(first)current.ws.emit(preview,first);
            };
        }
    }
    function resumeOffline(){
        if(overflow)return;
        if(awaitingGrant){
            if(!active() || !(known || canSync() || chats.size))return;
            awaitingGrant=false;
        }else if(!restore && !pending.length)return;
        if(restore)clearTimeout(offlineTimer);
        const renewingAll=restore?.allRooms && discoverRooms;
        restore=undefined;
        for(const deliver of pending.splice(0))deliver();
        renewedRooms=undefined;
        if(renewingAll && discoveryPending()){
            // The old-watch backlog and new joins can interleave. Restore
            // arrival order once, preserving each envelope's original expiry.
            joining.sort((a,b)=>a.expires-b.expires);
            const misses=[...missedJoins].sort((a,b)=>a[1].expires-b[1].expires);
            missedJoins.clear();
            for(const [jid,miss] of misses)missedJoins.set(jid,miss);
            discoverGroup();
        }
    }
    // The server can push individual frames without waiting for the preview.
    // Hold them before SDK decode/ack, including on private reconnects (a burst
    // must not exhaust concurrent customer checks) and while the desktop is
    // renewing a previously selected room after reconnecting.
    function passRoomControl(listener,node){
        const from=node.attrs.from;
        if(!active() || !watchSelection.size || !selfAddress(from))return;
        roomPeerJid=from;
        try{return listener.call(current.ws,node);}
        finally{roomPeerJid=undefined;}
    }
    let renewedRooms,observeRoomReceipt;
    if(restore || awaitingGrant || roomInbox){
        const preview='CB:ib,,offline_preview';
        const events=roomInbox?['CB:message','CB:receipt']:
            restore?[preview,'CB:message','CB:receipt']:
            awaitingGrant && requestHistory?[preview,'CB:message']:[preview];
        let bytes=0;
        for(const event of events)for(const listener of current.ws.rawListeners(event)){
            let heldPreview=false;
            current.ws.off(event,listener);
            current.ws.on(event,node=>{
                if(overflow || !transportLive())return;
                const attrs=node.attrs;
                // Baileys routes a linked-device receipt to its recipient
                // group. Keep its evidence on the same grant as the raw frame.
                const receipt=roomInbox && event==='CB:receipt';
                const room=receipt && selfAddress(attrs?.from) && typeof attrs.recipient==='string' &&
                    attrs.recipient.endsWith('@g.us')?attrs.recipient:attrs?.from;
                const deliver=()=>{
                    if(receipt)observeRoomReceipt?.(node);
                    return listener.call(current.ws,node);
                };
                // A first pairing may send the phone's encrypted app-state
                // key before the directory. Keep the envelope opaque until
                // the current socket has an actual room grant. Private echoes
                // (recipient), group frames and unencrypted nodes never qualify.
                const control=roomInbox && event==='CB:message' && attrs?.category==='peer' &&
                    !attrs.recipient && !attrs.participant && selfAddress(attrs.from) &&
                    Array.isArray(node.content) && node.content.some(part=>part?.tag==='enc' &&
                        ArrayBuffer.isView(part.content) && part.content.byteLength>0);
                if(control && active() && watchSelection.size)return passRoomControl(listener,node);
                if(roomInbox && event==='CB:message' && awaitGroup(room,node,deliver))return;
                if(!control && !awaitingGrant && !restore)return deliver();
                const registration=awaitingGrant && event==='CB:message';
                if(event===preview){
                    if(heldPreview)return;
                    heldPreview=true;
                }else if(registration){
                    if(attrs?.category!=='peer' || attrs.recipient || attrs.participant || !selfAddress(attrs.from) ||
                        !node.content?.some?.(part=>part.tag==='enc' && ArrayBuffer.isView(part.content)))
                        return listener.call(current.ws,node);
                }else if(roomInbox){
                    if(!control && !restore?.rooms?.has(room))return deliver();
                }else if(!attrs?.from || ignoreJid(attrs.from))return listener.call(current.ws,node);
                // SDK listeners acknowledge an ignored frame immediately.
                // Do not feed them a partial, unapproved batch on overflow.
                // Disconnect without acknowledging it so the phone can retry.
                let size=0;
                if(Array.isArray(node.content))for(const part of node.content)
                    if(ArrayBuffer.isView(part?.content))size+=part.content.byteLength;
                bytes+=size;
                if(pending.length+heldPhone.length>=1024 || bytes>16*1024*1024){
                    overflow=true;
                    pending.length=heldPhone.length=0;
                    void current.end(new Error('offline batch exceeded pending grant limit'));
                    return;
                }
                const queue=control?heldPhone:pending;
                const arrival=restore?.allRooms && event==='CB:message'?performance.now():undefined;
                queue.push(()=>{
                    bytes-=size;
                    if(control)return passRoomControl(listener,node);
                    if(!active() || registration && (!canSync() || !selfAddress(attrs.from)))return;
                    // Pre-directory frames belong to the first renewal only.
                    if(roomInbox && event!==preview){
                        const grant=renewedRooms?.get(room);
                        // A stale catalog can temporarily omit an old room.
                        // Only a continuing all-room selection may wait for a
                        // corrected catalog. Never revive a deselected room.
                        if(!grant && arrival!==undefined && discoverRooms && !joined.has(room))
                            return awaitGroup(room,node,deliver,arrival);
                        if(!grant || watchSelection.get(room)!==grant)return;
                    }
                    deliver();
                });
            });
        }
    }
    // Baileys 7 normally reacts to dirty group/community notifications by
    // fetching *all* participants. Leave account sync intact, even before activation.
    if(desktopGroups && (groupChat || monitorActions)){
        const dirty='CB:ib,,dirty';
        for(const listener of current.ws.listeners(dirty)){
            current.ws.off(dirty,listener);
            current.ws.on(dirty,node=>{
                const type=node.content?.find?.(part=>part.tag==='dirty')?.attrs?.type;
                if(type!=='groups' && type!=='communities')return listener.call(current.ws,node);
            });
        }
    }
    if(inbox){
        if(archive)for(const event of ['chats.update','chats.upsert'])current.ev.on(event,rows=>{
            if(transportLive()){
                for(const row of rows)archive.observe(row);
                flushArchiveChanges();
                flushChatFlags();
            }
            history?.recheck();
        });
        current.ev.on('messaging-history.set',batch=>{
            if(history?.owns(batch)){
                // Check the original page under the request's identity guard.
                // Silently filtering disputed keys here would hide a partial page.
                void history.receive(privateBatch(batch),current);
                return;
            }
            if(!transportLive() || desktopGroups)return;
            const page=historyPage(batch);
            for(const pair of page.lidPnMappings??[])archive.link(pair.lid,pair.pn);
            // Keep archive boundaries even for a header with an unsafe alias.
            if(page.chats!==batch.chats)for(const {id,archived} of batch.chats??[])archive.observe({id,archived},true);
            for(const row of page.chats??[])archive.observe(row,true);
            flushArchiveChanges();
            flushChatFlags();
        });
    }
    function add(scope){
        // Restored channels were attached before the socket came online. Renew
        // a single scope (or register a reply) without waiting for the index.
        if(chats.has(scope.phone)){
            if(desktopPrivate && online)void chats.get(scope.phone).open();
            return;
        }
        const chat=privateChannel(scope.phone,scope.anchor,emit,()=>!stopped && socket===current,()=>!known && !canSync(),archive.permits,remember,onRead);
        chats.set(scope.phone,chat);chat.attach(current);
        if(online)void chat.open();
    }
    const contacts=desktopPrivate ? deviceContacts(current,{connectionId,emit,allowed,permits:archive.permits,
        active,includes,media:()=>mediaEnabled,manualBatch:history.owns,historyPage,all:canSync,own:ownMember,
        ready:()=>archive.ready,archiveWork:()=>archiveWork??firstArchiveAttempt}) : null;
    const presence=desktopPrivate ? peerPresence(current,{connectionId,emit,active,allowed,permits:archive.permits,includes,own:ownMember,
        ready:()=>archive.ready && !restore && !awaitingGrant,trusted:lid=>!disputed.has(lid),named:()=>!!auth.state.creds.me?.name}) : null;
    const checkNumber=desktopPrivate ? numberCheck(current,{connectionId,emit,active,allowed,permits:archive.permits,includes,own:ownMember,
        ready:()=>archive.ready && !restore && !awaitingGrant}) : null;
    if(privateMode){
        const renewed=desktopPrivate && restore && new Promise(resolve=>pending.push(resolve));
        // A roster commit can beat its periodic scope update. Coalesce checks
        // without sending an unknown number or message to the desktop.
        let checking,inFlight=0;
        checkPrivate=async phone=>{
            if(inFlight>=128)return false;
            inFlight++;
            try{
                if(renewed && restore){
                    const previous=restore;
                    await renewed;
                    if(!!previous.known!==!!known || previous.followCustomers!==followCustomers || previous.discover!==discover)return false;
                }
                // An earlier check may have read its snapshot before this event.
                if(phone && checking && !await checking.promise)return false;
                if(!active())return false;
                if(!phone || includes(phone))return true;
                return followCustomers && await refreshCustomers() && active() && includes(phone);
            }finally{inFlight--;}
        };
        function refreshCustomers(){
            if(!checking){
                const request=randomUUID();
                const {promise,resolve}=Promise.withResolvers();
                const timer=setTimeout(()=>resolve(false),5000).unref();
                checking={request,promise,resolve};
                promise.then(()=>{clearTimeout(timer);checking=undefined;});
                emit('customer-refresh',{request});
            }
            return checking.promise;
        }
        // Keep the optional archive grant local to this verified desktop socket.
        // In-flight history retains the old callback, invalid after a scope change.
        function grantArchived(cmd,peer){
            if(!desktopPrivate)return;
            if(cmd.includeArchived!==true){
                if(archiveGrant && !archive.ready)emit('archive-wait');
                const had=!!archiveGrant;
                archiveGrant=undefined;
                archive?.drain();
                if(had && active() && transportLive())emit('private-archive',{snapshot:true,chats:[]});
                return;
            }
            if(!active() || cmd.action==='add' && !/^\+[1-9]\d{6,14}$/.test(peer))
                throw Error('invalid conversation grant');
            const granted=(phone,key)=>granted.covers(phone) && archive.archived(phone.slice(1)+'@s.whatsapp.net',key) &&
                !ownMember({identity:key?.remoteJid,phone});
            granted.covers=phone=>archiveGrant===granted && active() &&
                (peer?peer===phone:known?known.has(phone):canSync());
            archiveGrant=granted;
            if(!archive.ready)emit('archive-limited');
            else publishArchiveSnapshot();
            archive?.republishFlags?.();
            flushChatFlags();
        }
        let historyMedia;
        const media=mediaInbox(emit,downloadContentFromMessage,()=>mediaEnabled && transportLive(),
            row=>includes(row.phone) && (!row.history || historyMedia && canSync() && active()) &&
                (row.archived?archiveGrant?.(row.phone):archive.permits(row.phone.slice(1)+'@s.whatsapp.net',null,row.at)),remember,onRead);
        if(desktopPrivate)conversationList=conversationDirectory({
            lookup,active:()=>active() && !restore && canSync() && inboxReady(),ready:()=>archive.ready,
            allowed,permits:archive.permits,archived:includeArchived,emit,contacts:contacts.directory,selfAddress,
            onError:()=>{if(!requestPending)emit('private-sync',{result:'directory-error'});}
        });
        // The desktop acknowledges each history packet when it starts consuming
        // it. Only this socket's serial history worker waits for credits. Live
        // messages, chat headers and send acknowledgments always bypass it.
        let outstanding=0,blocked;
        // Messages and receipts may precede the SDK's mapping. Only the approved
        // all-conversations scope may hold a message body while waiting.
        const waiting=new Set(),maxWaiting=256;
        let bootstrap,beforeBootstrap;
        clearPrivate=(historyOnly=false)=>{
            bootstrap=undefined;
            if(!historyOnly){
                checking?.resolve(false);
                conversationList?.reset();
                blocked?.resolve();
            }
            for(const job of waiting){clearTimeout(job.timer);clearTimeout(job.recheck);clearTimeout(job.statusTimer);}
            waiting.clear();
            media.clear(historyOnly);
        };
        waitForNumber=(address,run,archived=archiveGrant,historyRow=false)=>{
            if(!desktopPrivate || !active() || archived!==archiveGrant)return;
            if(waiting.size>=maxWaiting)return false;
            const expires=performance.now()+15000;
            const job={historyRow,address:aliasId(address),retry(pair){
                if(!waiting.delete(job))return;
                clearTimeout(job.timer);clearTimeout(job.recheck);clearTimeout(job.statusTimer);
                if(job.conflict || disputed.has(job.address))return;
                if(active() && archived===archiveGrant)run(performance.now()<expires?pair??'':'');
            }};
            job.timer=setTimeout(job.retry,15000);job.timer.unref();
            waiting.add(job);
            return job;
        };
        function startProbe(job){
            if(job.probe || job.conflict || disputed.has(job.address))return;
            const token=Symbol();
            for(const pending of waiting){
                if(pending.recheck && pending.address===job.address){
                    if(pending.probe){job.probe=pending.probe;return;}
                    pending.probe=token;
                }
            }
            void probeLive(job.address,token);
        }
        // A slow Signal lookup must not stall the rest of an append/notify
        // batch. Keep only an opaque token in the async lookup: the message
        // itself lives exclusively in the bounded, grant-scoped wait list.
        async function probeLive(address,token){
            if(privateNumber(address)){
                let lid;
                try{lid=await current.signalRepository.lidMapping.getLIDForPN(address);}catch{/* Wait for a mapping event. */}
                if(!active() || !canSync())return;
                for(const job of waiting)if(job.probe===token){
                    job.probe=undefined;
                    if(isLid(lid))job.retry(lid);
                }
                return;
            }
            const lid=address;
            let pn;
            try{pn=await (scopedLookups.get(lid)??lookup(lid));}catch{/* A later mapping may still arrive. */}
            if(!active() || !canSync() || disputed.has(lid))return;
            const pending=[...waiting].filter(job=>job.probe===token);
            if(!pending.length)return; // expired, resolved, revoked or disconnected
            let registered;
            if(!pn){
                const matches=[...chats].filter(([,chat])=>chat.matches(lid));
                if(matches.length===1)registered=matches[0][0].slice(1)+'@s.whatsapp.net';
            }
            for(const job of pending){
                job.probe=undefined;
                if(privateNumber(pn))job.retry(pn);
                else if(!job.historyRow && registered)job.retry(registered);
            }
        }
        function missedLive(archived,numberConflict=false){
            // Never request broader history for a scoped listener, a manual
            // request, a refused sync or a session that has since been closed.
            if(!active() || !canSync() || !inboxReady() || archived!==archiveGrant || historyStop || recoverHistory)return;
            if(requestPending){
                // A final history page cannot account for an expired live row.
                // Keep this gap until a new request, even at 100% progress.
                if(transfer.markLiveGap()){
                    emit('private-sync',{result:'receiving',progress:transfer.progress,
                        gap:true,missingNumbers:true,numberConflict:transfer.numberConflict});
                }
                return;
            }
            if(!completed || !canRecover){
                if(!numberConflict)emit('private-sync',{result:'partial',gap:true,missingNumbers:true});
                return;
            }
            recoverHistory=true;
            auth.markHistoryRequested(Math.max(auth.historyRequested(),lastHistoryReceived),recoveryAttempt+1);
            scheduleRecovery(true,numberConflict);
        }
        function reportConflict(archived,numbers){
            if(!canSync() || !active() || archiveGrant!==archived)return;
            for(const [id,phone] of numbers)if(phone===null){
                disputed.add(id);
                conflictsAt.set(id,++conflictVersion);
            }
            for(const job of waiting)if(disputed.has(job.address))job.conflict=true;
            const flags={gap:true,missingNumbers:true,numberConflict:true};
            if(requestPending){
                transfer.markConflict();
                emit('private-sync',{result:'receiving',progress:transfer.progress,...flags});
            }else{
                missedLive(archived,true);
                if(!recoverHistory)emit('private-sync',{result:'partial',...flags});
            }
        }
        function applyEvidence(evidence,historyOnly=false){
            let reverse;
            for(const job of waiting){
                if(historyOnly && !job.historyRow)continue;
                if(privateNumber(job.address)){
                    if(!reverse){
                        reverse=new Map();
                        for(const [lid,number] of evidence.numbers)if(number)
                            reverse.set(number,reverse.has(number)?null:lid);
                    }
                    const lid=reverse.get(privateNumber(job.address));
                    if(lid)job.retry(lid);
                    continue;
                }
                const phone=evidence.numbers.get(job.address);
                if(phone)job.retry(phone+'@s.whatsapp.net');
            }
        }
        // The phone may push several initial pages before the delayed
        // catch-up. One usable row cannot certify the rest of the transfer.
        function settleBootstrap(owner){
            if(!owner || owner!==bootstrap || requestId || recoverHistory || historyStop || !active() || !canSync())return;
            if(owner.missingNumbers){
                if(completed && bootstrapTimer){
                    // Only undo this socket's provisional success. The last
                    // request cooldown and earlier receipts stay in force.
                    completed=false;
                    lastHistoryReceived=beforeBootstrap;
                }
                if(owner.content)emit('private-sync',{result:'receiving',gap:true,missingNumbers:true,numberConflict:owner.numberConflict});
            }else if(owner.content && !completed)finishSync('received');
        }
        function defer(item,type,archived,onMedia,deliver,owner,accept){
            if(!canSync())return;
            const version=scopeVersion,atConflict=conflictVersion,reverse=!!privateNumber(item.key.remoteJid);
            // An unresolved final page must not acknowledge an empty or complete
            // transfer. Count even overflow, without retaining extra message bodies.
            owner?.missingNumber();
            const queued=waitForNumber(item.key.remoteJid,pn=>{
                if(!canSync() || scopeVersion!==version)return;
                if(reverse && pn){
                    const lid=aliasId(pn);
                    if(!isLid(lid) || selfAddress(lid) || disputed.has(lid) || conflictsAt.get(lid)>atConflict){
                        if(type!=='history')missedLive(archived);
                        return;
                    }
                    archive.link(item.key.remoteJid,lid);
                    pn=item.key.remoteJid;
                }
                // Leave an unresolved key on its original transfer. Never
                // enqueue another unbounded lookup on the history reader.
                if(type==='history' && !pn)return;
                if(type==='history')historyWork=historyWork.then(async()=>{
                    const valid=()=>canSync() && active() && archiveGrant===archived && scopeVersion===version && accept(item);
                    if(!valid())return;
                    let missing=false;
                    await directHistory({messages:[item]},()=>pn,deliver,valid,allowed,archive.permits,archived,
                        {onMedia,withReactions:historyReactions,remember,onRead,accept,onMissing:()=>{missing=true;}});
                    if(!owner || missing || !valid())return;
                    if(owner===bootstrap){
                        owner.resolvedNumber();
                        settleBootstrap(owner);
                        return;
                    }
                    if(transfer!==owner || completed || historyStop==='declined' || historyStop==='unsupported')return;
                    owner.resolvedNumber();
                    if(owner.result)finishSync(owner.result);
                }).catch(()=>{if(active())emit('private-sync',{result:'error'});});
                else if(pn)void receive({messages:[item],type},pn);
                else missedLive(archived);
            },archived,type==='history');
            if(queued===false && type!=='history')missedLive(archived);
            if(queued){
                // Signal may populate its cache without a mapping event.
                // Recheck once, without extending the original 15s deadline.
                queued.recheck=setTimeout(startProbe,4500,queued);queued.recheck.unref();
                if(reverse || type!=='history' || scopedLookups.has(queued.address))startProbe(queued);
            }
        }
        function mapped({lid,pn}){
            if(!transportLive() || !isLid(lid) || !privateNumber(pn) || disputed.has(aliasId(lid)))return;
            archive.link(lid,pn);
            flushChatFlags();
            void conversationList?.mapped({lid,pn});
            releaseWaiting(lid,pn);
        }
        function releaseWaiting(lid,pn){
            const id=aliasId(lid),peer=aliasId(pn);
            for(const job of waiting){
                if(job.address===id)job.retry(pn);
                else if(job.address===peer)job.retry(id);
            }
        }
        // Share only the local lookup, never the message or authorization.
        const scopedLookups=new Map();
        function scopedLookup(lid){
            if(scopedLookups.has(lid))return scopedLookups.get(lid);
            const pending=lookup(lid);
            // A separate batch may already be using every slow lookup slot.
            // Accept a cache hit without retaining another stalled row.
            if(scopedLookups.size>=128)return Promise.race([pending,
                new Promise((_,reject)=>setImmediate(()=>reject(Error('lookup busy'))))]);
            let timer;
            const limit=new Promise((_,reject)=>{
                timer=setTimeout(()=>reject(Error('lookup expired')),15000);
                timer.unref();
            });
            const result=Promise.race([pending,limit]).finally(()=>{
                clearTimeout(timer);
                scopedLookups.delete(lid);
            });
            scopedLookups.set(lid,result);
            return result;
        }
        // Keep cache hits in the normal history batch. Hand a slow lookup
        // to the bounded wait list so another page can still be processed.
        const historyLookup=lid=>Promise.race([scopedLookup(lid),new Promise(resolve=>setImmediate(resolve))]);
        const historyReactions=(item,peer)=>withReactions(item,peer,quickLookup);
        current.ev.on('lid-mapping.update',mapped);
        for(const scope of scopes)add(scope);
        current.ev.on('messages.upsert',receive);
        if(desktopPrivate)current.ev.on('call',calls=>{
            const messages=calls.map(callItem).filter(Boolean);
            if(messages.length)void receive({messages,type:'notify'});
        });
        async function receive({messages,type},retry,partition){
            const received=type==='notify' || type==='append';
            if(renewed && restore && received && !await checkPrivate())return;
            if(stopped || socket!==current)return;
            const archived=archiveGrant,version=scopeVersion;
            const granted=()=>!desktopPrivate || active() && !restore && !awaitingGrant &&
                archived===archiveGrant && version===scopeVersion;
            // Check the entire upsert before linking the first row. An alias may
            // be identified by a later row, or contradicted by another device.
            const rows=desktopPrivate && !partition ? messages.map(privateEcho) : messages;
            const numbers=partition?.numbers??(desktopPrivate && received ? batchNumbers({messages:rows}) : null);
            if(numbers && canSync() && numbers.values().some(phone=>phone===null)){
                reportConflict(archived,numbers);
            }
            const roster=partition?.roster??rosterVersion;
            const scopedLive=desktopPrivate && received && (known || !discover && chats.size);
            if(scopedLive && !partition && rows.length>1){
                // Check contradictions across the entire upsert first. One
                // stalled LID must not hide other senders or phone echoes.
                const groups=Map.groupBy(rows,row=>{
                    const address=row.key?.remoteJid;
                    return isLid(address)?aliasId(address):'';
                });
                if(groups.size>1){
                    const processRows=messages=>receive({messages,type},retry,{numbers,roster});
                    let tasks=groups.has('')?[processRows(groups.get(''))]:[];
                    groups.delete('');
                    for(const part of groups.values()){
                        if(!granted())return;
                        tasks.push(processRows(part));
                        if(tasks.length>=128){await Promise.all(tasks);tasks=[];}
                    }
                    await Promise.all(tasks);
                    return;
                }
            }
            let resolution;
            const withdrawn=phone=>known && roster!==rosterVersion && !(known.get(phone)<=roster);
            for(let item of rows){
                if(!granted())return;
                const alias=[item.key?.remoteJid,item.key?.remoteJidAlt].find(isLid);
                const resolved=alias && numbers?.get(aliasId(alias));
                if(resolved===null || alias && disputed.has(aliasId(alias)))continue;
                const response=item.key?.fromMe && item.message?.protocolMessage?.peerDataOperationRequestResponseMessage;
                for(const result of response?.peerDataOperationResult??[]){
                    const reply=result.fullHistorySyncOnDemandRequestResponse;
                    if(transportLive() && canSync() && requestId && reply?.requestMetadata?.requestId===requestId){
                        if(desktopPrivate && !requestPending){
                            // A late refusal takes priority over the timeout retry.
                            if(recoverHistory && [2,4].includes(reply.responseCode))
                                finishSync(reply.responseCode===2?'declined':'unsupported');
                            continue;
                        }
                        if(reply.responseCode===0){
                            if(!transfer?.partial)emit('private-sync',{result:'accepted'});
                        }
                        else finishSync(({1:'expired',2:'declined',4:'unsupported',5:'phone-offline'})[reply.responseCode]??'error');
                    }
                }
                if(desktopPrivate && (item.message?.editedMessage || item.message?.protocolMessage || item.message?.pollUpdateMessage || isPin(item) || item.messageStubType===1)){
                    // A customer refresh for an edit must not hold up the next message.
                    if(received)void replayChange(item,type);
                    continue;
                }
                const address=item.key?.remoteJid??'';
                if(!/^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/.test(address))continue;
                const base=address.replace(/:\d+(?=@)/,'');
                const lid=base.endsWith('@lid')?base:'';
                if(scopedLive && lid && !isLid(address))continue;
                let pn=address;
                if(lid){
                    pn=item.key.remoteJidAlt??retry??(resolved && canSync()?resolved+'@s.whatsapp.net':'');
                    if(desktopPrivate && received && canSync() && !pn && retry===undefined){
                        if(waiting.size<maxWaiting){
                            defer(item,type,archived);
                            // Give a cache hit a chance to release its slot in a burst.
                            await Promise.resolve();
                            continue;
                        }
                        // A full wait list may still see a cache hit. Permit
                        // one event-loop turn without retaining a 65th job.
                        try{pn=await quickLookup(lid);}
                        catch{pn='';}
                        if(!canSync() || archived!==archiveGrant || !active() || disputed.has(lid))continue;
                        if(!privateNumber(pn)){missedLive(archived);continue;}
                    }
                    const scoped=known || desktopPrivate && !discover && chats.size;
                    if(scoped || !pn && (discover || chats.size)){
                        try{
                            const mapped=await (scopedLive?(resolution??=scopedLookup(lid)):lookup(lid));
                            if(!granted())return;
                            if(scoped && pn && mapped && privateNumber(pn)!==privateNumber(mapped))continue;
                            pn=mapped??pn;
                        }catch{if(scoped)continue;pn='';}
                    }
                }
                if(!known && !pn && lid){
                    const registered=[...chats].find(([,chat])=>chat.matches(address));
                    if(registered)pn=registered[0].slice(1)+'@s.whatsapp.net';
                }
                if(!pn && lid){
                    if(retry===undefined)defer(item,type,archived);
                    else if(received)missedLive(archived);
                    continue;
                }
                const number=privateNumber(pn),phone='+'+number,peer=number+'@s.whatsapp.net';
                const alt=item.key.remoteJidAlt;
                if(!number || alt && !isLid(alt) && privateNumber(alt)!==number)continue;
                if(known && (!active() || withdrawn(phone)))continue;
                if(known && !includes(phone)){
                    if(followCustomers && received && !selfAddress(address))checkPrivate(phone).then(ok=>{
                        if(ok)void receive({messages:[item],type},pn);
                    });
                    continue;
                }
                if(desktopPrivate && canSync() && !alias && archive.needsAlias(peer)){
                    if(retry===undefined)defer(item,type,archived);
                    else if(received)missedLive(archived);
                    continue;
                }
                if(item.reactions?.length)item=await withReactions(item,peer,received?quickLookup:lookup);
                const regular=await allowed(address,lid?pn:alt,item.messageTimestamp);
                // While either lookup was pending, this alias may have been
                // disputed or its scope revoked, even after leaving waiting.
                if(!granted())return;
                if(withdrawn(phone) || alias && disputed.has(aliasId(alias)))continue;
                if(regular ? !includes(phone) || !archive.permits(address,pn,item.messageTimestamp) : !archived?.(phone,item.key))continue;
                // The SDK may supply the pair on a later message without a
                // mapping event. Only a permitted, unambiguous pair can wake
                // this socket's pending items. Each retry rechecks its grant.
                if(waiting.size && resolved===number && archived===archiveGrant && canSync())
                    releaseWaiting(alias,peer);
                if(regular && archive.ready)contacts?.observe(phone,item);
                if(mediaEnabled)media.offer(item,phone,received,!regular);
                if(known || !regular){
                    // Receive directly without a channel or automatic history lookup per contact.
                    const row=privateText(item,peer,lid);
                    if(!row)continue;
                    remember?.(phone,item.key,row.at);
                    if(!regular)row.archived=true;
                    emit('private-text',{...row,notify:received});
                    onRead?.(item,row);
                }else{
                    if(discover && !chats.has(phone) && privateText(item,peer,lid))add({phone});
                    chats.get(phone)?.messages([item],lid,received);
                }
            }
        }
        function deliverBatch(data){
            if(!canSync() || !transportLive())return;
            if(!desktopPrivate)return emit('private-batch',data);
            if(!data.texts.length)return;
            if(!privateHistoryWindow)return emit('private-batch',data);
            const drain=emit('private-batch',{...data,flow:true});
            if(++outstanding<privateHistoryWindow)return drain;
            blocked??=Promise.withResolvers();
            return Promise.all([drain,blocked.promise]);
        }
        // Conversation headers do not count as received message history.
        function trackHistory(attempt,offer,matched,initial){
            let received=false;
            function report(){
                if(received || attempt!==requestId || !canSync() || !active())return;
                received=true;
                if(matched){
                    // A replay after completion must not move the cooldown forward.
                    if(transfer.content)return;
                    transfer.noteContent();
                    // A delayed number mapping can resolve after the final page.
                    if(completed && transfer.result==='received')
                        finishSync('received');
                }else initial?.noteContent();
            }
            return {
                deliver(data){
                    const drain=deliverBatch(data);
                    if(data.texts.length)report();
                    return drain;
                },
                onMedia:offer && ((...args)=>{if(offer(...args))report();})
            };
        }
        current.ev.on('messaging-history.set',async raw=>{
            if(history?.owns(raw))return;
            const batch=historyPage(raw);
            const evidence=pages.get(raw);
            const directory=directoryType(batch.syncType) && !batch.fullHistorySyncOnDemandRequestMetadata?.requestId &&
                !batch.peerDataRequestSessionId;
            if(awaitingGrant || desktopPrivate && restore && !restore.discover){
                // Do not retain unapproved message bodies or profile fields.
                if(directory)conversationList.observe(batch,true);
                return;
            }
            // On reconnect Baileys can flush an already authorized offline
            // batch before the desktop has revalidated this socket.
            if(desktopPrivate && restore && !await checkPrivate())return;
            const archived=archiveGrant,attempt=requestId,version=scopeVersion,accept=historyGuard();
            const source=directory || currentRequest(batch);
            const offer=source?historyMedia:undefined;
            if(desktopPrivate && source && !canSync())return;
            if(source)void conversationList?.observe(batch,!inboxReady());
            if(!inboxReady())await (archiveWork??firstArchiveAttempt);
            if(!transportLive() || !inboxReady() || scopeVersion!==version || archived!==archiveGrant)return;
            for(const c of chats.values())c.historyBatch(batch);
            if(!canSync() || desktopPrivate && !source)return;
            const active=()=>canSync() && live() && archived===archiveGrant && scopeVersion===version;
            if(!active() || (!directory && attempt!==requestId))return;
            const conflict=!!evidence?.conflicts.size;
            if(evidence){
                if(conflict)reportConflict(archived,evidence.numbers);
                if(currentRequest(batch) && requestPending && !transfer.currentConflict){
                    for(const [id,phone] of evidence.numbers)if(phone)disputed.delete(id);
                }
                for(const pair of batch.lidPnMappings??[])mapped(pair);
                // Live messages must not wait for history consumer credits.
                applyEvidence(evidence);
            }
            historyWork=historyWork.then(async ()=>{
                if(!active())return;
                const matched=currentRequest(batch);
                // A prior queued page may have deferred additional rows since
                // this event arrived. Each job consumes its grant only once.
                if(evidence && attempt===requestId)applyEvidence(evidence,true);
                let initial;
                if(desktopPrivate && directory && !attempt && !requestId && !historyStop && !recoverHistory){
                    if(!bootstrap){
                        beforeBootstrap=lastHistoryReceived;
                        bootstrap=historyTransfer(disputed);
                    }
                    initial=bootstrap;
                }
                const {deliver,onMedia}=desktopPrivate && (directory || matched)
                    ?trackHistory(attempt,offer,matched,initial):{deliver:deliverBatch,onMedia:offer};
                const owner=desktopPrivate && matched && attempt===requestId && !completed?transfer:initial;
                await directHistory(batch,desktopPrivate?historyLookup:lookup,deliver,active,allowed,archive.permits,archived,
                    {onMedia,withReactions:desktopPrivate?historyReactions:withReactions,remember,onRead,accept,skipChats:desktopPrivate,
                        needsAlias:desktopPrivate?archive.needsAlias:undefined,
                        onMissing:item=>defer(item,'history',archived,onMedia,deliver,owner,accept)});
                // Flush originals first so old controls do not exhaust the live out-of-order queue.
                if(desktopPrivate && (directory || matched))for(const item of batch.messages??[]){
                    if(!active())return;
                    if(!accept(item))continue;
                    const message=item.message;
                    if(message?.reactionMessage || message?.editedMessage || message?.protocolMessage || isPin(item))
                        await replayChange(item,'history',archived??null);
                }
                // Starting a retry cannot cancel unsolicited history or let it complete the new request.
                if(!active() || attempt!==requestId)return;
                if(initial)settleBootstrap(initial);
                if(!desktopPrivate){
                    if((batch.chats?.length || batch.messages?.length) && (directory || matched))lastHistoryReceived=Date.now();
                    finishSync('received');
                }else if(matched && !completed && historyStop!=='declined' && historyStop!=='unsupported'){
                    // A late final page can still resolve a timeout until another request takes ownership.
                    const advanced=transfer.observe(batch);
                    if(transfer.result)finishSync(transfer.result);
                    else if(requestPending && (advanced || transfer.missingNumbers)){
                        // Only forward progress extends the idle deadline. Replays
                        // and unrelated bootstrap pages cannot keep it alive.
                        if(advanced)waitForHistory();
                        if(transfer.content || transfer.gap)emit('private-sync',{result:'receiving',progress:transfer.progress,
                            gap:transfer.gap,missingNumbers:transfer.missingNumbers,numberConflict:transfer.numberConflict});
                    }
                }
            }).catch(()=>{
                if(active() && attempt===requestId && (!desktopPrivate || requestPending && currentRequest(batch)))
                    finishSync('error');
            });
        });
        const observeChats=(chats,updates=false)=>{
            // Mute, pin or archive changes alone are not evidence of a chat.
            if(conversationList){
                if(updates)chats=chats.filter(row=>row.conversationTimestamp || row.lastMessageRecvTimestamp);
                void conversationList.observe({chats},awaitingGrant || restore || canSync() && !inboxReady());
                return;
            }
            if(canSync() && !stopped && socket===current)
                historyWork=historyWork.then(()=>directHistory({chats},lookup,
                    deliverBatch,()=>canSync() && transportLive(),allowed,archive.permits))
                    .catch(()=>{if(socket===current)emit('private-sync',{result:'error'});});
        };
        current.ev.on('chats.upsert',observeChats);
        current.ev.on('chats.update',rows=>observeChats(rows,true));
        control=async cmd=>{
            if(desktopPrivate && cmd.action==='desktop-cancel-read'){
                if(cmd.connectionId===connectionId && pendingRead && cmd.id===pendingRead.id)pendingRead.cancel();
                return;
            }
            if(desktopPrivate && (cmd.action==='sync-settings' || cmd.action==='add' && (awaitingGrant || cmd.connectionId) || cmd.includeArchived===true || cmd.historyMedia===true) && cmd.connectionId!==connectionId)return;
            if(requestHistory && awaitingGrant && (cmd.action==='sync-settings' || cmd.action==='add') &&
                (cmd.action!=='sync-settings' || cmd.directory!==true || cmd.discover!==true ||
                 cmd.includeArchived!==true || cmd.known!==undefined || !active()))return fail('session-error');
            if(desktopPrivate && cmd.action==='desktop-history-drained'){
                if(cmd.connectionId===connectionId && outstanding>0){
                    outstanding--;
                    blocked?.resolve();
                    blocked=undefined;
                }
                return;
            }
            if(contacts && cmd.action==='desktop-book')return contacts.book(cmd);
            if(contacts && cmd.action==='desktop-contact')return contacts.lookup(cmd);
            if(presence && cmd.action==='desktop-presence')return presence.watch(cmd);
            if(checkNumber && cmd.action==='desktop-number')return checkNumber(cmd);
            const reacting=cmd.action==='desktop-react',changing=reacting || cmd.action==='desktop-pin' || cmd.action==='desktop-change';
            const reading=cmd.action==='desktop-read';
            const submitting=cmd.action==='send' || cmd.action==='media-send';
            const sending=changing || reading || submitting;
            if(sending && cmd.connectionId!==connectionId)throw Error('send belongs to a previous connection');
            if(desktopPrivate && submitting){
                if(typeof cmd.id!=='string' || !/^[A-F0-9]{32}$/.test(cmd.id))throw Error('invalid submission id');
                if(attempted(cmd.id))return;
            }
            if(known && (sending || ['add','portrait','history','read'].includes(cmd.action)) &&
               (!includes(cmd.phone) || cmd.action==='history' || cmd.action==='read'))throw Error('outside approved conversations');
            if(reading)return submitRead(cmd);
            // A customer can leave and rejoin the roster during a slow
            // archive check or upload. An unrelated addition is harmless.
            const currentGrant=readGrant(cmd.phone);
            const authorized=()=>!desktopPrivate || currentGrant() && !ownMember({phone:cmd.phone});
            if(sending || ['portrait','history','read'].includes(cmd.action)){
                const jid=String(cmd.phone??'').slice(1)+'@s.whatsapp.net';
                const regular=await allowed(jid);
                if(submitting && !authorized())throw Error('conversation changed');
                const reply=sending && includeArchived(cmd.phone);
                if(!reply && (!regular || desktopPrivate && (!active() || !archive.permits(jid))))
                    throw Error('conversation archived or unverified');
            }
            if(cmd.action==='portrait'){
                const {id,phone}=cmd;
                const data=online && (!desktopPrivate || archive.ready) && chats.has(phone) &&
                    /^\+[1-9]\d{5,14}$/.test(phone)?await portraitData(current,phone):'';
                if(transportLive())emit('private-portrait',{id,phone,data:archive.permits(phone.slice(1)+'@s.whatsapp.net')?data:''});
                return;
            }
            if(cmd.action==='media-setting'){
                mediaEnabled=cmd.enabled===true;
                if(!mediaEnabled){media.clear();historyMedia=undefined;}
                return;
            }
            if(cmd.action==='media-fetch'){await media.take(cmd.token,cmd.allow===true);return;}
            if(changing){
                const {phone,id,originalId,text}=cmd,chat=chats.get(phone);
                if(!desktopPrivate || !active() || !chat || !includes(phone) || ownMember({phone}))
                    throw Error('unavailable conversation');
                if(!firstAttempt(id))return;
                const at=await chat.change(cmd);
                if(!active() || !includes(phone))return;
                if(reacting)emit('private-reacted',{id,phone,originalId,outgoing:cmd.outgoing,emoji:cmd.emoji,at});
                else if(cmd.action==='desktop-pin')emit('private-pinned',{id,phone,originalId,outgoing:cmd.outgoing,seconds:cmd.seconds,at});
                else emit('private-changed',{id,phone,originalId,outgoing:true,change:text?'edit':'revoke',at});
                return;
            }
            if(cmd.action==='media-send'){
                if(!online || !chats.has(cmd.phone) || desktopPrivate && !mediaEnabled)throw Error('unknown conversation');
                if(desktopPrivate && !firstAttempt(cmd.id,recentSends))return;
                const at=await sendMedia(current,cmd,undefined,()=>{cmd.dispatched=true;});
                if(!authorized() || desktopPrivate && !mediaEnabled)throw Error('unconfirmed upload');
                if(socket===current && !stopped)emit('private-uploaded',{id:cmd.id,at});
                return;
            }
            if(desktopPrivate && cmd.action==='desktop-retry-sync'){
                if(cmd.connectionId!==connectionId || !active())return;
                if(directoryBusy() || !inboxReady())emit('private-sync',{result:'busy'});
                else await requestDirectory(false);
                return;
            }
            if(cmd.action==='customer-checked'){
                if(checking && cmd.connectionId===connectionId && cmd.request===checking.request)checking.resolve(true);
                return;
            }
            if(cmd.action==='sync-settings'){
                if(known && !(followCustomers && cmd.followCustomers===true && cmd.known!==undefined))return;
                if(desktopPrivate && cmd.known!==undefined){
                    if(!active())return;
                    if(discover || accountHistory || !known && chats.size || cmd.directory || cmd.discover ||
                        !Array.isArray(cmd.known) || !cmd.known.length && cmd.followCustomers!==true || cmd.known.length>10000 ||
                        cmd.known.some(p=>typeof p!=='string' || !/^\+[1-9]\d{6,14}$/.test(p)))return fail('session-error');
                    const updating=!!known;
                    followCustomers=cmd.followCustomers===true;
                    // Preserve the start of each uninterrupted membership.
                    // Adding a customer must not discard unrelated arrivals,
                    // while removal and re-enrollment invalidate older rows.
                    rosterVersion++;
                    known=new Map(cmd.known.map(phone=>[phone,known?.get(phone)??rosterVersion]));
                    if(updating){
                        // A roster refresh can narrow the grant but cannot add archive consent.
                        if(cmd.includeArchived===false)grantArchived(cmd);
                        else if(archiveGrant){
                            if(archive.ready)publishArchiveSnapshot();
                            archive.republishFlags?.();
                            flushChatFlags();
                        }
                        for(const phone of inbound.keys())if(!known.has(phone))forgetInbound(phone);
                        history?.recheck();
                        if(checking && cmd.request===checking.request)checking.resolve(true);
                        return;
                    }
                }
                if(canSync() && !restore || !cmd.directory || !cmd.discover)conversationList?.reset();
                // Archive consent can be absent on both sides of a revoke
                // and regrant. Never revive the earlier in-flight messages.
                if(discover!==(cmd.discover===true) || accountHistory!==(cmd.directory===true))scopeVersion++;
                grantArchived(cmd);
                inbound.clear();inboundCount=0;
                discover=cmd.discover===true;
                accountHistory=cmd.directory===true;
                clearPrivate(true);
                history?.recheck();
                const offer=(item,phone,archived)=>{
                    if(historyMedia===offer && !ownMember({identity:item.key.remoteJid,phone}))
                        return media.offer(item,phone,false,archived,true);
                };
                historyMedia=desktopPrivate && active() && canSync() && mediaEnabled && cmd.historyMedia===true?offer:undefined;
                if(desktopPrivate)for(const [phone,chat] of chats)if(includes(phone))void chat.open();
                resumeOffline();
                void conversationList?.resume();
                // A new pairing may already have history in its offline batch.
                // Use the normal delayed catch-up only if nothing arrives.
                initialSync=desktopPrivate && canSync() && cmd.initialSync===true && !requestHistory;
                if(canSync())await requestDirectory(cmd.automatic===true);
                else{
                    contacts?.reset();clearTimeout(responseTimer);clearTimeout(bootstrapTimer);clearTimeout(recoveryTimer);
                    bootstrapTimer=recoveryTimer=transfer=undefined;requestPending=completed=false;requestId='';recentRequest=0;
                    resetRecovery();
                    if(desktopPrivate)auth.clearHistoryRetry();
                }
                return;
            }
            if(cmd.action==='add'){
                // A send can also register a contact. It never changes the archive grant.
                if(desktopPrivate && cmd.connectionId && cmd.connectionId!==connectionId)return;
                if(!known && cmd.includeArchived!==undefined)grantArchived(cmd,cmd.phone);
                if(!canSync())conversationList?.reset();
                add(cmd);
                history?.recheck();
                resumeOffline();
                if(!known && !scopes.some(s=>s.phone===cmd.phone))scopes.push({phone:cmd.phone,anchor:cmd.anchor});
                return;
            }
            const chat=chats.get(cmd.phone);
            if(!chat)throw Error('unknown conversation');
            if(desktopPrivate && cmd.action==='send' && !firstAttempt(cmd.id,recentSends))return;
            await chat.command(cmd,archiveGrant,desktopPrivate,authorized);
        };
    }
    socket=current;
    let syncing=false,refreshQueued=false,directoryTimer,joined=new Set(),pumping=false;
    const slots=new Map(),early=[],notices=new Map();
    function pruneWatchState(){
        for(const [id,attempt] of recentSends)
            if(attempt?.jid && watchSelection.get(attempt.jid)!==attempt.token)recentSends.set(id,null);
        if(!watchEvents)return notices.clear();
        for(const [key,event] of notices)if(watchSelection.get(event.jid)!==event.token)notices.delete(key);
    }
    const profiles=desktopGroups && !groupChat?monitorProfiles(current,{emit,selected,own:ownMember}):null;
    const pictures=desktopGroups?groupPictures(current,{emit,selected}):null;
    // Group metadata belongs to the seat's own connection. The monitor roster is never consulted.
    const groupInfo=desktopGroups && groupChat?groupInfoReader(current,{emit,selected,own:confirmedSelf}):null;
    const groupEdit=desktopGroups && groupChat?groupInfoEditor(current,{emit,selected,own:confirmedSelf}):null;
    const typing=desktopGroups && groupChat?roomPresence(current,{connectionId,emit,active,selected,own:ownMember,
        named:()=>!!auth.state.creds.me?.name}):null;
    let haveDirectory=false;

    let identity,lastDirectoryRequest,readMembers=!desktopGroups,watchEvents=!desktopGroups;
    // Retain command IDs even when a grant ends. Only an attempted plain
    // text can admit an independent echo, without retaining its body.
    // A busy read queue must not evict a pending send or its echo guard.
    const recentSends=new Map(),recentControls=new Map();
    const attempted=id=>recentSends.has(id) || recentControls.has(id);
    function firstAttempt(id,bucket=recentControls){
        if(attempted(id))return false;
        bucket.set(id,null);
        if(bucket.size>256)bucket.delete(bucket.keys().next().value);
        return true;
    }
    const textDigest=text=>createHash('sha256').update(text,'utf16le').digest('hex');
    // On a verified same-account reconnect retain the bounded command IDs.
    // Copy only the target and digest for a still-watched plain text. A new
    // grant must supply its own ACK, never a prior token, body or receipt.
    const priorCommand=Symbol();
    function roomSendGuards(){
        return Array.from(recentSends,([id,attempt])=>attempt?.jid && watchSelection.get(attempt.jid)===attempt.token
            ?[id,attempt.jid,attempt.digest]:[id]);
    }
    function renewRoomSends(next){
        for(const [id,jid,digest] of restore?.roomSends??[]){
            const token=next.get(jid);
            recentSends.set(id,token?{jid,token,digest}:priorCommand);
        }
    }
    // Same precedence as Workspace.MergeAck. A stale server ACK cannot
    // reverse a failure, but proof of actual delivery can.
    function mergeRoomAck(prior,next){
        if(prior===undefined)return next;
        const best=Math.max(prior,next);
        return best<2 && (prior===-1 || next===-1)?-1:best;
    }
    function roomReceipt(state,data){
        if(state==='desktop-ack' && data.outgoing && selected(data.jid,data.token)){
            const attempt=recentSends.get(data.id);
            if(attempt?.jid===data.jid && attempt.token===data.token && !attempt.echoed){
                // The ordinary early-ACK queue lasts 30s. Pair a delayed
                // echo during the full send window even if that queue drained.
                const now=performance.now();
                const prior=attempt.expires>now?attempt.ack:undefined;
                const ack=mergeRoomAck(prior,data.ack);
                if(ack!==prior){attempt.ack=ack;attempt.expires=now+45000;}
            }
        }
        return emit(state,data);
    }
    function takeRoomEcho(item,row,jid,token){
        const {key}=item,attempt=recentSends.get(key.id);
        // An ID kept only for command replay protection cannot suppress
        // ordinary phone traffic on a new subscription.
        if(attempt===priorCommand)return true;
        if(!attempt || attempt.echoed || attempt.jid!==jid || attempt.token!==token || !row ||
            row.at<1230768000 || row.at>Math.floor(Date.now()/1000)+86400 ||
            key.remoteJidAlt && key.remoteJidAlt!==jid ||
            [key.participant,key.participantAlt,item.participant].some(address=>address && !selfAddress(address)) ||
            textDigest(row.body)!==attempt.digest)return false;
        const ref=privateContent(item,jid,'')?.extendedTextMessage?.contextInfo;
        if(ref?.stanzaId || ref?.quotedMessage)return false;
        // Only an independent receipt can supply a positive ACK.
        if(row.ack>0)delete row.ack;
        if(attempt.expires>performance.now())row.ack=mergeRoomAck(row.ack,attempt.ack);
        attempt.echoed=true;
        return true;
    }
    function live(){
        if(!transportLive())return false;
        if(desktopConnection && online && identity!==inboxIdentity(auth.state.creds.me,current.user)){
            fail('session-error');
            return false;
        }
        return true;
    }
    function ownMember({identity,phone}){
        return [auth.state.creds.me,current.user].some(self=>
            [self?.id,self?.lid,self?.phoneNumber].some(id=>{
                const address=typeof id==='string'?id.replace(/:\d+(?=@)/,'').replace(/@c\.us$/,'@s.whatsapp.net'):'';
                return address===identity || (phone && address===phone.slice(1)+'@s.whatsapp.net');
            }));
    }
    function confirmedSelf({identity,phone}){
        // An overlap suffices to hide our own record, but every supplied
        // address must agree before a filtered roster can prove an absence.
        return ownMember({identity}) && (!phone || ownMember({phone}));
    }
    function reconcile(){
        if(roomInbox){
            if(watchSelection.size && active() && !overflow)for(const deliver of heldPhone.splice(0))deliver();
            return;
        }
        for(const [jid,slot] of slots){
            if(!joined.has(jid) || watchSelection.get(jid)!==slot.token)slots.delete(jid);
        }
        for(const [jid,token] of watchSelection){
            if(joined.has(jid) && !slots.has(jid))slots.set(jid,{token,state:'waiting'});
            else if(haveDirectory && !joined.has(jid))emit('member-unavailable',{jid,token});
        }
        void pump();
    }
    async function pump(){
        if(pumping || !online || !readMembers)return;
        pumping=true;
        try{
            while(live() && readMembers){
                const next=[...slots].find(([,s])=>s.state==='waiting');
                if(!next)break;
                const [jid,slot]=next;slot.state='loading';
                try{
                    const roster=await readRoster(current.query,jid,desktopGroups?{withRoles:true,exclude:ownMember,confirmedSelf}:undefined);
                    if(live() && slots.get(jid)===slot){
                        if(profiles?.enabled)for(const row of roster.people)profiles.observe(jid,slot.token,row,true);
                        emit('roster',{...roster,token:slot.token});slot.state=roster.complete?'ready':'partial';
                    }
                }catch{
                    if(live() && slots.get(jid)===slot){
                        slot.state='error';emit('member-error',{jid,token:slot.token});
                    }
                }
            }
        }finally{pumping=false;}
    }
    async function syncGroups(refresh=false,request){
        if(privateMode || !online || !(targetTitle || allGroups))return;
        if(syncing){refreshQueued=request??(refreshQueued || refresh);return;}
        syncing=true;
        try{
            const outcome=allGroups?await joinedDirectory(current.query):await findTargetGroup(current.query,targetTitle,pinnedGroup);
            if(!live())return;
            if(!allGroups && outcome.result==='match')pinnedGroup=outcome.jid;
            emit('directory',{...outcome,request});
            if(outcome.result==='catalog' || outcome.result==='match' || outcome.result==='missing'){
                haveDirectory=true;
                catalogEpoch++;
                joined=new Set(outcome.result==='catalog'?outcome.groups.map(g=>g.id):outcome.result==='match'?[outcome.jid]:[]);
                // The desktop host checks titles and grants before issuing a fresh watch list.
                if(desktopGroups){
                    for(const jid of watchSelection.keys())if(!joined.has(jid)){
                        watchSelection.delete(jid);
                        slots.delete(jid);
                    }
                    profiles?.prune(watchSelection,profiles.enabled);
                    pruneWatchState();
                    history?.recheck();
                    return;
                }
                for(const slot of slots.values())if(slot.state==='error' || slot.state==='partial' || (refresh && slot.state==='ready'))slot.state='waiting';
                reconcile();
                for(const {event,token} of early.splice(0)){
                    if(slots.get(event.jid)?.token===token)emit('member-event',{...event,token});
                }
            }
        }catch{if(live())emit('directory',{result:'query-error',request});}
        finally{
            syncing=false;
            if(refreshQueued && live()){
                const next=refreshQueued;
                refreshQueued=false;
                void syncGroups(true,desktopGroups?next:undefined);
            }
        }
    }
    if(!desktopGroups && !privateMode && !groupChat)current.ev.on('messages.upsert',({messages,type})=>{
        if(!live() || type!=='notify')return;
        for(const item of messages){
            const jid=item.key?.remoteJid,token=watchSelection.get(jid);
            if(!token || (haveDirectory && !joined.has(jid)))continue;
            const speech=liveGroupSpeech(item,type);
            if(speech)emit('group-speech',{...speech,token});
        }
    });
    function selected(jid,token){
        return live() && online && token && watchSelection.get(jid)===token && joined.has(jid);
    }
    // Never accept a participant supplied by the UI. Reuse the exact inbound key
    // only for the current socket and subscription.
    const roomKeys=new Map();
    function rememberRoom(jid,token,id,participant,at){
        if(!selected(jid,token) || !readableId(id) || !/^(?:[1-9]\d{6,14}@s\.whatsapp\.net|\d{1,22}@lid)$/.test(participant))return;
        const index=jid+'|'+id,prior=roomKeys.get(index);
        if(prior?.token===token){
            if(prior.participant!==participant || prior.at!==at)prior.conflict=true;
            return;
        }
        if(roomKeys.size>=8192)roomKeys.delete(roomKeys.keys().next().value);
        roomKeys.set(index,{token,participant,at});
    }
    async function readRoom(cmd){
        const {jid,token,id,originalId,additionalIds=[]}=cmd;
        if(!selected(jid,token) || !/^[A-F0-9]{32}$/.test(id) || !Array.isArray(additionalIds) || additionalIds.length>49)
            throw Error('invalid read');
        const ids=[originalId,...additionalIds];
        if(new Set(ids).size!==ids.length || !ids.every(readableId))throw Error('invalid keys');
        const entries=ids.map(value=>roomKeys.get(jid+'|'+value));
        const canceled=Promise.withResolvers();
        const request={id,stopped:false,cancel(){this.stopped=true;canceled.resolve();}};
        const granted=()=>!request.stopped && selected(jid,token) && entries.every((entry,i)=>
            entry && entry.token===token && !entry.conflict && roomKeys.get(jid+'|'+ids[i])===entry);
        if(pendingRead || !granted() || !firstAttempt(id))throw Error('read unavailable');
        pendingRead=request;
        const timer=setTimeout(()=>request.cancel(),20000).unref();
        try{
            const keys=ids.map((id,i)=>({remoteJid:jid,id,fromMe:false,participant:entries[i].participant}));
            await refreshReadPrivacy(granted,canceled.promise);
            await Promise.race([syncRead(keys,entries,granted,true,canceled.promise),canceled.promise]);
            if(!granted())throw Error('read canceled');
            emit('group-read',{jid,token,id,originalId});
        }finally{clearTimeout(timer);if(pendingRead===request)pendingRead=undefined;}
    }
    let mediaRooms=new Set();
    const files=desktopGroups && groupChat?mediaInbox(emit,downloadContentFromMessage,active,
        row=>mediaRooms.has(row.jid) && selected(row.jid,row.token),rememberRoom,onRead,
        (item,context)=>groupSignals(item,context,ownMember)):null;
    async function groupFile(item,jid,token,fresh){
        const {participantAlt:alt,id,fromMe}=item.key;
        const sender=groupSender(item);
        if(!sender || fromMe!==false || typeof id!=='string' || /[\s@\p{Cc}]/u.test(id))return;
        let number=privateNumber(sender),linked;
        if(isLid(sender)){
            const lid=sender.replace(/:\d+(?=@)/,'');
            let mapped;
            try{mapped=await current.signalRepository.lidMapping.getPNForLID(lid);}catch{return;}
            number=privateNumber(mapped??alt);
            if(mapped && number)linked=number+'@s.whatsapp.net';
        }
        if(!number || alt && !isLid(alt) && privateNumber(alt)!==number || ownMember({identity:sender,phone:'+'+number}))return;
        // A claimed alternate can help display a file. Only a verified local
        // mapping can establish that two sender keys describe the same file.
        const readKey=linked || !isLid(sender)?{sender,linked}:undefined;
        files.group(item,{jid,token,author:number+'@s.whatsapp.net',fresh:fresh||undefined},readKey);
    }
    const {replayChange,embedded,vote,pin}=desktopChat && deskReceipts({socket:current,emit:roomInbox?roomReceipt:emit,allowed,archive,includes:phone=>!restore && includes(phone),live,includeArchived,waitForNumber,
        checkPrivate,canSync,privateEcho,selfAddress,active,disputed,readGrant,receiving:()=>known || restore?.known || discover || chats.size,
        listenRoomReceipts:listener=>{observeRoomReceipt=listener;},
        groupChat,memberReceipts:roomInbox,watch:jid=>watchSelection.get(jid),selected});
    let groupFileWork;
    const isGroupAdmin=roomInbox?groupAdmins(current):null;
    // Name the people behind opaque mentions before the text is shown.
    let mentionWork=Promise.resolve();
    async function nameMentions(mentions){
        const open=mentions.filter(m=>!m.me && !m.phone);
        if(!open.length)return;
        const limit=Promise.withResolvers(),timer=setTimeout(limit.resolve,1000).unref();
        try{
            await Promise.race([limit.promise,Promise.all(open.map(async m=>{
                const number=privateNumber(await current.signalRepository.lidMapping.getPNForLID(m.token+'@lid'));
                if(number)m.phone='+'+number;
            }))]);
        }catch{}
        finally{clearTimeout(timer);}
    }
    async function forwardChange(jid,token,{admin,...change}){
        const {author,outgoing}=change,recall=change.change==='revoke';
        if(admin && !await isGroupAdmin(jid,author))return;
        // Files are stored under the verified phone behind an opaque identity.
        let phone;
        if(!outgoing && isLid(author))try{
            const number=privateNumber(await current.signalRepository.lidMapping.getPNForLID(author));
            if(number)phone=number+'@s.whatsapp.net';
        }catch{}
        if(recall)await groupFileWork;
        await mentionWork;
        if(!selected(jid,token))return;
        if(recall)files?.recall(jid,change.id,outgoing || admin?null:[author,phone].filter(Boolean));
        emit('group-change',{jid,token,...change,...admin && {admin},...phone && {phone}});
    }
    if(groupChat)current.ev.on('messages.upsert',async ({messages,type})=>{
        const received=type==='notify' || type==='append';
        if(!live() || (desktopGroups && !received))return;
        for(const item of messages){
            const {remoteJid:jid,id,fromMe}=item.key??{};
            const token=watchSelection.get(jid);
            // An SDK can dispatch an upsert inline with a successful send.
            // Let that result consume the echo before we forward its text.
            if(roomInbox && fromMe && recentSends.get(id))await Promise.resolve();
            if(!token || !await allowed(jid,null,item.messageTimestamp))continue;
            if(!live() || watchSelection.get(jid)!==token || (haveDirectory && !joined.has(jid)))continue;
            if(roomInbox && isPin(item)){void pin(item);continue;}
            const row=groupText(roomInbox?foldedEdit(item):item,desktopGroups,ownMember);
            if(roomInbox && fromMe && recentSends.has(id) && !takeRoomEcho(item,row,jid,token))continue;
            if(row){
                if(desktopGroups && !fromMe)rememberRoom(jid,token,id,row.author,row.at);
                if(row.mentions){
                    await (mentionWork=nameMentions(row.mentions));
                    if(!live() || watchSelection.get(jid)!==token)continue;
                }
                // Offline appends can be unread too, but only a live delivery can
                // establish arrival after the grant despite a skewed sender clock.
                emit('group-text',{jid,token,...row,notify:received,fresh:desktopGroups && type==='notify' || undefined});
                onRead?.(item,{jid,token,at:row.at});
                continue;
            }
            const change=roomInbox && roomChange(item);
            if(change)void forwardChange(jid,token,change);
            else if(roomInbox && item.message?.pollUpdateMessage)void vote(item);
            else if(files && mediaRooms.has(jid))groupFileWork=Promise.allSettled([groupFileWork,groupFile(item,jid,token,type==='notify')]).then(()=>{});
        }
    });
    if(!privateMode)control=async cmd=>{
        // An old process write may land after reconnect. It cannot grant access on the new socket.
        if(desktopGroups && (!online || !live() || cmd.connectionId!==connectionId))return;
        if(desktopGroups && groupChat && cmd.action==='desktop-cancel-read'){
            if(pendingRead?.id===cmd.id)pendingRead.cancel();
            return;
        }
        if(desktopGroups && groupChat && cmd.action==='group-read'){
            try{await readRoom(cmd);}
            catch{if(live())emit('group-read-error',{id:cmd.id,jid:cmd.jid,token:cmd.token});}
            return;
        }
        if(cmd.action==='group-profile')return profiles?.lookup(cmd);
        if(typing && cmd.action==='group-presence')return typing.watch(cmd);
        if(groupInfo && cmd.action==='group-info'){
            if(cmd.cancel===true)groupInfo.cancel(cmd.request);
            else groupInfo.read(cmd.jid,cmd.token,cmd.request);
            return;
        }
        if(groupEdit && cmd.action==='group-info-edit'){
            if(cmd.cancel===true)groupEdit.cancel(cmd.request);
            else groupEdit.edit(cmd.jid,cmd.token,cmd.request,cmd.field,cmd.before,cmd.value,cmd.role);
            return;
        }
        if(files && cmd.action==='group-media-fetch')return files.take(cmd.request,cmd.allow===true);
        if(cmd.action==='monitor-action'){
            const {jid,id,operation,text}=cmd;
            const receipt={id,jid,operation};
            if(!monitorActions || !joined.has(jid) || !/^[A-F0-9]{32}$/.test(id) ||
                (operation==='send' ? typeof text!=='string' || !text.trim() || text.length>16000 || text.includes('\0')
                    : !['all','admins'].includes(operation) || text!==''))
                return emit('monitor-result',{...receipt,dispatched:false});
            if(!firstAttempt(id))return;
            let ok=false;
            try{
                if(operation==='send'){
                    const message=await current.sendMessage(jid,{text},{messageId:id});
                    ok=message?.key?.id===id && message.key.remoteJid===jid && message.key.fromMe===true;
                }else{
                    const admins=operation==='admins';
                    await current.groupSettingUpdate(jid,admins?'announcement':'not_announcement');
                    const group=await current.groupMetadata(jid);
                    ok=group.id===jid && group.announce===admins;
                }
            }catch{/* Do not retry or expose platform response data. */}
            if(active())emit('monitor-result',{...receipt,ok,dispatched:true});
            return;
        }
        if(roomInbox && cmd.action==='group-change'){
            const {jid,token,id,originalId,change,text,outgoing,sender}=cmd;
            if(attempted(id))return;
            if(!selected(jid,token) || !firstAttempt(id))throw Error('invalid group change');
            // Prefer the participant exactly as this socket received it. The stored
            // sender stands in for a message from an earlier connection.
            const received=roomKeys.get(jid+'|'+originalId);
            const participant=received?.token===token && !received.conflict?received.participant:
                typeof sender==='string' && sender.startsWith('+')?sender.slice(1)+'@s.whatsapp.net':sender;
            const at=await sendRoomChange(current,cmd,participant,()=>{cmd.dispatched=true;},
                (meta,group)=>readGroup(meta,group,confirmedSelf),()=>live() && selected(jid,token));
            if(!selected(jid,token))throw Error('unconfirmed change');
            emit('group-changed',{jid,token,id,originalId,change,text,outgoing,at});
            return;
        }
        if(cmd.action==='group-send'){
            const {jid,id,token,text,file,quote,mentions}=cmd;
            // A replay with missing fields cannot prove that the first
            // request stayed local. Only the original may report a result.
            if(desktopGroups && attempted(id))return;
            if(!groupChat || cmd.connectionId!==connectionId || !selected(jid,token) ||
                typeof id!=='string' || !/^[A-F0-9]{32}$/.test(id) || typeof text!=='string' ||
                (file==null ? !text.trim() || text.length>16000 : !sendsFiles(jid) || text.length>1024 || !file?.name) ||
                (desktopGroups && text.includes('\0')))throw Error('invalid group send');
            if(desktopGroups)firstAttempt(id,recentSends);
            if(!await allowed(jid) || !selected(jid,token) || (file && !sendsFiles(jid)))throw Error('group unavailable');
            const options={messageId:id};
            if(quote!=null){
                if(!desktopGroups || file || typeof quote.id!=='string' || !quote.id || quote.id.length>140 || /[@\s\p{Cc}]/u.test(quote.id) ||
                    typeof quote.text!=='string' || !quote.text.trim() || quote.text.length>16000 || quote.text.includes('\0') ||
                    typeof quote.sender!=='string' || !/^\+[1-9]\d{6,14}$/.test(quote.sender) || Object.keys(quote).length!==4)throw Error('invalid group quote');
                const participant=quote.sender.slice(1)+'@s.whatsapp.net';
                // Baileys derives the participant of a self-quote from the signed-in user's device JID.
                if(quote.outgoing!==ownMember({identity:participant,phone:quote.sender}) ||
                    quote.outgoing && privateNumber(auth.state.creds.me.id)!==quote.sender.slice(1))throw Error('unverified participant');
                options.quoted={key:{remoteJid:jid,id:quote.id,participant,fromMe:quote.outgoing},message:{conversation:quote.text}};
            }
            if(file){
                const at=await sendMedia(current,{...file,id,text},jid,()=>{cmd.dispatched=true;});
                if(!selected(jid,token) || !roomInbox && !archive.permits(jid,null,at))throw Error('unconfirmed group file');
                emit('group-text',{jid,token,id,author:'我',body:'[附件] '+file.name+(text?'\n'+text:''),at,outgoing:true,submitted:true});
                return;
            }
            let targets;
            if(mentions!=null)try{
                if(!roomInbox)throw Error('invalid mentions');
                targets=await mentionTargets(current,jid,text,mentions);
            }catch(e){cmd.reason='mention';throw e;}
            if(!live() || !selected(jid,token))throw Error('group unavailable');
            const attempt=roomInbox && !quote && {jid,token,digest:textDigest(text),start:performance.now()};
            if(attempt)recentSends.set(id,attempt);
            cmd.dispatched=true;
            const sent=await current.sendMessage(jid,{text,...targets && {mentions:targets}},options);
            if(!selected(jid,token) || !roomInbox && !archive.permits(jid,null,sent?.messageTimestamp) ||
                sent?.key?.id!==id || sent.key.remoteJid!==jid || sent.key.fromMe!==true ||
                !matchesSentText(sent,jid,text))throw Error('unconfirmed group send');
            if(targets && JSON.stringify(sent.message?.extendedTextMessage?.contextInfo?.mentionedJid)!==JSON.stringify(targets))
                throw Error('unconfirmed mentions');
            if(quote){
                const ref=sent.message?.extendedTextMessage?.contextInfo;
                if(ref?.stanzaId!==quote.id || ref.participant!==options.quoted.key.participant ||
                    ref.remoteJid && ref.remoteJid!==jid || ref.quotedMessage?.conversation!==quote.text)throw Error('unconfirmed group quote');
            }
            // The desktop stops awaiting a submission after 45 seconds.
            // Keep late echoes eligible when the result may arrive too late.
            if(attempt && recentSends.get(id)===attempt && performance.now()-attempt.start<45000)recentSends.set(id,null);
            emit('group-text',{jid,token,id,author:'我',body:text,at:Number(sent.messageTimestamp),outgoing:true,submitted:desktopGroups||undefined});
            return;
        }
        if(cmd.action==='groups-refresh'){
            if(desktopGroups){
                if(typeof cmd.request!=='string' || !/^[a-f0-9]{32}$/.test(cmd.request))throw Error('invalid directory request');
                if(lastDirectoryRequest===cmd.request)return;
                lastDirectoryRequest=cmd.request;
            }
            await syncGroups(true,desktopGroups?cmd.request:undefined);
        }
        if(cmd.action==='watch-groups'){
            const next=readSelection(cmd.groups);
            if(desktopGroups){
                if((groupChat && (cmd.members || cmd.events)) || (next.size && !haveDirectory))throw Error('invalid grant');
                if(groupChat)for(const jid of next.keys())if(!joined.has(jid))next.delete(jid);
                if(readMembers!==(cmd.members===true) || watchEvents!==(cmd.events===true)){
                    profiles?.prune(null,false);
                    if(readMembers!==(cmd.members===true))slots.clear();
                }
                readMembers=cmd.members===true;
                watchEvents=cmd.events===true;
                groupFiles=groupChat && cmd.sendFiles===true;
                groupFileRooms=new Set(groupChat?cmd.groups.filter(row=>row.files===true).map(row=>row.jid):[]);
                if(files)mediaRooms=new Set(cmd.groups.filter(row=>row.media===true).map(row=>row.jid));
            }
            watchSelection=next;
            if(roomInbox && restore?.rooms)renewRoomSends(next);
            if(roomInbox)confirmDiscovery(cmd.allRooms===true && haveDirectory);
            if(restore?.rooms && !renewedRooms)renewedRooms=new Map(next);
            pruneWatchState();
            profiles?.prune(next,cmd.profiles===true && (readMembers || watchEvents));
            pictures?.watch(cmd.pictures===true?next:[]);
            files?.recheck();
            history?.recheck();
            reconcile();
            // The first empty directory is not a room grant. During renewal,
            // an empty selection explicitly revokes the previous watch.
            if(!overflow && (!groupChat || next.size || restore?.rooms))finishMonitorPreview?.(true);
            resumeOffline();
        }
    };
    if(history){
        const route=control;
        control=cmd=>cmd.action==='desktop-history' || cmd.action==='desktop-history-cancel'?
            history.command(cmd,current):route(cmd);
    }
    if(desktopChat){
        const route=control;
        const profile=ownProfile(current,{connectionId,active,emit,identity:()=>({
            phone:inboxPhone(auth.state.creds.me,current.user),
            name:auth.state.creds.me?.name || current.user?.name
        })});
        control=cmd=>cmd.action==='desktop-self' || cmd.action==='desktop-self-edit'?profile(cmd):route(cmd);
    }
    const onNotice=node=>{
        const jid=node.attrs?.from,token=watchSelection.get(jid);
        if(!watchEvents && !profiles?.enabled || !token || !live() || (haveDirectory && !slots.has(jid)))return;
        try{
            let issue=false;
            function reject(row){
                issue=true;
                if(row)profiles?.invalidate(jid,token,row);
            }
            if(desktopGroups && (!/^\d{10,12}$/.test(node.attrs.t) || Number(node.attrs.t)<1230768000 ||
                Number(node.attrs.t)>Date.now()/1000+86400))throw Error('invalid event time');
            for(const event of membershipNotice(node,jid,desktopGroups?reject:undefined)){
                if(desktopGroups && ownMember(event))continue;
                if(desktopGroups && watchEvents){
                    // The host identifies a change by source and member, not
                    // by array position. Keep no message, portrait or name.
                    const {source,identity,phone,kind,at,removed,unknown}=event;
                    const key=JSON.stringify([jid,token,source,identity]),prior=notices.get(key);
                    if(prior){
                        if(prior.kind!==kind || prior.at!==at || prior.phone!==phone || prior.removed!==removed ||
                            prior.unknown!==unknown){
                            reject(prior);reject(event);
                        }
                        continue;
                    }
                    if(notices.size>=8192)notices.delete(notices.keys().next().value);
                    notices.set(key,{jid,token,identity,phone,kind,at,removed,unknown});
                }
                if(watchEvents || event.kind==='退群')profiles?.observe(jid,token,event);
                if(!watchEvents)continue;
                if(haveDirectory)emit('member-event',{...event,token});
                else if(early.length<8192)early.push({event,token});
                else throw Error('notification buffer full');
            }
            if(issue && online && watchEvents)emit('member-error',{jid,token,event:true});
        }catch{if(online && watchEvents)emit('member-error',{jid,token,event:desktopGroups||undefined});}
    };
    if(!privateMode && !(desktopGroups && groupChat))current.ws.on('CB:notification,type:w:gp2',onNotice);
    // A support or VIP seat shows group events in the conversation. It never reads a roster for them.
    if(roomInbox)current.ws.on('CB:notification,type:w:gp2',node=>{
        const jid=node?.attrs?.from,token=watchSelection.get(jid);
        if(!token || !live() || haveDirectory && !joined.has(jid))return;
        try{for(const notice of roomNotices(node,jid,ownMember))emit('group-notice',{jid,token,...notice});}
        catch{}
    });
    current.ev.on('creds.update',data=>{
        if(!live())return;
        if(desktopConnection && online && data.me && identity!==inboxIdentity(data.me,current.user)){
            fail('session-error');
            return;
        }
        auth.save(data);
        // Pairing can deliver the index key in the first offline batch. Recheck
        // immediately so a pending index need not wait for the retry timer.
        if(desktopPrivate && !awaitingGrant && active() && data.myAppStateKeyId && !archive.ready){
            if(archiveWork)refreshAfterKey=true;
            else void syncArchive();
        }
    });
    current.ev.on('connection.update',async update=>{
        if(stopped || socket!==current)return;
        if(update.isNewLogin){++revision;emit('paired');}
        if(update.qr && !update.isNewLogin){
            const id=++revision;
            const image=await QRCode.toBuffer(update.qr,{width:320,margin:4,errorCorrectionLevel:'M'});
            if(!stopped && socket===current && id===revision)emit('qr',{image:image.toString('base64')});
        }
        if(update.connection==='open'){
            if(online)return;
            if(desktopConnection){
                identity=inboxIdentity(auth.state.creds.me,current.user);
                if(!identity || restore && restore.identity!==identity){fail('session-error');return;}
                // No room is in scope before the first selection. Expiring
                // the directory preview is not evidence of a lost delivery.
                if(finishMonitorPreview && !restore)
                    offlineTimer=setTimeout(()=>finishMonitorPreview?.(true),45000).unref();
                if(restore)offlineTimer=setTimeout(()=>{
                    if(!restore || !transportLive())return;
                    // A busy desktop can be late in renewing the private scope. The held
                    // batch was never acknowledged, so WhatsApp sends it again next time.
                    if(desktopPrivate || restore.rooms?.size)void current.end(new Error('scope was not renewed in time'));
                    else {
                        clearDiscovery();
                        resumeOffline();
                        finishMonitorPreview?.(true);
                    }
                },45000).unref();
            }
            ++revision;openedAt=Date.now();
            // Come back quickly from one drop, but never hammer a server that closes at once.
            if(!desktopPrivate)retries=Math.min(retries,2);
            // Only an explicit first-pair probe may receive the owner's number over the private pipe.
            const owner=identifyOwner && (desktopPrivate || desktopGroups && groupChat)
                ?inboxPhone(auth.state.creds.me,current.user):undefined;
            if(!transportLive())return;
            emit('online',{connectionId,owner});
            online=true;
            if(desktopGroups)return;
            if(desktopPrivate){void syncArchive();flushChatFlags();return;}
            if(inbox){await syncArchive();if(!transportLive() || !online)return;}
            for(const chat of chats.values())void chat.open();
            if(!privateMode && (targetTitle || allGroups)){void syncGroups();directoryTimer=setInterval(()=>void syncGroups(true),300000);directoryTimer.unref();}
        }
        if(update.connection==='close'){
            clearDiscovery();
            pictures?.close();
            groupInfo?.close();
            groupEdit?.close();
            finishMonitorPreview?.(false);
            pendingRead?.cancel();
            finishArchiveAttempt();
            if(online && Date.now()-openedAt>=60000)retries=0;
            if(desktopPrivate && online){
                if(canSync() && !restore && !awaitingGrant && !historyStop){
                    if(requestPending)queueRecovery(transfer?.partial?'partial':'timeout');
                    else recoverHistory=true; // Catch up after a break even if the prior sync finished.
                }
            }
            clearTimeout(recoveryTimer);
            history?.cancel();
            clearPrivate?.();
            files?.clear();
            contacts?.reset();
            presence?.close();
            typing?.close();
            profiles?.close();
            clearTimeout(offlineTimer);
            pending.length=heldPhone.length=0;
            if(roomInbox && (watchSelection.size || discoverRooms))
                restore={identity,rooms:new Set(watchSelection.keys()),allRooms:discoverRooms,roomSends:roomSendGuards()};
            if(desktopPrivate && (known || discover || chats.size))restore??={identity,known,followCustomers,discover,disputed};
            if(desktopGroups)watchSelection.clear();
            if(!privateMode) current.ws.off('CB:notification,type:w:gp2',onNotice);
            clearInterval(directoryTimer);clearTimeout(bootstrapTimer);clearTimeout(responseTimer);clearTimeout(archiveRetry);archive?.flush();online=false;for(const chat of chats.values())chat.close();control=undefined;++revision;socket=undefined;
            const code=update.lastDisconnect?.error?.output?.statusCode;
            if(code===DisconnectReason.loggedOut){auth.revoke();fail('revoked');return;}
            if(code===DisconnectReason.connectionReplaced){fail('replaced');return;}
            // 500 ("bad session" in the SDK) also stands for a server fault and for any stream
            // error without a code. The pairing is still valid, so it reconnects like the rest.
            if([DisconnectReason.multideviceMismatch,DisconnectReason.forbidden].includes(code) && code!=null){fail('session-error');return;}
            // Linked accounts outlive the window and transient network outages.
            if(!auth.state.creds.me?.id && !auth.state.creds.registered && retries>=3){fail('offline');return;}
            retries=Math.min(retries+1,7);
            emit('reconnecting');
            timer=setTimeout(connect,code===DisconnectReason.restartRequired?200:Math.min(60000,1000*2**(retries-1))+Math.floor(Math.random()*500),restore);
        }
    });
}
function readSelection(rows=[]){
    if(!Array.isArray(rows) || rows.length>maxWatchGroups)throw Error('invalid watch list');
    const map=new Map();
    for(const {jid,token} of rows){
        if(typeof jid!=='string' || !/^[0-9]{5,20}(?:-[0-9]{5,20})?@g\.us$/.test(jid) || typeof token!=='string' || !/^[0-9a-f]{32}$/.test(token))throw Error('invalid watch');
        map.set(jid,token);
    }
    return map;
}
input.once('line',async line=>{
    try{
        const settings=JSON.parse(line);
        const {key,target,watchGroups,privateAccounts}=settings;
        desktopGroups=settings.desktopGroups===true;
        identifyOwner=settings.identifyOwner===true;
        watchSelection=readSelection(watchGroups);
        privateMode=Array.isArray(privateAccounts);
        desktopPrivate=settings.desktopPrivate===true;
        if(desktopPrivate && Number.isInteger(settings.privateHistoryWindow) &&
            settings.privateHistoryWindow>0 && settings.privateHistoryWindow<=16)privateHistoryWindow=settings.privateHistoryWindow;
        if(desktopPrivate && (!privateMode || privateAccounts.length || settings.discover || settings.accountHistory || settings.mediaEnabled))
            throw Error('invalid desktop scope');
        groupChat=settings.groupChat===true;
        monitorActions=desktopGroups && !groupChat && settings.monitorActions===true;
        // The minimal socket has no profilePictureUrl. The chats layer adds
        // the SDK's privacy-aware profile query without installing its message receiver.
        if(desktopGroups && !groupChat && !monitorActions)
            monitorSocket=(await import('@whiskeysockets/baileys/lib/Socket/chats.js')).makeChatsSocket;
        allGroups=settings.allGroups===true;pinnedGroup=settings.pinnedGroup??'';
        if(groupChat && (privateMode || !allGroups))throw Error("invalid group scope");
        if(desktopGroups && (!allGroups || watchSelection.size))throw Error('invalid desktop scope');
        if(allGroups && (target || pinnedGroup))throw Error('mixed directory modes');
        if(privateMode && (target || watchSelection.size || allGroups || pinnedGroup))throw Error('mixed scope');
        scopes=privateAccounts??[];
        mediaEnabled=privateMode && settings.mediaEnabled===true;
        discover=privateMode && settings.discover===true;
        accountHistory=privateMode && settings.accountHistory===true;
        input.on('line',async raw=>{
            let id,cmd;
            const handler=control;
            try{
                cmd=JSON.parse(raw);id=cmd.id;
                cmd.dispatched=false;
                if(!handler)throw Error('offline');
                await handler(cmd);
            }catch{
                // dispatched=false proves the message never left this process, so the client may offer a safe resend.
                const dispatched=cmd?.dispatched===true;
                if((desktopGroups || desktopPrivate) && (!handler || handler!==control))return;
                if(groupChat && id)emit('group-send-error',desktopGroups?{id,dispatched,jid:cmd.jid,token:cmd.token,reason:cmd.reason}:{id,dispatched});
                else if(privateMode)emit('private-command-error',{id,dispatched});
                else if(desktopGroups && cmd?.action!=='groups-refresh')fail('session-error');
                else emit('directory',{result:'query-error',request:cmd?.request});
            }
        });
        if(target!=null && (typeof target!=='string' || !target.trim() || target.length>180))throw new Error('invalid scope');
        targetTitle=target;
        auth=openAuth(process.cwd(),Buffer.from(key,'base64'));
        requestHistory=settings.requestHistory===true;
        if(requestHistory && (!desktopPrivate || auth.state.creds.me?.id))throw Error('invalid registration grant');
        if(desktopPrivate){
            const retry=auth.historyRetry();
            // After a process restart, wait for a new all-private grant before
            // scheduling. An old marker outside the retry window is obsolete.
            const age=Date.now()-auth.historyRequested();
            if(Number.isInteger(retry) && retry>=1 && retry<=maxRecoveryAttempts &&
                age>=0 && age<historyCooldown*2**(retry-1)){
                recoveryAttempt=retry-1;
                recoverHistory=true;
            }
        }
    }
    catch{fail('store-error');return;}
    emit('connecting');
    connect();
});
