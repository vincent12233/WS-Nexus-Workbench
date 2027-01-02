import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {ephemeralPlaceholder,viewOncePlaceholder} from './private-chat.mjs';

// Exercise the shipped router and its real archive, directory and roster parsers.
// Only the fake socket receives test stimuli. It has no network or persistent state.
const socketModule=`
import {EventEmitter} from 'node:events';
import {createHash} from 'node:crypto';
export const proto={HistorySync:{HistorySyncType:{INITIAL_BOOTSTRAP:0,FULL:2,RECENT:3,ON_DEMAND:6}},Message:{PeerDataOperationRequestType:{FULL_HISTORY_SYNC_ON_DEMAND:6}}},DEFAULT_CONNECTION_CONFIG={},Browsers={windows:()=>[]};
export const DisconnectReason={loggedOut:401,connectionReplaced:440,restartRequired:515};
export async function* downloadContentFromMessage(msg){
    if(!msg.sample)throw Error('unexpected download');
    process.stdout.write('MOCK group-download\\n');
    yield Buffer.from(msg.sample);
}
export class USyncQuery {
    withUsernameProtocol(){this.protocol='username';return this}
    withContext(context){this.context=context;return this}
    withUser(user){this.user=user;return this}
}
export class USyncUser {withId(id){this.id=id;return this}}
export default function makeSocket(config){
    if(process.env.MOCK_PROXY){
        const env=config.agent?.options.proxyEnv;
        const ok=process.env.MOCK_PROXY==='off'?!config.agent:
            env?.HTTPS_PROXY==='http://127.0.0.1:3128' && env?.NO_PROXY==='localhost' && !('MOCK_PROXY' in env);
        process.stdout.write(ok?'MOCK proxy-ok\\n':'MOCK proxy-invalid\\n');
    }
    const ev=new EventEmitter(),ws=new EventEmitter();
    const jid='123456789@g.us',owner='4242@lid',peer='12025550101@s.whatsapp.net';
    const people=[{jid:owner},{jid:peer,type:'admin'}].map(attrs=>({tag:'participant',attrs}));
    const mark=state=>process.stdout.write('MOCK '+state+'\\n');
    if(process.env.MOCK_PREVIEW.startsWith('register')){
        mark(config.syncFullHistory?'negotiate-history':'no-history');
        if([0,2,3,6].some(syncType=>config.shouldSyncHistoryMessage({syncType})) || !config.shouldIgnoreJid(peer))
            mark('early-access');
        config.auth.creds.me={id:'12025550199:2@s.whatsapp.net',lid:'4242:3@lid'};
    }
    ws.on('CB:ib,,dirty',node=>mark('dirty-'+node.content[0].attrs.type));
    const roomBootstrap=process.env.MOCK_PREVIEW.startsWith('room-key');
    function roomKey(from,id,extra={},encrypted=true){
        ws.emit('CB:message',{attrs:{from,id,category:'peer',...extra},
            content:encrypted?[{tag:'enc',content:Buffer.from('opaque')}]:[]});
    }
    ws.on('CB:ib,,offline_preview',node=>{
        mark('offline-request');
        if(!node.bootstrap)return;
        if(roomBootstrap){
            ws.emit('CB:message',{attrs:{from:jid,id:'protected',offline:true}});
            ws.emit('CB:receipt',{attrs:{from:jid,id:'protected-ack'}});
            const me='12025550199:1@s.whatsapp.net';
            roomKey(peer,'foreign-key');
            roomKey(me,'direct-echo',{recipient:peer});
            roomKey(me,'participant-key',{participant:peer});
            roomKey(me,'no-envelope',{},false);
            roomKey(me,'not-peer',{category:'other'});
            if(process.env.MOCK_PREVIEW!=='room-key-none')roomKey('4242:3@lid','app-key');
            if(!config.shouldIgnoreJid(me) || !config.shouldIgnoreJid(peer) ||
                [0,2,3,6].some(syncType=>config.shouldSyncHistoryMessage({syncType})))mark('scope-leaked');
            mark('batch-forwarded');
            return;
        }
        if(process.env.MOCK_PREVIEW==='register-empty')return mark('drained');
        if(process.env.MOCK_PREVIEW==='monitor'){
            for(const from of [jid,'987654321@g.us']){
                ws.emit('CB:notification,type:w:gp2',{tag:'notification',
                    attrs:{type:'w:gp2',from,id:'offline-'+from,t:'1730000005'},
                    content:[{tag:'add',content:people}]});
            }
            setImmediate(()=>mark('drained'));
            return;
        }
        const me='12025550199@s.whatsapp.net',outside='12025550103@s.whatsapp.net';
        const text=(id,remoteJid=peer)=>({key:{remoteJid,id,fromMe:false},messageTimestamp:1730000000,message:{conversation:id}});
        if(process.env.MOCK_PREVIEW==='key' && !config.shouldIgnoreJid(me))ev.emit('creds.update',{myAppStateKeyId:'granted'});
        if(!config.shouldIgnoreJid(me) && config.shouldSyncHistoryMessage({syncType:3})){
            ev.emit('messaging-history.set',{syncType:3,chats:[],messages:[text('initial')]});
        }
        for(const from of [peer,outside])if(!config.shouldIgnoreJid(from)){
            ev.emit('messages.upsert',{type:'append',messages:[text('offline-'+from,from)]});
        }
        setImmediate(()=>mark('drained'));
    });
    if(process.env.MOCK_PREVIEW==='monitor')ws.once('CB:ib,,offline_preview',()=>mark('sdk-once'));
    ws.on('CB:receipt',({attrs:{from,id,type,recipient,participant,offline,t}})=>{
        if(type && offline){
            const remoteJid=from===owner && participant===owner?recipient:from;
            if(config.shouldIgnoreJid(remoteJid))return mark('ignored-'+id);
            mark('decoded-'+id);
            ev.emit('message-receipt.update',[{key:{remoteJid,id,participant,fromMe:!recipient},
                receipt:{userJid:participant,readTimestamp:Number(t)}}]);
            return;
        }
        if(!type && !config.shouldIgnoreJid(from))ev.emit('messages.update',[{key:{remoteJid:from,id,fromMe:true},update:{status:2}}]);
    });
    ws.on('CB:message',({attrs:{from,id,offline,category}})=>{
        if(config.shouldIgnoreJid(from))return mark('ignored-'+id);
        if(category==='peer'){
            mark('decoded-'+id);
            if(roomBootstrap && id==='app-key')ev.emit('creds.update',{myAppStateKeyId:'room-ready'});
            if(config.shouldSyncHistoryMessage({syncType:0}))ev.emit('messaging-history.set',{syncType:0,chats:[],messages:[{
                key:{remoteJid:peer,id,fromMe:false},message:{conversation:id},messageTimestamp:1730000000}]});
            return;
        }
        ev.emit('messages.upsert',{type:offline?'append':'notify',messages:[{
            key:{remoteJid:from,id,participant:peer,fromMe:false},message:{conversation:id},messageTimestamp:1730000000}]});
    });
    let release,cachedAlias,delayRoster,delayPhoto,noLabel,history,historyRequest,attempt=0,announce=false,restrict=false,failDirectory=false,omitGroup=false;
    let privacy='all',mappedPeer=peer;
    if(!process.env.MOCK_PREVIEW || process.env.MOCK_PREVIEW==='room-key-rotate')config.auth.creds.myAppStateKeyId='available';
    globalThis.fetch=async(url,options)=>{
        if(url.href!=='https://pps.whatsapp.net/synthetic' || options.redirect!=='error')throw Error('unexpected address');
        mark('profile-download');
        return new Response(Buffer.from('synthetic thumbnail'));
    };
    function trigger(event){
        if(event==='room-key'){roomKey('12025550199:4@s.whatsapp.net','app-key');mark('room-key-end');return;}
        if(event==='replace-owner'){config.auth.creds.me={id:'changed'};mark('replaced-owner');return;}
        if(event?.frameMiB){
            const attrs=event.phone?{from:owner,category:'peer',id:'control'}:{from:event.from??jid,id:event.id};
            ws.emit('CB:message',{attrs,content:[{tag:'enc',content:Buffer.alloc(event.frameMiB*1024*1024)}]});
            mark('frame-end');
            return;
        }
        if(event?.privateBurst){
            ws.emit('CB:ib,,offline_preview',{});
            for(let i=0;i<event.privateBurst;i++)
                ws.emit('CB:message',{attrs:{from:peer,id:'in-'+i,offline:i%2===0}});
            mark('burst-end');
            return;
        }
        if(event?.roomBurst){
            ws.emit('CB:ib,,offline_preview',{});
            for(let i=0;i<event.roomBurst;i++){
                ws.emit('CB:message',{attrs:{from:jid,id:'in-'+i,offline:true}});
                ws.emit('CB:receipt',{attrs:{from:jid,id:'out-'+i}});
            }
            mark('burst-end');
            return;
        }
        if(event==='repeat-preview'){
            ws.emit('CB:ib,,offline_preview',{bootstrap:true});mark('preview-end');return;
        }
        if(event?.notice){
            const {id,t='1730000005',action='add',people,...attrs}=event.notice;
            ws.emit('CB:notification,type:w:gp2',{tag:'notification',attrs:{type:'w:gp2',from:jid,id,t,...attrs},
                content:[{tag:action,content:people.map(attrs=>({tag:'participant',attrs}))}]});
            mark('notice-end');
            return;
        }
        if(event?.historyResponse){
            const result={fullHistorySyncOnDemandRequestResponse:{requestMetadata:historyRequest,responseCode:event.historyResponse}};
            const protocolMessage={peerDataOperationRequestResponseMessage:{peerDataOperationResult:[result]}};
            ev.emit('messages.upsert',{type:'notify',messages:[{key:{fromMe:true},message:{protocolMessage}}]});
            setImmediate(()=>mark('flushed'));
            return;
        }
        if(event==='omit-group-once'){omitGroup=true;mark(event);return;}
        if(event==='fail-directory'){failDirectory=true;mark(event);return;}
        if(event==='initial-preview'){ws.emit('CB:ib,,offline_preview',{});mark('preview-end');return;}
        if(event==='backlog'){
            ws.emit('CB:ib,,offline_preview',{});
            ws.emit('CB:message',{attrs:{from:jid,id:'early',offline:true}});
            ws.emit('CB:message',{attrs:{from:jid,id:'live'}});
            ws.emit('CB:receipt',{attrs:{from:jid,id:'sent'}});
            ws.emit('CB:message',{attrs:{from:'987654321@g.us',id:'other'}});
            return;
        }
        if(event==='group-files'){
            const sample=Buffer.from('test attachment');
            const imageMessage={sample,fileLength:sample.length,fileSha256:createHash('sha256').update(sample).digest(),caption:'图片说明',
                contextInfo:{mentionedJid:[owner],participant:'12025550199@s.whatsapp.net',stanzaId:'my-file',
                    quotedMessage:{conversation:'do not export this quote'}}};
            const image=(id,participant=peer,fromMe=false,media=imageMessage)=>({
                key:{remoteJid:jid,id,participant,fromMe},messageTimestamp:1730000000,message:{imageMessage:media}});
            ev.emit('messages.upsert',{type:'notify',messages:[
                image('A','33:2@lid'),image('A'),image('owner',peer,true),image('unknown','38@lid'),
                image('once',peer,false,{...imageMessage,viewOnce:true})
            ]});
            setImmediate(()=>mark('group-files-end'));
            return;
        }
        if(event?.advance){
            globalThis.advanceTimers(event.advance,event.deferTimers);
            setImmediate(()=>mark('advanced'));
            return;
        }
        if(event==='cache-number'){cachedAlias=true;mark(event);return;}
        if(event==='advance-clock'){
            const next=Date.now()+16000;
            Date.now=()=>next;
            mark('advanced');
            return;
        }
        if(event==='named-owner'){config.auth.creds.me.name='Owner';mark(event);return;}
        if(event?.presence){
            ev.emit('presence.update',event.presence);
            // A linked identity is resolved asynchronously before its state is reported.
            setTimeout(()=>mark('flushed'),20);
            return;
        }
        if(event==='known-private'){
            const other='12025550102@s.whatsapp.net',third='12025550103@s.whatsapp.net';
            const text=(remoteJid,id,remoteJidAlt)=>({key:{remoteJid,id,remoteJidAlt,fromMe:false},
                message:{conversation:'fixture '+id},messageTimestamp:1730000000});
            const media=(remoteJid,id)=>({...text(remoteJid,id),message:{imageMessage:{fileLength:32}}});
            ev.emit('messages.upsert',{type:'notify',messages:[
                text(peer,'first'),text(other,'unknown'),text(third,'third'),text('33:2@lid','mapped'),
                text('34@lid','wrong-mapping',peer),text(peer,'conflict',other),
                media(peer,'photo'),media(other,'hidden-photo')
            ]});
            ev.emit('messages.update',[peer,other,'33@lid','34@lid'].map(remoteJid=>({
                key:{remoteJid,id:'receipt-'+remoteJid.split('@')[0],fromMe:true},update:{status:4}})));
            const scoped=!config.shouldIgnoreJid(peer) && config.shouldIgnoreJid(other) &&
                !config.shouldIgnoreJid('33@lid') && !config.shouldSyncHistoryMessage({syncType:3});
            setImmediate(()=>mark(scoped?'known-end':'invalid-grant'));
            return;
        }
        if(event==='archive-private'){
            ev.emit('chats.update',[{id:peer,archived:true},{id:'12025550102@s.whatsapp.net',archived:true}]);
            mark(event);
            return;
        }
        if(event==='mixed-private'){
            const text=(remoteJid,id,fromMe=false)=>({key:{remoteJid,id,fromMe},
                message:{conversation:'fixture '+id},messageTimestamp:1730000000});
            const other='12025550102@s.whatsapp.net';
            const media={...text(peer,'attachment'),message:{imageMessage:{caption:'hidden',fileLength:32}}};
            ev.emit('messages.upsert',{type:'notify',messages:[text(jid,'group'),text(peer,'now'),media,text(other,'second',true)]});
            ev.emit('messaging-history.set',{syncType:3,chats:[{id:peer,name:'private'}],
                messages:[text(peer,'previous'),text(other,'previousSecond',true),text(jid,'room'),media]});
            setImmediate(()=>mark('mixed-end'));
            return;
        }
        if(event?.calls)ev.emit('call',event.calls.map(call=>({...call,date:new Date(call.at*1000)})));
        if(event?.calls || event?.upsert || event?.alias || event?.ack || event?.reaction || event?.membersRead){
            if(event.receipt)ws.emit('CB:receipt',{attrs:{from:event.from,id:event.receipt}});
            for(const attrs of event.rawReceipts??[])ws.emit('CB:receipt',{tag:'receipt',attrs});
            if(event.upsert && (!event.from || !config.shouldIgnoreJid(event.from)))
                ev.emit('messages.upsert',{type:event.type??'notify',messages:event.upsert});
            if(event.ack)ev.emit('messages.update',event.ack);
            if(event.membersRead)ev.emit('message-receipt.update',event.membersRead);
            if(event.reaction)ev.emit('messages.reaction',event.reaction);
            if(event.alias)ev.emit('lid-mapping.update',event.alias);
            // Each unresolved row yields one turn before the next. Flush only after
            // the last row, or a mapping sent next can overtake it on a busy host.
            let turns=event.ack?.length??0;
            const flush=()=>turns-->0?setImmediate(flush):mark('flushed');
            setImmediate(flush);
            return;
        }
        if(event?.chatHeaders){
            ev.emit(event.update?'chats.update':'chats.upsert',event.chatHeaders);
            setImmediate(()=>mark('flushed'));
            return;
        }
        if(event?.syncType!=null){
            ev.emit('messaging-history.set',{chats:[],messages:[],...event});
            setImmediate(()=>mark('flushed'));
            return;
        }
        if(event==='delay-roster'){delayRoster=true;mark('delayed');return;}
        if(event?.privacy){privacy=event.privacy;mark('privacy-set');return;}
        if(event==='missing-key'){delete config.auth.creds.myAppStateKeyId;mark(event);return;}
        if(event==='key-arrived'){ev.emit('creds.update',{myAppStateKeyId:'available'});mark(event);return;}
        if(event && Object.hasOwn(event,'mappedPeer')){mappedPeer=event.mappedPeer;mark('mapping-set');return;}
        if(event==='proceed')return release();
        if(event==='fail-archive')return release(false);
        if(event==='archive'||event==='unarchive'){
            ev.emit('chats.update',[{id:jid,archived:event==='archive'}]);
            mark(event+'d');
            return;
        }
        if(event==='no-label'){noLabel=true;mark(event);return;}
        if(event==='conflict'){
            ev.emit('contacts.update',[{id:peer,phoneNumber:'12025550102@s.whatsapp.net',notify:'Other'}]);
            mark(event);
            return;
        }
        if(event==='hold-photo'){delayPhoto=true;mark('held');return;}
        if(event==='leave'){
            ws.emit('CB:notification,type:w:gp2',{tag:'notification',attrs:{type:'w:gp2',from:jid,id:'leave',t:'1730000001'},
                content:[{tag:'remove',content:people}]});
            mark('left');
            return;
        }
        if(event==='label'){
            for(const from of [jid,peer,'456789@g.us'])ws.emit('CB:message',{
                attrs:{from,participant:peer,notify:from===jid?'Public name':'Outside',id:'header'},
                get content(){throw Error('must not inspect content')}
            });
            mark('labels-ready');
            return;
        }
        if(event==='contacts'){
            ev.emit('contacts.upsert',[{id:peer,name:'test'}, {id:jid,name:'group'}, {id:'4242@lid',phoneNumber:peer,name:'self'}]);
            mark('contacts-ready');
            return;
        }
        if(event==='history'){
            const ok=config.shouldSyncHistoryMessage(history);
            mark(ok?'accepted':'ignored-history');
            if(ok)ev.emit('messaging-history.set',history);
            return;
        }
        if(event==='reconnect'){
            if(process.env.MOCK_PREVIEW==='new-room-early')process.env.MOCK_FIRST_FRAME='yes';
            process.off('message',trigger);
            ev.emit('connection.update',{connection:'close',lastDisconnect:{error:{output:{statusCode:515}}}});
            return;
        }
        if(event==='change'){
            ev.emit('creds.update',{me:{id:'changed'}});
            return;
        }
        if(event==='dirty'){
            for(const type of ['groups','communities','account_sync'])
                ws.emit('CB:ib,,dirty',{content:[{tag:'dirty',attrs:{type}}]});
            return;
        }
        if(event==='invalid'){
            ws.emit('CB:notification,type:w:gp2',{tag:'notification',attrs:{type:'w:gp2',from:jid}});
            return;
        }
        const message=(remoteJid,participant,id)=>({key:{participant,remoteJid,id,fromMe:false},
            message:{conversation:'fixture '+id},messageTimestamp:1730000000});
        ev.emit('messages.upsert',{type:'notify',messages:[
            message(jid,'12025550101:2@s.whatsapp.net','A'),message(jid,'6789@lid','B'),
            message('987654321@g.us',peer,'C'),message(peer,peer,'D'),message(jid,'invalid','E')
        ]});
        ws.emit('CB:notification,type:w:gp2',{tag:'notification',
            attrs:{type:'w:gp2',from:jid,id:'join',t:'1730000000'},content:[{tag:'add',content:people}]});
        setImmediate(()=>mark(config.shouldIgnoreJid(jid)?'ignored':'enabled'));
    }
    process.on('message',trigger);
    setImmediate(()=>{
        if(process.env.MOCK_PREVIEW==='register'){
            for(const [from,id] of [['12025550199:1@s.whatsapp.net','inline'],[peer,'foreign']])
                ws.emit('CB:message',{attrs:{from,id,category:'peer'},content:[{tag:'enc',content:Buffer.from('opaque')}]});
        }
        if(process.env.MOCK_PREVIEW==='new-room-early'){
            if(process.env.MOCK_FIRST_FRAME)trigger({frameMiB:1,id:'before-open'});
        }
        else if(process.env.MOCK_PREVIEW==='room-key-inline')roomKey('12025550199:1@s.whatsapp.net','app-key');
        else if(process.env.MOCK_PREVIEW)ws.emit('CB:ib,,offline_preview',{bootstrap:true});
        ev.emit('connection.update',{connection:'open'});
    });
    let ownerAbout='Before';
    const ownerVisibility={profile:'contacts',status:'none'};
    return {ev,ws,get user(){return config.auth.creds.me;},
        async fetchStatus(id){
            if(id!=='12025550199@s.whatsapp.net')throw Error('not the owner');
            return [{id,status:{status:ownerAbout}}];
        },
        async updateProfileStatus(value){ownerAbout=value;mark('owner-about-write')},
        async updateProfilePicturePrivacy(value){ownerVisibility.profile=value;mark('profile-visibility')},
        async updateStatusPrivacy(value){ownerVisibility.status=value;mark('about-visibility')},
        end(error){if(error){mark('retry-unacked');trigger('reconnect');}},signalRepository:{lidMapping:{getLIDForPN:async jid=>{
            if(jid!=='12025550883@s.whatsapp.net')return '33@lid';
            mark('waiting-pn');await new Promise(r=>{release=r});
            return '83@lid';
        },
        getPNForLID:async jid=>{
            if(jid==='33@lid')return mappedPeer;
            if(jid==='38@lid')return cachedAlias?peer:null;
            if(jid==='39@lid')return '12025550199@s.whatsapp.net';
            if(jid==='34@lid')return '12025550102@s.whatsapp.net';
            mark('waiting-lid');await new Promise(r=>{release=r});
            if(jid==='67@lid')return peer;
        }}},
    async executeUSyncQuery(query){
        if(query.user?.id!==peer || query.protocol!=='username' || query.context!=='background')
            throw Error('unscoped contact query');
        mark('username-query');
        return {list:[{id:noLabel?'12025550102@s.whatsapp.net':peer,username:'Public user'}]};
    },
    async sendPresenceUpdate(type){mark('presence-'+type);},
    async presenceSubscribe(target){mark('subscribe '+target);},
    async onWhatsApp(...targets){
        mark('number-query '+targets.join());
        const [id]=targets;
        if(id.startsWith('12025550121'))throw Error('query failed');
        if(id.startsWith('12025550122'))return [];
        if(id.startsWith('12025550123'))return [{exists:false}];
        return [{jid:id.startsWith('5511987650124')?'551187650124@s.whatsapp.net':id,exists:true}];
    },
    async profilePictureUrl(target,type){
        if(target===jid && type==='preview'){
            mark('group-picture-query');
            return 'https://pps.whatsapp.net/synthetic';
        }
        if(target!==peer || type!=='preview')throw Error('invalid portrait query');
        mark('profile-query');
        if(delayPhoto)await new Promise(r=>{release=r;});
        return 'https://pps.whatsapp.net/synthetic';
    },
    async resyncAppState(){if(failDirectory)throw Error('directory unavailable');},
    async fetchPrivacySettings(force){
        if(force!==true)throw Error('cached privacy');
        mark('privacy-refresh');
        if(privacy==='transient'){privacy='none';throw Error('timeout');}
        if(privacy==='failure')throw Error('private settings unavailable');
        if(privacy==='pending'){await new Promise(r=>{release=r});return {readreceipts:'none'};}
        return {readreceipts:privacy};
    },
    async chatModify(mod,jid){
        if(!config.auth.creds.myAppStateKeyId)throw Error('App state key not present!');
        if(mod.markRead!==true || mod.lastMessages.some((m,i,a)=>m.key.remoteJid!==jid ||
            i && m.messageTimestamp<a[i-1].messageTimestamp))throw Error('invalid range');
        mark('sync-chat '+jid+' '+mod.lastMessages.at(-1).key.id);
        if(mod.lastMessages[0].key.id==='unknown-sync')throw Error('lost reply');
    },
    async readMessages(keys){
        // Baileys sends one stanza per chat and sender, even for a single SDK call.
        for(const batch of Map.groupBy(keys,key=>key.remoteJid+':'+(key.participant??'')).values()){
            mark('read '+JSON.stringify(batch));
            if(batch[0].id==='reject')throw Error('read failed');
            if(batch[0].id==='delayed')await new Promise(r=>{release=r});
        }
    },
    async sendPeerDataOperationMessage({peerDataOperationRequestType,fullHistorySyncOnDemandRequest}){
        const metadata=fullHistorySyncOnDemandRequest?.requestMetadata;
        if(peerDataOperationRequestType!==6 || !metadata?.requestId ||
            !config.shouldSyncHistoryMessage({syncType:6,fullHistorySyncOnDemandRequestMetadata:metadata}))
            mark('invalid-sync-attempt');
        historyRequest=metadata;
        mark('sync-attempt');return 'session'+(++attempt);
    },
    async fetchMessageHistory(count,key,time){
        const session='reply-'+key.id;
        const msg=(remoteJid,id,body,at=1729999999)=>({
            key:{remoteJid,id,participant:remoteJid===jid?peer:undefined,fromMe:false},message:{conversation:body},messageTimestamp:at,
            status:4,userReceipt:remoteJid===jid?[{userJid:'4242@lid',readTimestamp:1730000001}]:[]});
        history={syncType:6,peerDataRequestSessionId:session,messages:[
            msg(jid,'A','group'),msg('987654321@g.us','B','wrong room'),msg(peer,'C','private'),
            msg('33@lid','D','lid'),msg(key.remoteJid,key.id,'anchor'),msg(key.remoteJid,'after','after',1730000001),
            msg(key.remoteJid,'space','  '),msg(key.remoteJid,'E','same second',1730000000)
        ]};
        const valid=count===50 && time===1730000000000 && !key.fromMe &&
            (key.remoteJid===peer || key.remoteJid===jid && key.participant===peer);
        mark(valid?'requested':'invalid-request');
        setImmediate(()=>{
            const wrong=config.shouldSyncHistoryMessage({...history,peerDataRequestSessionId:'other'}) ||
                config.shouldSyncHistoryMessage({...history,syncType:7});
            mark(!wrong && !config.shouldIgnoreJid('4242:5@lid')?'scoped':'invalid-scope');
        });
        return session;
    },async query(node){
        if(node.attrs?.xmlns==='privacy' && node.attrs.type==='get'){
            if(node.attrs.to!=='@s.whatsapp.net')throw Error('wrong privacy destination');
            mark('visibility-read');
            return {content:[{tag:'privacy',content:Object.entries(ownerVisibility).map(([name,value])=>
                ({tag:'category',attrs:{name,value}}))}]};
        }
        if(node.attrs.xmlns==='w:sync:app:state'){
            if(node.attrs.to!=='@s.whatsapp.net')mark('incorrect-archive-jid');
            mark('archive-query');
            if(roomBootstrap && !config.auth.creds.myAppStateKeyId)return {attrs:{type:'error'}};
            if(process.env.MOCK_PREVIEW==='key' && !config.auth.creds.myAppStateKeyId)return {attrs:{type:'error'}};
            if(await new Promise(r=>{release=r})===false)throw Error('archive snapshot unavailable');
            return {attrs:{type:'result'},content:[{tag:'sync',content:[{tag:'collection',attrs:{name:'regular_low',version:'0'}}]}]};
        }
        if(node.attrs.to==='@g.us'){
            mark('directory-query');
            if(omitGroup){omitGroup=false;return {content:[{tag:'groups',content:[]}]};}
            return {content:[{tag:'groups',content:[{tag:'group',attrs:{id:jid,subject:'fixture'}}]}]};
        }
        mark('member-query');
        if(delayRoster)await new Promise(r=>{release=r});
        return {content:[{tag:'group',attrs:{id:jid,size:'2'},content:people}]};
    },async groupSettingUpdate(id,setting){
        if(id!==jid || !['announcement','not_announcement','locked','unlocked'].includes(setting))throw Error('unknown group operation');
        if(setting==='locked'||setting==='unlocked')restrict=setting==='locked';
        else announce=setting==='announcement';
        mark(setting);
    },async groupMetadata(id){
        mark('group-metadata');
        return {id,subject:'fixture',desc:'fixture description',owner,ownerPn:'12025550199@s.whatsapp.net',
            size:3,creation:1700000000,announce,restrict,memberAddMode:true,joinApprovalMode:false,ephemeralDuration:86400,
            participants:[{id:owner,phoneNumber:'12025550199@s.whatsapp.net',username:'own_user',admin:'superadmin'},
                {id:peer,admin:'admin'},{id:'12025550102@s.whatsapp.net'}]};
    },waitForMessage(id){
        return new Promise(resolve=>ws.once('TAG:'+id,resolve));
    },async sendMessage(remoteJid,{text,document,fileName,mimetype,caption,edit,delete:remove,react,mentions,pin,type,time},{messageId,quoted}){
        if(pin){
            mark('pin '+JSON.stringify([pin,type,time??0]));
            if(config.emitOwnEvents!==false || ![jid,peer].includes(remoteJid) || pin.remoteJid!==remoteJid)throw Error('invalid target');
            const attrs={class:'message',id:messageId,from:remoteJid};
            if(pin.id==='REJECTED')attrs.error='479';
            if(pin.id==='ELSEWHERE')attrs.from='12025550102@s.whatsapp.net';
            ws.emit('TAG:'+messageId,pin.id==='TIMEOUT'?undefined:{tag:'ack',attrs});
            return {key:{id:messageId,remoteJid,fromMe:true},message:{pinInChatMessage:{key:pin,type:pin.id==='OTHER'?3-type:type,senderTimestampMs:Date.now()},
                messageContextInfo:{messageAddOnDurationInSecs:pin.id==='LENGTH'?60:time??0}}};
        }
        if(remoteJid===jid && (react || edit || remove)){
            const target=react?.key??edit??remove;
            mark('room-change '+JSON.stringify(target));
            if(config.emitOwnEvents!==false || target.remoteJid!==jid)throw Error('invalid target');
            const attrs={class:'message',id:messageId,from:jid};
            if(text==='rejected' || react?.text==='😢')attrs.error='479';
            ws.emit('TAG:'+messageId,text==='timeout'?undefined:{tag:'ack',attrs});
            const control=react?{reactionMessage:react}:{protocolMessage:{key:target,type:edit?14:0,
                ...edit && {editedMessage:{extendedTextMessage:{text}}}}};
            return {key:{id:messageId,remoteJid,fromMe:true},messageTimestamp:1730000000,message:control};
        }
        if(react){
            mark('react');
            if(config.emitOwnEvents!==false || remoteJid!==peer || react.key.remoteJid!==peer ||
                react.key.id!==(react.key.fromMe?'SELF':'IN'))throw Error('invalid target');
            const attrs={class:'message',id:messageId,from:peer};
            if(react.text==='😢')attrs.error='403';
            ws.emit('TAG:'+messageId,{tag:'ack',attrs});
            if(react.text==='😂')react.key.fromMe=!react.key.fromMe;
            return {key:{id:messageId,remoteJid,fromMe:true},message:{reactionMessage:react}};
        }
        if(edit || remove){
            mark('change');
            const original=edit??remove;
            if(config.emitOwnEvents!==false || remoteJid!==peer || original.remoteJid!==peer ||
                original.fromMe!==true || original.id!=='ORIGINAL' || (edit && !text))throw Error('invalid target');
            const attrs={class:'message',id:messageId,from:peer};
            if(text==='rejected')attrs.error='403';
            if(text==='other')attrs.from='12025550102@s.whatsapp.net';
            if(text==='lid')attrs.from='33@lid';
            ws.emit('TAG:'+messageId,text==='timeout'?undefined:{tag:'ack',attrs});
            const change={key:{...original},type:edit?14:0};
            if(edit)change.editedMessage={extendedTextMessage:{text}};
            if(text==='wrong id')change.key.id='ANOTHER';
            return {key:{id:messageId,remoteJid,fromMe:true},messageTimestamp:1730000000,message:{protocolMessage:change}};
        }
        if(document && document.toString()==='fixture' && [jid,peer].includes(remoteJid) && !text && fileName==='example.txt' && mimetype==='text/plain'){
            mark('send-file');
            return {key:{id:messageId,remoteJid,fromMe:true},messageTimestamp:1730000000,message:{documentMessage:{caption}}};
        }
        mark('send');
        if(mentions){
            mark('mentions '+mentions.join());
            return {key:{id:messageId,remoteJid,fromMe:true},messageTimestamp:1730000000,
                message:{extendedTextMessage:{text,contextInfo:{mentionedJid:text.includes('lost')?[]:mentions}}}};
        }
        if(remoteJid===jid && !config.shouldIgnoreJid(jid) && config.emitOwnEvents!==false)mark('synthetic-echo-enabled');
        if(text==='delayed-send' || text==='delayed-drop')await new Promise(r=>{release=r;mark('pending-send');});
        if(text==='drop' || text==='delayed-drop')throw Error('uncertain');
        if(['changed-body','sdk-error','invalid-time'].includes(text))return {
            key:{id:messageId,remoteJid,fromMe:true},messageTimestamp:text==='invalid-time'?0:1730000000,
            status:text==='sdk-error'?0:1,message:{conversation:text==='changed-body'?'not the submitted text':text}};
        if(quoted && remoteJid===jid){
            const {key,message}=quoted;
            const participant=key.fromMe?'12025550199@s.whatsapp.net':peer;
            if(key.remoteJid!==jid || key.participant!==participant || message.conversation!=='original' ||
                key.id!==(key.fromMe?'SELF':'IN'))throw Error('invalid quote');
            const contextInfo={participant,stanzaId:key.id,quotedMessage:message};
            if(text==='wrong author')contextInfo.participant='1234@lid';
            if(text==='wrong room')contextInfo.remoteJid='987654321@g.us';
            return {key:{id:messageId,remoteJid,fromMe:true},messageTimestamp:1730000000,
                message:{extendedTextMessage:{text,contextInfo:text==='missing'?undefined:contextInfo}}};
        }
        ev.emit('messages.upsert',{type:'notify',messages:[{key:{remoteJid,id:messageId,fromMe:true},
            message:{conversation:text},messageTimestamp:1730000000}]});
        return {key:{id:messageId,remoteJid,fromMe:true},messageTimestamp:1730000000,message:{conversation:text}};
    }};
}
export {makeSocket};`;
const mocks={
    '@whiskeysockets/baileys':socketModule,
    '@whiskeysockets/baileys/lib/Socket/socket.js':"export function makeSocket(){throw Error('monitor requires the SDK profile socket')}",
    '@whiskeysockets/baileys/lib/Socket/chats.js':"export {default as makeChatsSocket} from '@whiskeysockets/baileys'",
    '@whiskeysockets/baileys/lib/Utils/chat-utils.js':"export const extractSyncdPatches=async()=>({regular_low:{patches:[]}}),newLTHashState=()=>({version:0});",
    './auth.mjs':"export const inboxPhone=()=>'+12025550199',inboxIdentity=me=>me?.id,openAuth=()=>{let retry=Number(process.env.MOCK_RETRY),last=retry?Date.now()-60000:0;const creds=process.env.MOCK_PREVIEW.startsWith('register')?{}:{me:{id:'12025550199:2@s.whatsapp.net',lid:'4242:3@lid'}};return {archive:()=>[],saveArchive(){},markHistoryRequested(at,n){last=at;retry=n;if(n)process.stdout.write('MOCK saved-retry-'+n+'\\n')},historyRequested:()=>last,historyRetry:()=>retry,clearHistoryRetry(){retry=0},state:{creds},save(change){Object.assign(creds,change)}}}",
    pino:'export default ()=>({})',qrcode:'export default {}'
};
const hook="import {registerHooks} from 'node:module';const mocks="+JSON.stringify(mocks)+
    ";registerHooks({resolve(id,ctx,next){return Object.hasOwn(mocks,id)?{url:'data:text/javascript,'+encodeURIComponent(mocks[id]),shortCircuit:true}:next(id,ctx)}})";
// Advance the long history timers without sleeping or changing socket I/O.
const timerHook=`
    const {setTimeout:schedule,clearTimeout:cancel}=globalThis;
    let now=Date.now();
    Date.now=()=>now;
    Object.defineProperty(performance,'now',{value:()=>now});
    const timers=new Map();
    globalThis.setTimeout=(fn,ms,...args)=>{
        if(ms<30000 && ms!==15000 && ms!==5000 && ms!==4500 && ms!==4000)return schedule(fn,ms,...args);
        const timer={unref(){return this}};
        timers.set(timer,{at:now+ms,run:()=>fn(...args)});
        return timer;
    };
    globalThis.clearTimeout=t=>{if(!timers.delete(t))cancel(t)};
    globalThis.advanceTimers=(ms,defer)=>{
        now+=ms;
        if(defer)return;
        for(const [timer,task] of [...timers])if(task.at<=now && timers.delete(timer))task.run();
    };
`;
const jid='123456789@g.us',token='a'.repeat(32);
async function run(t,groupChat,monitorActions=false,{preview=false,archive='ready',privateHistoryWindow=0,clock=false,retry=0,requestHistory=false,proxy='',identifyOwner=false}={}){
    const folder=mkdtempSync(join(tmpdir(),'nexus-hook-'));
    const boot=join(folder,'hook.mjs');
    writeFileSync(boot,hook+(clock?';'+timerHook:''));
    t.after(()=>rmSync(folder,{recursive:true,force:true}));
    const processArgs=['--import',pathToFileURL(boot).href,fileURLToPath(new URL('./login.mjs',import.meta.url))];
    const child=spawn(process.execPath,processArgs,{stdio:['pipe','pipe','ignore','ipc'],
        env:{...process.env,MOCK_RETRY:retry,MOCK_PREVIEW:preview||'',...(proxy?{
            MOCK_PROXY:proxy,https_proxy:'',HTTPS_PROXY:proxy==='off'?'':'http://127.0.0.1:3128',no_proxy:'',NO_PROXY:'localhost'
        }:{})}});
    t.after(()=>child.kill());
    const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    let connectionId,sequence=0;
    const packets=[],calls=[];
    const write=fields=>child.stdin.write(JSON.stringify({connectionId,...fields})+'\n');
    async function until(state,...alternatives){
        for(;;){
            const {value:line,done}=await lines.next();
            assert(!done,'exited waiting for '+state);
            if(line.startsWith('MOCK ')){
                if(groupChat===true)assert.notEqual(line,'MOCK archive-query');
                calls.push(line.slice(5));
                if(line.slice(5)===state)return;
                continue;
            }
            const item=JSON.parse(line.slice(5));
            if(groupChat===true)assert(!item.state.startsWith('archive-'));
            if(item.state==='online')connectionId=item.connectionId;
            if(connectionId)assert.equal(item.connectionId,connectionId);
            if(item.state==='session-error' && state!==item.state)assert.fail('unexpected session error');
            packets.push(item);
            if(item.state===state || alternatives.includes(item.state))return item;
        }
    }
    async function directory(expected=[{id:jid,title:'fixture'}]){
        const request=(++sequence).toString(16).padStart(32,'0');
        write({action:'groups-refresh',request});
        const result=await until('directory');
        assert.equal(result.request,request);
        assert.deepEqual(result.groups,expected);
    }
    const watch=(groups,members=false,events=false)=>write({action:'watch-groups',groups,members,events});
    const send=(id,text='hello')=>write({action:'group-send',token,id:id.repeat(32),jid,text});
    const key=Buffer.alloc(32).toString('base64');
    const privateMode=groupChat==='private';
    write(privateMode?{key,identifyOwner,desktopPrivate:true,privateAccounts:[],privateHistoryWindow,requestHistory}:{key,identifyOwner,desktopGroups:true,groupChat,allGroups:true,monitorActions});
    const identity=await until('online');
    if(privateMode){
        await until('archive-query');
        assert.ok(!calls.includes('incorrect-archive-jid'),'archive snapshot must use the Baileys server JID');
        if(preview==='key')await until('archive-wait');
        else if(archive==='failed'){
            child.send('fail-archive');
            await until('archive-wait');
        }else if(archive==='ready'){
            child.send('proceed');
            await until('archive-ready');
        }
    }else{
        await directory();
        assert.deepEqual(calls,proxy?['proxy-ok','directory-query']:['directory-query']);
    }
    return {until,identity,calls,packets,watch,send,directory,write,simulate:signal=>child.send(signal)};
}

test('private and group chat profiles can re-read a single confirmed owner edit over the helper pipe',{timeout:12000},async t=>{
    for(const type of ['private',true]){
        const {until,write,calls}=await run(t,type);
        const read=async seq=>{
            write({action:'desktop-self',field:'about',request:seq.repeat(32)});
            const row=await until('desktop-self');
            assert.equal(row.phone,'+12025550199');
            assert.equal(row.request,seq.repeat(32));
            return row.about;
        };
        assert.equal(await read('1'),'Before');
        const edit={action:'desktop-self-edit',field:'about',before:'Before',value:'New'};
        write({...edit,connectionId:'expired',request:'2'.repeat(32)});
        write({...edit,phone:'+12025550000',request:'3'.repeat(32)});
        write({...edit,request:'4'.repeat(32)});
        const reply=await until('desktop-self-edit');
        assert.equal(reply.request,'4'.repeat(32));
        assert.equal(reply.result,'accepted');
        assert.equal(await read('5'),'New');
        write({...edit,request:'6'.repeat(32)});
        assert.equal((await until('desktop-self-edit')).result,'stale');
        assert.equal(calls.filter(x=>x==='owner-about-write').length,1);
    }
});

test('both chat pipes edit only the selected audience and avoid the receipt privacy cache',{timeout:12000},async t=>{
    for(const type of ['private',true]){
        const {until,write,calls}=await run(t,type);
        for(const [field,before,value] of [['profile','contacts','none'],['status','none','contacts']]){
            write({action:'desktop-self-edit',request:'a'.repeat(32),field,before,value});
            assert.equal((await until('desktop-self-edit')).result,'accepted');
            write({action:'desktop-self',field,request:'b'.repeat(32)});
            assert.deepEqual((await until('desktop-self')).privacy,{[field]:value});
        }
        assert.deepEqual(calls.filter(x=>x.includes('visibility')||x==='privacy-refresh'||x==='owner-about-write'),
            ['visibility-read','profile-visibility','visibility-read','visibility-read','about-visibility','visibility-read']);
    }
});

test('only an explicit direct login returns the verified owner on the online event',{timeout:10000},async t=>{
    const legacy=await run(t,'private');
    assert(!Object.hasOwn(legacy.identity,'owner'));
    for(const type of ['private',true]){
        const login=await run(t,type,false,{identifyOwner:true});
        assert.equal(login.identity.owner,'+12025550199');
        assert(login.packets.every(p=>p.state==='online' || !Object.hasOwn(p,'owner')));
    }
});

test('isolated primary transports preserve 1000 inbound keys per private and group stream',{timeout:30000},async t=>{
    const assistant=await run(t,'private');
    assistant.write(allPrivate);assistant.write(readBook);await assistant.until('desktop-book');
    const ids=Array.from({length:1000},(_,i)=>'in-'+i);
    for(let i=0;i<ids.length;i+=50){
        assistant.simulate({upsert:ids.slice(i,i+50).map(key=>privateRow(key))});
        await assistant.until('flushed');
    }
    assert.deepEqual(archiveRows(assistant.packets).map(x=>x.key),ids);
    for(const role of ['support','vip']){
        const {watch,until,simulate,packets,directory}=await run(t,true);
        watch([{jid,token}]);await directory();
        simulate({roomBurst:1000});await until('burst-end');await directory();
        assert.deepEqual(packets.filter(x=>x.state==='group-text').map(x=>x.id),ids,role);
    }
});

test('a watched room never queries archive state and receives messages and receipts across archive changes',{timeout:10000},async t=>{
    const {watch,until,simulate,directory,calls,packets,send}=await run(t,true,false,{clock:true});
    watch([{jid,token}]);await directory();
    assert(!calls.includes('archive-query'));
    for(const state of ['unknown','archive','unarchive']){
        if(state!=='unknown'){simulate(state);await until(state+'d');}
        const start=packets.length;
        simulate({roomBurst:2});await until('burst-end');await directory();
        const rows=packets.slice(start);
        assert.deepEqual(rows.filter(p=>p.state==='group-text').map(p=>p.id),['in-0','in-1']);
        assert.deepEqual(rows.filter(p=>p.state==='desktop-ack').map(p=>p.id),['out-0','out-1']);
        send(state==='unknown'?'A':state==='archive'?'B':'C');
        assert.equal((await until('group-text','group-send-error')).submitted,true);
    }
    simulate({advance:90000});await until('advanced');await directory();
    assert(!calls.includes('archive-query') && !calls.includes('retry-unacked'));
    assert(!packets.some(p=>p.state.startsWith('archive-')));
});

test('a watched room receives its own picture only under a current grant',{timeout:10000},async t=>{
    const {write,until,simulate,calls,directory}=await run(t,true);
    const grant={action:'watch-groups',groups:[{jid,token}],pictures:true};
    simulate('archive');await until('archived');
    write({...grant,groups:[]});await directory();
    assert(!calls.includes('group-picture-query'));
    write(grant);
    const image=await until('group-picture');
    assert.equal(image.jid,jid);
    assert.equal(image.token,token);
    assert.equal(Buffer.from(image.data,'base64').toString(),'synthetic thumbnail');
    write(grant);await directory();
    assert.equal(calls.filter(x=>x==='group-picture-query').length,1);
});

test('first room login holds the offline request until an actual watch',{timeout:10000},async t=>{
    const {until,watch,simulate,directory,calls}=await run(t,true);
    simulate('initial-preview');await until('preview-end');
    watch([]);await directory();
    assert(!calls.includes('offline-request'));
    watch([{jid,token}]);await directory();
    assert.equal(calls.filter(x=>x==='offline-request').length,1);
});

test('revoking the first room watch excludes live frames and receipts after a phone key change',{timeout:10000},async t=>{
    const {until,watch,simulate,directory,calls,packets}=await run(t,true,false,{clock:true});
    simulate('initial-preview');await until('preview-end');
    watch([{jid,token}]);watch([]);await directory();
    assert.equal(calls.filter(x=>x==='offline-request').length,1);
    simulate('key-arrived');await until('key-arrived');
    simulate({roomBurst:1});await until('burst-end');
    simulate({advance:46000});await until('advanced');await directory();
    assert(!packets.some(p=>['group-text','desktop-ack','archive-ready','archive-wait'].includes(p.state)));
    assert(!calls.includes('retry-unacked'));
});

test('room pending byte limits count only unreleased phone and group frames',{timeout:10000},async t=>{
    const {until,watch,simulate,directory,calls,packets}=await run(t,true);
    const frame=async fields=>{simulate({frameMiB:10,...fields});await until('frame-end');assert(!calls.includes('retry-unacked'));};
    await frame({phone:true});
    watch([{jid,token}]);await directory();
    assert(calls.includes('decoded-control'));
    watch([]);await directory();
    await frame({id:'revoked'});
    watch([{jid,token}]);await directory();
    await frame({id:'fresh'});await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text').map(p=>p.id),['fresh']);
});

test('room pending byte limits still disconnect an oversized backlog before watch renewal',{timeout:10000},async t=>{
    const {until,watch,simulate,packets,directory}=await run(t,true);
    watch([{jid,token}]);await directory();
    simulate('reconnect');await until('online');
    simulate({frameMiB:10,id:'one'});await until('frame-end');
    simulate({frameMiB:7,id:'two'});await until('retry-unacked');
    assert(!packets.some(p=>p.state==='group-text'));
});

test('room reads acquire evidence when the renewed grant releases offline receipts',{timeout:10000},async t=>{
    const {until,watch,simulate,directory,calls,packets}=await run(t,true,false,{clock:true});
    watch([{jid,token}]);await directory();
    simulate('reconnect');await until('online');
    const member='4242@lid',fresh='b'.repeat(32);
    const raw=(id,from,recipient,participant=member)=>({id,from,recipient,participant,t:'1730000001',type:'read',offline:true});
    const receipts=async rawReceipts=>{simulate({rawReceipts,membersRead:[]});await until('flushed');};
    await receipts([raw('before',jid,directPeer),raw('from-owner',member,jid)]);
    await directory();
    await receipts([raw('during',jid,directPeer),raw('outgoing',jid,undefined,directPeer),raw('late-owner',member,jid)]);
    simulate({advance:34000});await until('advanced');await directory();
    assert(!calls.some(x=>x.startsWith('decoded-') || x.startsWith('ignored-')));
    assert(!packets.some(p=>p.state==='desktop-self-read' || p.state==='desktop-ack'));
    simulate('archive');await until('archived');
    watch([{jid,token:fresh}]);await directory();
    const reads=packets.filter(p=>p.state==='desktop-self-read');
    assert.deepEqual(reads.map(p=>p.id).sort(),['before','during','from-owner','late-owner']);
    assert(reads.every(p=>p.token===fresh && p.jid===jid));
    assert.deepEqual(packets.filter(p=>p.state==='desktop-ack').map(p=>[p.id,p.token,p.ack]),[['outgoing',fresh,3]]);
});

for(const preview of ['room-key','room-key-rotate','room-key-none'])
test('first pairing and renewal deliver selected rooms without private traffic: '+preview,{timeout:10000},async t=>{
    const {until,watch,simulate,directory,calls,packets}=await run(t,true,false,{preview});
    for(const fresh of [token,'b'.repeat(32)]){
        if(fresh!==token){
            simulate('missing-key');await until('missing-key');
            simulate('reconnect');await until('online');await directory();
        }
        const start=packets.length,before=calls.length;
        assert.equal(calls.filter(x=>x==='offline-request').length,fresh===token?0:1);
        simulate('archive');await until('archived');
        watch([{jid,token:fresh}]);await directory();
        const marks=calls.slice(before);
        assert.equal(marks.filter(x=>x==='offline-request').length,1);
        assert.deepEqual(marks.filter(x=>x.startsWith('decoded-')),preview==='room-key-none'?[]:['decoded-app-key']);
        assert(!marks.includes('scope-leaked'));
        assert.deepEqual(packets.slice(start).filter(x=>x.state==='group-text'||x.state==='desktop-ack')
            .map(x=>[x.id,x.token]).sort(),[['protected',fresh],['protected-ack',fresh]]);
        assert(!packets.some(x=>x.state.startsWith('private-')));
    }
});

test('direct phone control frames before selection stay encrypted until a verified room is watched',{timeout:10000},async t=>{
    const {until,watch,simulate,directory,calls}=await run(t,true,false,{preview:'room-key-inline'});
    watch([]);await directory();
    assert(!calls.includes('decoded-app-key'));
    watch([{jid,token}]);await directory();
    assert.equal(calls.filter(x=>x==='decoded-app-key').length,1);
});

test('a missing phone key does not block group sends or revive a canceled watch',{timeout:10000},async t=>{
    const {until,watch,simulate,directory,calls,send}=await run(t,true,false,{preview:'room-key-none'});
    watch([{jid,token}]);await directory();
    assert(calls.includes('batch-forwarded'));
    send('D');
    assert.equal((await until('group-send-error','group-text')).submitted,true);
    watch([]);await directory();
    simulate('room-key');await until('room-key-end');await directory();
    send('E');
    assert.equal((await until('group-send-error','group-text')).dispatched,false);
    assert.equal(calls.filter(x=>x==='send').length,1);
});

for(const delay of [44000,45000,120000])test('directory preview without a grant does not report a gap before selection at '+delay+'ms',{timeout:10000},async t=>{
    const {until,watch,simulate,directory,calls,packets}=await run(t,true,false,{clock:true});
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    simulate('initial-preview');await until('preview-end');
    await advance(delay);
    assert(!packets.some(p=>p.state==='group-gap'));
    assert.equal(calls.includes('offline-request'),delay>=45000);
    watch([{jid,token}]);await directory();
    simulate({roomBurst:2});await until('burst-end');await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text').map(p=>p.id),['in-0','in-1']);
    await advance(90000);await directory();
    assert(!calls.includes('retry-unacked'));
    assert(!packets.some(p=>p.state==='group-gap'));
});

test('only new room notifications carry a live arrival marker, not offline appends',{timeout:10000},async t=>{
    const {until,watch,simulate,directory,packets}=await run(t,true);
    watch([{jid,token}]);await directory();
    simulate('backlog');await until('desktop-ack');await directory();
    const texts=packets.filter(p=>p.state==='group-text');
    assert.deepEqual(texts.map(p=>[p.id,p.notify,p.fresh===true]),[['early',true,false],['live',true,true]]);
});

test('room recovery never acknowledges an unrenewed backlog and requires a fresh grant after 45s',{timeout:10000},async t=>{
    const {until,watch,simulate,directory,calls,packets}=await run(t,true,false,{clock:true});
    watch([{jid,token}]);await directory();
    simulate('reconnect');await until('online');
    simulate({roomBurst:1});await until('burst-end');
    simulate({advance:44999});await until('advanced');
    assert(!calls.includes('retry-unacked'));
    simulate({advance:1});await until('retry-unacked');await until('reconnecting');
    const current=await until('online');
    assert(!packets.some(x=>x.state==='group-text'||x.state==='desktop-ack'));
    await directory();simulate('key-arrived');await until('key-arrived');
    simulate({roomBurst:1});await until('burst-end');await directory();
    const start=packets.length,fresh='d'.repeat(32);
    watch([{jid,token:fresh}]);await directory();
    assert(packets.slice(start).some(x=>x.state==='group-text'&&x.id==='in-0'));
    assert(packets.filter(x=>x.state==='group-text'||x.state==='desktop-ack')
        .every(x=>x.connectionId===current.connectionId && x.token===fresh));
});

test('a replacement watch cannot inherit revoked offline frames',{timeout:10000},async t=>{
    const {until,watch,simulate,directory,packets}=await run(t,true);
    watch([{jid,token}]);await directory();
    simulate('reconnect');await until('online');
    simulate({roomBurst:1});await until('burst-end');
    await directory();
    watch([]);await directory();
    simulate({roomBurst:2});await until('burst-end');
    const fresh='c'.repeat(32);
    watch([{jid,token:fresh}]);await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text' || p.state==='desktop-ack'),[]);
    simulate({roomBurst:1});await until('burst-end');await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text').map(p=>[p.id,p.token]),[['in-0',fresh]]);
});

test('room reads use exact current participant keys and reject stale watches',{timeout:10000},async t=>{
    const {until,watch,simulate,directory,calls,write}=await run(t,true);
    watch([{jid,token}]);await directory();
    simulate('archive');await until('archived');
    simulate('backlog');await until('group-text');
    const read=id=>write({action:'group-read',id:id.repeat(32),jid,token,originalId:'early',additionalIds:[]});
    read('A');await until('group-read','group-send-error');
    assert.deepEqual(calls.filter(s=>s.startsWith('read ')).map(s=>JSON.parse(s.slice(5))),
        [[{remoteJid:jid,id:'early',fromMe:false,participant:'12025550101@s.whatsapp.net'}]]);
    assert(calls.includes('sync-chat '+jid+' early'));
    watch([{jid,token:'b'.repeat(32)}]);await directory();
    read('B');await until('group-read-error');await directory();
    assert.equal(calls.filter(s=>s.startsWith('read ')).length,1);
});

test('room reads recover a single privacy failure and preserve each sender in a mixed batch',{timeout:10000},async t=>{
    const {until,watch,simulate,calls,write,directory}=await run(t,true);
    watch([{jid,token}]);await directory();
    const keys=['12025550101@s.whatsapp.net','12025550102@s.whatsapp.net','12025550101@s.whatsapp.net'].map((participant,i)=>({
        remoteJid:jid,id:'inbound'+i,fromMe:false,participant}));
    simulate({upsert:keys.map((key,i)=>({key,messageTimestamp:1730000001-i,message:{conversation:key.id}}))});
    await until('group-text');await until('group-text');
    simulate({privacy:'transient'});await until('privacy-set');
    write({action:'group-read',id:'D'.repeat(32),jid,token,originalId:keys[0].id,additionalIds:[keys[1].id,keys[2].id]});
    assert.equal((await until('group-read','group-read-error')).state,'group-read');
    assert.deepEqual(calls.filter(s=>s.startsWith('read ')).map(s=>JSON.parse(s.slice(5))),[[keys[0],keys[2]],[keys[1]]]);
    assert.deepEqual(calls.filter(s=>s.startsWith('sync-chat ')),['sync-chat '+jid+' inbound0']);
});

for(const stop of ['cancel','reselect','reject']){
    test('a partial room read stops before the next sender and never marks or replays the batch: '+stop,{timeout:7000},async t=>{
        const {until,watch,simulate,calls,write,directory,packets}=await run(t,true);
        watch([{jid,token}]);await directory();
        const keys=['first',stop==='reject'?'reject':'delayed','last'].map((id,i)=>({
            remoteJid:jid,id,fromMe:false,participant:'1202555010'+(i+1)+'@s.whatsapp.net'}));
        simulate({upsert:keys.map((key,i)=>({key,messageTimestamp:1730000000+i,message:{conversation:key.id}}))});
        await until('flushed');
        const id='E'.repeat(32);
        write({action:'group-read',id,jid,token,originalId:keys[0].id,additionalIds:[keys[1].id,keys[2].id]});
        await until('read '+JSON.stringify([keys[1]]));
        if(stop==='cancel')write({action:'desktop-cancel-read',id});
        if(stop==='reselect'){watch([{jid,token:'c'.repeat(32)}]);await directory();simulate('proceed');}
        assert.equal((await until('group-read-error','group-read')).state,'group-read-error');
        if(stop==='cancel')simulate('proceed');
        simulate({upsert:[]});await until('flushed');
        assert.deepEqual(calls.filter(s=>s.startsWith('read ')).map(s=>JSON.parse(s.slice(5))),[[keys[0]],[keys[1]]]);
        assert(!calls.some(s=>s.startsWith('sync-chat ')));
        assert.equal(packets.filter(p=>p.id===id).length,1);
    });
}

test('room attention uses only current participant and message context, never visible text or a nested quote',{timeout:10000},async t=>{
    const {until,watch,simulate,packets,directory}=await run(t,true);
    watch([{jid,token}]);await directory();
    const peer='12025550101@s.whatsapp.net',owner='12025550199:4@s.whatsapp.net',lid='4242:8@lid';
    const quote={participant:owner,stanzaId:'original',remoteJid:jid,quotedMessage:{conversation:'not part of the reply'}};
    const make=(id,contextInfo,key={})=>({key:{remoteJid:jid,id,fromMe:false,participant:peer,...key},
        messageTimestamp:1730000000,message:{extendedTextMessage:{text:'@12025550199',contextInfo}}});
    const both={...quote,mentionedJid:[peer,lid]};
    const wrapped=make('wrapped',{participant:lid,stanzaId:'before',mentionedJid:[owner]});
    wrapped.message={ephemeralMessage:{message:wrapped.message}};
    const rows=[
        make('both',both),wrapped,make('mention',{mentionedJid:['12025550199@c.us']}),
        make('other',{...quote,participant:peer,mentionedJid:[peer]}),
        make('foreign',{...both,remoteJid:'987654321@g.us'}),make('sent',both,{fromMe:true}),
        make('self',both,{participant:'4242@lid'}),make('self-alt',both,{participantAlt:owner}),
        make('body-only'),make('nested',{quotedMessage:{extendedTextMessage:{contextInfo:both}}}),
        make('bad',{mentionedJid:[{},null,'4242@lid.fake','@lid',owner+' '],participant:[],stanzaId:42}),
        make('ambiguous',{...quote,stanzaId:'A'.repeat(64)}),make('same',{...quote,stanzaId:'same'}),
        make('malformed',{...quote,stanzaId:'has space',mentionedJid:owner}),
        make('too-long',{...quote,stanzaId:'x'.repeat(161)})
    ];
    for(const type of ['notify','append']){
        const start=packets.length;
        simulate({type,upsert:rows});await until('flushed');
        const delivered=packets.slice(start).filter(row=>row.state==='group-text');
        assert.deepEqual(delivered.map(row=>row.id),rows.map(row=>row.key.id));
        assert.deepEqual(delivered.filter(row=>row.mentionsMe).map(row=>row.id),['both','wrapped','mention']);
        assert.deepEqual(delivered.filter(row=>row.quotedOwnId).map(row=>[row.id,row.quotedOwnId]),
            [['both','original'],['wrapped','before']]);
        assert.deepEqual(delivered.filter(row=>row.replyTo).map(row=>[row.id,row.replyTo]),
            [['both','original'],['wrapped','before'],['other','original'],['sent','original'],['self','original'],['self-alt','original']]);
        assert(!JSON.stringify(delivered).includes('not part of the reply'));
    }
});

test('a watched seat reports group events and mentions without a roster',{timeout:10000},async t=>{
    const {until,watch,simulate,packets,directory,calls,write}=await run(t,true);
    const people=[{jid:'32@lid',phone_number:'12025550102@s.whatsapp.net'}];
    simulate({notice:{id:'early',people}});await until('notice-end');
    watch([{jid,token}]);await directory();
    simulate({notice:{id:'join',people,participant:'12025550101@s.whatsapp.net'}});await until('notice-end');
    simulate({notice:{id:'own',action:'remove',people:[{jid:'4242@lid'}],participant:'12025550101@s.whatsapp.net'}});await until('notice-end');
    const rows=packets.filter(p=>p.state==='group-notice');
    assert.deepEqual(rows.map(p=>[p.jid,p.token,p.id,p.kind,p.people]),[[jid,token,'join/0','add',
        [{identity:'32@lid',phone:'+12025550102'}]],[jid,token,'own/0','remove',[{me:true}]]]);
    assert(!calls.includes('member-query') && !calls.includes('group-metadata') && !packets.some(p=>p.state==='member-event'));

    const post=(id,text,mentions)=>write({action:'group-send',id:id.repeat(32),jid,token,text,mentions});
    post('A','@12025550101 好',['+12025550101']);
    assert.equal((await until('group-text')).submitted,true);
    assert(calls.includes('mentions 12025550101@s.whatsapp.net'));
    // Someone who left is never turned into plain text behind the reviewer's back.
    post('B','@12025550109 好',['+12025550109']);
    let failed=await until('group-send-error');
    assert.deepEqual([failed.dispatched,failed.reason],[false,'mention']);
    post('C','@12025550101 lost',['+12025550101']);
    failed=await until('group-send-error');
    assert.deepEqual([failed.dispatched,failed.reason],[true,undefined]);
    assert.equal(calls.filter(c=>c==='send').length,2);

    simulate({upsert:[{key:{remoteJid:jid,id:'Q',fromMe:false,participant:'12025550101@s.whatsapp.net'},messageTimestamp:1730000000,
        message:{extendedTextMessage:{text:'@4242 @32 @99',contextInfo:{mentionedJid:['4242@lid','32@lid']}}}}]});
    const asked=await until('group-text');
    assert.equal(asked.id,'Q');
    assert.deepEqual([asked.mentionsMe,asked.mentions],[true,[{token:'4242',me:true},{token:'32'}]]);
});

test('group media requires a current watch, mapped sender and per-file approval',{timeout:10000},async t=>{
    const {until,calls,packets,watch,write,simulate,directory}=await run(t,true);
    watch([{jid,token}]);
    await directory();
    simulate('archive');await until('archived');
    async function files(){
        simulate('group-files');await until('group-files-end');
        return packets.filter(p=>p.state==='group-media-offer');
    }
    assert.equal((await files()).length,0);
    watch([{jid,token,media:true}]);await directory();
    const initial=await files();
    assert.equal(initial.length,1);
    assert.equal(initial[0].author,'12025550101@s.whatsapp.net');
    assert.equal(initial[0].fresh,true);
    const approve=offer=>write({action:'group-media-fetch',allow:true,request:offer.request});
    watch([{jid,token:'b'.repeat(32),media:true}]);
    approve(initial[0]);await directory();
    assert(!calls.includes('group-download'));
    const offers=await files();
    assert.equal(offers.length,2);
    approve(offers[1]);
    const result=await until('group-media');
    assert.equal(result.token,'b'.repeat(32));
    assert.equal(result.caption,'图片说明');
    assert.equal(result.fresh,true);
    assert.equal(result.mentionsMe,true);
    assert.equal(result.quotedOwnId,'my-file');
    assert(!JSON.stringify(result).includes('do not export this quote'));
    assert.equal(Buffer.from(result.data,'base64').toString(),'test attachment');
    assert.equal(calls.filter(c=>c==='group-download').length,1);
});

test('a file recalled by its author or an admin before its download is never delivered',{timeout:10000},async t=>{
    const {until,calls,packets,watch,write,simulate,directory}=await run(t,true);
    watch([{jid,token,media:true}]);await directory();
    const sample=[42],fileSha256=[...createHash('sha256').update(Buffer.from(sample)).digest()];
    const file=id=>({key:{remoteJid:jid,id,participant:'33:2@lid',fromMe:false},messageTimestamp:1730000000,
        message:{imageMessage:{sample,fileLength:1,fileSha256}}});
    const recall=(id,participant,key)=>({key:{remoteJid:jid,id:'D-'+id+participant,participant,fromMe:false},messageTimestamp:1730000001,
        message:{protocolMessage:{type:0,key:{remoteJid:jid,id,...key}}}});
    // A member claiming someone else's file as their own changes nothing here.
    simulate({upsert:[file('OWN'),file('KEPT'),recall('OWN','33@lid',{fromMe:true}),recall('KEPT','12025550102@s.whatsapp.net',{fromMe:true})]});
    await until('flushed');
    await new Promise(resolve=>setTimeout(resolve,50));
    const changes=packets.filter(p=>p.state==='group-change');
    assert.deepEqual(changes.map(p=>[p.id,p.author,p.phone]).sort(),[['KEPT','12025550102@s.whatsapp.net',undefined],['OWN','33@lid','12025550101@s.whatsapp.net']]);
    for(const id of ['OWN','KEPT'])
        write({action:'group-media-fetch',allow:true,request:packets.find(p=>p.state==='group-media-offer' && p.id===id).request});
    assert.equal((await until('group-media')).id,'KEPT');
    assert.equal(packets.filter(p=>p.state==='group-media').length,1);
    assert.equal(calls.filter(c=>c==='group-download').length,1);
});

test('only verified room attachments can join a visible text read, preserving their original sender',{timeout:10000},async t=>{
    const {until,calls,packets,watch,write,simulate,directory}=await run(t,true);
    watch([{jid,token,media:true}]);await directory();
    const peer='12025550101@s.whatsapp.net',sample=[42],fileSha256=[...createHash('sha256').update(Buffer.from(sample)).digest()];
    const file=(id,participant=peer,extra={},hash=fileSha256)=>({
        key:{remoteJid:jid,id,participant,fromMe:false,...extra},messageTimestamp:1730000000,
        message:{imageMessage:{sample,fileLength:1,fileSha256:hash}}
    });
    const text={remoteJid:jid,id:'text',fromMe:false,participant:'12025550103@s.whatsapp.net'};
    simulate('group-files');await until('group-files-end');
    simulate({upsert:[
        {key:text,messageTimestamp:1730000001,message:{conversation:'text'}},
        file('pending'),file('rejected'),file('bad',peer,{},[0]),
        file('conflict'),file('conflict','12025550102@s.whatsapp.net'),
        file('changed'),file('changed',peer,{},Array(32).fill(2)),
        file('unverified'),file('unverified','38@lid',{participantAlt:peer})
    ]});await until('flushed');
    const approve=async(id,allow=true)=>{
        const offer=packets.find(p=>p.state==='group-media-offer' && p.id===id);
        write({action:'group-media-fetch',allow,request:offer.request});
        if(allow)assert.equal((await until('group-media','group-media-error')).state,id==='bad'?'group-media-error':'group-media');
    };
    await approve('rejected',false);
    for(const id of ['bad','conflict','changed','unverified'])await approve(id);
    let seq=0;
    const read=async(originalId,additionalIds=[])=>{
        write({action:'group-read',id:String(++seq).padStart(32,'0'),jid,token,originalId,additionalIds});
        return (await until('group-read-error','group-read')).state;
    };
    const once=packets.filter(p=>p.state==='group-text' && p.id==='once');
    assert.equal(once.length,1);
    assert.equal(once[0].body,viewOncePlaceholder);
    assert(!packets.some(p=>p.state==='group-media-offer' && p.id==='once'));
    for(const id of ['pending','rejected','bad','conflict','changed','unverified','A'])
        assert.equal(await read(id),'group-read-error',id);
    assert(!calls.includes('privacy-refresh'));
    await approve('A');
    assert.equal(await read('A',['text']),'group-read');
    const sent=calls.filter(s=>s.startsWith('read ')).map(s=>JSON.parse(s.slice(5)));
    assert.deepEqual(sent,[[{remoteJid:jid,id:'A',fromMe:false,participant:'33@lid'}],[text]]);
    assert.deepEqual(calls.filter(s=>s.startsWith('sync-chat ')),['sync-chat '+jid+' text']);
});

test('private sends dispatch at most once per ID, including uploads and uncertain results',{timeout:10000},async t=>{
    const {until,calls,write,simulate,packets}=await run(t,'private');
    const phone='+12025550101';
    write({action:'media-setting',enabled:true});
    write({action:'add',phone});
    const send={action:'send',phone,id:'A'.repeat(32),text:'drop'};
    write(send);write(send);
    assert.equal((await until('private-command-error')).dispatched,true);
    const file={action:'media-send',phone,id:'B'.repeat(32),kind:'document',name:'example.txt',
        mime:'text/plain',data:Buffer.from('fixture').toString('base64')};
    write(file);write(file);await until('private-uploaded');
    const later={...send,id:'C'.repeat(32),text:'delayed-send'};
    write(later);await until('pending-send');
    write(later);write(readBook);await until('desktop-book');
    simulate('proceed');await until('private-sent');
    write(later);write(readBook);await until('desktop-book');
    assert.deepEqual(calls.filter(c=>c==='send' || c==='send-file'),['send','send-file','send']);
    assert.deepEqual(packets.filter(p=>p.state==='private-command-error' || p.state==='private-sent' ||
        p.state==='private-uploaded').map(p=>p.id),[send.id,file.id,later.id]);
});

for(const scenario of ['removed','readded','expanded'])
test('a private send result belongs to the uninterrupted customer grant: '+scenario,{timeout:10000},async t=>{
    const {until,calls,write,simulate,packets}=await run(t,'private');
    const phone='+12025550101',other='+12025550102',id='B'.repeat(32);
    const grant=known=>write({action:'sync-settings',known,followCustomers:true});
    grant([phone]);write({action:'add',phone});
    write({action:'send',phone,id,text:'delayed-send'});await until('pending-send');
    if(scenario!=='expanded')grant([other]);
    if(scenario!=='removed')grant([phone,other]);
    write(readBook);await until('desktop-book');
    simulate('proceed');
    const result=await until('private-sent','private-command-error');
    if(scenario==='expanded')assert.equal(result.state,'private-sent');
    else assert.deepEqual([result.state,result.dispatched],['private-command-error',true]);
    if(scenario==='removed')assert(!packets.some(p=>p.state==='private-text' && p.key===id));
    assert.equal(calls.filter(c=>c==='send').length,1);
});

for(const mode of ['private',true])
test('an invalid SDK text response cannot confirm a desktop send: '+mode,{timeout:10000},async t=>{
    const {until,calls,packets,write,watch}=await run(t,mode);
    const phone='+12025550101',room=mode===true;
    if(room)watch([{jid,token}]);else write({action:'add',phone});
    let sequence=0;
    for(const text of ['changed-body','sdk-error','invalid-time']){
        const id=String(++sequence).repeat(32);
        write(room?{action:'group-send',jid,token,id,text}:{action:'send',phone,id,text});
        const error=room?'group-send-error':'private-command-error';
        const result=await until(error,room?'group-text':'private-sent');
        assert.deepEqual([result.state,result.dispatched],[error,true]);
    }
    assert(!packets.some(p=>p.state==='private-text' || p.state==='group-text'));
    assert.equal(calls.filter(c=>c==='send').length,3);
});

test('uncertain room sends forward one matching echo independently of the delivery receipt',{timeout:10000},async t=>{
    const {until,calls,packets,watch,send,directory,simulate}=await run(t,true);
    watch([{jid,token}]);await directory();
    const id='C'.repeat(32),key={remoteJid:jid,id,fromMe:true,participant:'4242:3@lid'};
    const echo={key,message:{conversation:'drop'},messageTimestamp:1730000001,status:2};
    const texts=()=>packets.filter(p=>p.state==='group-text');
    const flush=async event=>{simulate(event);await until('flushed');};
    send('C','drop');assert.equal((await until('group-send-error')).dispatched,true);
    await flush({ack:[{key,update:{status:2}}]});
    assert.deepEqual(packets.filter(p=>p.state==='desktop-ack').map(p=>[p.id,p.ack]),[[id,1]]);
    await flush({upsert:[
        {...echo,message:{conversation:'other'}},
        {...echo,messageTimestamp:1},
        {...echo,key:{...key,participantAlt:'12025550101@s.whatsapp.net'}},
        {...echo,key:{...key,remoteJidAlt:'987654321@g.us'}},
        {...echo,message:{extendedTextMessage:{text:'drop',contextInfo:{stanzaId:'other',quotedMessage:{conversation:'private quote'}}}}}
    ]});
    assert.deepEqual(texts(),[]);
    send('C','drop');
    await flush({type:'append',upsert:[echo,echo]});
    await flush({upsert:[echo,{...echo,key:{...key,id:'other-phone'}}]});
    await directory();
    assert.deepEqual(texts().map(p=>[p.id,p.body,p.outgoing,p.submitted,p.ack]),
        [[id,'drop',true,undefined,1],['other-phone','drop',true,undefined,1]]);
    assert.equal(texts()[0].token,token);
    assert(!JSON.stringify(packets).includes('@lid'));
    assert(!calls.includes('synthetic-echo-enabled'));
    assert.equal(calls.filter(c=>c==='send').length,1);
});

test('late room echoes carry only independent receipts for the same live grant',{timeout:10000},async t=>{
    const {until,watch,simulate,directory,send,packets}=await run(t,true,false,{clock:true});
    watch([{jid,token}]);await directory();
    const key=letter=>({remoteJid:jid,fromMe:true,id:letter.repeat(32)});
    const echo=letter=>({key:key(letter),messageTimestamp:1730000001,message:{conversation:'drop'},status:4});
    const flush=async event=>{simulate(event);await until('flushed');};
    for(const letter of ['A','B','C','D','E']){
        send(letter,'drop');await until('group-send-error');
    }
    // The desktop's ordinary early-receipt queue expires after 30 seconds.
    await flush({ack:[
        {key:key('A'),update:{status:2}},
        {key:key('B'),update:{status:0}},{key:key('B'),update:{status:2}},
        {key:key('C'),update:{status:2}},{key:key('D'),update:{status:2}},
        {key:{...key('E'),remoteJid:'987654321@g.us'},update:{status:2}}
    ]});
    await flush({membersRead:[{key:key('C'),receipt:{userJid:'12025550101@s.whatsapp.net',receiptTimestamp:1730000001}}]});
    await flush({ack:[{key:key('C'),update:{status:0}}]});
    simulate({advance:31000});await until('advanced');
    await flush({upsert:['A','B','C','E','A'].map(echo)});
    simulate({advance:14000});await until('advanced');
    await flush({upsert:[echo('D')]});
    const rows=packets.filter(p=>p.state==='group-text');
    assert.deepEqual(rows.map(p=>[p.id[0],p.ack]),[['A',1],['B',-1],['C',2],['E',undefined],['D',undefined]]);
    assert(rows.every(p=>!p.submitted && p.jid===jid && p.token===token));
    assert(!JSON.stringify(rows).includes('12025550101'));
});

test('room reconnect preserves replay guards without transferring prior ACKs or authorizations',{timeout:10000},async t=>{
    const {until,write,watch,simulate,directory,send,packets,calls}=await run(t,true);
    watch([{jid,token}]);await directory();
    const key=letter=>({remoteJid:jid,fromMe:true,id:letter.repeat(32)});
    const echo=(letter,body='drop')=>({key:key(letter),messageTimestamp:1730000001,message:{conversation:body},status:4});
    const flush=async event=>{simulate(event);await until('flushed');};
    for(const letter of ['A','B']){send(letter,'drop');await until('group-send-error');}
    await flush({ack:[{key:key('A'),update:{status:2}}]});
    simulate('reconnect');const next=await until('online');await directory();
    const fresh='b'.repeat(32);
    watch([{jid,token:fresh}]);await directory();
    await flush({ack:[{key:key('B'),update:{status:2}}]});
    await flush({upsert:[echo('A','mismatched'),echo('A'),echo('B'),echo('B'),echo('C','other device')]});
    for(const letter of ['A','B'])write({action:'group-send',jid,token:fresh,id:key(letter).id,text:'drop'});
    await directory();
    const rows=packets.filter(p=>p.state==='group-text');
    assert.deepEqual(rows.map(p=>[p.id[0],p.body,p.ack]),[['A','drop',undefined],['B','drop',1],['C','other device',1]]);
    assert(rows.every(p=>p.connectionId===next.connectionId && p.token===fresh && !p.submitted));
    assert.equal(calls.filter(c=>c==='send').length,2);
});

test('a revoked renewal neither imports an old ACK nor hides new phone traffic',{timeout:10000},async t=>{
    const {until,write,watch,simulate,directory,send,packets,calls}=await run(t,true);
    watch([{jid,token}]);await directory();
    send('A','drop');await until('group-send-error');
    const id='A'.repeat(32),key={remoteJid:jid,fromMe:true,id};
    simulate({ack:[{key,update:{status:2}}]});await until('flushed');
    simulate('reconnect');await until('online');await directory();
    watch([]);await directory();
    const fresh='c'.repeat(32);
    watch([{jid,token:fresh}]);await directory();
    simulate({upsert:[{key,messageTimestamp:1730000001,message:{conversation:'fresh phone message'}}]});
    await until('flushed');
    write({action:'group-send',jid,token:fresh,id,text:'drop'});await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text').map(p=>[p.token,p.body,p.ack]),
        [[fresh,'fresh phone message',undefined]]);
    assert.equal(calls.filter(c=>c==='send').length,1);
});

test('a malformed duplicate cannot mark an acknowledged in-flight send as not dispatched',{timeout:10000},async t=>{
    const {until,watch,simulate,directory,send,packets,calls}=await run(t,true);
    watch([{jid,token}]);await directory();
    send('A','delayed-send');await until('pending-send');
    const id='A'.repeat(32),key={remoteJid:jid,fromMe:true,id};
    simulate({ack:[{key,update:{status:2}}]});await until('flushed');
    send('A','');await directory();
    simulate('proceed');await until('group-text');await directory();
    assert.deepEqual(packets.filter(p=>p.id===id).map(p=>p.state),['desktop-ack','group-text']);
    assert.equal(calls.filter(c=>c==='send').length,1);
});

test('read traffic cannot evict an uncertain send or let a late echo confirm itself',{timeout:10000},async t=>{
    const {until,write,watch,simulate,directory,send,packets,calls}=await run(t,true);
    watch([{jid,token}]);await directory();
    send('A','drop');await until('group-send-error');
    simulate({roomBurst:1});await until('burst-end');await directory();
    for(let i=0;i<256;i++){
        write({action:'group-read',jid,token,id:String(i).padStart(32,'0'),originalId:'in-0'});
        assert.equal((await until('group-read','group-read-error')).state,'group-read');
    }
    const id='A'.repeat(32);
    simulate({upsert:[{key:{remoteJid:jid,fromMe:true,id},messageTimestamp:1730000000,
        message:{conversation:'drop'},status:3}]});
    await until('flushed');
    send('A','drop');await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text' && p.id===id).map(p=>p.ack),[undefined]);
    assert.equal(calls.filter(c=>c==='send').length,1);
});

test('an early room echo never confirms its own send and cannot cross a revoked grant',{timeout:10000},async t=>{
    const {until,calls,packets,watch,send,directory,simulate,write}=await run(t,true);
    watch([{jid,token}]);await directory();
    const echo=(id,text)=>({key:{remoteJid:jid,id:id.repeat(32),fromMe:true},
        message:{extendedTextMessage:{text}},messageTimestamp:1730000001,status:4});
    const flush=async(...upsert)=>{simulate({upsert});await until('flushed');};
    const texts=()=>packets.filter(p=>p.state==='group-text');
    send('A','delayed-drop');await until('pending-send');
    await flush(echo('A','delayed-drop'));
    assert.deepEqual(texts().map(p=>[p.id,p.submitted,p.ack]),[['A'.repeat(32),undefined,undefined]]);
    assert(!packets.some(p=>p.state==='desktop-ack'));
    simulate('proceed');assert.equal((await until('group-send-error')).dispatched,true);
    send('B','drop');assert.equal((await until('group-send-error')).dispatched,true);
    write({action:'group-send',id:'C'.repeat(32),jid,token,text:'drop',
        quote:{id:'IN',outgoing:false,sender:'+12025550101',text:'original'}});
    assert.equal((await until('group-send-error')).dispatched,true);
    await flush(echo('C','drop'));
    watch([]);await directory();watch([{jid,token}]);await directory();
    await flush(echo('B','drop'));
    send('B','drop');await directory();
    assert.equal(texts().length,1);
    assert.equal(calls.filter(c=>c==='send').length,3);
});

test('room submission timeout preserves late echo evidence without a second send',{timeout:10000},async t=>{
    const {until,calls,packets,watch,send,directory,simulate}=await run(t,true,false,{clock:true});
    watch([{jid,token}]);await directory();
    send('A','delayed-send');await until('pending-send');
    simulate({advance:45001});await until('advanced');
    simulate('proceed');await until('group-text');
    send('A','delayed-send');await directory();
    const rows=packets.filter(p=>p.state==='group-text');
    assert.deepEqual(rows.map(p=>[p.id,p.submitted,p.ack]),
        [['A'.repeat(32),true,undefined],['A'.repeat(32),undefined,undefined]]);
    assert.equal(calls.filter(c=>c==='send').length,1);
});

test('desktop seat waits for selection, rejects a revoked pending send, emits no member data and resets on reconnect',{timeout:15000},async t=>{
    const {until,identity,calls,packets,watch,send,directory,write,simulate}=await run(t,true);
    write({action:'groups-refresh',request:packets.at(-1).request});
    watch([{jid,token}]);
    send('A','delayed-send');await until('pending-send');
    watch([]);
    await directory();
    simulate('proceed');
    const refused=await until('group-send-error');
    assert.equal(refused.dispatched,true);
    assert(!packets.some(x=>x.state==='group-text'));
    send('F');
    assert.equal((await until('group-send-error')).dispatched,false);
    watch([{jid,token}]);
    send('B');send('B');
    assert.equal((await until('group-text')).submitted,true);
    send('C','drop');
    assert.equal((await until('group-send-error')).dispatched,true);
    simulate('pulse');
    await until('enabled');
    assert.equal(calls.filter(s=>s==='send').length,3);
    assert.equal(packets.filter(x=>x.state==='group-text' && x.outgoing).length,1);
    assert.deepEqual(packets.filter(x=>x.state==='group-text' && !x.outgoing).map(x=>x.author),
        ['12025550101@s.whatsapp.net','6789@lid']);
    assert(!calls.includes('member-query'));
    assert(!packets.some(x=>x.state==='member-event'));
    simulate('reconnect');
    assert.notEqual((await until('online')).connectionId,identity.connectionId);
    write({action:'watch-groups',connectionId:identity.connectionId,groups:[{jid,token}]});
    send('D');
    assert.equal((await until('group-send-error')).dispatched,false);
    simulate('pulse');
    await until('ignored');
    assert.equal(calls.filter(s=>s==='directory-query').length,2);
    simulate('dirty');
    await until('dirty-account_sync');
    assert(!calls.includes('dirty-groups') && !calls.includes('dirty-communities'));
});

test('a second group offline batch and receipts wait for the new grant without early acknowledgments',{timeout:10000},async t=>{
    const {until,calls,packets,watch,directory,simulate}=await run(t,true);
    watch([{jid,token}]);
    await directory();
    simulate('reconnect');const online=await until('online');
    simulate({roomBurst:200});await until('burst-end');
    assert(!calls.some(c=>c.startsWith('ignored-in-')));
    assert(!packets.some(p=>p.state==='group-text'||p.state==='desktop-ack'));
    await directory();
    const fresh='e'.repeat(32);
    watch([{jid,token:fresh}]);
    await directory();
    for(const [state,prefix] of [['group-text','in-'],['desktop-ack','out-']]){
        const rows=packets.filter(p=>p.state===state);
        assert.deepEqual(rows.map(r=>r.id),Array.from({length:200},(_,i)=>prefix+i));
        assert(rows.every(r=>r.token===fresh && r.connectionId===online.connectionId));
    }
});

test('overflow before group reauthorization does not acknowledge out-of-scope traffic',{timeout:10000},async t=>{
    const {until,calls,packets,watch,directory,simulate}=await run(t,true);
    watch([{jid,token}]);
    await directory();
    simulate('reconnect');await until('online');
    simulate({roomBurst:550});await until('retry-unacked');const fresh=await until('online');
    assert(!calls.some(c=>c.startsWith('ignored-in-')));
    assert(!packets.some(p=>p.state==='group-text'||p.state==='desktop-ack'));
    simulate({roomBurst:1});await until('burst-end');
    await directory();watch([{jid,token}]);
    await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text').map(r=>[r.id,r.connectionId]),[['in-0',fresh.connectionId]]);
});

test('reconnecting waits for the current group grant before draining the offline batch',{timeout:10000},async t=>{
    const {until,identity,calls,packets,watch,directory,write,simulate}=await run(t,true);
    watch([{jid,token}]);
    await directory();
    simulate('reconnect');
    const online=await until('online');
    simulate('backlog');await until('ignored-other');
    write({action:'watch-groups',connectionId:identity.connectionId,groups:[{jid,token}]});
    await directory();
    assert(!calls.includes('offline-request'));
    assert(!packets.some(p=>p.state==='group-text'));
    const fresh='c'.repeat(32);
    watch([{jid,token:fresh}]);
    await directory();
    const received=()=>packets.filter(p=>p.state==='group-text');
    assert.deepEqual(received().map(p=>[p.id,p.notify,p.token,p.connectionId]),
        ['early','live'].map(id=>[id,true,fresh,online.connectionId]));
    assert.deepEqual(packets.filter(p=>p.state==='desktop-ack').map(p=>[p.id,p.ack,p.token]),[['sent',1,fresh]]);
    simulate('reconnect');await until('online');
    simulate('backlog');await until('ignored-other');
    await directory();watch([]);await directory();
    assert.equal(calls.filter(s=>s==='offline-request').length,2);
    assert.equal(received().length,2);
});

test('group replies require a verified participant and a matching quote in the send result',{timeout:10000},async t=>{
    const {until,calls,write,simulate}=await run(t,true);
    write({action:'watch-groups',groups:[{jid,token}],sendFiles:true});
    const incoming={id:'IN',outgoing:false,sender:'+12025550101',text:'original'};
    const mine={...incoming,id:'SELF',outgoing:true,sender:'+12025550199'};
    let sequence=0;
    const send=(quote,text='reply',file)=>write({action:'group-send',id:String(++sequence).padStart(32,'0'),jid,token,text,file,quote});
    for(const quote of [incoming,mine]){
        send(quote);
        assert.equal((await until('group-text')).submitted,true);
    }
    for(const bad of [{outgoing:true},{sender:mine.sender},{sender:'1234@lid'},{id:'other@g.us'},{text:''}]){
        send({...incoming,...bad});
        assert.equal((await until('group-send-error')).dispatched,false);
    }
    send(incoming,'caption',{name:'file.txt'});
    assert.equal((await until('group-send-error')).dispatched,false);
    for(const text of ['wrong author','wrong room','missing']){
        send(incoming,text);
        assert.equal((await until('group-send-error')).dispatched,true);
    }
    assert.equal(calls.filter(c=>c==='send').length,5);
});

test('group reactions, edits and recalls carry their real author and reach only a current watch',{timeout:10000},async t=>{
    const {until,watch,simulate,packets,directory}=await run(t,true);
    const peer='12025550101@s.whatsapp.net',member='12025550102@s.whatsapp.net',at=1730000000;
    const make=(id,participant,message,fromMe=false,rest={})=>({key:{remoteJid:jid,id,participant,fromMe},messageTimestamp:at,message,...rest});
    const react=(id,participant,emoji,key,...rest)=>make(id,participant,{reactionMessage:{key:{remoteJid:jid,id:'TEXT',...key},text:emoji,senderTimestampMs:at*1000+5}},...rest);
    const revoke=(id,participant,key,...rest)=>make(id,participant,{protocolMessage:{type:0,key:{remoteJid:jid,id:'TEXT',...key}}},...rest);
    const edit=(id,participant,editedMessage,...rest)=>make(id,participant,{protocolMessage:{type:14,key:{remoteJid:jid,id:'TEXT',fromMe:true},
        editedMessage,timestampMs:(at+9)*1000+7}},...rest);
    const collect=async rows=>{
        const start=packets.length;
        simulate({upsert:rows});await until('flushed');
        return packets.slice(start).filter(row=>row.state.startsWith('group-'));
    };
    const change=react('R1',peer,'👍',{fromMe:true});
    assert.deepEqual(await collect([change]),[]);
    watch([{jid,token}]);await directory();
    const fields=rows=>rows.map(({state,connectionId,sourceIdentity,...row})=>{assert.equal(state,'group-change');return row;});
    assert.deepEqual(fields(await collect([change,react('R2',member,'',{fromMe:false,participant:peer}),react('R3',undefined,'🙏',{},true)])),[
        {jid,token,id:'TEXT',author:peer,outgoing:false,change:'react',emoji:'👍',at:at*1000+5},
        {jid,token,id:'TEXT',author:member,outgoing:false,change:'react',emoji:'',at:at*1000+5},
        {jid,token,id:'TEXT',author:'我',outgoing:true,change:'react',emoji:'🙏',at:at*1000+5}]);
    const wrapped=edit('E2','38:3@lid',{extendedTextMessage:{text:'second'}});
    wrapped.message={editedMessage:{message:wrapped.message}};
    assert.deepEqual(fields(await collect([edit('E1',member,{conversation:'first'}),wrapped])),[
        {jid,token,id:'TEXT',author:member,outgoing:false,change:'edit',body:'first',at:at+9},
        {jid,token,id:'TEXT',author:'38@lid',outgoing:false,change:'edit',body:'second',at:at+9}]);
    // The mock directory names only the owner and the first peer as admins.
    const recalls=await collect([revoke('D1',member,{fromMe:true}),revoke('D2',peer,{fromMe:false,participant:member}),
        revoke('D3',member,{fromMe:false,participant:peer}),revoke('D4','38@lid',{fromMe:false,participant:peer}),
        revoke('D5',undefined,{fromMe:false,participant:peer},true)]);
    assert.deepEqual(fields(recalls).map(row=>[row.author,row.outgoing,row.change,row.admin]).sort(),
        [[member,false,'revoke',undefined],[peer,false,'revoke',true],['我',true,'revoke',undefined]].sort());
    const timed=edit('X1',member,{extendedTextMessage:{text:'secret',contextInfo:{expiration:86400}}});
    const envelope=edit('X2',member,{conversation:'secret'});
    envelope.message={ephemeralMessage:{message:envelope.message}};
    assert.deepEqual(await collect([timed,envelope,edit('X3',member,{imageMessage:{caption:'caption'}}),edit('X4',member,{conversation:' '}),
        react('X5',member,'not one emoji',{}),react('X6',member,'👍',{remoteJid:'987654321@g.us'}),react('X7',member,'👍',{id:'bad id'}),
        react('TEXT',member,'👍',{}),make('X8',member,{protocolMessage:{type:3,key:{id:'TEXT'}}})]),[]);
    // The SDK folds a buffered edit into the original. Keep the current text, then mark it as edited.
    const folded=await collect([make('TEXT',member,{editedMessage:{message:{conversation:'latest'}}}),edit('E3',member,{conversation:'latest'})]);
    assert.deepEqual(folded.map(row=>[row.state,row.id,row.body]),[['group-text','TEXT','latest'],['group-change','TEXT','latest']]);
    watch([]);await directory();
    assert.deepEqual(await collect([change]),[]);
});

test('a pin for everyone reaches only its own conversation, live and from history',{timeout:10000},async t=>{
    const peer='12025550101@s.whatsapp.net',self='12025550199@s.whatsapp.net',at=1730000002,seconds=604800;
    const pin=(key,target,type=1)=>({key:{id:'PIN',fromMe:false,...key},messageTimestamp:at,message:{
        pinInChatMessage:{key:{id:'IN',...target},type,senderTimestampMs:at*1000+5},messageContextInfo:{messageAddOnDurationInSecs:seconds}}});
    const fields=packets=>packets.filter(row=>row.state==='desktop-pin').map(({state,connectionId,sourceIdentity,...row})=>row);
    {
        const {until,watch,simulate,packets,directory}=await run(t,true);
        const send=async rows=>{simulate({upsert:rows});await until('flushed');};
        const member=pin({remoteJid:jid,participant:'12025550102@s.whatsapp.net'},{remoteJid:jid,participant:peer});
        await send([member]);
        assert.deepEqual(fields(packets),[]);
        watch([{jid,token}]);await directory();
        await send([member,pin({remoteJid:jid,fromMe:true},{remoteJid:jid,participant:peer},2)]);
        assert.deepEqual(fields(packets),[
            {jid,token,id:'IN',outgoing:false,mine:false,identity:'12025550102@s.whatsapp.net',phone:'+12025550102',at:at*1000+5,seconds},
            {jid,token,id:'IN',outgoing:false,mine:true,at:at*1000+5,seconds:0}]);
        assert(!packets.some(row=>row.state==='group-text'));
        watch([]);await directory();
        await send([member]);
        assert.equal(fields(packets).length,2);
    }
    const {until,write,simulate,packets}=await run(t,'private');
    const send=async event=>{simulate(event);await until('flushed');};
    write(allPrivate);write(readBook);await until('desktop-book');
    await send({upsert:[pin({remoteJid:peer},{remoteJid:self})]});
    await send({syncType:3,messages:[pin({remoteJid:peer,fromMe:true},{remoteJid:peer},2),
        {key:{id:'OLD',remoteJid:peer,fromMe:false},messageTimestamp:at,message:{conversation:'pinned'},
            pinInChat:{type:1,senderTimestampMs:at*1000,messageAddOnContextInfo:{messageAddOnDurationInSecs:seconds}}}]});
    const phone='+12025550101';
    assert.deepEqual(fields(packets).sort((a,b)=>a.seconds-b.seconds || b.at-a.at),[{phone,id:'IN',outgoing:false,mine:true,at:at*1000+5,seconds:0},
        {phone,id:'IN',outgoing:true,mine:false,at:at*1000+5,seconds},{phone,id:'OLD',outgoing:false,at:at*1000,seconds}]);
    assert.deepEqual(archiveRows(packets).map(row=>row.key),['OLD']);
});

test('an outgoing group change names a verified original and is confirmed by the server only',{timeout:10000},async t=>{
    const {until,calls,watch,write,simulate,directory}=await run(t,true);
    watch([{jid,token}]);await directory();
    simulate({upsert:[{key:{remoteJid:jid,id:'IN',participant:'6789:4@lid',fromMe:false},message:{conversation:'hello'},messageTimestamp:1730000000}]});
    await until('group-text');
    let sequence=0;
    const send=fields=>{
        const id=String(++sequence).padStart(32,'0');
        write({action:'group-change',jid,token,id,originalId:'OWN',change:'edit',text:'next',outgoing:true,...fields});
        return id;
    };
    const own={remoteJid:jid,fromMe:true,id:'OWN'};
    for(const [fields,key] of [[{},own],[{change:'revoke',text:''},own],[{change:'react',text:'👍'},own],
        // The participant comes from the delivered message, not from the stored sender.
        [{change:'react',text:'🙏',originalId:'IN',outgoing:false,sender:'+12025550101'},{remoteJid:jid,fromMe:false,id:'IN',participant:'6789@lid'}],
        [{change:'react',text:'',originalId:'OLD',outgoing:false,sender:'+12025550101'},{remoteJid:jid,fromMe:false,id:'OLD',participant:'12025550101@s.whatsapp.net'}]]){
        const id=send(fields),result=await until('group-changed');
        assert.equal(result.id,id);assert.equal(result.outgoing,key.fromMe);assert(result.at>0);
        assert.deepEqual(JSON.parse(calls.findLast(call=>call.startsWith('room-change ')).slice(12)),key);
    }
    const before=calls.length;
    for(const bad of [{text:' '},{change:'revoke'},{change:'react',text:'words'},{change:'other'},{outgoing:false},{originalId:'a b'},
        {token:'b'.repeat(32)},{change:'react',text:'👍',outgoing:false,originalId:'OLD',sender:'nobody'}]){
        const id=send(bad),error=await until('group-send-error');
        assert.equal(error.id,id);assert.equal(error.dispatched,false);
    }
    assert(!calls.slice(before).some(call=>call.startsWith('room-change ')));
    for(const fields of [{text:'rejected'},{text:'timeout'},{change:'react',text:'😢'}]){
        send(fields);
        assert.equal((await until('group-send-error')).dispatched,true);
    }
});

test('a pin for everyone needs a phone length, a verified original and the right to pin in that group',{timeout:20000},async t=>{
    const group=await run(t,true),{until,calls,watch,write,simulate,directory}=group;
    watch([{jid,token}]);await directory();
    simulate({upsert:[{key:{remoteJid:jid,id:'IN',participant:'6789:4@lid',fromMe:false},message:{conversation:'hello'},messageTimestamp:1730000000}]});
    await until('group-text');
    let sequence=0;
    const send=fields=>{
        const id=String(++sequence).padStart(32,'0');
        write({action:'group-change',jid,token,id,originalId:'OWN',change:'pin',text:'604800',outgoing:true,...fields});
        return id;
    };
    const pins=()=>calls.filter(call=>call.startsWith('pin ')).map(call=>JSON.parse(call.slice(4)));
    const own={remoteJid:jid,fromMe:true,id:'OWN'};
    for(const [fields,packet] of [[{},[own,1,604800]],[{change:'unpin',text:''},[own,2,0]],
        [{text:'86400',originalId:'IN',outgoing:false,sender:'+12025550101'},[{remoteJid:jid,fromMe:false,id:'IN',participant:'6789@lid'},1,86400]]]){
        const id=send(fields),result=await until('group-changed','group-send-error');
        assert.deepEqual([result.state,result.id,result.change,result.text],['group-changed',id,fields.change??'pin',fields.text??'604800']);
        assert(result.at>1730000000000);
        assert.deepEqual(pins().at(-1),packet);
    }
    const count=pins().length,failed=async dispatched=>{
        const error=await until('group-send-error');
        assert.equal(error.dispatched,dispatched);
        return error.reason;
    };
    for(const bad of [{text:''},{text:'0'},{text:'60'},{text:'604800.0'},{change:'unpin',text:'604800'},{originalId:'a b'},{token:'b'.repeat(32)},
        {outgoing:false,originalId:'OLD',sender:'nobody'}]){send(bad);assert.equal(await failed(false),undefined);}
    assert.equal(pins().length,count);
    for(const originalId of ['REJECTED','ELSEWHERE','TIMEOUT','OTHER','LENGTH']){send({originalId});await failed(true);}
});

test('only an admin can pin in a locked group, and nothing is sent without that answer',async()=>{
    const {sendRoomChange}=await import('./room-changes.mjs');
    const sent=[],cmd=()=>({jid,id:'A'.repeat(32),originalId:'OWN',change:'pin',text:'86400',outgoing:true});
    const attempt=async(meta,valid=()=>true)=>{
        const command=cmd(),socket={groupMetadata:async()=>{if(!meta)throw Error('offline');return meta;},
            waitForMessage:async id=>({tag:'ack',attrs:{class:'message',id,from:jid}}),
            sendMessage:async(remoteJid,{pin:key,type,time},{messageId:id})=>{sent.push(id);return {key:{remoteJid,id,fromMe:true},
                message:{pinInChatMessage:{key,type,senderTimestampMs:Date.now()},messageContextInfo:{messageAddOnDurationInSecs:time}}};}};
        const result=await sendRoomChange(socket,command,undefined,()=>{},info=>info,valid).then(()=>'sent',()=>command.reason??'refused');
        return [result,sent.splice(0).length];
    };
    assert.deepEqual(await attempt({restrict:false,myRole:'member'}),['sent',1]);
    for(const myRole of ['owner','admin'])assert.deepEqual(await attempt({restrict:true,myRole}),['sent',1]);
    for(const meta of [{restrict:true,myRole:'member'},{restrict:null,myRole:''}])assert.deepEqual(await attempt(meta),['admin',0]);
    assert.deepEqual(await attempt(undefined),['refused',0]);
    assert.deepEqual(await attempt({restrict:false,myRole:'member'},()=>false),['refused',0]);
});

test('group attachments require a separate grant and allow one confirmed caption',{timeout:15000},async t=>{
    const {until,calls,packets,watch,write,simulate}=await run(t,true);
    const file={kind:'document',name:'example.txt',mime:'text/plain',data:Buffer.from('fixture').toString('base64')};
    const send=(id,text='')=>write({action:'group-send',id:id.repeat(32),jid,token,text,file});
    watch([{jid,token}]);
    send('A');
    assert.equal((await until('group-send-error')).dispatched,false);
    write({action:'watch-groups',groups:[{jid,token}],sendFiles:true});
    send('B','x'.repeat(1025));
    assert.equal((await until('group-send-error')).dispatched,false);
    send('E','说明');
    assert.equal((await until('group-text')).body,'[附件] example.txt\n说明');
    send('C');send('C');
    const response=await until('group-text');
    assert.equal(response.body,'[附件] example.txt');
    assert.equal(response.id,'C'.repeat(32));
    assert.equal(response.submitted,true);
    simulate('archive');
    await until('archived');
    send('D');
    const archived=await until('group-text','group-send-error');
    assert.equal(archived.id,'D'.repeat(32));
    assert.equal(archived.submitted,true);
    assert.deepEqual(calls.filter(s=>s.startsWith('send')),['send-file','send-file','send-file']);
    assert(!JSON.stringify(packets).includes(file.data));
});

test('one approved group can send attachments without opening the others',{timeout:10000},async t=>{
    const {until,calls,watch,write}=await run(t,true);
    const file={kind:'document',name:'example.txt',mime:'text/plain',data:Buffer.from('fixture').toString('base64')};
    const send=id=>write({action:'group-send',id:id.repeat(32),jid,token,text:'',file});
    watch([{jid,token,files:'true'}]);
    send('A');
    assert.equal((await until('group-send-error')).dispatched,false);
    watch([{jid,token,files:true}]);
    send('B');
    assert.equal((await until('group-text')).body,'[附件] example.txt');
    // The next selection replaces the grant.
    watch([{jid,token}]);
    send('C');
    assert.equal((await until('group-send-error')).dispatched,false);
    assert.deepEqual(calls.filter(s=>s.startsWith('send')),['send-file']);
});

test('monitor waits for a fresh watch before the first offline batch and restores the SDK listeners once',{timeout:10000},async t=>{
    const {until,watch,calls,packets,simulate,directory,identity}=await run(t,false,false,{preview:'monitor'});
    const count=event=>calls.filter(c=>c===event).length;
    const events=()=>packets.filter(p=>p.state==='member-event').map(p=>[p.jid,p.token,p.connectionId]);
    simulate('repeat-preview');await until('preview-end');
    assert.equal(count('offline-request'),0);
    watch([{jid,token}],false,true);await until('drained');
    assert.deepEqual(events(),[[jid,token,identity.connectionId]]);
    assert.equal(count('sdk-once'),1);
    simulate('repeat-preview');await until('drained');
    assert.equal(count('offline-request'),2);
    assert.equal(count('sdk-once'),1);
    assert.equal(events().length,1);
    simulate('reconnect');const online=await until('online');await directory();
    assert.equal(count('offline-request'),2);
    const next='b'.repeat(32);
    watch([{jid,token:next}],false,true);await until('drained');
    assert.equal(count('sdk-once'),2);
    assert.deepEqual(events(),[[jid,token,identity.connectionId],[jid,next,online.connectionId]]);
});

test('a directory-only monitor releases the preview on timeout without reading unapproved groups',{timeout:10000},async t=>{
    const {until,calls,watch,packets,simulate,directory}=await run(t,false,false,{preview:'monitor',clock:true});
    simulate({advance:44999});await until('advanced');
    assert(!calls.includes('offline-request'));
    simulate({advance:1});await until('drained');
    assert.equal(calls.filter(c=>c==='offline-request').length,1);
    assert(!packets.some(p=>p.state==='member-event'));
    watch([{jid,token}],false,true);await directory();
    assert(!packets.some(p=>p.state==='member-event'));
    simulate('pulse');await until('enabled');
    assert.deepEqual(packets.filter(p=>p.state==='member-event').map(p=>p.source),['join']);
});

test('a monitor close discards its pending preview and a new empty watch authorizes no members',{timeout:10000},async t=>{
    const {until,watch,calls,packets,simulate,directory}=await run(t,false,true,{preview:'monitor'});
    simulate('reconnect');await until('online');await directory();
    watch([]);await until('drained');
    assert.equal(calls.filter(c=>c==='offline-request').length,1);
    assert(!packets.some(p=>p.state==='member-event'));
});

test('desktop monitor has separate roster and change grants and never emits conversation content',{timeout:15000},async t=>{
    const {until,calls,packets,watch,directory,simulate}=await run(t,false);
    watch([{jid,token}],false,true);
    await directory();
    simulate('invalid');
    assert.equal((await until('member-error')).event,true);
    simulate('pulse');
    await until('enabled');
    assert(!calls.includes('member-query'));
    const next='f'.repeat(32);
    watch([{jid,token:next}],true,false);
    const roster=await until('roster');
    assert.equal(roster.token,next);
    assert.equal(roster.complete,true);
    assert.deepEqual(roster.people,[{identity:'12025550101@s.whatsapp.net',phone:'+12025550101',role:'admin'}]);
    await directory();
    simulate('pulse');
    await until('enabled');
    assert.equal(calls.filter(s=>s==='member-query').length,1);
    assert(!calls.includes('archive-query'));
    assert.deepEqual(packets.filter(x=>x.state==='member-event').map(x=>[x.token,x.phone]),[[token,'+12025550101']]);
    assert(!packets.some(x=>x.state==='group-speech'||x.state==='group-text'));
});

const profile={action:'group-profile',jid,token,request:'1'.repeat(32),
    identity:'12025550101@s.whatsapp.net',phone:'+12025550101',name:true,photo:true};

test('a bad participant cannot hide other changes and replays do not duplicate or revive group profiles',{timeout:10000},async t=>{
    const {write,until,simulate,packets,directory}=await run(t,false);
    write({action:'watch-groups',groups:[{jid,token}],events:true,profiles:true});await directory();
    const first={jid:profile.identity},second={jid:'12025550102@s.whatsapp.net'};
    const bad={jid:'12025550103@s.whatsapp.net',phone_number:'12025550104@s.whatsapp.net',notify:'争议姓名'};
    const fire=async(id,people,attrs={})=>{simulate({notice:{id,people,...attrs}});await until('notice-end');};
    const changes=()=>packets.filter(p=>p.state==='member-event').map(p=>[p.source,p.kind,p.phone]);
    await fire('mixed',[first,bad,second,first]);
    assert.deepEqual(changes(),[['mixed','进群','+12025550101'],['mixed','进群','+12025550102']]);
    assert.equal(packets.filter(p=>p.state==='member-error' && p.event).length,1);
    assert(!JSON.stringify(packets).includes('争议姓名'));
    await fire('leave',[first],{action:'remove',t:'1730000006'});
    await fire('mixed',[second,{...first,notify:'重发'}]);
    assert.equal(changes().length,3);
    write({...profile,photo:false});assert.equal((await until('group-profile')).result,'unavailable');
    await fire('older',[first],{t:'1730000002'});
    assert.deepEqual(changes().at(-1),['older','进群','+12025550101']);
    write({...profile,photo:false});assert.equal((await until('group-profile')).result,'unavailable');
    await fire('rejoin',[first],{t:'1730000010'});
    await fire('prior-leave',[first],{action:'remove',t:'1730000008'});
    write({...profile,photo:false});assert.equal((await until('group-profile')).result,'ok');
    assert.equal(changes().length,6);
    await fire('rejoin',[first],{action:'remove',t:'1730000010'});
    assert.equal(changes().length,6);
    assert.equal(packets.filter(p=>p.state==='member-error' && p.event).length,2);
    write({...profile,photo:false});assert.equal((await until('group-profile')).result,'unavailable');
});

test('a conflicting membership stanza quarantines only disputed identities and cannot authorize profiles',{timeout:10000},async t=>{
    const {write,until,simulate,packets,directory}=await run(t,false);
    const grant={action:'watch-groups',groups:[{jid,token}],events:true,profiles:true};
    write(grant);await directory();
    const member=jid=>({jid,phone_number:profile.identity,notify:'不可采用'});
    const safe={jid:'12025550102@s.whatsapp.net'};
    const fire=async people=>{simulate({notice:{id:'shared',people}});await until('notice-end');};
    await fire([member('33@lid'),safe,member('34@lid')]);
    const events=()=>packets.filter(p=>p.state==='member-event').map(p=>[p.token,p.identity]);
    assert.deepEqual(events(),[[token,safe.jid]]);
    assert(!JSON.stringify(packets).includes('不可采用'));
    write({...profile,identity:'33@lid',photo:false});assert.equal((await until('group-profile')).result,'unavailable');
    const fresh='d'.repeat(32);
    write({...grant,groups:[{jid,token:fresh}]});await directory();
    await fire([safe]);
    assert.deepEqual(events(),[[token,safe.jid],[fresh,safe.jid]]);
});

test('monitor profile requests require a current watch, grant and the exact roster identity',{timeout:10000},async t=>{
    const {write,until,packets,calls,simulate}=await run(t,false);
    const grant={action:'watch-groups',groups:[{jid,token}],members:true};
    write(grant);
    await until('roster');
    write(profile);
    assert.equal((await until('group-profile')).result,'unavailable');
    const next='e'.repeat(32);
    write({...grant,groups:[{jid,token:next}],profiles:true});
    const roster=await until('roster');
    assert(!roster.people[0].photo);
    const ask=async fields=>{
        write({...profile,token:next,...fields});
        return until('group-profile');
    };
    for(const fields of [{name:undefined},{photo:undefined},{phone:'+12025550102'},{identity:'33@lid'},{identity:'4242@lid',phone:'+12025550199'}])
        assert.equal((await ask(fields)).result,'unavailable');
    assert(!calls.includes('username-query') && !calls.includes('profile-query'));
    const card=await ask({});
    assert.equal(card.name,'Public user');
    assert.equal(card.data,Buffer.from('synthetic thumbnail').toString('base64'));
    assert.equal(card.result,'ok');
    assert.equal(card.token,next);
    assert(!JSON.stringify(packets).includes('pps.whatsapp.net'));
    simulate('contacts');await until('contacts-ready');
    const saved=await ask({photo:false});
    assert.equal(saved.name,'test');
    assert.equal(saved.data,'');
    simulate('label');await until('labels-ready');
    assert.equal((await ask({photo:false})).name,'Public name');
    assert.equal((await ask({photo:false,name:false})).name,'');
    assert.equal(calls.filter(c=>c==='username-query').length,1);
    assert.equal(calls.filter(c=>c==='profile-query').length,1);
    assert(!packets.some(p=>p.body || p.text || p.state==='group-speech' || p.state==='group-text'));
    simulate('leave');await until('left');
    assert.equal((await ask({})).result,'unavailable');
    assert(!packets.some(p=>p.state==='member-event'));
});

test('a missing name can be supplied once by the same active member, never after a conflict or revoke',{timeout:15000},async t=>{
    const {write,until,simulate,packets,directory}=await run(t,false);
    const names=()=>packets.filter(p=>p.state==='group-profile-name');
    simulate('no-label');await until('no-label');
    for(const [i,source] of ['label','contacts','conflict','leave','cancel','new-token','unwatch','no-request','photo-only'].entries()){
        const watch=String(i+1).repeat(32);
        const grant={action:'watch-groups',groups:[{jid,token:watch}],members:true,profiles:true};
        const command={...profile,token:watch,photo:false,name:source!=='photo-only'};
        const before=names().length;
        write(grant);await until('roster');
        if(source!=='no-request'){
            write(command);
            const response=await until('group-profile');
            assert.equal(response.result,'ok');
            assert.equal(response.name,'');
        }
        if(source==='conflict'){simulate('conflict');await until('conflict');}
        if(source==='leave'){simulate('leave');await until('left');}
        if(source==='cancel'){write({...command,cancel:true});await directory();}
        if(source==='unwatch'){write({...grant,groups:[]});await directory();}
        if(source==='new-token'){write({...grant,groups:[{jid,token}]});await until('roster');}
        if(source==='contacts'){simulate('contacts');await until('contacts-ready');}
        simulate('label');await until('labels-ready');
        simulate('label');await until('labels-ready');
        if(source==='contacts' || source==='label'){
            const row=names().at(-1);
            assert.equal(names().length,before+1);
            assert.equal(row.name,source==='contacts'?'test':'Public name');
            assert.equal(row.jid,jid);
            assert.equal(row.token,watch);
            assert.equal(row.identity,profile.identity);
            assert.equal(row.phone,profile.phone);
            assert(!('body' in row || 'text' in row || 'data' in row));
        }else assert.equal(names().length,before,source);
    }
});

test('join alone may authorize a profile, a cancellation or unwatch cannot deliver a late photo',{timeout:10000},async t=>{
    const {write,until,simulate,calls,packets,directory}=await run(t,false);
    write({action:'watch-groups',groups:[{jid,token}],events:true,profiles:true});
    await directory();
    write(profile);
    assert.equal((await until('group-profile')).result,'unavailable');
    simulate('pulse');await until('member-event');
    simulate('hold-photo');await until('held');
    for(const [i,stop] of [{...profile,cancel:true},{action:'watch-groups',groups:[]}].entries()){
        const request=String(i+3).repeat(32);
        write({...profile,request,name:false});
        await until('profile-query');
        write({...stop,request});
        await directory();
        simulate('proceed');simulate('pulse');await until(i?'ignored':'enabled');
        await directory();
        assert(!packets.some(p=>p.state==='group-profile' && p.request===request));
    }
    assert(!calls.some(c=>['member-query','profile-download','username-query'].includes(c)));
});

test('a delayed roster cannot reopen an alias departure and a conflict cancels an in-flight profile photo',{timeout:10000},async t=>{
    const {write,until,simulate,calls,packets,directory}=await run(t,false);
    const grant={action:'watch-groups',groups:[{jid,token}],members:true,events:true,profiles:true};
    simulate('delay-roster');await until('delayed');
    write(grant);await until('member-query');
    const fire=async notice=>{simulate({notice});await until('notice-end');};
    await fire({id:'left',action:'remove',people:[{jid:'33@lid',phone_number:profile.identity}]});
    simulate('proceed');await until('roster');
    write(profile);assert.equal((await until('group-profile')).result,'unavailable');
    assert(!calls.includes('profile-query'));
    await fire({id:'returned',t:'1730000009',people:[{jid:profile.identity}]});
    simulate('hold-photo');await until('held');
    const request='e'.repeat(32);
    write({...profile,request,name:false});await until('profile-query');
    await fire({id:'contradiction',t:'1730000010',people:[{jid:profile.identity,phone_number:'12025550102@s.whatsapp.net'}]});
    simulate('proceed');await directory();
    assert(!calls.includes('profile-download'));
    assert(!packets.some(p=>p.state==='group-profile' && p.request===request));
    write({...profile,request:'f'.repeat(32)});assert.equal((await until('group-profile')).result,'unavailable');
});

test('monitor actions require opt-in and a joined group, never repeat a send or expose group content',{timeout:15000},async t=>{
    const request={action:'monitor-action',jid,operation:'send',id:'B'.repeat(32),text:'fixture'};
    const readOnly=await run(t,false);
    readOnly.write(request);
    assert.equal((await readOnly.until('monitor-result')).dispatched,false);
    const {write,until,calls,packets}=await run(t,false,true);
    write({...request,jid:'987654321@g.us'});
    assert.equal((await until('monitor-result')).dispatched,false);
    write(request);
    assert.equal((await until('monitor-result')).ok,true);
    write(request);
    for(const [key,operation] of [['C','admins'],['D','all']]){
        write({...request,id:key.repeat(32),operation,text:''});
        assert.equal((await until('monitor-result')).ok,true);
    }
    write({...request,id:'E'.repeat(32),text:'drop'});
    const unknown=await until('monitor-result');
    assert(unknown.dispatched && !unknown.ok);
    assert.deepEqual(calls,['directory-query','send','announcement','group-metadata','not_announcement','group-metadata','send']);
    assert(!packets.some(row=>row.body || row.text || row.state==='group-text'));
});

test('revocation discards a pending roster and subsequent membership events',{timeout:15000},async t=>{
    const {until,packets,watch,simulate,directory}=await run(t,false);
    simulate('delay-roster');
    await until('delayed');
    watch([{jid,token}],true,true);
    await until('member-query');
    watch([]);
    await directory();
    simulate('proceed');
    simulate('pulse');
    await until('ignored');
    assert(!packets.some(x=>x.state==='roster' || x.state==='member-event'));
});

test('identity replacement after a room watch cannot reach sendMessage',{timeout:15000},async t=>{
    const {until,calls,watch,send,simulate,directory}=await run(t,true);
    watch([{jid,token}]);
    await directory();
    simulate('replace-owner');await until('replaced-owner');
    send('A');
    await until('session-error');
    assert(!calls.includes('send'));
});

const anchor={key:'seed',at:1730000000,outgoing:false,author:'12025550101@s.whatsapp.net'};
const request='b'.repeat(32);
const page={action:'desktop-history',request,jid,token,anchor};

test('group history requires the current grant and exact peer session, including archived rooms',{timeout:10000},async t=>{
    const {until,packets,watch,simulate,write,directory,calls}=await run(t,true);
    write(page);
    assert.equal((await until('desktop-history')).result,'unavailable');
    assert(!calls.includes('requested'));
    watch([{jid,token}]);
    await directory();
    write({...page,connectionId:'stale'});
    write({...page,token:'d'.repeat(32)});
    assert.equal((await until('desktop-history')).result,'unavailable');
    assert(!calls.includes('requested'));
    write(page);
    await until('scoped');
    simulate('history');
    const result=await until('desktop-history');
    assert.equal(result.request,request);
    assert.equal(result.token,token);
    assert.equal(result.jid,jid);
    assert.equal(result.result,'returned');
    assert.deepEqual(result.texts.map(m=>[m.id,m.body,m.author]),[['A','group',anchor.author],['E','same second',anchor.author]]);
    simulate('history');
    await until('ignored-history');
    assert.deepEqual(packets.filter(p=>p.state==='desktop-self-read').map(p=>[p.id,p.jid,p.token,p.outgoing]),
        [['A',jid,token,false],['E',jid,token,false]]);
    write({...page,request:'f'.repeat(32),anchor:{...anchor,key:'second'}});
    await until('scoped');
    watch([]);
    await directory();
    simulate('history');
    await until('ignored-history');
    watch([{jid,token}]);
    write({...page,request:'e'.repeat(32),anchor:{...anchor,key:'third'}});
    await until('scoped');
    simulate('archive');
    await until('archived');
    simulate('history');
    const archived=await until('desktop-history','ignored-history');
    assert.deepEqual(archived.texts,result.texts);
    assert.equal(packets.filter(p=>p.texts?.length).length,2);
    assert(!packets.some(p=>p.state==='group-text' || p.state==='private-text'));
});

test('desktop private history cancels immediately and never enters automatic account replay',{timeout:10000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const phone='+12025550101';
    const job={action:'desktop-history',request,phone,anchor};
    write(job);
    assert.equal((await until('desktop-history')).result,'unavailable');
    write({action:'sync-settings',directory:true,discover:true,automatic:true});
    write(job);
    await until('scoped');
    write({action:'desktop-history-cancel',request});
    write({...job,anchor:{...anchor,key:'another'},request:'f'.repeat(32)});
    await until('scoped');
    simulate('history');
    const result=await until('desktop-history');
    assert.equal(result.phone,phone);
    assert.equal(result.result,'returned');
    assert.deepEqual(result.texts.map(m=>m.id),['C','D','E']);
    simulate('history');
    await until('ignored-history');
    assert.deepEqual(packets.filter(p=>p.state==='desktop-self-read').map(p=>[p.id,p.phone,p.outgoing]),
        [['C',phone,false],['D',phone,false],['E',phone,false]]);
    assert(!packets.some(p=>p.state==='private-batch' || p.state==='private-text' || p.state==='group-text'));
});

test('only the active all-private grant exposes the in-memory address book',{timeout:10000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private');
    const ask={action:'desktop-book',request,offset:0};
    simulate('contacts');
    await until('contacts-ready');
    write(ask);
    assert.equal((await until('desktop-book')).result,'unavailable');
    write({action:'sync-settings',directory:true,discover:true,automatic:true});
    write(ask);
    assert.deepEqual((await until('desktop-book')).rows,[]);
    simulate('contacts');
    await until('contacts-ready');
    write(ask);
    const page=await until('desktop-book');
    assert.equal(page.request,request);
    assert.deepEqual(page.rows,[{phone:'+12025550101',uid:anchor.author,name:'test',pushname:''}]);
    write({action:'sync-settings',directory:false,discover:false});
    write(ask);
    assert.equal((await until('desktop-book')).result,'unavailable');
    assert(!calls.includes('requested') && !calls.includes('send'));
    assert(!packets.some(p=>p.state==='private-batch' || p.state==='group-text'));
});

const allPrivate={action:'sync-settings',directory:true,discover:true,automatic:true};
const readBook={action:'desktop-book',request,offset:0};
const archiveRows=packets=>packets.flatMap(p=>p.state==='private-text'?[p]:p.texts??[]);

const directPeer='12025550101@s.whatsapp.net';
const privateRow=(id,remoteJid=directPeer,remoteJidAlt)=>({
    key:{remoteJid,remoteJidAlt,id,fromMe:false},messageTimestamp:1730000000,message:{conversation:id}
});

test('a ringing private call is one dated line in the chat of its caller',{timeout:10000},async t=>{
    const {write,until,simulate,packets}=await run(t,'private');
    write(allPrivate);write(readBook);await until('desktop-book');
    const call={chatId:directPeer,from:directPeer,id:'CALL1',status:'offer',at:1730000000,isVideo:false,isGroup:false};
    simulate({calls:[call]});await until('flushed');
    simulate({calls:[{...call,id:'CALL2',isVideo:true}]});await until('flushed');
    // How it ended is not known here, and a group call carries the caller's own address.
    for(const other of [{status:'timeout'},{status:'terminate'},{status:'accept'},{status:'reject'},{status:'ringing'},
        {id:'CALL3',isGroup:true},{id:'CALL4',groupJid:jid},{id:'CALL5',chatId:jid},{id:'bad id'},{id:'CALL6',at:0}]){
        simulate({calls:[{...call,...other}]});await until('flushed');
    }
    assert.deepEqual(archiveRows(packets).map(x=>[x.key,x.body,x.outgoing,x.at]),[
        ['CALL1','[语音来电，请在手机上查看]',false,1730000000],['CALL2','[视频来电，请在手机上查看]',false,1730000000]]);
});

test('private device pipe never includes a restricted body or media descriptor',{timeout:10000},async t=>{
    const {write,until,simulate,packets}=await run(t,'private');
    write(allPrivate);write(readBook);await until('desktop-book');
    const secret='test-only-sensitive-content';
    simulate({upsert:[
        {...privateRow('timer'),ephemeralDuration:86400,message:{conversation:secret}},
        {...privateRow('once'),message:{viewOnceMessageV2Extension:{message:{audioMessage:{url:secret}}}}},
        {...privateRow('doc'),message:{documentWithCaptionMessage:{message:{documentMessage:{
            caption:secret,fileName:secret,fileLength:1,contextInfo:{expiration:86400}}}}}},
        {...privateRow('normal'),message:{extendedTextMessage:{text:'still visible',contextInfo:{
            quotedMessage:{extendedTextMessage:{text:secret,contextInfo:{expiration:86400}}}}}}}
    ]});
    await until('flushed');
    assert(!JSON.stringify(packets).includes(secret));
    assert(!packets.some(p=>p.state==='private-media-offer'));
    assert.deepEqual(archiveRows(packets).map(p=>[p.key,p.body]),[
        ['timer',ephemeralPlaceholder],['once',viewOncePlaceholder],
        ['doc',ephemeralPlaceholder],['normal','still visible']
    ]);
});

test('live, offline, merged and delayed incoming reads preserve the approved message id and account',{timeout:10000},async t=>{
    const {write,until,simulate,packets,identity}=await run(t,'private');
    const send=async event=>{simulate(event);await until('flushed');};
    const read=id=>({...privateRow(id),status:4});
    const ack=(id,peer=directPeer)=>({key:privateRow(id,peer).key,update:{status:4}});
    await send({ack:[ack('before')]});
    write(allPrivate);write(readBook);await until('desktop-book');
    await send({type:'append',upsert:[read('first'),privateRow('not-read'),{...read('unknown'),status:'4'}]});
    await send({syncType:3,messages:[read('earlier'),{...read('image'),message:{imageMessage:{fileLength:32}}}]});
    await send({syncType:3,peerDataRequestSessionId:'stale',messages:[read('stale')]});
    await send({ack:[ack('standard'),ack('late','38@lid'),ack('self','12025550199@s.whatsapp.net'),ack('group',jid)]});
    await send({alias:{lid:'38@lid',pn:'12025550102@s.whatsapp.net'}});
    const reads=packets.filter(p=>p.state==='desktop-self-read');
    assert.deepEqual(reads.map(p=>p.id).sort(),['earlier','first','late','standard']);
    for(const {id,...row} of reads)assert.deepEqual(row,{state:'desktop-self-read',phone:id==='late'?'+12025550102':'+12025550101',outgoing:false,
        sourceIdentity:identity.sourceIdentity,connectionId:identity.connectionId});
    for(const id of ['first','earlier'])assert(archiveRows(packets).some(row=>row.key===id && row.outgoing===false));
    assert(!packets.some(p=>p.state==='desktop-ack' || p.state==='private-read'));
});

test('a phone read arriving before the original survives explicit customer enrollment',{timeout:7000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private');
    const settings={action:'sync-settings',followCustomers:true,known:[]},phone='+12025550101';
    const grant=async fields=>{write({...settings,...fields});write(readBook);await until('desktop-book');};
    const send=async event=>{simulate(event);await until('flushed');};
    await grant({});
    const row=privateRow('early');
    await send({ack:[{key:row.key,update:{status:4}}]});
    const request=packets.find(p=>p.state==='customer-refresh').request;
    assert(!packets.some(p=>p.state==='desktop-self-read'));
    await grant({request,known:[phone]});
    await send({upsert:[row]});
    const reads=packets.filter(p=>p.state==='desktop-self-read');
    assert.deepEqual(reads.map(p=>[p.id,p.phone,p.outgoing]),[['early',phone,false]]);
    assert.equal(archiveRows(packets).filter(p=>p.key==='early').length,1);
    assert(!calls.some(s=>s.startsWith('read ') || s.startsWith('sync-chat ')));
});

for(const renewed of [false,true])test('a delayed phone read resolves after the original enrolled its customer, re-added: '+renewed,{timeout:7000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const phone='+12025550101',lid='38@lid';
    const grant=async(known,request)=>{
        write({action:'sync-settings',followCustomers:true,known,request});write(readBook);await until('desktop-book');
    };
    const send=async event=>{simulate(event);await until('flushed');};
    await grant([]);
    await send({ack:[{key:privateRow('early',lid).key,update:{status:4}}]});
    await send({upsert:[privateRow('early')]});
    await grant([phone],packets.find(p=>p.state==='customer-refresh').request);
    if(renewed){await grant([]);await grant([phone]);}
    await send({alias:{lid,pn:directPeer}});
    assert.equal(archiveRows(packets).filter(p=>p.key==='early').length,1);
    assert.deepEqual(packets.filter(p=>p.state==='desktop-self-read').map(p=>[p.id,p.phone]),renewed?[]:[['early',phone]]);
});

for(const direction of ['lid','pn'])for(const outcome of ['expanded','reenrolled','conflict']){
    test('a delayed phone read retains only continuous customer enrollment: '+direction+' '+outcome,{timeout:7000},async t=>{
        const {until,write,simulate,packets,calls}=await run(t,'private');
        const phone='+12025550101',other='+12025550102',lid='38@lid';
        const grant=async known=>{
            write({action:'sync-settings',followCustomers:true,known});write(readBook);await until('desktop-book');
        };
        const send=async event=>{simulate(event);await until('flushed');};
        await grant([phone]);
        const {key}=direction==='lid'?privateRow('early',lid,directPeer):privateRow('early',directPeer,lid);
        await send({ack:[{key,update:{status:4}}]});
        assert(!packets.some(p=>p.state==='desktop-self-read'));
        if(outcome==='reenrolled')await grant([other]);
        await grant([phone,other]);
        await send({alias:{lid,pn:outcome==='conflict'?'12025550102@s.whatsapp.net':directPeer}});
        await send({alias:{lid,pn:directPeer}});
        const reads=packets.filter(p=>p.state==='desktop-self-read');
        assert.deepEqual(reads.map(p=>[p.id,p.phone]),outcome==='expanded'?[['early',phone]]:[]);
        assert(!calls.some(s=>s.startsWith('read ') || s.startsWith('sync-chat ')));
    });
}

test('group read requires our receipt identity and never discloses the reader or changes the author',{timeout:10000},async t=>{
    const {until,packets,watch,simulate,identity,directory}=await run(t,true);
    watch([{jid,token}]);await directory();
    simulate('archive');await until('archived');
    const member='4242@lid',other=directPeer,read=userJid=>({userJid,readTimestamp:1730000001});
    const item=(id,userJid,participant=other)=>({...privateRow(id),key:{remoteJid:jid,id,participant,fromMe:false},
        userReceipt:userJid?[read(userJid)]:[],status:4});
    const raw=(id,type='read')=>({id,from:jid,recipient:other,participant:member,t:'1730000001',type});
    simulate({rawReceipts:[raw('ours'),raw('receipt','read-self'),raw('bad-source'),raw('sender','sender'),raw('different-actor')],
        upsert:[item('ours',member),item('other',other),item('status'),item('bad-source',member,member),
            item('no-frame',member),item('sender',member)],
        membersRead:[{key:item('receipt',null,member).key,receipt:read(member)},
            {key:item('different-actor').key,receipt:read(member)}]});
    await until('flushed');
    const reads=packets.filter(p=>p.state==='desktop-self-read');
    assert.deepEqual(reads.map(p=>p.id).sort(),['ours','receipt']);
    for(const {id,...row} of reads)assert.deepEqual(row,{state:'desktop-self-read',jid,token,outgoing:false,
        sourceIdentity:identity.sourceIdentity,connectionId:identity.connectionId});
    assert.equal(packets.find(p=>p.state==='group-text' && p.id==='ours').author,other);
    assert(!packets.some(p=>p.state==='desktop-ack'));
});

test('suppressing a submitted group echo preserves its independently proven member read',{timeout:7000},async t=>{
    const {until,packets,watch,simulate,send,directory,calls}=await run(t,true);
    watch([{jid,token}]);await directory();
    const id='B'.repeat(32),participant=directPeer,stamp=1730000002;
    send('B','submitted');await until('group-text');
    const echo={key:{remoteJid:jid,id,fromMe:true,participant:'4242:3@lid'},message:{conversation:'submitted'},
        messageTimestamp:1730000001,status:4,userReceipt:[{userJid:participant,readTimestamp:stamp}]};
    const raw={id,from:jid,participant,t:String(stamp)};
    for(const type of ['played','read','read']){
        simulate({rawReceipts:[{...raw,type}],upsert:[echo]});await until('flushed');
        assert.equal(packets.filter(p=>p.state==='desktop-ack').length,type==='played'?0:1);
    }
    const ack=packets.find(p=>p.state==='desktop-ack');
    assert.deepEqual([ack.jid,ack.token,ack.id,ack.outgoing,ack.ack],[jid,token,id,true,3]);
    assert(!JSON.stringify(ack).includes(participant));
    assert.equal(packets.filter(p=>p.state==='group-text').length,1);
    assert(!packets.some(p=>p.state==='desktop-self-read'));
    assert(!calls.some(s=>s.startsWith('read ') || s.startsWith('sync-chat ')));
});

test('a pending archive snapshot does not block an approved all-private history request or live messages',{timeout:5000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private',false,{archive:'pending'});
    const send=async event=>{simulate(event);await until('flushed');};
    write({...allPrivate,initialSync:true,includeArchived:true});
    await until('sync-attempt');
    await send({upsert:[privateRow('live'),privateRow('group',jid),privateRow('self','12025550199@s.whatsapp.net')]});
    simulate('archive-private');await until('archive-private');
    const unclassified='12025550103@s.whatsapp.net';
    await send({syncType:6,peerDataRequestSessionId:'session1',progress:100,
        chats:[{id:unclassified,name:'private contact name'}],messages:[
            privateRow('history',unclassified),privateRow('blocked-until-verified'),
            privateRow('history-group',jid),privateRow('history-self','39@lid')
        ]});
    assert.ok(packets.some(p=>p.state==='archive-limited'));
    assert.ok(!packets.some(p=>p.state==='archive-ready'));
    write(readBook);assert.equal((await until('desktop-book')).result,'unavailable');
    const contact={action:'desktop-contact',request,phone:'+12025550103',photo:false};
    write(contact);
    const hidden=await until('desktop-contact');
    assert.equal(hidden.result,'unavailable');
    assert.ok(!hidden.data && !hidden.name && !hidden.pushname);
    assert.ok(!JSON.stringify(packets).includes('private contact name'));
    assert.deepEqual(archiveRows(packets).map(p=>[p.key,!!p.notify]),[['live',true],['history',false]]);
    assert.ok(!archiveRows(packets).some(p=>p.archived));
    assert.deepEqual(packets.filter(p=>p.state==='private-sync').map(p=>p.result),['requested','received']);
    // Complete the snapshot after the short duplicate-request guard has expired.
    simulate('advance-clock');await until('advanced');
    simulate('proceed');await until('archive-ready');
    write(contact);assert.equal((await until('desktop-contact')).result,'ok');
    await send({upsert:[privateRow('after')]});
    const last=archiveRows(packets).at(-1);
    assert.equal(last.key,'after');
    assert.equal(last.archived,true);
    assert.ok(!calls.includes('invalid-sync-attempt'));
    assert.equal(calls.filter(x=>x==='sync-attempt').length,1);
});

test('a contact state is read only for the requested approved conversation and ends with its grant',{timeout:8000},async t=>{
    const {until,write,simulate,packets,calls,identity}=await run(t,'private');
    const states=()=>packets.filter(p=>p.state==='desktop-presence');
    const seen=async (id,row)=>{simulate({presence:{id,presences:{[id]:row}}});await until('flushed');};
    write({...allPrivate,initialSync:true,includeArchived:true});
    await until('private-archive');
    const phone='+12025550101',ask={action:'desktop-presence',request,phone,watch:true};
    write(ask);
    assert.equal((await until('desktop-presence')).result,'unnamed');
    assert(!calls.some(c=>c.startsWith('presence-') || c.startsWith('subscribe ')));
    simulate('named-owner');await until('named-owner');
    await seen(directPeer,{lastKnownPresence:'available'});
    assert.equal(states().length,1);
    const second='c'.repeat(32);
    write({...ask,request:second});await until('subscribe 33@lid');
    assert.deepEqual(calls.filter(c=>/^(presence-|subscribe )/.test(c)),['presence-available','subscribe '+directPeer,'subscribe 33@lid']);
    await seen('12025550102@s.whatsapp.net',{lastKnownPresence:'available'});
    await seen('33@lid',{lastKnownPresence:'composing'});
    await seen(directPeer,{lastKnownPresence:'unavailable',lastSeen:1730000000});
    assert.deepEqual(states().slice(1),[['composing'],['unavailable',1730000000]].map(([presence,lastSeen])=>({
        state:'desktop-presence',sourceIdentity:identity.sourceIdentity,connectionId:identity.connectionId,
        request:second,phone,result:'ok',presence,...(lastSeen && {lastSeen})})));
    write({action:'sync-settings',directory:false,discover:false,automatic:false});
    await seen(directPeer,{lastKnownPresence:'available'});
    assert.equal(states().length,3);
    await until('presence-unavailable');
});

test('only the typed number is looked up, once per request and never as a guess',{timeout:8000},async t=>{
    const {until,write,packets,calls,identity}=await run(t,'private');
    const ask=async (phone,fields)=>{
        write({action:'desktop-number',request,phone,...fields});
        const {state,sourceIdentity,connectionId,...reply}=await until('desktop-number');
        assert.deepEqual([sourceIdentity,connectionId,reply.request,reply.phone],[identity.sourceIdentity,identity.connectionId,request,phone]);
        return [reply.result,reply.registered,reply.number];
    };
    const queries=()=>calls.filter(c=>c.startsWith('number-query')).length;
    write({...allPrivate,initialSync:true,includeArchived:true});
    await until('private-archive');
    assert.deepEqual(await ask('+12025550120'),['ok',true,'+12025550120']);
    assert.deepEqual(await ask('+5511987650124'),['ok',true,'+551187650124']);
    assert.deepEqual(await ask('+12025550123'),['ok',false,'']);
    assert.equal(queries(),3);
    assert.deepEqual(await ask('+12025550121'),['unavailable',undefined,undefined]);
    assert.deepEqual(await ask('+12025550122'),['unavailable',undefined,undefined]);
    assert.equal(queries(),5);
    for(const phone of ['+12025550199','12025550120','+012025550120','+12025550120,+12025550126'])
        assert.equal((await ask(phone))[0],'unavailable');
    const count=packets.filter(p=>p.state==='desktop-number').length;
    write({action:'desktop-number',request:'short',phone:'+12025550120'});
    write({action:'desktop-number',request,phone:'+12025550120',connectionId:'d'.repeat(32)});
    write({action:'sync-settings',directory:false,discover:false,automatic:false});
    assert.equal((await ask('+12025550120'))[0],'unavailable');
    assert.equal(packets.filter(p=>p.state==='desktop-number').length,count+1);
    assert.equal(queries(),5);
});

test('group typing is read only for the requested watched room and ends with its watch',{timeout:10000},async t=>{
    const {until,packets,watch,simulate,identity,directory,write,calls}=await run(t,true);
    const states=()=>packets.filter(p=>p.state==='group-presence');
    const seen=async (id,who,lastKnownPresence)=>{simulate({presence:{id,presences:{[who]:{lastKnownPresence}}}});await until('flushed');};
    watch([{jid,token}]);await directory();
    simulate('named-owner');await until('named-owner');
    const ask={action:'group-presence',request,jid,token,watch:true};
    write({...ask,token:'e'.repeat(32)});
    write(ask);await until('subscribe '+jid);
    assert.deepEqual(calls.filter(c=>/^(presence-|subscribe )/.test(c)),['presence-available','subscribe '+jid]);
    await seen(jid,'34@lid','composing');
    await seen(jid,'12025550199@s.whatsapp.net','composing');
    await seen('987654321-1@g.us',directPeer,'composing');
    assert.deepEqual(states(),[{state:'group-presence',sourceIdentity:identity.sourceIdentity,connectionId:identity.connectionId,
        request,jid,token,result:'ok',identity:'34@lid',phone:'+12025550102',typing:'composing'}]);
    watch([]);await directory();
    await seen(jid,directPeer,'composing');
    assert.equal(states().length,1);
    await until('presence-unavailable');
});

test('phone archive state is published as a scoped snapshot and live deltas',{timeout:5000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const events=()=>packets.filter(p=>p.state==='private-archive');
    write({...allPrivate,initialSync:true,includeArchived:true});
    const initial=await until('private-archive');
    assert.equal(initial.snapshot,true);
    assert.deepEqual(initial.chats,[]);
    assert(initial.connectionId);
    simulate('archive-private');await until('archive-private');
    assert.deepEqual(events().at(-1).chats,[
        {phone:'+12025550101',archived:true},{phone:'+12025550102',archived:true}
    ]);
    assert.equal(events().at(-1).snapshot,false);
    simulate({chatHeaders:[{id:directPeer,archived:false}],update:true});await until('flushed');
    assert.deepEqual(events().at(-1).chats,[{phone:'+12025550101',archived:false}]);
    // A single-conversation grant must not publish another chat's state.
    write({action:'add',phone:'+12025550101',includeArchived:true});
    const scoped=await until('private-archive');
    assert.equal(scoped.snapshot,true);
    assert.deepEqual(scoped.chats,[]);
    const count=events().length;
    simulate({chatHeaders:[{id:'12025550102@s.whatsapp.net',archived:false}],update:true});
    await until('flushed');
    assert.equal(events().length,count);
    simulate({chatHeaders:[{id:directPeer,archived:true}],update:true});await until('flushed');
    assert.equal(events().length,count+1);
    assert.deepEqual(events().at(-1).chats,[{phone:'+12025550101',archived:true}]);
    // Withdrawing archive consent both clears the shown list and stops deltas.
    write({action:'add',phone:'+12025550101',includeArchived:false});
    const revoked=await until('private-archive');
    assert.equal(revoked.snapshot,true);
    assert.deepEqual(revoked.chats,[]);
    const stopped=events().length;
    simulate({chatHeaders:[{id:directPeer,archived:false}],update:true});
    await until('flushed');
    assert.equal(events().length,stopped);
});

test('phone pin and mute flags stay scoped to the authorized private grant',{timeout:5000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const events=()=>packets.filter(p=>p.state==='private-chat-flags');
    // Without archive consent the helper keeps the phone values but sends nothing.
    write(allPrivate);
    simulate({chatHeaders:[
        {id:directPeer,pinned:1730000000,muteEndTime:1730000000000},
        {id:'12025550102@s.whatsapp.net',pinned:1730000001}
    ],update:true});
    await until('flushed');
    assert.deepEqual(events(),[]);
    write({...allPrivate,includeArchived:true});
    const initial=await until('private-chat-flags');
    assert.deepEqual(initial.chats,[
        {phone:'+12025550101',pinned:true,muteUntil:1730000000},
        {phone:'+12025550102',pinned:true}
    ]);
    assert(initial.connectionId);
    // History chat headers use the same fields; absent fields are omitted.
    simulate({syncType:3,chats:[
        {id:'12025550103@s.whatsapp.net',pinned:1730000002},
        {id:'12025550104@s.whatsapp.net',muteEndTime:1730000004000}
    ],messages:[]});
    await until('flushed');
    assert.deepEqual(events().at(-1).chats,[
        {phone:'+12025550103',pinned:true},
        {phone:'+12025550104',muteUntil:1730000004}
    ]);
    // Only changed fields are repeated.
    simulate({chatHeaders:[{id:directPeer,pinned:null,muteEndTime:null}],update:true});await until('flushed');
    assert.deepEqual(events().at(-1).chats,[{phone:'+12025550101',pinned:false,muteUntil:0}]);
    // An unresolved LID waits for its mapping, then resolves to the phone.
    simulate({chatHeaders:[{id:'38@lid',muteEndTime:1730000000000}],update:true});await until('flushed');
    const beforeAlias=events().length;
    simulate({alias:{lid:'38@lid',pn:'12025550102@s.whatsapp.net'}});await until('flushed');
    assert.equal(events().length,beforeAlias+1);
    assert.deepEqual(events().at(-1).chats,[{phone:'+12025550102',muteUntil:1730000000}]);
    // A single-conversation grant republishes only that phone and ignores the other.
    write({action:'add',phone:'+12025550101',includeArchived:true});
    await until('private-archive');
    const scoped=await until('private-chat-flags');
    assert.deepEqual(scoped.chats,[{phone:'+12025550101',pinned:false,muteUntil:0}]);
    const count=events().length;
    simulate({chatHeaders:[{id:'12025550102@s.whatsapp.net',pinned:null,muteEndTime:null}],update:true});
    await until('flushed');
    assert.equal(events().length,count);
    simulate({chatHeaders:[{id:directPeer,pinned:1730000000,muteEndTime:-1}],update:true});await until('flushed');
    assert.equal(events().length,count+1);
    assert.deepEqual(events().at(-1).chats,[{phone:'+12025550101',pinned:true,muteUntil:-1}]);
    // Revoking archive consent stops flag publication.
    write({action:'add',phone:'+12025550101',includeArchived:false});
    const revoked=await until('private-archive');
    assert.equal(revoked.snapshot,true);
    assert.deepEqual(revoked.chats,[]);
    const stopped=events().length;
    simulate({chatHeaders:[{id:directPeer,pinned:null,muteEndTime:null}],update:true});
    await until('flushed');
    assert.equal(events().length,stopped);
});

test('failed archive lookup permits only approved CRM peers, receipts and replies on the current socket',{timeout:5000},async t=>{
    const {until,write,simulate,packets,calls,identity}=await run(t,'private',false,{archive:'failed'});
    const phone='+12025550101',other='12025550102@s.whatsapp.net';
    const scope={action:'sync-settings',known:[phone],followCustomers:true,includeArchived:true};
    const send=async event=>{simulate(event);await until('flushed');};
    const ack=(id,remoteJid)=>({key:{remoteJid,id,fromMe:true},update:{status:4}});
    const reply={action:'send',phone,id:'B'.repeat(32),text:'reply'};
    write(scope);await until('archive-limited');
    await send({upsert:[privateRow('live'),privateRow('mapped','33:2@lid'),
        privateRow('conflict','34@lid',directPeer),privateRow('bad-peer',directPeer,other),
        privateRow('group',jid),privateRow('own','12025550199@s.whatsapp.net')],
        ack:[ack('ok',directPeer),ack('mapped-ack','33@lid')]});
    assert.deepEqual(archiveRows(packets).map(p=>[p.key,p.phone]),[['live',phone],['mapped',phone]]);
    assert.deepEqual(packets.filter(p=>p.state==='desktop-ack').map(p=>p.id),['ok','mapped-ack']);
    write({action:'add',phone});
    write(reply);
    assert.equal((await until('private-sent')).id,reply.id);
    assert.ok(archiveRows(packets).some(p=>p.key===reply.id && p.outgoing && p.phone===phone));
    assert.ok(!packets.some(p=>p.archived));
    await send({upsert:[privateRow('outside',other)],ack:[ack('outside-ack',other)]});
    const check=packets.filter(p=>p.state==='customer-refresh').at(-1);
    assert.ok(check);
    write({action:'customer-checked',request:check.request});
    write({...scope,known:[]});write(readBook);await until('desktop-book');
    await send({upsert:[privateRow('excluded')]});
    write({...reply,id:'C'.repeat(32)});
    assert.equal((await until('private-command-error')).dispatched,false);
    assert.equal(calls.filter(x=>x==='send').length,1);
    assert.ok(!JSON.stringify(packets).includes('outside') && !JSON.stringify(packets).includes('excluded'));
    assert.ok(!calls.includes('requested') && !calls.includes('sync-attempt'));

    simulate('reconnect');await until('online');await until('archive-query');
    const start=packets.length;
    write({...scope,connectionId:identity.connectionId});write(readBook);await until('desktop-book');
    assert.ok(!packets.slice(start).some(p=>p.state==='archive-limited'));
    write({...scope,known:['+12025550102']});await until('archive-limited');
    await send({upsert:[privateRow('renewed',other),privateRow('expired-grant')]});
    assert.deepEqual(archiveRows(packets.slice(start)).map(p=>p.key),['renewed']);
    simulate('change');await until('session-error');
    assert.ok(!calls.includes('sync-attempt'));
});

test('a failed snapshot still blocks unclassified private data without archive consent',{timeout:5000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private',false,{archive:'failed'});
    write({...allPrivate,initialSync:true,includeArchived:false});
    write(readBook);await until('desktop-book');
    simulate({upsert:[privateRow('unknown')],from:directPeer,receipt:'hidden'});await until('flushed');
    assert.deepEqual(archiveRows(packets),[]);
    assert.ok(!packets.some(p=>['archive-ready','archive-limited','desktop-ack'].includes(p.state)));
    assert.ok(!calls.includes('sync-attempt'));
});

test('withdrawing archive consent on a CRM refresh stops unclassified messages until verification',{timeout:5000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private',false,{archive:'failed'});
    const scope={action:'sync-settings',known:['+12025550101'],followCustomers:true};
    write({...scope,includeArchived:true});await until('archive-limited');
    simulate({upsert:[privateRow('allowed')]});await until('flushed');
    write({...scope,includeArchived:false});write(readBook);await until('desktop-book');
    simulate({upsert:[privateRow('after-withdrawal')]});await until('flushed');
    assert.deepEqual(archiveRows(packets).map(p=>p.key),['allowed']);
    assert.equal(packets.filter(p=>p.state.startsWith('archive-')).at(-1).state,'archive-wait');
});

test('a late archive failure does not interrupt or broaden a single-number grant',{timeout:5000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private',false,{archive:'pending'});
    write({action:'add',phone:'+12025550101',includeArchived:true});
    await until('archive-limited');
    simulate('fail-archive');
    simulate({upsert:[privateRow('peer'),privateRow('outside','12025550102@s.whatsapp.net')]});
    await until('flushed');
    assert.deepEqual(archiveRows(packets).map(p=>p.key),['peer']);
    assert.ok(!packets.some(p=>p.state==='archive-wait' || p.state==='archive-ready'));
    assert.ok(!calls.includes('sync-attempt'));
});

for(const includeArchived of [true,false])test('a restored conversation can send after renewed approval with '+
    (includeArchived?'a pending archive lookup':'a verified non-archived peer'),{timeout:5000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private');
    const phone='+12025550101',grant={action:'add',phone,includeArchived};
    write(grant);write(readBook);await until('desktop-book');
    simulate('reconnect');await until('online');await until('archive-query');
    const start=packets.length;
    if(!includeArchived){simulate('proceed');await until('archive-ready');}
    write(readBook);await until('desktop-book');
    assert.ok(!packets.slice(start).some(p=>p.state==='private-history'));
    write(grant);
    if(includeArchived)await until('archive-limited');
    const id='E'.repeat(32);
    write({action:'send',phone,id,text:'after reconnect'});
    const response=await until('private-sent','private-command-error');
    assert.equal(response.state,'private-sent');
    assert.equal(response.id,id);
    assert.equal(calls.filter(x=>x==='send').length,1);
    assert.ok(!calls.includes('sync-attempt'));
});

test('phone echoes use the recipient for live, reconnect and history messages',{timeout:10000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const phone='+12025550101',peer='12025550101@s.whatsapp.net',other='12025550102@s.whatsapp.net';
    const me='12025550199:2@s.whatsapp.net',lid='33@lid';
    const echo=(id,remoteJid=lid,remoteJidAlt=me)=>({key:{id,remoteJid,remoteJidAlt,fromMe:true},
        messageTimestamp:1730000000,message:{conversation:id}});
    const send=async event=>{simulate(event);await until('flushed');};
    const grant=async settings=>{write(settings);write(readBook);await until('desktop-book');};
    await send({from:me,upsert:[echo('before')]});
    write({action:'media-setting',enabled:true});
    await grant({action:'sync-settings',known:[phone]});
    const image={...echo('photo'),message:{imageMessage:{caption:'phone',fileLength:32}}};
    await send({from:me,upsert:[echo('live',peer,'4242@lid'),echo('unknown',other),echo('conflict',lid,other)]});
    await send({from:'4242@lid',upsert:[echo('mapped'),image]});
    assert.deepEqual(packets.filter(p=>p.state==='private-media-offer').map(p=>[p.phone,p.outgoing]),[[phone,true]]);
    simulate('reconnect');
    await until('online');await until('archive-query');simulate('proceed');await until('archive-ready');
    await send({from:me,upsert:[echo('stale')]});
    await grant(allPrivate);
    const invalid=echo('owner-in-cache','39@lid');
    await send({from:'4242@lid',type:'append',upsert:[echo('offline'),invalid,echo('late','38:1@lid')]});
    assert(!archiveRows(packets).some(p=>p.key==='late'));
    await send({alias:{lid:'38@lid',pn:other}});
    await send({syncType:3,lidPnMappings:[{lid,pn:peer}],messages:[echo('history'),invalid]});
    assert.deepEqual(archiveRows(packets).map(p=>[p.key,p.phone,p.outgoing,!!p.notify]),[
        ['live',phone,true,true],['mapped',phone,true,true],['offline',phone,true,true],
        ['late','+12025550102',true,true],['history',phone,true,false]]);
});

test('customer-center scope follows enrollment and exclusion on the same connection',async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const phone='+12025550101',from='12025550101@s.whatsapp.net';
    for(const key of ['before','linked','excluded']){
        write({action:'sync-settings',known:key==='linked'?[phone]:[],followCustomers:true});
        write(readBook);
        assert.equal((await until('desktop-book')).result,'unavailable');
        simulate({from,upsert:[{key:{remoteJid:from,id:key,fromMe:false},messageTimestamp:1730000000,message:{conversation:key}}]});
        await until('flushed');
    }
    assert.deepEqual(archiveRows(packets).map(p=>p.key),['linked']);
});

test('a first customer message checks a stale list without blocking known peers or disclosing unknown contacts',{timeout:8000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private');
    const a='12025550101',b='12025550102',peer=a+'@s.whatsapp.net';
    const settings={action:'sync-settings',known:['+'+b],followCustomers:true};
    const text=(id,remoteJid=peer)=>({key:{remoteJid,id,fromMe:false},messageTimestamp:1730000000,message:{conversation:id}});
    const send=async (from,...upsert)=>{simulate({from,upsert});await until('flushed');};
    const barrier=async()=>{write(readBook);await until('desktop-book');};
    write({action:'media-setting',enabled:true});
    write(settings);await barrier();
    await send(peer,text('first'),text('existing',b+'@s.whatsapp.net'));
    await send(peer,{...text('file'),message:{imageMessage:{fileLength:32}}});
    simulate({from:peer,upsert:[],receipt:'early'});
    await until('flushed');
    const checks=packets.filter(p=>p.state==='customer-refresh');
    assert.equal(checks.length,1);
    const {request}=checks[0];
    assert.match(request,/^[a-f0-9-]{36}$/);
    assert(!JSON.stringify(checks).includes(a) && !JSON.stringify(checks).includes('first'));
    assert.deepEqual(archiveRows(packets).map(r=>r.key),['existing']);
    write({...settings,request,known:['+'+a,'+'+b]});await barrier();await send(peer);
    assert.deepEqual(archiveRows(packets).map(r=>r.key),['existing','first']);
    assert.equal(packets.filter(p=>p.state==='private-media-offer').length,1);
    assert.deepEqual(packets.filter(p=>p.state==='desktop-ack').map(p=>p.id),['early']);
    write(settings);await barrier();
    await send(peer,text('excluded'));
    const last=packets.filter(p=>p.state==='customer-refresh').at(-1);
    assert.notEqual(last.request,request);
    // The first check has already read its snapshot when another customer is created.
    const c='12025550103',late=c+'@s.whatsapp.net';
    await send(late,text('after-commit',late),text('next',late));
    write({action:'customer-checked',request:last.request});await barrier();await send(late);
    const retry=packets.filter(p=>p.state==='customer-refresh');
    write({...settings,request:retry.at(-1).request,known:['+'+a,'+'+c]});await barrier();await send(late);
    assert.deepEqual(archiveRows(packets).slice(-2).map(r=>r.key),['after-commit','next']);
    assert.equal(retry.length,3);
    assert(!archiveRows(packets).some(r=>r.key==='excluded'));
    assert(!calls.includes('sync-attempt') && !calls.includes('requested'));
});

for(const requestHistory of [true,false])test('registration negotiates history only on opt-in and waits for verified start: '+requestHistory,{timeout:5000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private',false,{preview:'register',requestHistory,archive:'failed'});
    assert(calls.includes(requestHistory?'negotiate-history':'no-history'));
    assert(!calls.includes('early-access') && !calls.includes('offline-request'));
    assert(!calls.includes('decoded-inline') && calls.includes('ignored-foreign'));
    assert.equal(calls.includes('ignored-inline'),!requestHistory);
    write({...allPrivate,connectionId:'stale',includeArchived:true});
    write(readBook);await until('desktop-book');
    assert.deepEqual(archiveRows(packets),[]);
    assert(!calls.includes('offline-request'));
    write({...allPrivate,includeArchived:true,initialSync:true});await until('drained');
    assert.deepEqual(archiveRows(packets).map(x=>x.key).sort(),[
        'initial',...requestHistory?['inline']:[],'offline-12025550101@s.whatsapp.net','offline-12025550103@s.whatsapp.net']);
    simulate({type:'notify',upsert:[privateRow('live','33@lid','12025550101:0@s.whatsapp.net')]});await until('flushed');
    assert.equal(archiveRows(packets).at(-1).key,'live');
    assert.equal(calls.filter(x=>x==='offline-request').length,1);
});

test('new pairing requests catch-up only after waiting for initial history',{timeout:5000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private',false,{preview:'register-empty',requestHistory:true,clock:true});
    write({...allPrivate,includeArchived:true,initialSync:true});await until('drained');
    simulate({advance:29999});await until('advanced');
    assert(!calls.includes('sync-attempt'));
    simulate({advance:1});await until('advanced');
    assert.equal(calls.filter(x=>x==='sync-attempt').length,1);
    simulate({syncType:6,peerDataRequestSessionId:'session1',messages:[privateRow('fallback')],progress:100});
    await until('flushed');
    assert.deepEqual(archiveRows(packets).map(row=>row.key),['fallback']);
});

for(const mode of ['expired','repaired','split'])
test('initial history with a missing number keeps catch-up available until resolved: '+mode,{timeout:5000},async t=>{
    const repaired=mode==='repaired';
    const {until,write,simulate,calls,packets}=await run(t,'private',false,{preview:'register-empty',requestHistory:true,clock:true});
    const send=async event=>{simulate(event);await until('flushed');};
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    const last=()=>packets.filter(p=>p.state==='private-sync').at(-1);
    write({...allPrivate,includeArchived:true,initialSync:true});await until('drained');
    if(mode==='split')await send({syncType:0,messages:[privateRow('early')]});
    await send({syncType:3,messages:[privateRow('known'),privateRow('missing','38:2@lid')]});
    const rows=()=>archiveRows(packets).filter(row=>row.key!=='early');
    assert.deepEqual(rows().map(row=>row.key),['known']);
    assert.notEqual(last()?.result,'received');
    if(repaired)await send({alias:{lid:'38@lid',pn:'12025550102@s.whatsapp.net'}});
    await advance(5000);
    if(!repaired)assert.equal(last()?.missingNumbers,true);
    await advance(25000);
    assert.equal(calls.filter(x=>x==='sync-attempt').length,repaired?0:1);
    if(!repaired)await send({syncType:6,peerDataRequestSessionId:'session1',progress:100,
        messages:[privateRow('missing','38@lid','12025550102@s.whatsapp.net')]});
    assert.equal(last().result,'received');
    assert.deepEqual(rows().map(row=>[row.key,row.phone]),[['known','+12025550101'],['missing','+12025550102']]);
});

test('a changed first-pairing grant must not unlock the pending history or contact access',{timeout:5000},async t=>{
    const {until,write,calls,packets}=await run(t,'private',false,{preview:'register',requestHistory:true});
    write({action:'add',phone:'+12025550101',includeArchived:true});await until('session-error');
    assert(!calls.includes('offline-request') && !calls.includes('decoded-inline'));
    assert.deepEqual(archiveRows(packets),[]);
});

for(const scope of ['known','single','all'])test('first private login holds the offline preview until '+scope+' approval',{timeout:5000},async t=>{
    const {until,write,simulate,calls,packets,identity}=await run(t,'private',false,{preview:true});
    const phone='+12025550101',peer=phone.slice(1)+'@s.whatsapp.net';
    assert.ok(!calls.includes('offline-request'));
    // A socket replacement before approval invalidates the preview and the original UI grant.
    simulate('reconnect');await until('online');await until('archive-query');
    simulate('proceed');await until('archive-ready');
    write({...allPrivate,connectionId:identity.connectionId});
    write({action:'media-setting',enabled:true});
    write(readBook);await until('desktop-book');
    assert.ok(!calls.includes('offline-request'));
    assert.deepEqual(archiveRows(packets),[]);
    const grant=scope==='all'?allPrivate:scope==='single'?{action:'add',phone}:{action:'sync-settings',known:[phone]};
    write(grant);await until('drained');
    assert.equal(calls.filter(x=>x==='offline-request').length,1);
    const rows=archiveRows(packets).map(x=>x.key).sort();
    assert.deepEqual(rows,scope==='all'?['initial','offline-'+peer,'offline-12025550103@s.whatsapp.net']:['offline-'+peer]);
});

test('first private login checks the archive again when the phone sends its app-state key',{timeout:5000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private',false,{preview:'key'});
    write({...allPrivate,initialSync:true});
    await until('drained');
    assert.equal(calls.filter(x=>x==='archive-query').length,2);
    assert.deepEqual(archiveRows(packets),[]);
    simulate('proceed');await until('archive-ready');
    await until('private-batch');
    simulate({upsert:[]});await until('flushed');
    assert.deepEqual(archiveRows(packets).map(x=>x.key).sort(),[
        'initial','offline-12025550101@s.whatsapp.net','offline-12025550103@s.whatsapp.net']);
});

test('private reconnect keeps a burst larger than the customer check limit until reauthorization',{timeout:10000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private');
    const grant=async()=>{write(allPrivate);write(readBook);await until('desktop-book');};
    await grant();
    simulate('reconnect');const online=await until('online');await until('archive-query');
    simulate('proceed');await until('archive-ready');
    simulate({privateBurst:240});await until('burst-end');
    assert.deepEqual(archiveRows(packets),[]);
    assert(!calls.includes('offline-request'));
    await grant();
    simulate({upsert:[]});await until('flushed');
    const rows=packets.filter(p=>p.state==='private-text');
    assert.equal(rows.length,240);
    assert.deepEqual(rows.map(p=>p.key),Array.from({length:240},(_,i)=>'in-'+i));
    assert(rows.every(p=>p.connectionId===online.connectionId && p.notify));
});

test('private reconnect refuses overflow and rechecks the renewed roster before decoding',{timeout:10000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private');
    const grant=async phone=>{
        write({action:'sync-settings',known:[phone]});
        write(readBook);await until('desktop-book');
    };
    await grant('+12025550101');
    simulate('reconnect');await until('online');await until('archive-query');
    simulate('proceed');await until('archive-ready');
    simulate({privateBurst:1100});await until('retry-unacked');await until('online');await until('archive-query');
    simulate('proceed');await until('archive-ready');
    simulate({privateBurst:2});await until('burst-end');
    assert(!calls.includes('offline-request'));
    assert(!calls.some(s=>s.startsWith('ignored-in-')));
    await grant('+12025550102');
    assert.deepEqual(calls.filter(s=>s.startsWith('ignored-in-')),['ignored-in-0','ignored-in-1']);
    assert.deepEqual(archiveRows(packets),[]);
});

for(const scope of ['known','customers','single','all'])test('private reconnect renews '+scope+' before append and notify',{timeout:10000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private');
    const phone='+12025550101',from=phone.slice(1)+'@s.whatsapp.net';
    const grant=async settings=>{write(settings);write(readBook);await until('desktop-book');};
    const settings=scope==='all'?allPrivate:scope==='single'?{action:'add',phone}:
        {action:'sync-settings',known:[phone],followCustomers:scope==='customers'};
    await grant(settings);
    simulate('reconnect');
    await until('online');await until('archive-query');
    simulate('backlog');await until('ignored-other');
    assert(!calls.includes('offline-request'));
    for(const type of ['append','notify']){
        const remoteJid=type==='append'?'33@lid':from;
        simulate({from:remoteJid,type,upsert:[{key:{remoteJid,id:type,fromMe:false},messageTimestamp:1730000000,message:{conversation:type}}]});
        await until('flushed');
    }
    simulate({from,upsert:[],receipt:'early',ack:[{key:{remoteJid:from,id:'notify',fromMe:false},update:{status:4}}]});
    await until('flushed');
    assert(!packets.some(p=>p.state==='desktop-ack'));
    assert(!packets.some(p=>p.state==='desktop-self-read'));
    assert.deepEqual(archiveRows(packets),[]);
    simulate('proceed');await until('archive-ready');
    write(settings);
    await until('offline-request');
    write(readBook);await until('desktop-book');
    simulate({upsert:[]});await until('flushed');
    assert.deepEqual(packets.filter(p=>p.state==='desktop-ack').map(p=>p.id),['early']);
    assert.deepEqual(archiveRows(packets).map(r=>r.key).sort(),['append','notify']);
    assert.deepEqual(packets.filter(p=>p.state==='desktop-self-read').map(p=>[p.id,p.phone]),[['notify',phone]]);
});

test('desktop portrait capture works for approved known numbers without an all-private grant',{timeout:10000},async t=>{
    const {until,write,calls}=await run(t,'private');
    const ask={action:'desktop-contact',request,phone:'+12025550101',photo:true,thumbnail:true,capture:true};
    write({action:'sync-settings',directory:false,discover:false,automatic:false,known:[ask.phone]});
    write(ask);
    assert.equal((await until('desktop-contact')).result,'unavailable');
    write({action:'media-setting',enabled:true});
    write({...ask,phone:'+12025550102'});
    assert.equal((await until('desktop-contact')).result,'unavailable');
    write(ask);
    const result=await until('desktop-contact');
    assert.ok(result.capture && result.thumbnail && result.result==='ok');
    assert.equal(result.data,Buffer.from('synthetic thumbnail').toString('base64'));
    assert.equal(calls.filter(c=>c==='profile-download').length,1);
    assert(!calls.includes('requested') && !calls.includes('send'));
});

test('known-only desktop private uses one fixed grant, no auto-history, directory, or unknown contacts',{timeout:15000},async t=>{
    const {until,write,simulate,packets,calls,identity}=await run(t,'private');
    const phone='+12025550101',other='+12025550102',third='+12025550103';
    const known=[phone,third,...Array.from({length:9998},(_,i)=>'+'+(13000000000+i))];
    const snapshot={action:'sync-settings',directory:false,discover:false,automatic:false,known,includeArchived:true};
    write({action:'media-setting',enabled:true});
    write(snapshot);
    write({...snapshot,known:[other],followCustomers:true});
    write(allPrivate);
    write(readBook);
    assert.equal((await until('desktop-book')).result,'unavailable');
    simulate('known-private');await until('known-end');
    assert.deepEqual(archiveRows(packets).map(x=>[x.phone,x.key]),[[phone,'first'],[third,'third'],[phone,'mapped']]);
    assert.deepEqual(packets.filter(x=>x.state==='desktop-ack').map(x=>x.phone),[phone,phone]);
    assert.deepEqual(packets.filter(x=>x.state==='private-media-offer').map(x=>x.phone),[phone]);
    assert(!packets.some(x=>x.state==='private-history'));
    write({action:'desktop-contact',request,phone:other,photo:false});
    assert.equal((await until('desktop-contact')).result,'unavailable');
    const job={action:'desktop-history',request,phone:other,anchor};
    write(job);
    assert.equal((await until('desktop-history')).result,'unavailable');
    for(const action of ['add','send','media-send']){
        write({action,phone:other,id:'F'.repeat(32),text:'blocked'});
        assert.equal((await until('private-command-error')).dispatched,false);
    }
    assert(!calls.includes('send') && !calls.includes('requested'));
    write({action:'add',phone});
    write({action:'send',phone,id:'A'.repeat(32),text:'allowed'});
    await until('private-sent');
    assert.equal(calls.filter(x=>x==='send').length,1);
    write({...job,phone});
    await until('scoped');
    simulate('history');
    const result=await until('desktop-history');
    assert.equal(result.result,'returned');
    assert.deepEqual(result.texts.map(x=>x.id),['C','D','E']);
    simulate('archive-private');await until('archive-private');
    const before=packets.length;
    simulate('mixed-private');await until('mixed-end');
    assert.deepEqual(archiveRows(packets.slice(before)).map(x=>[x.phone,x.key,x.archived]),[[phone,'now',true]]);
    assert.deepEqual(packets.slice(before).filter(x=>x.state==='private-media-offer').map(x=>[x.phone,x.archived]),[[phone,true]]);
    assert.equal(calls.filter(x=>x==='requested').length,1);
    assert(!calls.includes('sync-attempt') && !packets.some(x=>x.state==='private-batch'));
    simulate('reconnect');
    await until('online');await until('archive-query');simulate('proceed');await until('archive-ready');
    const reconnect=packets.length;
    write({...snapshot,connectionId:identity.connectionId});
    write({action:'add',phone,connectionId:identity.connectionId});
    write(readBook);await until('desktop-book');
    simulate('mixed-private');await until('mixed-end');
    assert.deepEqual(archiveRows(packets.slice(reconnect)),[]);
    write(snapshot);await until('private-text');
    write(readBook);await until('desktop-book');
    assert.deepEqual(archiveRows(packets.slice(reconnect)).map(x=>[x.phone,x.key]),[[phone,'now']]);
});

test('archived private conversations isolate media, text, stale sockets and other grants',{timeout:15000},async t=>{
    const {until,write,simulate,packets,calls,identity}=await run(t,'private');
    simulate('archive-private');await until('archive-private');
    write({action:'media-setting',enabled:true});
    write(allPrivate);write(readBook);await until('desktop-book');
    simulate('mixed-private');await until('mixed-end');
    assert.deepEqual(archiveRows(packets),[]);
    write({...allPrivate,includeArchived:true});write(readBook);await until('desktop-book');
    simulate('mixed-private');await until('mixed-end');
    const rows=archiveRows(packets);
    assert.deepEqual(rows.map(r=>r.key).sort(),['now','previous','previousSecond','second']);
    assert.ok(rows.every(r=>r.archived===true));
    assert.ok(rows.find(r=>r.key==='now').notify);
    assert.ok(rows.find(r=>r.key==='previousSecond').outgoing);
    assert.ok(!packets.some(p=>p.people?.length || p.state==='private-history'));
    assert.deepEqual(packets.filter(p=>p.state==='private-media-offer').map(p=>[p.key,p.archived]),[['attachment',true]]);
    write(readBook);
    assert.deepEqual((await until('desktop-book')).rows,[]);
    const phone='+12025550101';
    write({action:'add',phone});
    write({action:'read',phone,id:'b'.repeat(32),ids:['now']});
    assert.equal((await until('private-command-error')).dispatched,false);
    write({action:'send',phone,id:'a'.repeat(32),text:'test'});
    assert.equal((await until('private-command-error')).dispatched,false);
    assert.ok(!calls.includes('send'));
    // Delay the actual targets. A known phone beside a pending alias may
    // finish immediately while the original archive grant is still valid.
    const delayed={key:{remoteJid:'67@lid',id:'delayed',fromMe:false},message:{conversation:'fixture'},messageTimestamp:1730000000};
    const edit={...delayed,message:{editedMessage:{message:{conversation:'revised'}}}};
    simulate({syncType:3,messages:[delayed,edit]});
    await until('waiting-lid');await until('flushed');
    write(allPrivate);write({...allPrivate,includeArchived:true});write(readBook);await until('desktop-book');
    simulate('proceed');simulate({alias:{lid:'67@lid',pn:anchor.author}});await until('flushed');
    assert.equal(archiveRows(packets).length,4);
    assert.ok(!packets.some(p=>p.state==='desktop-change'));
    simulate({syncType:3,messages:[{...edit,key:{...edit.key,remoteJid:anchor.author}}]});await until('flushed');
    assert.deepEqual(packets.filter(p=>p.state==='desktop-change').map(p=>[p.id,p.archived]),[['delayed',true]]);
    simulate('reconnect');await until('online');await until('archive-query');
    simulate('proceed');await until('archive-ready');
    simulate('archive-private');await until('archive-private');
    write({...allPrivate,includeArchived:true,connectionId:identity.connectionId});
    write(readBook);await until('desktop-book');
    simulate('mixed-private');await until('mixed-end');
    assert.equal(archiveRows(packets).length,4);
});

test('verified archive scope enables a scoped reply and history page, not other peers',{timeout:10000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private');
    const phone='+12025550101';
    simulate('archive-private');await until('archive-private');
    write({action:'add',phone});
    const send={action:'send',phone,id:'A'.repeat(32),text:'reply'};
    write(send);
    assert.equal((await until('private-command-error')).dispatched,false);
    write({action:'add',phone,includeArchived:true});
    write({...send,phone:'+12025550102'});
    assert.equal((await until('private-command-error')).dispatched,false);
    write(send);
    assert.equal((await until('private-sent')).id,send.id);
    assert.equal(calls.filter(x=>x==='send').length,1);
    assert.ok(packets.some(p=>p.state==='private-text' && p.key===send.id && p.archived && p.outgoing));
    write({action:'desktop-history',request,phone,anchor});
    await until('scoped');
    simulate('history');
    const page=await until('desktop-history');
    assert.equal(page.archived,true);
    assert.deepEqual(page.texts.map(m=>m.id),['C','D','E']);
});

test('one archived private conversation only admits text for its selected number',{timeout:10000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private');
    simulate('archive-private');await until('archive-private');
    write({action:'add',phone:'+12025550101',includeArchived:true});
    write(readBook);await until('desktop-book');
    simulate('mixed-private');await until('mixed-end');
    assert.deepEqual(archiveRows(packets).map(r=>[r.key,r.archived]),[['now',true]]);
    assert.ok(!calls.includes('requested') && !calls.includes('sync-attempt'));
    assert.ok(!packets.some(p=>p.state==='private-media-offer'));
});

test('first approved desktop login requests history without waiting for bootstrap',{timeout:5000},async t=>{
    const {until,write,calls,simulate}=await run(t,'private');
    assert.ok(!calls.includes('sync-attempt'));
    write({...allPrivate,initialSync:true});
    assert.equal((await until('private-sync')).result,'requested');
    await until('sync-attempt');
    simulate({syncType:6,progress:100,peerDataRequestSessionId:'session1'});
    assert.equal((await until('private-sync')).result,'empty');
    simulate('advance-clock');await until('advanced');
    write({...allPrivate,initialSync:true});
    assert.equal((await until('private-sync')).result,'recent');
    write(readBook);await until('desktop-book');
    assert.equal(calls.filter(x=>x==='sync-attempt').length,1);
});

test('directory-only and filtered pages leave the request pending until its own final page',{timeout:5000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const peer='12025550101@s.whatsapp.net';
    const message=(id,remoteJid=peer)=>({key:{remoteJid,id,fromMe:false},messageTimestamp:1730000000,
        message:{conversation:id}});
    const updates=()=>packets.filter(p=>p.state==='private-sync').map(p=>p.result);
    const page=async event=>{simulate(event);await until('flushed');};
    simulate('fail-directory');await until('fail-directory');
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    await page({syncType:3,chats:[{id:peer}],progress:100});
    assert.deepEqual(packets.filter(p=>p.state==='private-directory').flatMap(p=>p.chats),[{phone:'+12025550101',at:0}]);
    assert(!packets.some(p=>p.state==='private-batch'));
    const first={syncType:6,peerDataRequestSessionId:'session1'};
    await page({...first,progress:50,messages:[message('room',jid)]});
    await page({upsert:[message('live')]});
    assert.deepEqual(updates(),['requested']);
    assert.deepEqual(archiveRows(packets).map(r=>[r.key,r.notify]),[['live',true]]);
    await page({...first,progress:100,chats:[{id:peer}],messages:[
        message('another-room',jid),{...message('unapproved'),message:{imageMessage:{fileLength:32}}}
    ]});
    assert.deepEqual(updates(),['requested','empty']);
    simulate('advance-clock');await until('advanced');
    write({action:'desktop-retry-sync'});await until('sync-attempt');
    const second={syncType:6,peerDataRequestSessionId:'session2'};
    await page({...second,progress:40,messages:[message('history')]});
    await page({...second,progress:100,chats:[{id:peer}]});
    assert.deepEqual(updates(),['requested','empty','requested','receiving','received']);
    assert.deepEqual(archiveRows(packets).map(r=>r.key),['live','history']);
});

test('a history page containing only authorized private media counts as received',{timeout:5000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    write({action:'media-setting',enabled:true});
    write({...allPrivate,initialSync:true,historyMedia:true});await until('sync-attempt');
    const photo={key:{id:'photo',remoteJid:'12025550101@s.whatsapp.net',fromMe:false},
        messageTimestamp:1730000000,message:{imageMessage:{fileLength:32}}};
    simulate({syncType:6,peerDataRequestSessionId:'session1',progress:100,messages:[photo,photo]});
    await until('flushed');
    assert.deepEqual(packets.filter(p=>p.state==='private-media-offer').map(p=>p.key),['photo']);
    assert.deepEqual(packets.filter(p=>p.state==='private-sync').map(p=>p.result),['requested','received']);
});

test('desktop retry respects active connection, timeout ownership, cooldown and confirmed empty response',{timeout:10000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private');
    const retry={action:'desktop-retry-sync'};
    const sync=async result=>assert.equal((await until('private-sync')).result,result);
    write(retry);await sync('busy');
    write(allPrivate);write({...retry,connectionId:'old'});write(retry);
    await sync('requested');await until('sync-attempt');
    simulate('advance-clock');await until('advanced');
    for(const response of [{syncType:3},{syncType:6,progress:100,peerDataRequestSessionId:'other'},
        {syncType:6,progress:50,peerDataRequestSessionId:'session1'}]){
        simulate(response);await until('flushed');write(retry);await sync('busy');
    }
    simulate({syncType:6,progress:100,peerDataRequestSessionId:'session1'});
    await sync('empty');
    write(retry);await sync('requested');await until('sync-attempt');
    simulate({syncType:6,progress:100,peerDataRequestSessionId:'session2'});await sync('empty');
    write(retry);await sync('busy');
    assert.equal(calls.filter(x=>x==='sync-attempt').length,2);
    assert.equal(packets.some(x=>x.result==='received'),false);
});


test('automatic desktop media requires both grants and excludes unrelated pages and stale offers',{timeout:10000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const image=(id,remoteJid='12025550101@s.whatsapp.net')=>({key:{id,remoteJid,fromMe:true},
        messageTimestamp:1730000000,message:{imageMessage:{fileLength:32}}});
    const page=async (id,fields={})=>{
        simulate({syncType:3,messages:[image(id),image(id),image('group',jid)],...fields});
        await until('flushed');
    };
    const configure=async options=>{
        write({...allPrivate,...options});write(readBook);await until('desktop-book');
    };
    const settings={historyMedia:true,includeArchived:true};
    await configure(settings);await page('no-media');
    write({action:'media-setting',enabled:true});
    await configure({});await page('no-history');
    await configure(settings);await page('unknown',{syncType:6,peerDataRequestSessionId:'other'});
    simulate('archive-private');await until('archive-private');
    await page('ok');
    const offers=packets.filter(x=>x.state==='private-media-offer');
    assert.deepEqual(offers.map(p=>[p.key,p.history,p.outgoing,p.archived]),[['ok',true,true,true]]);
    await configure({});await configure(settings);
    write({action:'media-fetch',allow:true,token:offers[0].token});write(readBook);await until('desktop-book');
    assert.ok(!packets.some(p=>['private-media','private-media-error'].includes(p.state)));
});

test('a same-socket LID update recovers live and historical messages without widening a revoked grant',{timeout:10000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const text=id=>({key:{id,remoteJid:'38:1@lid',fromMe:false},messageTimestamp:1730000000,message:{conversation:id}});
    const send=async event=>{simulate(event);await until('flushed');};
    const alias={lid:'38@lid',pn:'12025550102@s.whatsapp.net'};
    const ack=(id,remoteJidAlt)=>({key:{id,remoteJid:'38:1@lid',fromMe:true,remoteJidAlt},update:{status:4}});
    const received=()=>packets.filter(p=>p.state==='desktop-ack').map(p=>[p.id,p.phone,p.ack]);
    write(allPrivate);write(readBook);await until('desktop-book');
    await send({upsert:[text('now')]});
    await send({syncType:3,messages:[text('then')]});
    const edit={key:text('now').key,update:{message:{editedMessage:{message:{conversation:'revised'}}},messageTimestamp:1730000001}};
    const edits=()=>packets.filter(p=>p.state==='desktop-change').map(p=>[p.id,p.phone,p.body]);
    await send({ack:[ack('late'),ack('wrong','12025550109@s.whatsapp.net'),edit]});
    assert.deepEqual(edits(),[]);
    assert.deepEqual(received(),[]);
    assert.deepEqual(archiveRows(packets),[]);
    await send({alias});
    assert.deepEqual(packets.filter(p=>p.state==='private-sync').map(p=>p.result),['received']);
    assert.deepEqual(received(),[['late','+12025550102',3]]);
    assert.deepEqual(edits(),[['now','+12025550102','revised']]);
    const rows=archiveRows(packets);
    assert.deepEqual(rows.map(r=>[r.key,r.phone,!!r.notify]).sort(),[
        ['now','+12025550102',true],['then','+12025550102',false]]);
    await send({upsert:[text('cancelled')],ack:[ack('revoked'),edit]});
    write({action:'sync-settings'});write(allPrivate);write(readBook);await until('desktop-book');
    await send({alias});
    assert.equal(archiveRows(packets).length,2);
    assert.equal(received().length,1);
    assert.equal(edits().length,1);
});

test('linked device changes follow enrollment, offline edits and revocations, and scope changes',async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const phone='+12025550101',remoteJid=phone.slice(1)+'@s.whatsapp.net',at=1730000002;
    const settings={action:'sync-settings',known:[],followCustomers:true};
    const send=async event=>{simulate(event);await until('flushed');};
    const barrier=async()=>{write(readBook);await until('desktop-book');};
    const key={id:'first',fromMe:false,remoteJid};
    const editedMessage={conversation:'new text'};
    const update={messageTimestamp:at,message:{editedMessage:{message:editedMessage}}};
    const changes=()=>packets.filter(p=>p.state==='desktop-change');
    write(settings);await barrier();
    await send({ack:[{key,update}]});
    assert.deepEqual(changes(),[]);
    const {request}=packets.find(p=>p.state==='customer-refresh');
    write({...settings,request,known:[phone]});await barrier();
    const control=protocolMessage=>({key:{...key,id:'control',fromMe:true},messageTimestamp:at,
        message:{protocolMessage}});
    const target={id:'sent',remoteJid,fromMe:true};
    await send({type:'append',upsert:[{...update,key:{...key,id:'merged'}},
        control({type:14,key:target,timestampMs:at*1000+500,editedMessage}),
        control({type:0,key:target}),
        control({type:0,key:{...target,remoteJid:'12025550103@s.whatsapp.net'}}),
        control({type:0,key:{...target,fromMe:false}}),
        control({type:0,key:{...target,fromMe:1}})]});
    assert.deepEqual(changes().map(r=>[r.phone,r.id,r.outgoing,r.change,r.body,r.at]),[
        [phone,'first',false,'edit','new text',at],
        [phone,'merged',false,'edit','new text',at],
        [phone,'sent',true,'edit','new text',at],
        [phone,'sent',true,'revoke',undefined,at]]);
    assert.deepEqual(archiveRows(packets),[]);
    write({...settings,known:['+12025550102']});await barrier();
    const other={key:{id:'current',fromMe:false,remoteJid:'12025550102@s.whatsapp.net'},
        message:{conversation:'hello'},messageTimestamp:at};
    await send({upsert:[{key,...update},other]});
    assert.deepEqual(archiveRows(packets).map(r=>r.key),['current']);
    const recheck=packets.filter(p=>p.state==='customer-refresh').at(-1);
    assert.notEqual(recheck.request,request);
    write({action:'customer-checked',request:recheck.request});await barrier();await send({upsert:[]});
    assert.equal(changes().length,4);
});

test('archived changes need a grant and a verifiable sender',async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    simulate('archive-private');await until('archive-private');
    const remoteJid='12025550101@s.whatsapp.net',self='12025550199@s.whatsapp.net';
    const key={id:'sent',fromMe:true,remoteJid,remoteJidAlt:'4242:2@lid'};
    const update={messageStubType:1,message:null};
    const revoke=(remoteJid,fromMe=true)=>({key:{id:'control',fromMe:false,remoteJid:key.remoteJid},
        message:{protocolMessage:{type:0,key:{remoteJid,id:'received',fromMe}}}});
    const check=async includeArchived=>{
        write({...allPrivate,includeArchived});write(readBook);await until('desktop-book');
        simulate({ack:[{key,update}],type:'append',upsert:[revoke(self),revoke(self,false),revoke('12025550102@s.whatsapp.net')]});
        await until('flushed');
        return packets.filter(p=>p.state==='desktop-change').map(p=>[p.id,p.outgoing,p.archived]).sort();
    };
    assert.deepEqual(await check(false),[]);
    assert.deepEqual(await check(true),[['received',false,true],['sent',true,true]]);
});


test('desktop private changes require the original peer, a fresh control ID and a server ACK',{timeout:9000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private');
    const phone='+12025550101';
    const change=(id,text,more={})=>write({action:'desktop-change',phone,id:id.repeat(32),originalId:'ORIGINAL',text,...more});
    const failed=async dispatched=>assert.equal((await until('private-command-error')).dispatched,dispatched);
    write({action:'add',phone});
    change('A','edited',{connectionId:'old'});await failed(false);
    change('1','edited',{originalId:' x'});await failed(false);
    change('2','edited',{originalId:'2'.repeat(32)});await failed(false);
    change('3',' ');await failed(false);
    change('4','edited',{phone:'+12025550102'});await failed(false);
    assert(!calls.includes('change'));
    change('A','edited');
    const edit=await until('private-changed');
    assert.equal(edit.phone,phone);
    assert.equal(edit.id,'A'.repeat(32));
    assert.equal(edit.originalId,'ORIGINAL');
    assert.equal(edit.change,'edit');
    assert.equal(edit.outgoing,true);
    assert.equal(edit.at,1730000000);
    change('A','edited');
    for(const [id,text] of [['B','other'],['C','timeout'],['D','rejected'],['E','wrong id']]){
        change(id,text);await failed(true);
    }
    change('F','lid');
    assert.equal((await until('private-changed')).change,'edit');
    simulate('archive-private');await until('archive-private');
    change('5','');await failed(false);
    write({action:'add',phone,includeArchived:true});
    change('6','');
    assert.equal((await until('private-changed')).change,'revoke');
    assert.equal(calls.filter(s=>s==='change').length,7);
    assert.equal(packets.filter(p=>p.state==='private-changed').length,3);
    assert(!packets.some(p=>['desktop-change','private-text','private-sent'].includes(p.state)));
    write({action:'send',phone,id:'7'.repeat(32),text:'ordinary'});
    assert.equal((await until('private-sent')).id,'7'.repeat(32));
    assert(packets.some(p=>p.state==='private-text' && p.body==='ordinary'));
});

test('private reactions distinguish the author from the original sender, replay folded rows and respect scope',async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const phone='+12025550101',remoteJid=phone.slice(1)+'@s.whatsapp.net',at=1730000002012;
    const key={remoteJid,id:'IN',fromMe:false};
    const react=(text,fromMe=true,actor={})=>({key:{...key,id:'CONTROL',fromMe,...actor},text,senderTimestampMs:at});
    const send=async event=>{simulate(event);await until('flushed');};
    const changes=()=>packets.filter(p=>p.state==='desktop-reaction').map(p=>[p.id,p.outgoing,p.mine,p.emoji,p.at,p.archived]);
    write(allPrivate);write(readBook);await until('desktop-book');
    await send({reaction:[
        {key,reaction:react('👍🏽')},{key:{...key,fromMe:true},reaction:react('❤️',false)},
        {key,reaction:react('')},{key,reaction:react('text')},{key,reaction:react('👍👍')},
        {key,reaction:react('🙏',false,{remoteJid:'12025550103@s.whatsapp.net'})},
        {key,reaction:react('👍',true,{participant:'other'})}
    ]});
    assert.deepEqual(changes(),[
        ['IN',false,true,'👍🏽',at,undefined],['IN',true,false,'❤️',at,undefined],['IN',false,true,'',at,undefined]]);
    const item={key,messageTimestamp:1730000000,message:{conversation:'hello'},reactions:[
        react('❤️'),react('🙏',false,{remoteJid:'33@lid'}),react('👍',true,{remoteJid:'34@lid'})]};
    await send({upsert:[item]});
    await send({syncType:3,messages:[{...item,key:{...key,id:'OLDER'}}]});
    const rows=archiveRows(packets);
    assert.equal(rows.length,2);
    for(const row of rows)assert.deepEqual(row.reactions,[{mine:true,emoji:'❤️',at},{mine:false,emoji:'🙏',at}]);
    simulate('archive-private');await until('archive-private');
    await send({reaction:[{key,reaction:react('👍')}]});
    assert.equal(changes().length,3);
    write({...allPrivate,includeArchived:true});write(readBook);await until('desktop-book');
    await send({reaction:[{key,reaction:react('👍')}]});
    assert.deepEqual(changes().at(-1),['IN',false,true,'👍',at,true]);
});

test('private reaction controls require a matching ACK and target even for removal',async t=>{
    const {until,write,packets,calls}=await run(t,'private');
    const phone='+12025550101';
    const react=(id,emoji,outgoing=false,extra={})=>write({action:'desktop-react',phone,id:id.repeat(32),
        originalId:outgoing?'SELF':'IN',outgoing,emoji,...extra});
    const failed=async dispatched=>assert.equal((await until('private-command-error')).dispatched,dispatched);
    write({action:'add',phone});
    react('1','👍',false,{connectionId:'old'});await failed(false);
    react('2','text');await failed(false);
    react('3','😢');await failed(true);
    react('4','😂');await failed(true);
    for(const [id,emoji,outgoing] of [['A','👍',false],['B','❤️',true],['C','',true]]){
        react(id,emoji,outgoing);
        const result=await until('private-reacted');
        assert.deepEqual([result.phone,result.id,result.originalId,result.outgoing,result.emoji],
            [phone,id.repeat(32),outgoing?'SELF':'IN',outgoing,emoji]);
        assert(result.at>1730000000000);
        react(id,emoji,outgoing);
    }
    assert.equal(calls.filter(c=>c==='react').length,5);
    assert(!packets.some(p=>['desktop-reaction','private-changed','private-text','private-sent'].includes(p.state)));
});

test('a private pin for everyone names the original, its side and the length, and needs a matching ACK',async t=>{
    const {until,write,packets,calls}=await run(t,'private');
    const phone='+12025550101',peer=phone.slice(1)+'@s.whatsapp.net';
    const pin=(id,seconds,originalId='IN',outgoing=false,extra={})=>write({action:'desktop-pin',phone,id:id.repeat(32),originalId,outgoing,seconds,...extra});
    const failed=async dispatched=>assert.equal((await until('private-command-error')).dispatched,dispatched);
    const sent=()=>calls.filter(call=>call.startsWith('pin '));
    write({action:'add',phone});
    pin('1',86400,'IN',false,{connectionId:'old'});await failed(false);
    pin('2',60);await failed(false);
    pin('3','86400');await failed(false);
    pin('4',86400,'a b');await failed(false);
    pin('5',86400,'IN','no');await failed(false);
    assert.equal(sent().length,0);
    for(const [id,original] of [['6','REJECTED'],['7','ELSEWHERE'],['8','TIMEOUT'],['9','OTHER'],['0','LENGTH']]){pin(id,86400,original);await failed(true);}
    for(const [id,seconds,original,outgoing] of [['A',2592000,'IN',false],['B',0,'SELF',true]]){
        pin(id,seconds,original,outgoing);
        const result=await until('private-pinned');
        assert.deepEqual([result.phone,result.id,result.originalId,result.outgoing,result.seconds],[phone,id.repeat(32),original,outgoing,seconds]);
        assert(result.at>1730000000000);
        pin(id,seconds,original,outgoing);
    }
    assert.deepEqual(sent().slice(-2).map(call=>JSON.parse(call.slice(4))),[
        [{remoteJid:peer,fromMe:false,id:'IN'},1,2592000],[{remoteJid:peer,fromMe:true,id:'SELF'},2,0]]);
    assert.equal(sent().length,7);
    assert(!packets.some(p=>['desktop-pin','private-text','private-sent'].includes(p.state)));
});

test('offline controls and reactions across PN/LID require one verified conversation',async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const remoteJid='12025550101@s.whatsapp.net',self='12025550199@s.whatsapp.net',at=1730000002012;
    const key={id:'OUT',fromMe:true,remoteJid};
    const reaction=(jid,fromMe=false)=>({key:{id:'CONTROL',remoteJid:jid,fromMe},text:'🙏',senderTimestampMs:at});
    const send=async event=>{simulate(event);await until('flushed');};
    write(allPrivate);write(readBook);await until('desktop-book');
    await send({reaction:[{key,reaction:reaction('33:3@lid')},{key,reaction:reaction('34@lid')}]});
    const offline=(target,fromMe,emoji='❤️')=>({key:{id:'CONTROL',remoteJid,fromMe},messageTimestamp:1730000002,
        message:{reactionMessage:{key:target,text:emoji,senderTimestampMs:at}}});
    await send({syncType:3,messages:[offline({...key,fromMe:false,remoteJid:self},false),
        offline({...key,id:'IN',fromMe:false},true,''),offline({...key,remoteJid:'12025550103@s.whatsapp.net'},true)]});
    const rows=packets.filter(r=>r.state==='desktop-reaction').map(r=>[r.id,r.outgoing,r.mine,r.emoji]);
    assert.deepEqual(rows,[['OUT',true,false,'🙏'],['OUT',true,false,'❤️'],['IN',false,true,'']]);
    assert.deepEqual(archiveRows(packets),[]);
});

test('conflicting author phone numbers cannot transfer reactions to another conversation',async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const peer='12025550101@s.whatsapp.net',other='12025550102@s.whatsapp.net',lid='33@lid';
    const send=async event=>{simulate(event);await until('flushed');};
    const row=(id,remoteJid,remoteJidAlt,target=peer)=>({key:{id,remoteJid:target,fromMe:false},reaction:{
        key:{id:'CONTROL',remoteJid,remoteJidAlt,fromMe:false},text:'🙏',senderTimestampMs:1730000002012}});
    const rows=[row('valid',lid,peer),row('cross',lid,other),row('two-numbers',peer,other),
        row('alias',peer,lid),row('resolved',lid,peer,lid),row('cross-lid',lid,other,lid)];
    write(allPrivate);write(readBook);await until('desktop-book');
    await send({reaction:rows});
    const valid=['valid','alias','resolved'].sort();
    assert.deepEqual(packets.filter(p=>p.state==='desktop-reaction').map(p=>p.id).sort(),valid);
    for(const mode of ['live','history']){
        const messages=rows.map(({key,reaction})=>({key:{...key,id:mode+key.id},reactions:[reaction],
            message:{conversation:key.id},messageTimestamp:1730000000}));
        await send(mode==='live'?{upsert:messages}:{syncType:3,messages});
        const saved=archiveRows(packets).filter(r=>r.key.startsWith(mode));
        assert.equal(saved.length,rows.length);
        assert.deepEqual(saved.filter(r=>r.reactions?.length).map(r=>r.body).sort(),valid);
    }
});

test('reconnected history restores texts before edits, revocations and merged receipts',{timeout:10000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const grant=async()=>{write(allPrivate);write(readBook);await until('desktop-book');};
    const phone='+12025550101',remoteJid='12025550101@s.whatsapp.net',self='12025550199@s.whatsapp.net',at=1730000002;
    const original={key:{remoteJid,id:'in',fromMe:false},messageTimestamp:at-2,message:{conversation:'before'}};
    const control=(type,id,fromMe,other={})=>({key:{remoteJid,id:'control-'+id,fromMe},messageTimestamp:at+1,
        message:{protocolMessage:{type,key:{id,remoteJid:fromMe?remoteJid:self,fromMe:true,...other},
            timestampMs:at*1000+123,editedMessage:type===14?{conversation:'revised'}:undefined}}});
    const merged={key:{remoteJid,id:'merged',fromMe:true},status:4,messageTimestamp:at,
        message:{editedMessage:{message:{conversation:'merged text'}}}};
    await grant();
    simulate('reconnect');
    await until('online');await until('archive-query');simulate('proceed');await until('archive-ready');
    await grant();
    simulate({syncType:3,messages:[control(14,'in',false),control(0,'out',true),merged,original,
        control(14,'wrong-peer',true,{remoteJid:'12025550102@s.whatsapp.net'}),control(0,'other',false,{fromMe:false})]});
    await until('flushed');
    simulate({syncType:3,peerDataRequestSessionId:'stale',messages:[control(0,'stale',false)]});
    await until('flushed');
    assert.deepEqual(archiveRows(packets).map(r=>r.key),['in']);
    assert.deepEqual(packets.filter(p=>p.state==='desktop-change').map(r=>[r.phone,r.id,r.outgoing,r.change,r.body,r.at]),[
        [phone,'in',false,'edit','revised',at],[phone,'out',true,'revoke',undefined,at],
        [phone,'merged',true,'edit','merged text',at]]);
    assert(packets.findIndex(p=>p.texts?.length)<packets.findIndex(p=>p.state==='desktop-change'));
    assert.deepEqual(packets.filter(p=>p.state==='desktop-ack').map(p=>[p.id,p.ack]),[['merged',3]]);
});

test('a retry during bootstrap keeps earlier controls and waits for its own response',{timeout:10000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const key={id:'original',fromMe:true,remoteJid:'12025550101@s.whatsapp.net'};
    const revoke={key:{...key,id:'control'},message:{protocolMessage:{type:0,key}},messageTimestamp:1730000002};
    const delayed={key:{...key,remoteJid:'66@lid'},message:{conversation:'wait for mapping'},messageTimestamp:1730000001};
    write(allPrivate);write(readBook);await until('desktop-book');
    simulate({syncType:3,messages:[revoke,delayed]});
    await until('waiting-lid');await until('flushed');
    write({action:'desktop-retry-sync'});await until('sync-attempt');
    simulate('proceed');
    simulate({syncType:6,progress:100,peerDataRequestSessionId:'session1'});
    await until('flushed');
    assert.deepEqual(packets.filter(p=>p.state==='desktop-change').map(p=>p.id),['original']);
    assert.deepEqual(packets.filter(p=>p.state==='private-sync').map(p=>p.result),['requested','empty']);
});

test('desktop read requires one incoming key from this socket and the current customer scope',{timeout:10000},async t=>{
    const {until,write,simulate,packets,calls,identity}=await run(t,'private');
    const phone='+12025550101',peer='12025550101@s.whatsapp.net',other='+12025550102';
    const settings=async known=>{
        write({action:'sync-settings',known,followCustomers:true});write(readBook);await until('desktop-book');
    };
    let seq=0;
    const read=(originalId,fields={})=>{
        const id=(++seq).toString(16).toUpperCase().padStart(32,'0');
        write({action:'desktop-read',phone,id,originalId,...fields});return id;
    };
    const rejected=async (target,fields,dispatched=false)=>{
        const id=read(target,fields),ack=await until('private-command-error');
        assert.deepEqual([ack.id,ack.dispatched],[id,dispatched]);
    };
    const item=(id,remoteJid=peer,fromMe=false,participant)=>({key:{remoteJid,id,fromMe,participant},
        messageTimestamp:1730000000,message:{conversation:'text'}});
    const reads=()=>calls.filter(s=>s.startsWith('read ')).map(s=>JSON.parse(s.slice(5)));
    await settings([phone,other]);
    simulate({upsert:[item('pn'),item('lid','33:3@lid'),item('out',peer,true),item('bad id'),
        item('foreign',peer,false,'12025550102@s.whatsapp.net'),item('reject'),item('delayed')]});
    await until('flushed');
    for(const id of ['out','unknown','bad id','foreign'])await rejected(id);
    await rejected('pn',{phone:other});await rejected('pn',{connectionId:'stale'});
    await rejected('pn',{action:'read',ids:['pn']});
    assert.deepEqual(reads(),[]);
    for(const originalId of ['pn','lid']){
        const id=read(originalId),ack=await until('private-read');
        assert.deepEqual([ack.id,ack.phone,ack.originalId],[id,phone,originalId]);
        write({action:'desktop-read',phone,id,originalId});
    }
    await rejected('reject',{},true);
    assert.deepEqual(reads(),['pn','lid','reject'].map(id=>[{id,remoteJid:id==='lid'?'33@lid':peer,fromMe:false}]));
    const pending=read('delayed');
    await until('read '+JSON.stringify([{remoteJid:peer,id:'delayed',fromMe:false}]));
    await settings([other]);simulate('proceed');
    assert.equal((await until('private-command-error')).id,pending);
    await rejected('pn');
    simulate('reconnect');await until('online');await until('archive-query');simulate('proceed');await until('archive-ready');
    await settings([phone]);
    await rejected('pn');await rejected('pn',{connectionId:identity.connectionId});
    assert.equal(reads().length,4);
    assert.deepEqual(packets.filter(p=>p.state==='private-read').map(p=>p.originalId),['pn','lid']);
});

for(const change of ['expanded','removed'])
test('only continuously authorized customers keep a pending phone read and history request: '+change,{timeout:7000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private');
    const phone='+12025550101',other='+12025550102';
    const grant=async known=>{
        write({action:'sync-settings',known,followCustomers:true});
        write(readBook);await until('desktop-book');
    };
    await grant([phone]);
    simulate({upsert:[privateRow('delayed')]});await until('flushed');
    write({action:'desktop-history',request,phone,anchor});await until('scoped');
    write({action:'desktop-read',phone,id:'A'.repeat(32),originalId:'delayed',syncChat:true});
    await until('read '+JSON.stringify([{remoteJid:directPeer,id:'delayed',fromMe:false}]));
    if(change==='removed')await grant([other]);
    await grant([phone,other]);
    simulate('proceed');
    const result=await until('private-read','private-command-error');
    assert.equal(result.state,change==='expanded'?'private-read':'private-command-error');
    simulate('history');await until(change==='expanded'?'accepted':'ignored-history');
    simulate({upsert:[]});await until('flushed');
    assert.deepEqual(packets.filter(p=>p.state==='desktop-history').map(p=>p.result),
        [change==='expanded'?'returned':'unavailable']);
    assert.equal(calls.filter(c=>c.startsWith('sync-chat ')).length,change==='expanded'?1:0);
});

test('a private read spanning multiple requests retains the entire visible burst and rejects older keys',{timeout:10000},async t=>{
    const {until,write,simulate,calls}=await run(t,'private');
    write(allPrivate);write(readBook);await until('desktop-book');
    const ids=Array.from({length:512},(_,i)=>'visible-'+i);
    const upsert=async rows=>{simulate({upsert:rows});await until('flushed');};
    await upsert([privateRow('before')]);
    for(let i=0;i<ids.length;i+=50)
        await upsert(ids.slice(i,i+50).map(id=>({...privateRow(id),messageTimestamp:1730000001})));
    // A late, older item cannot displace the beginning of the visible burst.
    await upsert([privateRow('older')]);
    // Even a history item in the same second must not replace a live key.
    simulate({syncType:3,messages:[{...privateRow('history'),messageTimestamp:1730000001}]});
    await until('flushed');
    let seq=0;
    async function read([originalId,...additionalIds]){
        const id=(++seq).toString(16).toUpperCase().padStart(32,'0');
        write({action:'desktop-read',phone:'+12025550101',id,originalId,additionalIds,syncChat:true});
        const result=await until('private-read','private-command-error');
        assert.equal(result.id,id);
        return result.state;
    }
    for(let i=0;i<ids.length;i+=50)assert.equal(await read(ids.slice(i,i+50)),'private-read');
    assert.equal(await read(['before']),'private-command-error');
    assert.equal(await read(['older']),'private-command-error');
    const sent=calls.filter(s=>s.startsWith('read ')).flatMap(s=>JSON.parse(s.slice(5)).map(k=>k.id));
    assert.deepEqual(sent,ids);
    assert.equal(calls.filter(s=>s.startsWith('sync-chat ')).at(-1),'sync-chat '+directPeer+' visible-511');
});

test('new conversations evict idle private read keys before a recently active chat',{timeout:10000},async t=>{
    const {until,write,simulate,calls}=await run(t,'private');
    write(allPrivate);write(readBook);await until('desktop-book');
    const upsert=async rows=>{simulate({upsert:rows});await until('flushed');};
    await upsert([privateRow('first')]);
    const peers=Array.from({length:255},(_,i)=>privateRow('other-'+i,(12025551000+i)+'@s.whatsapp.net'));
    for(let i=0;i<peers.length;i+=50)await upsert(peers.slice(i,i+50));
    await upsert([privateRow('latest'),privateRow('new','12025552000@s.whatsapp.net')]);
    write({action:'desktop-read',phone:'+12025550101',id:'A'.repeat(32),originalId:'first',additionalIds:['latest']});
    assert.equal((await until('private-read','private-command-error')).state,'private-read');
    write({action:'desktop-read',phone:'+12025551000',id:'B'.repeat(32),originalId:'other-0'});
    assert.equal((await until('private-read','private-command-error')).state,'private-command-error');
    assert.equal(calls.filter(s=>s.startsWith('read ')).length,1);
});

test('desktop read batches require one verified conversation and a fresh privacy decision before dispatch',{timeout:10000},async t=>{
    const {until,write,simulate,calls}=await run(t,'private');
    write(allPrivate);write(readBook);await until('desktop-book');
    let seq=0;
    const phone='+12025550101',read=(originalId,additionalIds)=>{
        const id=(++seq).toString(16).toUpperCase().padStart(32,'0');
        write({action:'desktop-read',phone,id,originalId,additionalIds,syncChat:true});return id;
    };
    const rejected=async (originalId,additionalIds)=>{
        const id=read(originalId,additionalIds),result=await until('private-command-error','private-read');
        assert.deepEqual([result.state,result.id,result.dispatched],['private-command-error',id,false]);
    };
    const send=async(event,state='flushed')=>{simulate(event);await until(state);};
    const sent=()=>calls.filter(s=>s.startsWith('read ')).map(s=>JSON.parse(s.slice(5)));
    const rows=[privateRow('first'),privateRow('second'),privateRow('lid','33@lid',directPeer),privateRow('other','12025550102@s.whatsapp.net')];
    const out=privateRow('out');out.key.fromMe=true;
    await send({upsert:[...rows,out]});
    await send({mappedPeer:'12025550102@s.whatsapp.net'},'mapping-set');
    for(const ids of ['second',null,{},[null],[''],['first'],['second','second'],['missing'],['out'],['lid'],
        ['other'],['bad id'],Array.from({length:50},(_,i)=>String(i))])await rejected('first',ids);
    await send({mappedPeer:directPeer},'mapping-set');
    await rejected(undefined,['first']);
    assert.deepEqual(sent(),[]);
    assert(!calls.includes('privacy-refresh'));
    for(const privacy of ['failure','unknown']){
        await send({privacy},'privacy-set');await rejected('first',['second']);
    }
    await send({privacy:'none'},'privacy-set');
    const id=read('first',['second']);
    await until('privacy-refresh');
    const result=await until('private-read');
    assert.deepEqual([result.id,result.phone,result.originalId],[id,phone,'first']);
    const expected=ids=>ids.map(id=>({remoteJid:directPeer,id,fromMe:false}));
    assert.deepEqual(sent(),[expected(['first','second'])]);
    const ids=Array.from({length:50},(_,i)=>'id'+i);
    await send({upsert:ids.map((id,i)=>({...privateRow(id),messageTimestamp:1730000100+i}))});
    await send({privacy:'all'},'privacy-set');
    read(ids[0],ids.slice(1));await until('private-read');
    assert.deepEqual(sent(),[expected(['first','second']),expected(ids)]);
    assert.deepEqual(calls.filter(s=>s.startsWith('sync-chat ')),['sync-chat '+directPeer+' second','sync-chat '+directPeer+' id49']);
    await send({privacy:'pending'},'privacy-set');
    const pending=read(ids[0],ids.slice(1));await until('privacy-refresh');
    write({action:'sync-settings',discover:false,directory:false});write(readBook);await until('desktop-book');
    simulate('proceed');
    const aborted=await until('private-command-error','private-read');
    assert.deepEqual([aborted.id,aborted.dispatched],[pending,false]);
    assert.equal(sent().length,2);
});

for(const outcome of ['mapped','revoked','expired']){
    test('a stalled SDK lookup cannot lose later acknowledgements or reuse a previous authorization: '+outcome,{timeout:7000},async t=>{
        const {until,write,simulate,packets}=await run(t,'private',false,{clock:true});
        const settings=async scope=>{write(scope);write(readBook);await until('desktop-book');};
        await settings(allPrivate);
        const lid='67@lid';
        const ack=(id,remoteJid)=>({key:{remoteJid,fromMe:true,id},update:{status:3}});
        simulate({ack:[ack('pending',lid),ack('direct',directPeer)]});
        await until('waiting-lid');
        assert.equal((await until('desktop-ack')).id,'direct');
        if(outcome==='revoked'){
            await settings({action:'sync-settings',discover:false,directory:false});
            await settings(allPrivate);
        }
        if(outcome==='expired'){
            simulate({advance:15001,deferTimers:true});await until('advanced');
        }
        simulate({alias:{lid,pn:directPeer}});await until('flushed');
        simulate('proceed');simulate({upsert:[]});await until('flushed');
        assert.deepEqual(packets.filter(p=>p.state==='desktop-ack').map(p=>p.id),
            outcome==='mapped'?['direct','pending']:['direct']);
    });
}

test('verified PN and LID reads preserve each wire address and patch each exact range, newest last',{timeout:7000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private');
    write(allPrivate);write(readBook);await until('desktop-book');
    const phone='+12025550101',lid='33@lid',id='B'.repeat(32);
    const rows=[privateRow('pn-old'),privateRow('lid-new','33:4@lid',directPeer),
        privateRow('pn-new',directPeer,lid),privateRow('lid-old',lid),privateRow('pn-tie')];
    for(const [i,offset] of [0,2,3,1,3].entries())rows[i].messageTimestamp+=offset;
    simulate({upsert:rows});await until('flushed');
    assert.equal(archiveRows(packets).length,rows.length);
    const command={action:'desktop-read',phone,id,originalId:'pn-old',
        additionalIds:rows.slice(1).map(item=>item.key.id),syncChat:true};
    write(command);
    const done=await until('private-read','private-command-error');
    assert.deepEqual([done.state,done.id,done.phone,done.originalId],['private-read',id,phone,'pn-old']);
    write(command);write(readBook);await until('desktop-book');
    const batch=(remoteJid,...ids)=>ids.map(id=>({remoteJid,id,fromMe:false}));
    assert.deepEqual(calls.filter(s=>s.startsWith('read ')).map(s=>JSON.parse(s.slice(5))),
        [batch(directPeer,'pn-old','pn-new','pn-tie'),batch(lid,'lid-new','lid-old')]);
    assert.deepEqual(calls.filter(s=>s.startsWith('sync-chat ')),
        ['sync-chat '+lid+' lid-new','sync-chat '+directPeer+' pn-tie']);
    assert.equal(calls.filter(s=>s==='privacy-refresh').length,1);
});

for(const stop of ['reassigned','cancel','reject']){
    test('a mixed private read cannot resume or patch either address after '+stop,{timeout:7000},async t=>{
        const {until,write,simulate,calls}=await run(t,'private');
        write(allPrivate);write(readBook);await until('desktop-book');
        const id='E'.repeat(32),phone='+12025550101',lid='33@lid';
        const originalId=stop==='reject'?'first':'delayed',next=stop==='reject'?'reject':'next';
        simulate({upsert:[privateRow(originalId),privateRow(next,lid,directPeer)]});await until('flushed');
        write({action:'desktop-read',id,phone,originalId,additionalIds:[next],syncChat:true});
        const first=[{remoteJid:directPeer,id:originalId,fromMe:false}];
        assert.equal(await until('read '+JSON.stringify(first),'private-command-error'),undefined);
        if(stop==='reassigned'){
            simulate({mappedPeer:'12025550102@s.whatsapp.net'});await until('mapping-set');simulate('proceed');
        }
        if(stop==='cancel')write({action:'desktop-cancel-read',id});
        const result=await until('private-command-error','private-read');
        assert.deepEqual([result.state,result.id,result.dispatched],['private-command-error',id,true]);
        if(stop==='cancel'){simulate('proceed');simulate({upsert:[]});await until('flushed');}
        const sent=calls.filter(s=>s.startsWith('read ')).map(s=>JSON.parse(s.slice(5)));
        assert.deepEqual(sent,stop==='reject'?[first,[{remoteJid:lid,id:next,fromMe:false}]]:[first]);
        assert(!calls.some(s=>s.startsWith('sync-chat ')));
    });
}

test('a changed LID while waiting for app state cannot authorize the phone chat patch',{timeout:7000},async t=>{
    const {until,write,simulate,calls}=await run(t,'private');
    write(allPrivate);write(readBook);await until('desktop-book');
    const originalId='pairing',remoteJid='33@lid';
    simulate({upsert:[privateRow(originalId,remoteJid,directPeer)]});await until('flushed');
    simulate('missing-key');await until('missing-key');
    write({action:'desktop-read',phone:'+12025550101',id:'A'.repeat(32),originalId,syncChat:true});
    await until('read '+JSON.stringify([{remoteJid,id:originalId,fromMe:false}]));
    simulate({mappedPeer:null});await until('mapping-set');simulate('key-arrived');
    const result=await until('private-command-error','private-read');
    assert.deepEqual([result.state,result.dispatched],['private-command-error',true]);
    assert.equal(calls.filter(s=>s.startsWith('read ')).length,1);
    assert(!calls.some(s=>s.startsWith('sync-chat ')));
});

test('locking during receipt dispatch prevents subsequent phone chat updates',{timeout:6000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private');
    write(allPrivate);write(readBook);await until('desktop-book');
    simulate({upsert:[privateRow('delayed')]});await until('flushed');
    const id='C'.repeat(32),phone='+12025550101';
    write({action:'desktop-read',phone,id,originalId:'delayed',syncChat:true});
    await until('read '+JSON.stringify([{remoteJid:directPeer,id:'delayed',fromMe:false}]));
    write({action:'desktop-cancel-read',id});write(readBook);await until('desktop-book');
    // The cancellation can finish before the book response, in which case
    // until('desktop-book') already consumed the command result.
    const result=packets.find(p=>p.id===id && ['private-read','private-command-error'].includes(p.state))
        ?? await until('private-read','private-command-error');
    assert.deepEqual([result.state,result.id,result.dispatched],['private-command-error',id,true]);
    simulate('proceed');
    simulate({upsert:[]});await until('flushed');
    assert(!calls.some(s=>s.startsWith('sync-chat ')));
});

test('phone chat updates wait for the pairing key without replaying a dispatched read',{timeout:9000},async t=>{
    const {until,write,simulate,calls}=await run(t,'private');
    write(allPrivate);write(readBook);await until('desktop-book');
    simulate({upsert:[privateRow('first'),privateRow('unknown-sync')]});await until('flushed');
    simulate('missing-key');await until('missing-key');
    const read=(id,originalId)=>write({action:'desktop-read',phone:'+12025550101',id:id.repeat(32),originalId,syncChat:true});
    read('A','first');
    await until('read '+JSON.stringify([{remoteJid:directPeer,id:'first',fromMe:false}]));
    simulate('key-arrived');
    assert.equal((await until('private-read','private-command-error')).state,'private-read');
    read('B','unknown-sync');
    const failure=await until('private-read','private-command-error');
    assert.deepEqual([failure.state,failure.dispatched],['private-command-error',true]);
    assert.equal(calls.filter(s=>s.startsWith('read ')).length,2);
    assert.deepEqual(calls.filter(s=>s.startsWith('sync-chat ')),['sync-chat '+directPeer+' first','sync-chat '+directPeer+' unknown-sync']);
});

test('canceling a read during privacy lookup stops only that command and leaves the socket receiving',{timeout:6000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private');
    write(allPrivate);write(readBook);await until('desktop-book');
    simulate({upsert:[privateRow('one'),privateRow('two')]});await until('flushed');
    simulate({privacy:'pending'});await until('privacy-set');
    const read={action:'desktop-read',phone:'+12025550101',id:'A'.repeat(32),originalId:'one',additionalIds:['two']};
    const cancel={action:'desktop-cancel-read',id:read.id};
    write(read);await until('privacy-refresh');
    write({...cancel,id:'B'.repeat(32)});write({...cancel,connectionId:'old'});write(readBook);await until('desktop-book');
    assert(!packets.some(p=>p.state==='private-command-error'));
    write(cancel);
    const canceled=await until('private-command-error','private-read');
    assert.deepEqual([canceled.id,canceled.dispatched],[read.id,false]);
    simulate('proceed');
    simulate({upsert:[privateRow('after')]});await until('flushed');
    assert(archiveRows(packets).some(r=>r.key==='after'));
    assert(!calls.some(s=>s.startsWith('read ')));
    simulate({privacy:'none'});await until('privacy-set');
    write({...read,id:'C'.repeat(32)});
    const done=await until('private-read','private-command-error');
    assert.deepEqual([done.id,done.originalId],['C'.repeat(32),'one']);
    assert.equal(calls.filter(s=>s.startsWith('read ')).length,1);
});

test('a disappeared, reassigned or disputed LID cannot receive manual reads even during a privacy refresh',{timeout:10000},async t=>{
    const {until,write,simulate,calls}=await run(t,'private');
    write(allPrivate);write(readBook);await until('desktop-book');
    let seq=0;
    const send=async(event,state='flushed')=>{simulate(event);await until(state);};
    const read=()=>write({action:'desktop-read',phone:'+12025550101',id:(++seq).toString(16).padStart(32,'0'),
        originalId:'first',additionalIds:['second']});
    const rejected=async()=>assert.equal((await until('private-command-error','private-read')).dispatched,false);
    await send({upsert:['first','second'].map(id=>privateRow(id,'33@lid',directPeer))});
    for(const mappedPeer of [null,'12025550102@s.whatsapp.net']){
        await send({mappedPeer},'mapping-set');read();await rejected();
    }
    await send({mappedPeer:directPeer},'mapping-set');await send({privacy:'pending'},'privacy-set');
    read();await until('privacy-refresh');
    await send({mappedPeer:null},'mapping-set');simulate('proceed');await rejected();
    await send({mappedPeer:directPeer},'mapping-set');
    read();await until('privacy-refresh');
    await send({upsert:[privateRow('a','33@lid',directPeer),privateRow('b','33@lid','12025550102@s.whatsapp.net')]});
    simulate('proceed');await rejected();
    await send({privacy:'all'},'privacy-set');read();await rejected();
    assert(!calls.some(s=>s.startsWith('read ')));
});

test('only delivered private texts and files authorize reads, including permitted history and archives',{timeout:10000},async t=>{
    const {until,write,simulate,calls}=await run(t,'private');
    const phone='+12025550101',peer=anchor.author;
    let seq=0;
    const configure=async includeArchived=>{write({...allPrivate,includeArchived});write(readBook);await until('desktop-book');};
    const read=async(originalId,ok=true,extra={})=>{
        const id=(++seq).toString(16).toUpperCase().padStart(32,'0');
        write({action:'desktop-read',phone,id,originalId,...extra});
        const response=await until(ok?'private-read':'private-command-error');
        assert.equal(response.id,id);
        if(!ok)assert.equal(response.dispatched,false);
    };
    await configure(false);
    simulate('mixed-private');await until('mixed-end');
    await read('now',false,{action:'read',ids:['now']});
    await read('now',false,{jid});
    await read('now');await read('previous');
    write({action:'desktop-history',request,phone,anchor});await until('scoped');
    simulate('history');await until('desktop-history');await read('D');
    write({action:'media-setting',enabled:true});write(readBook);await until('desktop-book');
    const {createHash}=await import('node:crypto'),sample=Buffer.from('photo');
    const imageMessage={sample:[...sample],fileLength:sample.length,fileSha256:[...createHash('sha256').update(sample).digest()]};
    simulate({upsert:[{key:{id:'photo',fromMe:false,remoteJid:peer},status:4,messageTimestamp:1730000000,message:{imageMessage}}]});
    const {token}=await until('private-media-offer');
    assert.equal((await until('desktop-self-read')).id,'photo');
    await read('photo',false);
    write({action:'media-fetch',token,allow:true});await until('private-media');await read('photo');
    simulate({syncType:3,messages:Array.from({length:55},(_,i)=>({key:{id:'old'+i,remoteJid:peer,fromMe:false},
        message:{conversation:'earlier'},messageTimestamp:1729999900-i}))});
    await until('flushed');
    await read('old54',false);await read('now');
    simulate('archive-private');await until('archive-private');
    await read('now',false);
    await configure(true);simulate('mixed-private');await until('mixed-end');await read('now');
    await configure(false);await read('now',false);
    assert.deepEqual(calls.filter(s=>s.startsWith('read ')).map(s=>JSON.parse(s.slice(5))[0].remoteJid),
        [peer,peer,'33@lid',peer,peer,peer]);
});

test('only approved conversation headers open a conversation before message history arrives',{timeout:5000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private',false,{archive:'pending'});
    const headers=()=>packets.filter(p=>p.state==='private-directory').flatMap(p=>p.chats);
    const send=async event=>{simulate(event);await until('flushed');};
    const at=1730000000,phone='+12025550101';
    await send({syncType:0,chats:[{id:directPeer,name:'hidden name',conversationTimestamp:at}],
        messages:[privateRow('hidden early body')]});
    assert.deepEqual(headers(),[]);
    write({...allPrivate,includeArchived:true,initialSync:true});await until('sync-attempt');
    await send({chatHeaders:[{id:directPeer},{id:'12025550199@s.whatsapp.net'},{id:jid},{id:'status@broadcast'},
        {id:'38@lid',conversationTimestamp:at+2,name:'LID'},{id:'39@lid'},{id:'4242@lid'}]});
    assert.deepEqual(headers(),[{phone,at}]);
    assert.equal(archiveRows(packets).length,0);
    assert.ok(!JSON.stringify(packets).includes('hidden'));
    await send({alias:{lid:'38@lid',pn:'12025550104@s.whatsapp.net'}});
    assert.deepEqual(headers()[1],{phone:'+12025550104',at:at+2});
    await send({syncType:3,chats:[{id:'58@lid',pnJid:'12025550103@s.whatsapp.net'}],
        lidPnMappings:[{lid:'58@lid',pn:'12025550104@s.whatsapp.net'}]});
    await send({syncType:6,peerDataRequestSessionId:'another',chats:[{id:'12025550105@s.whatsapp.net'}]});
    await send({update:true,chatHeaders:[{id:'12025550106@s.whatsapp.net',muteEndTime:at}]});
    assert.equal(headers().length,2);
    await send({syncType:6,peerDataRequestSessionId:'session1',chats:[{id:'12025550102@s.whatsapp.net',
        conversationTimestamp:at,archived:true}]});
    assert.equal(headers().length,2);
    simulate('archive-private');await until('archive-private');
    simulate('proceed');await until('archive-ready');
    await send({upsert:[]});
    assert.deepEqual(headers()[2],{phone:'+12025550102',at,archived:true});
    assert(!packets.some(p=>p.state==='private-batch'));
});

test('single or known grants discard early chat headers instead of widening on a later grant',{timeout:5000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    simulate({chatHeaders:[{id:directPeer}]});await until('flushed');
    write({action:'add',phone:'+12025550102'});write(readBook);await until('desktop-book');
    write(allPrivate);write(readBook);await until('desktop-book');
    simulate('contacts');await until('contacts-ready');
    simulate({upsert:[]});await until('flushed');
    assert(!packets.some(p=>p.state==='private-directory'));
});

test('a stalled historical reader cannot block a new directory, live delivery, or an online reply',{timeout:7000},async t=>{
    const {until,write,simulate,packets,identity}=await run(t,'private',false,{privateHistoryWindow:1});
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    const send=async event=>{simulate(event);await until('flushed');};
    simulate({syncType:3,messages:Array.from({length:99},(_,i)=>privateRow('old-'+i))});
    const first=await until('private-batch');
    assert.equal(first.flow,true);
    assert.equal(first.texts.length,96);
    simulate({syncType:3,chats:[{id:'12025550104@s.whatsapp.net'}]});
    assert.deepEqual((await until('private-directory')).chats,[{phone:'+12025550104',at:0}]);
    simulate({upsert:[privateRow('live')]});
    assert.equal((await until('private-text')).key,'live');
    const id='B'.repeat(32),phone='+12025550101';
    write({action:'add',phone});write({action:'send',id,phone,text:'test'});
    assert.equal((await until('private-sent')).id,id);
    write({action:'desktop-history-drained',connectionId:'stale'});
    write(readBook);await until('desktop-book');
    await send({upsert:[]});
    assert.equal(packets.filter(p=>p.state==='private-batch').length,1);
    write({action:'desktop-history-drained',connectionId:identity.connectionId});
    const second=await until('private-batch');
    assert.equal(second.flow,true);
    assert.equal(second.texts.length,3);
    assert.equal(new Set([...first.texts,...second.texts].map(x=>x.key)).size,99);
    simulate('reconnect');await until('online');await until('archive-query');
    simulate('proceed');await until('archive-ready');
    write(allPrivate);write(readBook);await until('desktop-book');
    simulate({syncType:3,messages:[privateRow('reset')]});
    assert.equal((await until('private-batch')).texts[0].key,'reset');
});

for(const change of ['dispute','revoke'])
test('a blocked history packet rechecks the original grant and alias before delivery: '+change,{timeout:6000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private',false,{privateHistoryWindow:1});
    const send=async event=>{simulate(event);await until('flushed');};
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    // Equal timestamp rows are reversed. The alias has already been resolved
    // when sending the first 96 texts exhausts the desktop's single credit.
    const other='12025550102@s.whatsapp.net';
    await send({syncType:3,messages:[privateRow('unaffected',other),privateRow('at-boundary','38:1@lid',directPeer),
        ...Array.from({length:96},(_,i)=>privateRow('approved-'+i))]});
    assert.equal(archiveRows(packets).length,96);
    await send({syncType:3,messages:[privateRow('queued',directPeer,'38:3@lid')]});
    if(change==='dispute'){
        await send({upsert:[privateRow('conflict-a','38@lid',directPeer),privateRow('conflict-b','38:2@lid',other)]});
        assert(packets.some(p=>p.state==='private-sync' && p.numberConflict));
    }else{
        write({action:'sync-settings'});write(allPrivate);
    }
    for(let i=0;i<3;i++){
        write({action:'desktop-history-drained'});
        write(readBook);await until('desktop-book');
        await send({upsert:[]});
    }
    await send({syncType:3,messages:[privateRow('fresh',other)]});
    assert.deepEqual(archiveRows(packets).slice(96).map(r=>r.key),change==='dispute'?['unaffected','fresh']:['fresh']);
});

test('directory updates are bounded, sorted by peer freshness and invalidated with the connection grant',{timeout:10000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const headers=()=>packets.filter(p=>p.state==='private-directory');
    const send=async event=>{simulate(event);await until('flushed');};
    const grant=async settings=>{write(settings);write(readBook);await until('desktop-book');};
    const chats=Array.from({length:205},(_,i)=>({
        id:(12026660000+i)+'@s.whatsapp.net',conversationTimestamp:1730000000+i,
        name:'private contact',unreadCount:3,displayName:'private profile'
    }));
    await grant(allPrivate);
    simulate({syncType:3,chats});
    while(headers().length<3)await until('private-directory');
    assert.deepEqual(headers().map(h=>h.chats.length),[100,100,5]);
    assert.deepEqual(headers().flatMap(h=>h.chats),chats.map(c=>({
        phone:'+'+c.id.split('@')[0],at:c.conversationTimestamp
    })));
    await send({chatHeaders:[chats[0],{...chats[1],conversationTimestamp:1730000000}]});
    assert.equal(headers().length,3);
    await send({update:true,chatHeaders:[{id:chats[0].id,lastMessageRecvTimestamp:1730100000}]});
    assert.deepEqual(headers()[3].chats,[{phone:'+12026660000',at:1730100000}]);
    simulate({chatHeaders:[{id:'61@lid'},{id:directPeer}]});
    assert.deepEqual((await until('private-directory')).chats,[{phone:'+12025550101',at:0}]);
    await until('waiting-lid');
    await grant({action:'sync-settings'});
    await grant(allPrivate);
    simulate('proceed');
    await send({alias:{lid:'61@lid',pn:'12025550106@s.whatsapp.net'}});
    assert.equal(headers().length,5);
    assert.equal(archiveRows(packets).length,0);
});

test('restored offline history resumes only on the new connection after desktop reauthorization',{timeout:5000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const grant=async()=>{write(allPrivate);write(readBook);await until('desktop-book');};
    await grant();
    simulate('reconnect');await until('online');await until('archive-query');
    simulate('proceed');await until('archive-ready');
    simulate({syncType:3,chats:[{id:directPeer}],messages:[privateRow('on reconnect')]});
    await until('flushed');
    assert(!packets.some(p=>p.state==='private-directory' || p.state==='private-batch'));
    await grant();
    simulate({upsert:[]});await until('flushed');
    assert.deepEqual(packets.filter(p=>p.state==='private-directory').flatMap(p=>p.chats),[{phone:'+12025550101',at:0}]);
    assert.deepEqual(archiveRows(packets).map(r=>r.key),['on reconnect']);
});

test('interrupted automatic history waits for renewal and backs off twice before stopping',{timeout:6000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private',false,{clock:true});
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    const attempts=()=>calls.filter(x=>x==='sync-attempt').length;
    write({...allPrivate,initialSync:true});
    await until('sync-attempt');
    simulate('reconnect');await until('online');await until('archive-query');
    simulate('proceed');await until('archive-ready');
    await advance(30000);
    assert(!packets.some(p=>p.state==='private-sync' && p.result!=='requested'));
    write(allPrivate);write(readBook);await until('desktop-book');
    await advance(30000);
    assert.equal(packets.filter(p=>p.state==='private-sync').at(-1).result,'scheduled');
    simulate({upsert:[privateRow('live during cooldown')]});await until('flushed');
    assert.deepEqual(archiveRows(packets).map(r=>r.key),['live during cooldown']);
    await advance(840000-1);
    assert.equal(attempts(),1);
    await advance(1);
    assert.equal(attempts(),2);
    await advance(45000);
    const scheduled=packets.filter(p=>p.state==='private-sync').at(-1);
    assert.deepEqual([scheduled.result,scheduled.attempt,scheduled.delaySeconds],['scheduled',2,1755]);
    await advance(1755000-1);
    assert.equal(attempts(),2);
    await advance(1);
    assert.equal(attempts(),3);
    await advance(45000);
    assert.equal(packets.filter(p=>p.state==='private-sync').at(-1).result,'timeout');
    await advance(3600000);
    assert.equal(attempts(),3);
});

test('late history cancels the scheduled retry and manual requests do not repeat',{timeout:6000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private',false,{clock:true});
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    const updates=()=>packets.filter(p=>p.state==='private-sync').map(p=>p.result);
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    await advance(45000);
    assert.equal(updates().at(-1),'scheduled');
    simulate({syncType:6,peerDataRequestSessionId:'session1',messages:[privateRow('late')]});
    await until('flushed');
    assert.equal(updates().at(-1),'received');
    await advance(900000);
    assert.equal(calls.filter(x=>x==='sync-attempt').length,1);
    write({action:'desktop-retry-sync'});await until('sync-attempt');
    await advance(45000);
    assert.equal(updates().at(-1),'timeout');
    await advance(900000);
    assert.equal(calls.filter(x=>x==='sync-attempt').length,2);
});

for(const [code,result] of [[2,'declined'],[4,'unsupported'],[5,'scheduled']])
test('phone response governs automatic history recovery: '+result,{timeout:5000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private',false,{clock:true});
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    // A refusal can arrive after the initial timeout.
    if(code===2){simulate({advance:45000});await until('advanced');}
    simulate({historyResponse:code});await until('flushed');
    assert.equal(packets.filter(p=>p.state==='private-sync').at(-1).result,result);
    simulate({advance:900000});await until('advanced');
    assert.equal(calls.filter(x=>x==='sync-attempt').length,code===5?2:1);
});

test('a silent desktop cannot release the previous private grant by timeout',{timeout:5000},async t=>{
    const {until,simulate,write,calls}=await run(t,'private',false,{clock:true});
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    simulate('reconnect');await until('online');await until('archive-query');
    simulate('proceed');await until('archive-ready');
    // The held batch stays unread and unacknowledged. A busy desktop gets
    // another connection to renew its scope instead of losing the session.
    simulate({advance:45000});await until('retry-unacked');await until('reconnecting');await until('online');
    assert.equal(calls.filter(x=>x==='sync-attempt').length,1);
});

test('a confirmed manual request replaces a pending automatic recovery',{timeout:5000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private',false,{clock:true});
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    simulate({advance:45000});await until('advanced');
    assert.equal(packets.filter(p=>p.state==='private-sync').at(-1).result,'scheduled');
    write({action:'desktop-retry-sync'});await until('sync-attempt');
    simulate({advance:45000});await until('advanced');
    simulate({advance:900000});await until('advanced');
    assert.equal(calls.filter(x=>x==='sync-attempt').length,2);
    assert.equal(packets.filter(p=>p.state==='private-sync').at(-1).result,'timeout');
});

test('a numbered gap keeps the request open; out-of-order repair cancels the timer',{timeout:5000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private',false,{clock:true});
    const last=()=>packets.filter(p=>p.state==='private-sync').at(-1);
    const page=async (chunkOrder,progress)=>{
        simulate({syncType:6,peerDataRequestSessionId:'session1',chunkOrder,progress,messages:[privateRow('page'+chunkOrder)]});
        await until('flushed');
    };
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    await advance(40000);
    await page(0,25);
    assert.equal(last().progress,25);
    await advance(40000); // still making progress, past the original timeout
    await page(2,100);
    assert.deepEqual([last().result,last().gap],['receiving',true]);
    await advance(40000);
    await page(2,100); // duplicates cannot keep the request open forever
    simulate({syncType:3,progress:100,messages:[privateRow('bootstrap')]});await until('flushed');
    simulate({syncType:6,peerDataRequestSessionId:'other',chunkOrder:1,progress:100});await until('flushed');
    await advance(5000);
    assert.deepEqual([last().result,last().gap],['scheduled',true]);
    await page(1,50);
    assert.equal(last().result,'received');
    await advance(30000);
    await page(2,100);
    assert.equal(packets.filter(p=>p.state==='private-sync' && p.result==='received').length,1);
    await advance(1800000);
    assert.equal(calls.filter(x=>x==='sync-attempt').length,1);
});

test('missing final page triggers recovery; only the new session can complete it',{timeout:5000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private',false,{clock:true});
    const last=()=>packets.filter(p=>p.state==='private-sync').at(-1);
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    simulate({syncType:6,peerDataRequestSessionId:'session1',progress:30,messages:[privateRow('first')]});
    await until('flushed');
    await advance(45000);
    assert.equal(last().result,'scheduled');
    simulate({upsert:[privateRow('live')]});await until('flushed');
    await advance(855000);
    assert.deepEqual([last().result,last().attempt],['requested',1]);
    simulate({syncType:6,peerDataRequestSessionId:'session1',progress:100});await until('flushed');
    assert.equal(last().result,'requested');
    simulate({syncType:6,peerDataRequestSessionId:'session2',progress:100,messages:[privateRow('missing')]});
    await until('flushed');
    assert.equal(last().result,'received');
    assert.deepEqual(archiveRows(packets).map(r=>r.key),['first','live','missing']);
    await advance(3600000);
    assert.equal(calls.filter(x=>x==='sync-attempt').length,2);
});

for(const refused of [false,true])
test('reconnect within cooldown after '+(refused?'refusal stays stopped':'success queues catch-up'),{timeout:6000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private',false,{clock:true});
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    simulate(refused?{historyResponse:2}:{syncType:6,peerDataRequestSessionId:'session1',progress:100,messages:[privateRow('first')]});
    await until('flushed');
    simulate('reconnect');await until('online');await until('archive-query');
    simulate('proceed');await until('archive-ready');
    write(allPrivate);write(readBook);await until('desktop-book');
    await advance(30000);
    assert.equal(packets.filter(p=>p.state==='private-sync').at(-1).result,refused?'declined':'scheduled');
    await advance(870000);
    assert.equal(calls.filter(x=>x==='sync-attempt').length,refused?1:2);
});

test('restarted helper needs a fresh grant and retains the remaining backoff and retry budget',{timeout:5000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private',false,{clock:true,retry:2});
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    const last=()=>packets.filter(p=>p.state==='private-sync').at(-1);
    await advance(60000);
    assert.equal(last(),undefined);
    write({...allPrivate,initialSync:true});
    await until('private-sync');
    assert.deepEqual([last().result,last().delaySeconds,last().attempt],['scheduled',1680,2]);
    await advance(1680000);
    assert.deepEqual([last().result,last().attempt],['requested',2]);
    simulate({syncType:6,peerDataRequestSessionId:'session1',progress:55,messages:[privateRow('partial')]});
    await until('flushed');await advance(45000);
    assert.equal(last().result,'partial');
    await advance(3600000);
    assert.equal(calls.filter(x=>x==='sync-attempt').length,1);
    simulate({syncType:6,peerDataRequestSessionId:'session1',progress:100});
    await until('flushed');
    assert.equal(last().result,'received');
});

test('withdrawn scope cancels scheduled history and cannot resume from stale packets',{timeout:5000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private',false,{clock:true});
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    simulate({advance:45000});await until('advanced');
    assert.equal(packets.filter(p=>p.state==='private-sync').at(-1).result,'scheduled');
    write({action:'sync-settings'});write(readBook);await until('desktop-book');
    simulate({syncType:6,peerDataRequestSessionId:'session1',progress:100,messages:[privateRow('withdrawn')]});
    await until('flushed');
    simulate({advance:3600000});await until('advanced');
    assert.equal(calls.filter(x=>x==='sync-attempt').length,1);
    assert.deepEqual(archiveRows(packets),[]);
});

test('one live batch resolves earlier aliases but never links conflicting customer numbers',{timeout:5000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    write(allPrivate);write(readBook);await until('desktop-book');
    const other='12025550102@s.whatsapp.net';
    simulate({upsert:[privateRow('earlier','38:2@lid'),privateRow('later','38@lid',other),
        privateRow('conflict1','33@lid',directPeer),privateRow('conflict2','33:1@lid','12025550103@s.whatsapp.net')]});
    await until('flushed');
    assert.deepEqual(archiveRows(packets).map(r=>[r.key,r.phone]),[['earlier','+12025550102'],['later','+12025550102']]);
});

for(const mode of ['live','history','mapping','next page','archived','revoked','expired'])
test('a stalled reverse archive lookup does not stall another approved conversation: '+mode,{timeout:7000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private',false,{clock:true});
    const send=async data=>{simulate(data);await until('flushed');};
    const phone='12025550883@s.whatsapp.net';
    const seen=()=>archiveRows(packets).map(row=>row.key);
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    await send({update:true,chatHeaders:[{id:mode==='archived'?'83@lid':'82@lid',archived:true}]});
    const blocked=privateRow('reverse',phone),clear=privateRow('verified',directPeer,'33@lid');
    const page={syncType:6,peerDataRequestSessionId:'session1',progress:mode==='next page'?50:100};
    await send(mode==='live'?{upsert:[blocked,clear]}:{...page,messages:[clear,blocked]});
    await send({upsert:[]});
    assert.deepEqual(seen(),['verified']);
    const result=()=>packets.filter(p=>p.state==='private-sync').at(-1);
    if(mode!=='live')assert.equal(result().missingNumbers,true);
    if(mode==='revoked'){
        write({action:'sync-settings'});write(allPrivate);write(readBook);await until('desktop-book');
    }
    if(mode==='expired'){simulate({advance:16000});await until('advanced');}
    if(mode==='mapping')await send({alias:{lid:'83@lid',pn:phone}});
    if(mode==='next page')await send({...page,progress:100,messages:[privateRow('newer',phone,'83@lid')]});
    if(mode==='mapping'||mode==='next page'){
        await send({upsert:[]});
        assert.equal(seen().filter(key=>key==='reverse').length,1);
    }
    simulate('proceed');await send({upsert:[]});await send({upsert:[]});
    if(mode==='next page')assert.deepEqual(seen().sort(),['newer','reverse','verified']);
    else assert.deepEqual(seen(),['history','live','mapping'].includes(mode)?['verified','reverse']:['verified']);
    if(mode==='history')assert.equal(result().result,'received');
    if(mode==='expired')assert.notEqual(result().result,'received');
});

for(const action of ['mapping','cache','late','withdraw','reconnect'])
test('a stalled history alias cannot starve the rest of the page or the next recovery: '+action,{timeout:8000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private',false,{clock:true});
    const send=async data=>{simulate(data);await until('flushed');};
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    const grant=async()=>{write({...allPrivate,initialSync:true});await until('sync-attempt');};
    const seen=()=>archiveRows(packets).map(row=>row.key);
    const status=()=>packets.filter(p=>p.state==='private-sync').at(-1);
    const page={syncType:6,peerDataRequestSessionId:'session1'};
    await grant();
    // Tied history rows arrive newest first. The LID is read first.
    await send({...page,chunkOrder:0,progress:50,messages:[privateRow('same-page'),privateRow('blocked','67:3@lid')]});
    await send({...page,chunkOrder:1,progress:100,messages:[privateRow('next-page')]});
    await send({upsert:[]});
    assert.deepEqual(seen(),['same-page','next-page']);
    assert.deepEqual([status().result,status().missingNumbers],['receiving',true]);
    if(action==='late'){
        await advance(45000);
        assert.equal(status().result,'scheduled');
        await advance(855000);
        await send({...page,peerDataRequestSessionId:'session2',progress:100,messages:[privateRow('caught-up')]});
        assert.equal(calls.filter(x=>x==='sync-attempt').length,2);
    }else if(action==='withdraw'){
        write({action:'sync-settings'});write(allPrivate);write(readBook);await until('desktop-book');
    }else if(action==='reconnect'){
        simulate('reconnect');await until('online');await until('archive-query');
        simulate('proceed');await until('archive-ready');
        write(allPrivate);write(readBook);await until('desktop-book');
    }
    if(action==='cache'){
        simulate('proceed');await send({upsert:[]});
        assert.deepEqual(seen(),['same-page','next-page','blocked']);
    }
    await send({alias:{lid:'67@lid',pn:directPeer}});
    simulate('proceed');await send({upsert:[]});
    const recovered=action==='cache'||action==='mapping';
    assert.deepEqual(seen(),['same-page','next-page',...recovered?['blocked']:action==='late'?['caught-up']:[]]);
    if(recovered||action==='late')assert.equal(status().result,'received');
});

test('an optional folded reaction cannot stall private history or authorize a guessed sender',{timeout:6000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private',false,{clock:true});
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    const item=privateRow('ordinary');
    item.reactions=[{key:{remoteJid:'67@lid',id:'folded',fromMe:false},text:'👍',senderTimestampMs:1730000001000}];
    simulate({syncType:6,peerDataRequestSessionId:'session1',progress:100,messages:[item]});
    await until('flushed');simulate({upsert:[]});await until('flushed');
    assert.deepEqual(archiveRows(packets).map(x=>x.key),['ordinary']);
    assert(!packets.some(x=>x.state==='desktop-reaction'));
    assert.equal(packets.filter(p=>p.state==='private-sync').at(-1).result,'received');
});

for(const repair of [true,false])
test('final history with an unresolved alias '+(repair?'waits for a mapping':'schedules catch-up'),{timeout:5000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private',false,{clock:true});
    const last=()=>packets.filter(p=>p.state==='private-sync').at(-1);
    const send=async event=>{simulate(event);await until('flushed');};
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    await send({syncType:6,peerDataRequestSessionId:'session1',progress:100,
        messages:[privateRow('known'),privateRow('waiting','38:1@lid')]});
    assert.deepEqual([last().result,last().gap,last().missingNumbers],['receiving',true,true]);
    await send({upsert:[privateRow('live')]});
    if(repair){
        await send({alias:{lid:'38@lid',pn:'12025550102@s.whatsapp.net'}});
        assert.equal(last().result,'received');
    }
    await advance(45000);
    assert.equal(last().result,repair?'received':'scheduled');
    await advance(855000);
    assert.equal(calls.filter(x=>x==='sync-attempt').length,repair?1:2);
    if(!repair)await send({syncType:6,peerDataRequestSessionId:'session2',progress:100,
        messages:[privateRow('waiting','38@lid','12025550102@s.whatsapp.net')]});
    assert.equal(last().result,'received');
    assert.deepEqual(archiveRows(packets).map(r=>r.key),['known','live','waiting']);
});

test('later live evidence repairs a waiting alias only under the original grant',{timeout:5000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    const send=async messages=>{simulate({upsert:messages});await until('flushed');};
    write(allPrivate);write(readBook);await until('desktop-book');
    const alias='38@lid',peer='12025550102@s.whatsapp.net';
    await send([privateRow('early',alias)]);
    await send([privateRow('proof',peer,'38:2@lid')]);
    assert.deepEqual(archiveRows(packets).map(r=>[r.key,r.phone]).sort(),[['early','+12025550102'],['proof','+12025550102']]);
    await send([privateRow('withdrawn',alias)]);
    write({action:'sync-settings'});write(allPrivate);write(readBook);await until('desktop-book');
    await send([privateRow('fresh',alias,peer)]);
    assert.deepEqual(archiveRows(packets).map(r=>r.key).sort(),['early','fresh','proof']);
});

test('a burst exceeding the alias wait list queues one cooldown-limited catch-up after successful sync',{timeout:5000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private',false,{clock:true});
    const send=async event=>{simulate(event);await until('flushed');};
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    await send({syncType:6,peerDataRequestSessionId:'session1',progress:100,messages:[privateRow('initial')]});
    await send({upsert:Array.from({length:262},(_,i)=>privateRow('hold'+i,'38@lid'))});
    await send({upsert:[privateRow('live')]});
    const scheduled=packets.filter(p=>p.state==='private-sync' && p.result==='scheduled');
    assert.equal(scheduled.length,1);
    assert.equal(scheduled[0].missingNumbers,true);
    await advance(899999);
    assert.equal(calls.filter(x=>x==='sync-attempt').length,1);
    await advance(1);
    assert.equal(calls.filter(x=>x==='sync-attempt').length,2);
    await send({syncType:6,peerDataRequestSessionId:'session2',progress:100,messages:[privateRow('hold261',directPeer)]});
    assert.deepEqual(archiveRows(packets).map(r=>r.key),['initial','live','hold261']);
});

for(const automatic of [true,false])
test('live alias expiry after '+(automatic?'automatic sync queues one repair':'manual sync cannot grant retries'),{timeout:5000},async t=>{
    const {until,write,simulate,calls,packets}=await run(t,'private',false,{clock:true});
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    write({...allPrivate,initialSync:true,automatic});await until('sync-attempt');
    simulate({syncType:6,peerDataRequestSessionId:'session1',progress:100,messages:[privateRow('before')]});
    await until('flushed');
    simulate({upsert:[privateRow('unknown','38@lid')]});await until('flushed');
    const scheduled=()=>packets.filter(p=>p.state==='private-sync' && p.result==='scheduled');
    await advance(14999);
    assert.equal(scheduled().length,0);
    await advance(1);
    assert.equal(scheduled().length,automatic?1:0);
    assert.equal(calls.filter(x=>x==='saved-retry-1').length,automatic?2:0);
    // Revocation during the cooldown cancels the outstanding intent.
    write({action:'sync-settings'});write(readBook);await until('desktop-book');
    await advance(1800000);
    assert.equal(calls.filter(x=>x==='sync-attempt').length,1);
    assert.deepEqual(archiveRows(packets).map(r=>r.key),['before']);
});

for(const mode of ['consistent','conflicting-pending','conflicting-status','later-inline','later-header','reverse-inline','duplicate-conflict'])
test('history evidence for pending private messages: '+mode,{timeout:6000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private',false,{clock:true});
    const send=async event=>{simulate(event);await until('flushed');};
    const lid='38@lid',a='12025550102@s.whatsapp.net',b='12025550103@s.whatsapp.net';
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    if(mode!=='conflicting-status')await send({upsert:[privateRow('early','38:2@lid')]});
    const conflict=mode.includes('conflict');
    const lidPnMappings=conflict?[{lid,pn:b}]:mode==='consistent'?[{lid,pn:a}]:[];
    if(mode==='duplicate-conflict')lidPnMappings.push({lid,pn:a});
    const chats=mode==='later-header'?[{id:lid,pnJid:a}]:[];
    const later=mode==='reverse-inline'?privateRow('later',a,lid):privateRow('later',lid,chats.length?undefined:a);
    await send({syncType:6,peerDataRequestSessionId:'session1',progress:100,lidPnMappings,chats,
        messages:[privateRow('known'),later]});
    simulate({advance:6000});await until('advanced');
    await send({upsert:[privateRow('end')]});
    const rows=archiveRows(packets),last=packets.filter(p=>p.state==='private-sync').at(-1);
    const phones=key=>rows.filter(r=>r.key===key).map(r=>r.phone);
    assert.deepEqual(phones('known'),['+12025550101']);
    if(conflict){
        assert.deepEqual(phones('early'),[]);
        assert.deepEqual(phones('later'),[]);
        assert.ok(last.gap && last.missingNumbers && last.numberConflict);
        assert.notEqual(last.result,'received');
        simulate({advance:45000});await until('advanced');
        assert.equal(packets.filter(p=>p.state==='private-sync').at(-1).result,'scheduled');
    }else{
        assert.deepEqual(phones('later'),['+12025550102']);
        assert.deepEqual(phones('early'),['+12025550102']);
        assert.equal(last.result,'received');
    }
});

test('a conflicted history page retries only on automatic grants and a clean retry recovers the missing text',{timeout:6000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private',false,{clock:true});
    const send=async event=>{simulate(event);await until('flushed');};
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    const lid='38@lid',pn='12025550102@s.whatsapp.net';
    const last=()=>packets.filter(p=>p.state==='private-sync').at(-1);
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    await send({syncType:6,peerDataRequestSessionId:'session1',progress:100,
        lidPnMappings:[{lid,pn:directPeer}],messages:[privateRow('held',lid,pn)]});
    assert.equal(archiveRows(packets).length,0);
    await advance(45000);
    assert.equal(last().result,'scheduled');
    assert.equal(last().numberConflict,true);
    await advance(855000);
    await send({syncType:6,peerDataRequestSessionId:'session2',progress:100,messages:[privateRow('held',lid,pn)]});
    assert.equal(last().result,'received');
    assert.deepEqual(archiveRows(packets).map(r=>[r.key,r.phone]),[['held','+12025550102']]);
});

test('inline numbers on a later page resolve pending history without a second request',{timeout:6000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private',false,{clock:true});
    const send=async (progress,messages)=>{simulate({syncType:6,peerDataRequestSessionId:'session1',progress,messages});await until('flushed');};
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    await send(50,[privateRow('first','38@lid')]);
    await send(100,[privateRow('second','38:2@lid','12025550102@s.whatsapp.net')]);
    simulate({advance:45000});await until('advanced');
    assert.equal(packets.filter(p=>p.state==='private-sync').at(-1).result,'received');
    assert.equal(calls.filter(c=>c==='sync-attempt').length,1);
    assert.deepEqual(archiveRows(packets).map(r=>[r.key,r.phone]).sort(),
        [['first','+12025550102'],['second','+12025550102']]);
});

test('manual sync reports conflicting mappings without retrying or saving an ambiguous name',{timeout:6000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private',false,{clock:true});
    const lid='38@lid',pn='12025550102@s.whatsapp.net';
    write({...allPrivate,initialSync:true,automatic:false});await until('sync-attempt');
    simulate({syncType:6,peerDataRequestSessionId:'session1',progress:100,
        contacts:[{id:lid,name:'conflicted name'}],lidPnMappings:[{lid,pn}],
        messages:[privateRow('held',lid,directPeer)]});
    await until('flushed');
    simulate({advance:45000});await until('advanced');
    const last=packets.filter(p=>p.state==='private-sync').at(-1);
    assert.equal(last.result,'partial');
    assert.equal(last.numberConflict,true);
    write(readBook);
    assert.deepEqual((await until('desktop-book')).rows,[]);
    simulate({advance:1800000});await until('advanced');
    assert.equal(calls.filter(c=>c==='sync-attempt').length,1);
    assert.deepEqual(archiveRows(packets),[]);
});

for(const mode of ['timeout','overflow','conflict-event','manual'])
test('live gap during initial sync: '+mode,{timeout:6000},async t=>{
    const {until,write,simulate,packets,calls}=await run(t,'private',false,{clock:true});
    const send=async event=>{simulate(event);await until('flushed');};
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    const last=()=>packets.filter(p=>p.state==='private-sync').at(-1);
    const lid='38@lid',pn='12025550102@s.whatsapp.net',other='12025550103@s.whatsapp.net';
    write({...allPrivate,initialSync:true,automatic:mode!=='manual'});await until('sync-attempt');
    const count=mode==='overflow'?257:1;
    await send({upsert:Array.from({length:count},(_,i)=>privateRow('pending'+i,lid))});
    if(mode==='conflict-event'){
        await send({syncType:6,peerDataRequestSessionId:'session1',progress:40,
            lidPnMappings:[{lid,pn:other}],messages:[privateRow('conflict',lid,pn)]});
        await send({alias:{lid,pn:other}});
        await send({alias:{lid,pn:other}});
    }else{
        if(mode!=='overflow')await advance(16000);
        await send({alias:{lid,pn}});
    }
    const pending=()=>archiveRows(packets).filter(r=>r.key.startsWith('pending'));
    assert.equal(pending().length,count-1);
    await send({syncType:6,peerDataRequestSessionId:'session1',progress:100,messages:[privateRow('known')]});
    assert.equal(last().result,'receiving');
    assert.equal(last().missingNumbers,true);
    await advance(45000);
    assert.equal(last().result,mode==='manual'?'partial':'scheduled');
    await advance(900000);
    assert.equal(calls.filter(c=>c==='sync-attempt').length,mode==='manual'?1:2);
    if(mode==='manual')return;
    await send({syncType:6,peerDataRequestSessionId:'session2',progress:100,
        messages:[privateRow('pending'+(count-1),lid,pn)]});
    assert.equal(last().result,'received');
    assert.equal(new Set(pending().map(r=>r.key)).size,count);
    assert.ok(pending().every(r=>r.phone==='+12025550102'));
});

test('manual history cannot reuse a disputed cached alias',{timeout:8000},async t=>{
    const {until,write,simulate}=await run(t,'private',false,{clock:true});
    write({...allPrivate,initialSync:true,automatic:true});await until('sync-attempt');
    const lid='33@lid';
    simulate({syncType:6,peerDataRequestSessionId:'session1',progress:40,
        lidPnMappings:[{lid,pn:'12025550102@s.whatsapp.net'}],
        messages:[privateRow('conflict',lid,'12025550101@s.whatsapp.net')]});
    await until('flushed');
    write({action:'desktop-history',request,phone:'+12025550101',anchor});
    await until('scoped');
    simulate('history');
    const reply=await until('desktop-history');
    assert.equal(reply.result,'returned');
    assert.deepEqual(reply.texts.map(m=>m.id),['C','E']);
    assert.equal(reply.partial,true);
});

test('unrelated final page cannot hide an unresolved alias on a retry',{timeout:6000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private',false,{clock:true});
    const send=async event=>{simulate(event);await until('flushed');};
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    const last=()=>packets.filter(p=>p.state==='private-sync').at(-1);
    const lid='38@lid',pn='12025550102@s.whatsapp.net';
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    await send({syncType:6,peerDataRequestSessionId:'session1',progress:100,
        lidPnMappings:[{lid,pn:directPeer}],messages:[privateRow('held',lid,pn)]});
    await advance(45000);
    await advance(855000);
    await send({syncType:6,peerDataRequestSessionId:'session2',progress:100,messages:[privateRow('other')]});
    assert.equal(last().result,'receiving');
    assert.equal(last().numberConflict,true);
    await advance(45000);
    assert.equal(last().result,'scheduled');
    await advance(1755000);
    await send({syncType:6,peerDataRequestSessionId:'session3',progress:100,messages:[privateRow('held',lid,pn)]});
    assert.equal(last().result,'received');
    assert.deepEqual(archiveRows(packets).map(r=>r.key),['other','held']);
});

test('same identity reconnect keeps alias conflicts through renewed consent',{timeout:7000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private',false,{clock:true});
    const send=async event=>{simulate(event);await until('flushed');};
    const lid='33@lid',pn='12025550102@s.whatsapp.net';
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    await send({syncType:6,peerDataRequestSessionId:'session1',progress:100,
        lidPnMappings:[{lid,pn:directPeer}],messages:[privateRow('held',lid,pn)]});
    simulate('reconnect');await until('online');await until('archive-query');
    simulate('proceed');await until('archive-ready');
    write(allPrivate);write(readBook);await until('desktop-book');
    await send({alias:{lid,pn:directPeer}});
    await send({upsert:[privateRow('unsafe',lid,directPeer),privateRow('safe')]});
    assert.deepEqual(archiveRows(packets).map(r=>r.key),['safe']);
    simulate({advance:30000});await until('advanced');
    assert.equal(packets.filter(p=>p.state==='private-sync').at(-1).numberConflict,true);
});

test('a full batch of stalled scoped lookups leaves direct numbers and cached aliases usable',{timeout:6000},async t=>{
    const {until,simulate,write,packets}=await run(t,'private',false,{clock:true});
    write({action:'sync-settings',known:['+12025550101']});
    write(readBook);await until('desktop-book');
    const items=Array.from({length:128},(_,i)=>privateRow('pending-'+i,(500+i)+'@lid'));
    simulate({upsert:[...items,privateRow('cached','33@lid'),privateRow('direct')]});
    await until('flushed');
    const seen=()=>archiveRows(packets).map(r=>r.key);
    assert.ok(seen().includes('direct'));
    simulate({advance:15000});await until('advanced');
    simulate({upsert:[]});await until('flushed');
    assert.deepEqual(seen(),['direct','cached']);
});

for(const scenario of ['resolved','revoked','expired','conflict','expanded','burst'])
test('a scoped private lookup cannot block a direct message or phone echo: '+scenario,{timeout:6000},async t=>{
    const {until,simulate,write,packets}=await run(t,'private',false,{clock:true});
    const grant=async known=>{
        write({action:'sync-settings',known,followCustomers:true});
        write(readBook);await until('desktop-book');
    };
    await grant(['+12025550101','+12025550102']);
    const delayed=privateRow('delayed','67@lid',scenario==='conflict'?'12025550102@s.whatsapp.net':undefined);
    const echo=privateRow('echo');echo.key.fromMe=true;
    const items=scenario==='burst'?Array.from({length:129},(_,i)=>privateRow('slow-'+i,'67@lid')):[delayed];
    simulate({type:'append',upsert:[...items,privateRow('unblocked'),echo]});
    await until('waiting-lid');await until('flushed');
    const seen=()=>archiveRows(packets).map(r=>[r.key,r.phone,r.outgoing]);
    const expected=[['unblocked','+12025550101',false],['echo','+12025550101',true]];
    assert.deepEqual(seen(),expected);
    if(scenario==='revoked'){
        await grant(['+12025550102']);
        await grant(['+12025550101','+12025550102']);
    }
    if(scenario==='expired'){simulate({advance:15000});await until('advanced');}
    if(scenario==='expanded')await grant(['+12025550101','+12025550102','+12025550103']);
    simulate('proceed');simulate({upsert:[]});await until('flushed');
    if(['resolved','expanded','burst'].includes(scenario))for(const item of items)
        expected.push([item.key.id,'+12025550101',false]);
    assert.deepEqual(seen(),expected);
    assert(!packets.some(p=>p.state==='private-sync' && p.gap));
});

for(const scenario of ['mapping','expired','withdrawn'])
test('a stalled live Signal lookup does not block the batch or lose its pending alias: '+scenario,{timeout:6000},async t=>{
    const {until,simulate,write,packets}=await run(t,'private',false,{clock:true});
    const send=async event=>{simulate(event);await until('flushed');};
    const seen=()=>archiveRows(packets).map(r=>[r.key,r.phone,r.outgoing]);
    const lid='67@lid',pn='12025550102@s.whatsapp.net';
    const pending=privateRow('pending',lid);
    pending.key.fromMe=true;
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    await send({syncType:6,peerDataRequestSessionId:'session1',progress:100,messages:[privateRow('initial')]});
    simulate({type:'append',upsert:[pending,privateRow('live')]});
    await until('waiting-lid');await until('flushed');
    const expected=[['initial','+12025550101',false],['live','+12025550101',false]];
    assert.deepEqual(seen(),expected);
    if(scenario==='expired'){
        simulate({advance:15000});await until('advanced');
        assert.equal(packets.filter(p=>p.state==='private-sync' && p.result==='scheduled').length,1);
    }else if(scenario==='withdrawn'){
        write({action:'sync-settings'});write(allPrivate);write(readBook);await until('desktop-book');
    }else expected.push(['pending','+12025550102',true]);
    await send({alias:{lid,pn}});
    assert.deepEqual(seen(),expected);
    simulate('proceed');await send({alias:{lid,pn}});
    assert.deepEqual(seen(),expected);
});

test('a full alias queue still delivers immediately resolvable Signal addresses',{timeout:6000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private',false,{clock:true});
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    simulate({upsert:[...Array.from({length:256},(_,i)=>privateRow('hold'+i,'38@lid')),
        privateRow('cached','33@lid'),privateRow('plain')]});
    await until('flushed');
    simulate({upsert:[]});await until('flushed');
    assert.deepEqual(archiveRows(packets).map(r=>r.key),['cached','plain']);
    assert(!packets.some(p=>p.state==='private-sync' && p.gap));
});

test('a silent Signal cache update during the existing grant can still fill a gap',{timeout:6000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private',false,{clock:true});
    write({...allPrivate,initialSync:true});await until('sync-attempt');
    simulate({upsert:[privateRow('late-cache','38@lid')]});await until('flushed');
    simulate('cache-number');await until('cache-number');
    simulate({advance:4500});await until('advanced');
    simulate({advance:500});await until('advanced');
    assert.deepEqual(archiveRows(packets).map(r=>[r.key,r.phone]),[['late-cache','+12025550101']]);
    assert(!packets.some(p=>p.state==='private-sync' && p.gap));
});

for(const decision of ['approved','disputed','revoked'])
test('live alias delivery rechecks the grant and conflicts after archive verification: '+decision,{timeout:6000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private',false,{archive:'pending'});
    const send=async event=>{simulate(event);await until('flushed');};
    const lid='38@lid',alias='38:4@lid',pn=directPeer;
    write(allPrivate);write({action:'media-setting',enabled:true});write(readBook);await until('desktop-book');
    const photo={...privateRow('photo',alias),message:{imageMessage:{fileLength:12}}};
    await send({upsert:[privateRow('pending',alias),photo]});
    // Both rows have left the wait list but still need the archive decision.
    await send({alias:{lid,pn}});
    assert.equal(archiveRows(packets).length,0);
    if(decision==='disputed'){
        await send({upsert:[privateRow('one',lid,pn),privateRow('two',lid,'12025550102@s.whatsapp.net')]});
        assert.ok(packets.some(p=>p.state==='private-sync' && p.numberConflict));
    }
    if(decision==='revoked'){
        write({action:'sync-settings'});write(allPrivate);write(readBook);await until('desktop-book');
    }
    simulate('proceed');await until('archive-ready');
    await send({upsert:[privateRow('fresh','12025550103@s.whatsapp.net')]});
    const keys=archiveRows(packets).map(r=>r.key);
    const media=packets.filter(p=>p.state==='private-media-offer').map(p=>p.key);
    assert.deepEqual({keys,media},decision==='approved'?{keys:['pending','fresh'],media:['photo']}:{keys:['fresh'],media:[]});
});

for(const type of ['notify','append'])
test('a stalled folded reaction cannot hold up a private '+type+' batch',{timeout:6000},async t=>{
    const {until,write,simulate,packets}=await run(t,'private');
    write(allPrivate);write(readBook);await until('desktop-book');
    const original=privateRow('first'),at=1730000002012;
    const reaction=(remoteJid,fromMe)=>({key:{remoteJid,id:'control',fromMe},text:'🙏',senderTimestampMs:at});
    original.reactions=[reaction('67@lid',false),reaction(directPeer,true)];
    simulate({type,upsert:[original,privateRow('next')]});
    await until('waiting-lid');await until('flushed');
    simulate({upsert:[]});await until('flushed');
    const rows=()=>archiveRows(packets).map(row=>[row.key,row.reactions]);
    const expected=[['first',[{mine:true,emoji:'🙏',at}]],['next',undefined]];
    assert.deepEqual(rows(),expected);
    simulate('proceed');simulate({upsert:[]});await until('flushed');
    assert.deepEqual(rows(),expected);
});

test('private and group sockets follow the configured HTTPS proxy without exposing unrelated environment',async t=>{
    for(const [mode,proxy] of [['private','on'],[true,'on'],[true,'off']]){
        const {calls}=await run(t,mode,false,{proxy});
        assert(calls.includes('proxy-ok'));
    }
});

test('all-room discovery holds the first frame until a fresh catalog and watch confirm it',{timeout:10000},async t=>{
    const {until,write,simulate,directory,packets,calls}=await run(t,true);
    write({action:'watch-groups',allRooms:true,groups:[]});await directory();
    for(const id of ['first','second']){
        simulate({frameMiB:1,id});await until('frame-end');
    }
    const hints=packets.filter(p=>p.state==='group-discovery');
    assert.equal(hints.length,1);
    assert(!hints[0].jid && !hints[0].body && !calls.includes('ignored-first'));
    assert(!packets.some(p=>p.state==='group-text'));
    await directory();
    write({action:'watch-groups',allRooms:true,groups:[{jid,token}]});await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text').map(p=>[p.id,p.token]),[['first',token],['second',token]]);
    assert(!calls.includes('member-query') && !calls.includes('archive-query'));
});

test('all-room discovery survives one stale catalog without decoding unverified frames',{timeout:10000},async t=>{
    const {until,write,simulate,directory,packets,calls}=await run(t,true,false,{clock:true});
    write({action:'watch-groups',allRooms:true,groups:[]});await directory();
    simulate({frameMiB:1,id:'new-join'});await until('frame-end');
    simulate('omit-group-once');await until('omit-group-once');await directory([]);
    write({action:'watch-groups',allRooms:true,groups:[]});
    simulate({advance:16000});await until('advanced');
    assert.equal(packets.filter(p=>p.state==='group-discovery').length,2);
    assert(!packets.some(p=>p.state==='group-text'));
    await directory();
    write({action:'watch-groups',allRooms:true,groups:[{jid,token}]});await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text').map(p=>[p.id,p.token]),[['new-join',token]]);
    assert(!calls.includes('member-query') && !calls.includes('archive-query'));
});

for(const [count,frameMiB] of [[8,1],[128,1/1024]])test('new-room overflow reports only after a current grant at '+count+' frames',{timeout:30000},async t=>{
    const {until,write,simulate,directory,packets,calls}=await run(t,true,false,{clock:true});
    write({action:'watch-groups',allRooms:true,groups:[]});await directory();
    const gaps=()=>packets.filter(p=>p.state==='group-discovery-gap');
    for(let i=0;i<count+2;i++){
        simulate({frameMiB,id:'queued-'+i});
        await until('frame-end');
    }
    assert.equal(gaps().length,0);
    simulate('omit-group-once');await until('omit-group-once');await directory([]);
    write({action:'watch-groups',allRooms:true,groups:[]});
    simulate({advance:16000});await until('advanced');
    assert.equal(gaps().length,0);
    await directory();
    assert.equal(gaps().length,0);
    write({action:'watch-groups',allRooms:true,groups:[{jid,token}]});await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text').map(p=>p.id),
        Array.from({length:count},(_,i)=>'queued-'+i));
    assert.equal(gaps().length,1);
    assert.equal(gaps()[0].jid,jid);
    assert.equal(gaps()[0].token,token);
    assert(!JSON.stringify(gaps()).includes('queued-'));
    write({action:'watch-groups',allRooms:true,groups:[{jid,token}]});await directory();
    assert.equal(gaps().length,1);
    assert(!calls.includes('member-query') && !calls.includes('archive-query'));
});

test('oversized first frame retains only a bounded warning pending renewed group membership',{timeout:20000},async t=>{
    const {until,write,simulate,directory,packets,watch}=await run(t,true,false,{clock:true});
    const offer=async id=>{
        write({action:'watch-groups',allRooms:true,groups:[]});await directory();
        simulate({frameMiB:9,id});await until('frame-end');
    };
    await offer('unwatched');
    await directory();
    write({action:'watch-groups',allRooms:true,groups:[]});await directory();
    write({action:'watch-groups',allRooms:true,groups:[{jid,token}]});await directory();
    assert(!packets.some(p=>p.state==='group-discovery-gap'));
    await offer('revoked');
    watch([]);await directory();
    write({action:'watch-groups',allRooms:true,groups:[{jid,token}]});await directory();
    assert(!packets.some(p=>p.state==='group-discovery-gap'));
    await offer('expired');
    simulate({advance:61000});await until('advanced');
    await directory();
    write({action:'watch-groups',allRooms:true,groups:[{jid,token}]});await directory();
    assert(!packets.some(p=>p.state==='group-discovery-gap' || p.state==='group-text'));
    await offer('too-large');
    simulate('omit-group-once');await until('omit-group-once');await directory([]);
    write({action:'watch-groups',allRooms:true,groups:[]});
    const hints=()=>packets.filter(p=>p.state==='group-discovery').length;
    const before=hints();
    simulate({advance:16000});await until('advanced');
    assert.equal(hints(),before+1);
    await directory();
    write({action:'watch-groups',allRooms:true,groups:[{jid,token}]});await directory();
    assert.equal(packets.filter(p=>p.state==='group-discovery-gap').length,1);
    assert(!packets.some(p=>p.state==='group-text'));
});

test('all-room discovery preserves a later group and its overflow after the first group expires',{timeout:10000},async t=>{
    const {until,write,simulate,directory,packets}=await run(t,true,false,{clock:true});
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    write({action:'watch-groups',allRooms:true,groups:[]});await directory();
    simulate({frameMiB:1,id:'unlisted',from:'987654321@g.us'});await until('frame-end');
    await advance(15000);await advance(15000);await advance(10000);
    simulate({frameMiB:1,id:'later'});await until('frame-end');
    simulate({frameMiB:9,id:'too-large'});await until('frame-end');
    await advance(6000);
    assert.equal(packets.filter(p=>p.state==='group-discovery').length,4);
    assert(!packets.some(p=>p.state==='group-text'||p.state==='group-discovery-gap'));
    await directory();
    write({action:'watch-groups',allRooms:true,groups:[{jid,token}]});await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text').map(p=>[p.id,p.token]),[['later',token]]);
    assert.deepEqual(packets.filter(p=>p.state==='group-discovery-gap').map(p=>[p.jid,p.token]),[[jid,token]]);
    await advance(60000);
    assert.equal(packets.filter(p=>p.state==='group-discovery').length,4);
});

test('all-room discovery expires each frame without extending older frames or alerts',{timeout:10000},async t=>{
    const {until,write,simulate,directory,packets}=await run(t,true,false,{clock:true});
    write({action:'watch-groups',allRooms:true,groups:[]});await directory();
    simulate({frameMiB:1,id:'first'});await until('frame-end');
    simulate({frameMiB:9,id:'old-overflow'});await until('frame-end');
    simulate({advance:40000});await until('advanced');
    simulate({frameMiB:1,id:'second'});await until('frame-end');
    simulate({advance:5000});await until('advanced');
    await directory();
    write({action:'watch-groups',allRooms:true,groups:[{jid,token}]});await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text').map(p=>p.id),['second']);
    assert(!packets.some(p=>p.state==='group-discovery-gap'));
});

test('all-room discovery enforces expiry and frees capacity even before delayed timers run',{timeout:10000},async t=>{
    const {until,write,simulate,directory,packets}=await run(t,true,false,{clock:true});
    const grant=groups=>write({action:'watch-groups',allRooms:true,groups});
    const frame=async(id,frameMiB)=>{simulate({frameMiB,id});await until('frame-end');};
    const stall=async()=>{simulate({advance:45000,deferTimers:true});await until('advanced');};
    grant([]);await directory();
    await frame('expired',8);await frame('expired-alert',1);
    await stall();await directory();
    grant([{jid,token}]);await directory();
    assert(!packets.some(p=>p.state==='group-text'||p.state==='group-discovery-gap'));
    grant([]);await directory();
    await frame('expired-again',8);await stall();
    await frame('current',1);await directory();
    grant([{jid,token}]);await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text').map(p=>p.id),['current']);
    assert(!packets.some(p=>p.state==='group-discovery-gap'));
});

test('all-room discovery cannot replay after revocation, expiry or under a manual watch',{timeout:10000},async t=>{
    const {until,write,simulate,directory,packets,watch}=await run(t,true,false,{clock:true});
    const frame=async id=>{simulate({frameMiB:1,id});await until('frame-end');};
    await frame('manual');
    write({action:'watch-groups',allRooms:true,groups:[]});await directory();
    await frame('before-revoke');
    watch([]);await directory();
    write({action:'watch-groups',allRooms:true,groups:[]});await directory();
    await frame('expired');simulate({advance:61000});await until('advanced');
    await directory();
    write({action:'watch-groups',allRooms:true,groups:[{jid,token}]});await directory();
    await frame('authorized');await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text').map(p=>p.id),['authorized']);
});

test('all-room discovery coalesces join notices and cannot carry pending frames across sockets',{timeout:10000},async t=>{
    const {until,write,simulate,directory,packets,calls}=await run(t,true);
    const notice=async id=>{simulate({notice:{id,people:[]}});await until('notice-end');};
    await notice('manual');
    assert(!packets.some(p=>p.state==='group-discovery'));
    write({action:'watch-groups',allRooms:true,groups:[]});await directory();
    await notice('one');await notice('two');
    assert.equal(packets.filter(p=>p.state==='group-discovery').length,1);
    simulate({frameMiB:1,id:'old-socket'});await until('frame-end');
    simulate({frameMiB:9,id:'old-overflow'});await until('frame-end');
    simulate('reconnect');await until('online');await directory();
    write({action:'watch-groups',allRooms:true,groups:[{jid,token}]});await directory();
    simulate({frameMiB:1,id:'new-socket'});await until('frame-end');await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text').map(p=>p.id),['new-socket']);
    assert(!packets.some(p=>p.state==='group-discovery-gap'));
    assert(!calls.includes('member-query'));
});

for(const mode of ['retain','expired','manual','omitted'])
test('an old room missing from the first renewed catalog respects the original deadline and selection: '+mode,{timeout:10000},async t=>{
    const {until,write,simulate,directory,packets}=await run(t,true,false,{clock:true});
    const watch=(allRooms,groups)=>write({action:'watch-groups',allRooms,groups});
    const advance=async ms=>{simulate({advance:ms});await until('advanced');};
    watch(true,[{jid,token}]);await directory();
    simulate('reconnect');await until('online');
    simulate({frameMiB:1,id:'early-old'});await until('frame-end');
    await advance(30000);
    if(mode==='omitted')await directory();
    else {simulate('omit-group-once');await until('omit-group-once');await directory([]);}
    watch(mode!=='manual',[]);await directory();
    assert(!packets.some(p=>p.state==='group-text'));
    if(mode==='expired')await advance(15000);
    watch(true,[{jid,token}]);await directory();
    assert.deepEqual(packets.filter(p=>p.state==='group-text').map(p=>p.id),mode==='retain'?['early-old']:[]);
});

for(const mode of ['renew','manual','stale','opening'])
test('all-room reconnect holds a newly joined room across directory renewal: '+mode,{timeout:10000},async t=>{
    const {until,write,simulate,directory,packets,calls}=await run(t,true,false,{preview:mode==='opening'?'new-room-early':false});
    const watch=(allRooms,groups)=>write({action:'watch-groups',allRooms,groups});
    const frame=async id=>{simulate({frameMiB:1,id});await until('frame-end');};
    watch(true,[]);await directory();
    simulate('reconnect');await until('online');
    await frame('before-catalog');
    if(mode==='stale'){
        simulate('omit-group-once');await until('omit-group-once');await directory([]);
        watch(true,[]);await directory();
    }else await directory();
    await frame('before-watch');
    assert(!packets.some(p=>p.state==='group-text'));
    watch(mode!=='manual',[{jid,token}]);await directory();
    watch(true,[{jid,token}]);await directory();
    await frame('live');await directory();
    const ids=packets.filter(p=>p.state==='group-text').map(p=>p.id);
    // After the stale selection, an unlisted frame needs a subsequent catalog.
    const expected=mode==='manual'?['live']:['before-catalog','before-watch','live'];
    if(mode==='opening')expected.unshift('before-open');
    assert.deepEqual(ids,expected);
    assert(!calls.includes('member-query') && !calls.includes('archive-query'));
});

test('group owner updates both permissions once over the seat pipe, never with an old grant or on monitor',{timeout:15000},async t=>{
    const {until,write,calls,watch}=await run(t,true);
    const token='a'.repeat(32),request=n=>String(n).padStart(32,'0');
    watch([{jid,token}]);
    const edit={action:'group-info-edit',jid,token,role:'owner',field:'announce',before:false,value:true};
    write({...edit,connectionId:'old',request:request(1)});
    write({...edit,token:'b'.repeat(32),request:request(2)});
    for(const [i,field] of ['announce','restrict'].entries()){
        write({...edit,field,request:request(3+i)});
        const reply=await until('group-info-edit');
        assert.equal(reply.request,request(3+i));
        assert.equal(reply.result,'accepted');
        write({action:'group-info',jid,token,request:request(5+i)});
        assert.equal((await until('group-info')).data[field],true);
        write({...edit,field,request:request(7+i)});
        assert.equal((await until('group-info-edit')).result,'stale');
    }
    assert.deepEqual(calls.filter(c=>c==='announcement'||c==='locked'),['announcement','locked']);
    const monitor=await run(t,false);
    monitor.watch([{jid,token}]);
    monitor.write({...edit,request:request(9)});
    await monitor.directory();
    assert(!monitor.calls.includes('announcement') && !monitor.calls.includes('group-metadata'));
});

test('seat group info uses only the paired account and its current grant, never the monitor path',{timeout:15000},async t=>{
    const {until,write,packets,calls,watch}=await run(t,true);
    const infoToken='c'.repeat(32),infoRequest='4'.repeat(32);
    watch([{jid,token:infoToken}]);
    write({action:'group-info',jid,token:infoToken,request:infoRequest});
    const info=await until('group-info');
    assert.equal(info.request,infoRequest);
    assert.equal(info.jid,jid);
    assert.equal(info.token,infoToken);
    assert.equal(info.ok,true);
    assert.equal(info.data.id,jid);
    assert.equal(info.data.title,'fixture');
    assert.equal(info.data.description,'fixture description');
    assert.equal(info.data.owner,'4242@lid');
    assert.equal(info.data.ownerPhone,'+12025550199');
    assert.equal(info.data.size,3);
    assert.equal(info.data.complete,true);
    assert.equal(info.data.myRole,'owner');
    assert.deepEqual(info.data.members.map(row=>row.role),['owner','admin','member']);
    assert.equal(info.data.members[0].phone,'+12025550199');
    assert.equal(info.data.members[0].username,'own_user');
    assert.equal(info.data.announce,false);
    assert.equal(info.data.restrict,false);
    assert.equal(info.data.memberAdd,true);
    assert.equal(info.data.joinApproval,false);
    assert.equal(info.data.ephemeral,86400);
    assert.equal(info.data.created,1700000000);
    assert(!Object.hasOwn(info.data,'inviteCode') && !Object.hasOwn(info.data,'imgUrl'));

    write({action:'group-info',jid,token:'d'.repeat(32),request:infoRequest});
    watch([]);
    write({action:'group-info',jid,token:infoToken,request:infoRequest});
    watch([{jid,token:infoToken}]);
    write({action:'group-info',jid,token:infoToken,request:infoRequest});
    const again=await until('group-info');
    assert.equal(again.token,infoToken);
    assert.equal(packets.filter(p=>p.state==='group-info').length,2);
    assert.equal(calls.filter(x=>x==='group-metadata').length,2);

    const monitor=await run(t,false);
    monitor.watch([{jid,token:infoToken}]);
    monitor.write({action:'group-info',jid,token:infoToken,request:infoRequest});
    await monitor.directory();
    assert(!monitor.calls.includes('group-metadata'));
    assert(!monitor.packets.some(p=>p.state==='group-info'));
});
