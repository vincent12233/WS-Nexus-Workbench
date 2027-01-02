const address=phone=>phone.slice(1)+'@s.whatsapp.net';
const number=jid=>/^([1-9]\d{6,14})(?::\d+)?@s\.whatsapp\.net$/.exec(jid)?.[1];
const label=value=>typeof value==='string' && value.length<=256 ? value.replace(/[\0-\x1f\x7f]/g,' ').trim() : '';
const selfLimits={name:25,about:139};
const audiences=new Set(['profile','status']);
const audienceValues=new Set(['all','contacts','none']);
const selfFields=new Set([...Object.keys(selfLimits),...audiences]);

// Query directly so a profile refresh never replaces the SDK's receipt cache.
// Ignore duplicate, missing or malformed categories; never project exception lists.
async function privacySettings(socket,field){
    const result=await socket.query({tag:'iq',attrs:{xmlns:'privacy',to:'@s.whatsapp.net',type:'get'},
        content:[{tag:'privacy',attrs:{}}]});
    const groups=result?.content?.filter(x=>x?.tag==='privacy');
    if(result?.attrs?.type==='error'||groups?.length!==1 || !Array.isArray(groups[0].content))return {};
    const prefs={},items=groups[0].content;
    for(const key of field?[field]:['last','online','profile','status','readreceipts','groupadd']){
        const rows=items.filter(x=>x?.tag==='category' && x.attrs?.name===key);
        if(rows.length!==1)continue;
        const {attrs:{value},content}=rows[0];
        if(audiences.has(key)){
            if(value==='contact_blacklist')prefs[key]=value;
            else if(audienceValues.has(value) && (content==null || Array.isArray(content)&&!content.length))prefs[key]=value;
        }else if(['all','contacts','contact_blacklist','none','match_last_seen'].includes(value))prefs[key]=value;
    }
    return prefs;
}
const loneSurrogate=value=>{
    for(let i=0;i<value.length;i++){
        const code=value.charCodeAt(i);
        if(code>=0xd800 && code<=0xdbff){
            const next=value.charCodeAt(++i);
            if(!(next>=0xdc00 && next<=0xdfff))return true;
        }else if(code>=0xdc00 && code<=0xdfff)return true;
    }
    return false;
};
// Validate the two text fields and exact audience choices. The value shown in the
// preview is exactly the value handed to the SDK after this check.
export function selfValue(field,value){
    if(audiences.has(field))return audienceValues.has(value)?value:undefined;
    if(!selfFields.has(field) || typeof value!=='string' || value.length>1024)return;
    if(/[\0-\x1f\x7f-\x9f\u2028\u2029\ufeff]/.test(value) || loneSurrogate(value))return;
    const text=value.trim();
    if([...text].length>selfLimits[field])return;
    if(field==='name' && !text)return;
    return text;
}

// In the pinned USyncStatusProtocol a null status on the owner's status
// record is empty. An absent record and the 401 sentinel '' are unreadable.
function ownAbout(rows,phone){
    const matches=rows.filter(row=>number(row?.id)===phone.slice(1));
    if(matches.length!==1)return;
    const value=matches[0].status?.status;
    if(value===null)return '';
    if(typeof value!=='string'||!value.trim()||value.length>512||loneSurrogate(value))return;
    return value.replace(/[\0-\x1f\x7f]/g,' ').trim();
}

// Read the linked identity only. Never accept a target JID from the UI, and
// never share the SDK privacy cache with an in-flight read receipt decision.
export function ownProfile(socket,{connectionId,active,identity,emit,timeouts={}}){
    let pending,editing;
    const readTimeout=timeouts.read??12000,editTimeout=timeouts.edit??15000,aboutTimeout=timeouts.about??6000;
    return function requestSelf(cmd){
        if(cmd.action==='desktop-self-edit')return requestSelfEdit(cmd);
        if(cmd.action!==undefined && cmd.action!=='desktop-self')return;
        const {request}=cmd;
        if(cmd.connectionId!==connectionId || typeof request!=='string' || !/^[a-f0-9]{32}$/.test(request))return;
        if(cmd.cancel){
            if(pending?.request===request)pending.abort();
            return;
        }
        if(!active() || cmd.phone!==undefined || cmd.jid!==undefined || cmd.id!==undefined)return;
        if(cmd.field!==undefined && !selfFields.has(cmd.field))return;
        const {phone}=identity();
        if(!/^\+[1-9]\d{6,14}$/.test(phone))return;
        pending?.abort();
        const stop=pending=new AbortController();
        stop.request=request;
        const signal=stop.signal,jid=address(phone);
        const allowed=()=>!signal.aborted && active() && identity().phone===phone;
        const fields={privacy:{}};
        const timer=setTimeout(finish,readTimeout);
        signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
        function finish(){
            if(!allowed())return;
            const name=label(identity().name);
            stop.abort();
            if(pending===stop)pending=null;
            emit('desktop-self',{request,phone,name,...fields});
        }
        async function read(type){
            if(type==='photo'){
                const data=await portraitData(socket,phone,signal,true,allowed);
                if(allowed())fields.data=data;
            }else if(type==='privacy'){
                const prefs=await privacySettings(socket,cmd.field);
                if(allowed())fields.privacy=prefs;
            }else{
                const rows=await socket.fetchStatus(jid);
                if(!allowed() || !Array.isArray(rows))return;
                const about=ownAbout(rows,phone);
                if(about!==undefined)fields.about=about;
            }
        }
        // A missing photo or unavailable privacy category must not hide the other fields.
        const categories=cmd.field===undefined?['photo','about','privacy']:cmd.field==='about'?['about']:
            audiences.has(cmd.field)?['privacy']:[];
        return Promise.allSettled(categories.map(read)).then(finish);
    };

    // Updating a profile is never retried automatically. An update that timed
    // out or threw is reported as uncertain so a later read, not a resend,
    // establishes what actually happened. Once the SDK call starts, replacing
    // or cancelling the request cannot undo it; only a real identity change
    // suppresses the packet.
    function requestSelfEdit(cmd){
        const {request}=cmd;
        if(cmd.connectionId!==connectionId || typeof request!=='string' || !/^[a-f0-9]{32}$/.test(request))return;
        if(cmd.cancel===true){
            if(editing?.request===request && !editing.writing){
                editing.settled=true;
                editing=null;
            }
            return;
        }
        if(cmd.phone!==undefined || cmd.jid!==undefined || cmd.id!==undefined || !active())return;
        const {phone}=identity();
        if(!/^\+[1-9]\d{6,14}$/.test(phone))return;
        const field=cmd.field,before=cmd.before,value=selfValue(field,cmd.value);
        if(!selfFields.has(field) || audiences.has(field) && !audienceValues.has(before) ||
            typeof before!=='string' || before.length>(field==='name'?256:512) || value===undefined){
            emit('desktop-self-edit',{request,phone,field,result:'invalid'});
            return;
        }
        if(editing){
            // A duplicate packet for the operation already in flight must not
            // issue a second update. A genuinely new request is told it is busy.
            if(editing.request!==request && editing.phone===phone && active() && identity().phone===phone)
                emit('desktop-self-edit',{request,phone,field,before,value,result:'busy'});
            return;
        }
        if(value===before){
            emit('desktop-self-edit',{request,phone,field,before,value,result:'invalid',reason:'nochange'});
            return;
        }
        const operation=editing={request,phone,field,before,value,settled:false};
        const jid=address(phone);
        let timer;
        const same=()=>active() && identity().phone===phone;
        function finish(result,extra={},stillWriting=false){
            if(operation.settled)return;
            operation.settled=true;
            if(!stillWriting && editing===operation)editing=null;
            clearTimeout(timer);
            if(!same())return;
            emit('desktop-self-edit',{request,phone,field,before,value,result,...extra});
        }
        function currentWithin(ms){
            return new Promise(resolve=>{
                let done=false;
                const settle=value=>{if(!done){done=true;clearTimeout(wait);resolve(value);}};
                const wait=setTimeout(()=>settle({timeout:true}),ms);
                try{
                    const privacy=audiences.has(field);
                    Promise.resolve(privacy?privacySettings(socket,field):socket.fetchStatus(jid)).then(
                        data=>settle({current:privacy?data[field]:Array.isArray(data)?ownAbout(data,phone):undefined}),
                        ()=>settle({unavailable:true}));
                }catch{settle({unavailable:true});}
            });
        }
        return (async()=>{
            try{
                const method={name:'updateProfileName',about:'updateProfileStatus',
                    profile:'updateProfilePicturePrivacy',status:'updateStatusPrivacy'}[field];
                if(typeof socket[method]!=='function'){finish('unavailable');return;}
                if(field==='name'){
                    const current=label(identity().name);
                    if(!current){finish('unavailable');return;}
                    if(current!==before){finish('stale',{current});return;}
                }else{
                    const read=await currentWithin(aboutTimeout);
                    if(operation.settled)return;
                    if(read.timeout || read.unavailable){finish('unavailable');return;}
                    const current=read.current;
                    if(current===undefined || audiences.has(field) && !audienceValues.has(current)){finish('unavailable');return;}
                    if(current!==before){finish('stale',{current});return;}
                }
                if(operation.settled)return;
                if(!same()){finish('uncertain',{reason:'disconnected'});return;}
                let update;
                try{
                    operation.writing=true;
                    update=socket[method](value);
                }catch{finish('uncertain',{reason:'error'});return;}
                if(!update || typeof update.then!=='function'){finish('uncertain',{reason:'error'});return;}
                // A timeout isn't a cancellation. Do not let a second write
                // race a still-running first one on this socket.
                timer=setTimeout(()=>finish('uncertain',{reason:'timeout'},true),editTimeout);
                Promise.resolve(update).then(()=>finish('accepted'),()=>finish('uncertain',{reason:'error'}))
                    .finally(()=>{if(editing===operation)editing=null;});
            }catch{
                finish('uncertain',{reason:'error'});
            }
        })();
    }
}

// The URL supplied by the device stays in this process. Never follow a redirect.
export async function portraitData(socket,phone,signal,thumbnail=false,permitted=()=>true,transient=()=>{}){
    return readPortrait(socket,address(phone),signal,thumbnail,permitted,transient);
}

async function readPortrait(socket,jid,signal,thumbnail,permitted,transient,group=false){
    try{
        const raw=await socket.profilePictureUrl(jid,thumbnail?'preview':'image',10000);
        if(!raw)return '';
        if(signal?.aborted || !permitted())return '';
        const url=new URL(raw);
        if(url.protocol!=='https:' || url.username || url.password || url.port ||
            !/\.(?:whatsapp\.net|fbcdn\.net|whatsapp\.com)$/.test(url.hostname))return group?null:'';
        const timeout=AbortSignal.timeout(10000);
        const response=await fetch(url,{redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout});
        if(response.status===408 || response.status===429 || response.status>=500)transient(response.status);
        if(!response.ok || !response.body)return group?null:'';
        const chunks=[];
        let size=0;
        for await(const chunk of response.body){
            size+=chunk.length;
            if(size>(thumbnail?512:4096)*1024)return group?null:'';
            chunks.push(chunk);
        }
        return group && !size?null:Buffer.concat(chunks).toString('base64');
    }catch(error){
        const status=error?.output?.statusCode;
        if(group)return [401,403,404].includes(status)?'':null;
        if(!signal?.aborted && (status===408 || status===429 || status>=500 || error?.name==='TimeoutError' ||
            ['ECONNRESET','ETIMEDOUT','EAI_AGAIN'].includes(error?.cause?.code??error?.code)))transient(status);
        return '';
    }
}

// Fetch only the thumbnail for each current, selected group. Never put image
// downloads on the message/roster path or publish a result after a token rotates.
export function groupPictures(socket,{selected,emit}){
    const pending=new Map(),last=new Map();
    let grants=new Map(),busy=false,active,timer,closed=false;
    const allowed=(jid,token)=>!closed && grants.get(jid)===token && selected(jid,token);
    async function pump(){
        if(busy || closed || timer)return;
        for(const [jid,token] of pending){
            pending.delete(jid);
            if(!allowed(jid,token))continue;
            busy=true;
            const abort=new AbortController();
            active={jid,token,abort};
            try{
                const valid=()=>!abort.signal.aborted && allowed(jid,token);
                const data=await readPortrait(socket,jid,abort.signal,true,valid,()=>{},true);
                if(valid() && data!==null){
                    last.set(jid,Date.now());
                    await emit('group-picture',{jid,token,data});
                }
            }catch{ /* Optional image errors never interrupt receiving. */ }
            finally{
                busy=false;
                active=undefined;
                if(!closed && pending.size){
                    timer=setTimeout(()=>{timer=undefined;void pump();},400);
                    timer.unref();
                }
            }
            break;
        }
    }
    function refresh(){
        for(const [jid,token] of grants){
            if(!/^\d{5,20}(?:-\d{5,20})?@g\.us$/.test(jid) || !allowed(jid,token) ||
                active?.jid===jid && active.token===token || Date.now()-(last.get(jid)??0)<300000)continue;
            pending.set(jid,token);
        }
        void pump();
    }
    socket.ev.on('contacts.update',rows=>{
        for(const row of rows){
            if(!row || row.imgUrl===undefined || !grants.has(row.id))continue;
            const jid=row.id,token=grants.get(jid);
            if(!allowed(jid,token))continue;
            last.delete(jid);
            if(active?.jid===jid)active.abort.abort();
            pending.set(jid,token);
        }
        void pump();
    });
    return {
        refresh,
        watch(next){
            const previous=grants;
            grants=new Map(next);
            if(active && !allowed(active.jid,active.token))active.abort.abort();
            for(const jid of last.keys())if(grants.get(jid)!==previous.get(jid))last.delete(jid);
            pending.clear();
            refresh();
        },
        close(){
            closed=true;
            clearTimeout(timer);
            grants.clear();pending.clear();last.clear();
            active?.abort.abort();
        }
    };
}

const lidOf=jid=>/^(\d{1,22})(?::\d+)?@lid$/.exec(jid)?.[1];
const limit=10000;

// One short-lived cache per connection. A book request reads existing private
// events only. It never asks the phone for history or probes unfamiliar numbers.
export function deviceContacts(socket,{connectionId,emit,allowed,permits,active,includes,media,manualBatch,
    all=()=>false,own=()=>false,ready=()=>true,archiveWork,historyPage=batch=>batch}){
    const seen=new Map(),lookups=new Map(),waitingNames=new Set();
    let page,truncated=false,generation=0;
    function save(phone,name,pushname,lid){
        const jid=address(phone);
        if(!includes(phone) || own({identity:lid||jid,phone}) || !permits(jid,lid))return;
        const previous=seen.get(phone);
        const row={phone,uid:lid||previous?.uid||jid,
            name:name===undefined?previous?.name||'':label(name),
            pushname:pushname===undefined?previous?.pushname||'':label(pushname)};
        seen.delete(phone);
        if(seen.size>=limit){seen.delete(seen.keys().next().value);truncated=true;}
        seen.set(phone,row);
        // The first capture can run before the phone supplies a push name.
        // Wake only an already requested lookup. Never send the name here.
        if(row.pushname && ready() && permits(jid,row.uid) && waitingNames.delete(phone))
            emit('desktop-name-ready',{connectionId,phone});
    }
    async function contacts(rows,mappings=[]){
        if(!active() || !rows.length)return;
        // An approved history batch may arrive while the initial archive index is loading.
        if(!ready()){
            if(!all())return;
            const grant=generation;
            await archiveWork?.();
            if(grant!==generation || !active() || !ready() || !all())return;
        }
        const aliases=new Map();
        for(const pair of mappings){
            const lid=lidOf(pair.lid),pn=number(pair.pn);
            if(lid && pn)aliases.set(lid,aliases.has(lid)&&aliases.get(lid)!==pn?null:pn);
        }
        for(const row of rows){
            const pn=number(row.id),other=number(row.phoneNumber),id=lidOf(row.id),alt=lidOf(row.lid);
            if(!pn && !id || row.phoneNumber && (!other || pn && pn!==other) || id && alt && id!==alt)continue;
            const lid=id||alt;
            const mapped=aliases.get(lid);
            if(mapped===null || mapped && (pn||other) && mapped!==(pn||other))continue;
            const phone=pn||other||mapped;
            if(phone)save('+'+phone,row.name,row.notify,lid && lid+'@lid');
        }
    }
    socket.ev.on('contacts.upsert',contacts);
    socket.ev.on('contacts.update',contacts);
    socket.ev.on('messaging-history.set',batch=>{
        if(manualBatch(batch))return;
        const page=historyPage(batch);
        void contacts(page.contacts??[],page.lidPnMappings);
    });
    function directory(people){
        // These chat numbers have already been resolved by the history reader.
        // A chat title must not overwrite a device contact's own saved name.
        if(!active() || !all())return;
        for(const {phone,name} of people)if(!seen.get(phone)?.name)save(phone,name||undefined);
    }
    function observe(phone,item){
        if(item.key?.fromMe===false && active() && (item.pushName || !seen.has(phone)))save(phone,undefined,item.pushName);
    }
    function book({request,offset,connectionId:id,cancel}){
        if(!active() || id!==connectionId || !/^[0-9a-f]{32}$/.test(request))return;
        if(cancel){if(page?.request===request)page=undefined;return;}
        const header={connectionId,request,offset};
        const unavailable=()=>emit('desktop-book',{...header,result:'unavailable',rows:[],more:false,truncated:false});
        if(!all() || !ready()){page=undefined;return unavailable();}
        if(offset===0)page={request,offset,phones:[...seen.keys()].reverse(),truncated};
        if(page?.request!==request || offset!==page.offset)return unavailable();
        // Freeze row order between calls. Skip withdrawn contacts even if this
        // means advancing past more than one source page to fill a result.
        const rows=[];
        while(page.phones.length && rows.length<200){
            const row=seen.get(page.phones.pop());
            if(row && includes(row.phone) && permits(address(row.phone),row.uid))rows.push(row);
        }
        page.offset+=rows.length;
        const more=page.phones.length>0;
        emit('desktop-book',{...header,result:'ok',rows,more,truncated:page.truncated});
        if(!more)page=undefined;
    }
    async function lookup({request,phone,photo,connectionId:id,cancel,thumbnail=false,capture=false,publicName=false,customerPortrait=false,viewCard=false}){
        if(!active() || id!==connectionId || !/^[0-9a-f]{32}$/.test(request) ||
            typeof thumbnail!=='boolean' || typeof capture!=='boolean' || typeof publicName!=='boolean' || publicName && !capture)return;
        // An open chat may display its own preview without authorizing downloads
        // of message attachments, full-size portraits or background capture.
        if(typeof viewCard!=='boolean' || viewCard && (!thumbnail || photo!==true || capture || publicName || customerPortrait))return;
        const slot=viewCard?'card':capture?'capture':thumbnail?'preview':'contact';
        const previous=lookups.get(slot);
        if(cancel){
            if(previous?.request===request)previous.abort();
            return;
        }
        previous?.abort();
        const controller=new AbortController();
        controller.request=request;
        lookups.set(slot,controller);
        const {signal}=controller;
        const permitted=()=>ready() && active() && !signal.aborted && typeof phone==='string' && /^\+[1-9]\d{6,14}$/.test(phone) &&
            !own({phone,identity:address(phone)}) && includes(phone) &&
            customerPortrait===(capture && photo===true && !thumbnail) && (!capture || photo===true || publicName) &&
            (photo===false && !thumbnail || (photo===true && (media() || viewCard)));
        const approved=permitted() && await allowed(address(phone));
        const valid=()=>approved && permitted() && permits(address(phone));
        let retryPhoto;
        const failed=status=>{if(capture)retryPhoto=status===429?'limited':'transient';};
        const data=photo && valid()?await portraitData(socket,phone,signal,thumbnail,valid,failed):'';
        if(lookups.get(slot)===controller)lookups.delete(slot);
        if(signal.aborted || !active())return;
        const header={request,connectionId,phone,thumbnail,capture};
        if(viewCard)header.viewCard=true;
        if(customerPortrait===true)header.customerPortrait=true;
        if(publicName)header.publicName=true;
        if(valid()){
            const card=(thumbnail || capture) && !publicName && !viewCard?null:seen.get(phone);
            const pushname=card && permits(address(phone),card.uid)?card.pushname:undefined;
            if(publicName && !pushname){
                if(waitingNames.size>=limit)waitingNames.delete(waitingNames.values().next().value);
                waitingNames.add(phone);
            }
            if(retryPhoto)header.retryPhoto=retryPhoto;
            emit('desktop-contact',{...header,result:'ok',name:capture||viewCard?undefined:card?.name,pushname,data});
        }else emit('desktop-contact',{...header,result:'unavailable'});
    }
    function reset(){
        generation++;page=undefined;truncated=false;seen.clear();waitingNames.clear();
        for(const controller of lookups.values())controller.abort();
        lookups.clear();
    }
    return {observe,directory,lookup,book,reset};
}

// Asks WhatsApp about the one number the operator typed to start a chat. Nothing
// else may be looked up, no name or photo is read and the answer is not kept.
export function numberCheck(socket,{connectionId,emit,active,ready,permits,allowed,includes,own}){
    let latest;
    return async function check({request,phone,connectionId:id}){
        if(!active() || id!==connectionId || typeof request!=='string' || !/^[0-9a-f]{32}$/.test(request))return;
        latest=request;
        const jid=typeof phone==='string' && /^\+[1-9]\d{6,14}$/.test(phone)?address(phone):'';
        const valid=()=>jid && latest===request && active() && ready() && includes(phone) && permits(jid) && !own({phone,identity:jid});
        let found;
        try{
            if(valid() && await allowed(jid) && valid()){
                const rows=await socket.onWhatsApp(jid);
                if(valid() && rows?.length===1 && typeof rows[0].exists==='boolean')found=rows[0];
            }
        }catch{/* An unanswered query never counts as an unregistered number. */}
        if(!active() || latest!==request)return;
        const header={connectionId,request,phone};
        if(!found)return emit('desktop-number',{...header,result:'unavailable'});
        // Some countries have two spellings of one number. WhatsApp answers with the one it uses.
        const used=number(found.jid);
        emit('desktop-number',{...header,result:'ok',registered:found.exists,number:found.exists?used?'+'+used:phone:''});
    };
}

// A participant can carry both a phone JID and a LID. Compare every
// supplied address of the same type before using even an inline profile.
export function memberIdentity(jid,phoneNumber,lid){
    if(typeof jid!=='string')return;
    const primaryPhone=number(jid),primaryLid=lidOf(jid);
    if(!primaryPhone && !primaryLid)return;
    const otherPhone=typeof phoneNumber==='string' && number(phoneNumber);
    const otherLid=typeof lid==='string' && lidOf(lid);
    if(phoneNumber!=null && (!otherPhone || primaryPhone && otherPhone!==primaryPhone) ||
        lid!=null && (!otherLid || primaryLid && otherLid!==primaryLid))return;
    const pn=primaryPhone || otherPhone,local=primaryLid || otherLid;
    return {identity:local?local+'@lid':pn+'@s.whatsapp.net',phone:pn?'+'+pn:''};
}

export function memberName(row){
    for(const value of [row.notify,row.pushName,row.pushname,row.name,row.verifiedName,row.verified_name,
        row.verifiedBizName,row.displayName,row.shortName,row.formattedName,row.participant_username,row.username]){
        if(typeof value!=='string')continue;
        const text=value.trim();
        if(text && text.length<=120 && !/[\p{Cc}]/u.test(text) &&
            !/^[+\d\s().-]+$/.test(text) && !/@(?:s\.whatsapp\.net|lid|c\.us|g\.us)$/i.test(text))return text;
    }
    return '';
}

// One visible username for the exact member, never a directory or contact search.
async function visibleUsername(socket,identity,valid){
    if(!socket.executeUSyncQuery)return '';
    let timer;
    try{
        const {USyncQuery,USyncUser}=await import('@whiskeysockets/baileys');
        if(!valid())return '';
        const query=new USyncQuery().withUsernameProtocol().withContext('background')
            .withUser(new USyncUser().withId(identity));
        const result=await Promise.race([socket.executeUSyncQuery(query),
            new Promise(resolve=>{timer=setTimeout(resolve,5000);})]);
        const rows=result?.list;
        return rows?.length===1 && rows[0].id===identity ? memberName({username:rows[0].username}):'';
    }catch{return '';}
    finally{clearTimeout(timer);}
}

// A command can only supplement a previously observed member of a watched group.
// Never map opaque ids to numbers here. A new watch must prove membership again.
export function monitorProfiles(socket,{emit,selected,own}){
    const entries=new Map(),phones=new Map();
    const key=(jid,id)=>jid+'/'+id;
    let enabled=false,current;
    function active(entry){
        return enabled && entry && !entry.left && !entry.conflict && selected(entry.jid,entry.token) &&
            entries.get(key(entry.jid,entry.identity))===entry;
    }
    function discard(entry){
        if(!entry)return;
        entries.delete(key(entry.jid,entry.identity));
        if(entry.phone && phones.get(key(entry.jid,entry.phone))===entry)phones.delete(key(entry.jid,entry.phone));
        if(current?.entry===entry)current.controller.abort();
    }
    function conflict(entry){
        if(!entry)return;
        entry.conflict=true;
        if(current?.entry===entry)current.controller.abort();
    }
    function invalidate(jid,token,{identity,phone}){
        if(!enabled || !selected(jid,token))return;
        conflict(entries.get(key(jid,identity)));
        if(phone)conflict(phones.get(key(jid,phone)));
    }
    function prune(selection,allow){
        enabled=allow;
        for(const row of entries.values())if(!enabled || selection.get(row.jid)!==row.token)discard(row);
    }
    function observe(jid,token,row,roster=false){
        if(!enabled || !selected(jid,token) || own(row))return;
        const {identity,phone}=row;
        const k=key(jid,identity),old=entries.get(k),peer=phone?phones.get(key(jid,phone)):null;
        // A late event is still part of the audit trail. It must not change
        // the current profile grant. If times tie, a departure wins.
        const at=roster?0:row.at??0;
        if(!roster && (old?.at>at || peer?.at>at))return;
        if(old?.conflict || peer?.conflict || old && peer && old!==peer ||
            old?.phone && phone && old.phone!==phone ||
            peer && peer.identity!==identity && identity!==address(phone) && peer.identity!==address(phone)){
            invalidate(jid,token,row);
            return;
        }
        const prior=old || peer;
        if(row.kind==='退群'){
            // A phone-only or LID-only departure blocks both addresses of
            // the verified pair, including an in-flight roster under either.
            discard(prior);
            if(entries.size>=20000)discard(entries.values().next().value);
            const left={jid,token,identity:lidOf(identity)?identity:prior?.identity || identity,
                phone:phone || prior?.phone || '',at,left:true};
            entries.set(key(jid,left.identity),left);
            if(left.phone)phones.set(key(jid,left.phone),left);
            return;
        }
        if(!/^\+[1-9]\d{6,14}$/.test(phone))return;
        if(prior?.left){
            if(roster || !at || at<=prior.at)return;
            discard(prior);
        }else if(prior){
            if(prior.identity!==identity){conflict(prior);return;}
            if(!roster)prior.at=at;
            if(!prior.name)prior.name=memberName(row);
            return;
        }
        if(entries.size>=20000)discard(entries.values().next().value);
        const entry={jid,token,identity,phone,at,name:memberName(row)};
        entries.set(k,entry);
        phones.set(key(jid,phone),entry);
    }
    // A future contact update or sender label may fill a name missing from
    // the initial lookup. Only one reply per explicitly requested missing name.
    function label(entry,name){
        if(!name || !active(entry))return;
        entry.name=name;
        if(!entry.waitForName)return;
        entry.waitForName=null;
        const {jid,token,identity,phone}=entry;
        emit('group-profile-name',{jid,token,identity,phone,name});
    }
    const normalized=value=>typeof value==='string'?value.replace(/:\d+(?=@)/,''):'';
    function contacts(rows){
        if(!enabled || !entries.size || !Array.isArray(rows))return;
        const cards=new Map();
        // Check both directions of every supplied mapping before exposing
        // any name. Never let a later card overwrite conflicting evidence.
        for(const row of rows)if(row?.id){
            for(const id of new Set([row.id,row.lid,row.phoneNumber].map(normalized))){
                if(!id)continue;
                if(!cards.has(id))cards.set(id,[]);
                cards.get(id).push(row);
            }
        }
        for(const entry of entries.values()){
            if(entry.left || entry.conflict)continue;
            const pn=address(entry.phone);
            if(!cards.has(entry.identity) && !cards.has(pn))continue;
            let alias=lidOf(entry.identity),name='',otherName='';
            for(const card of new Set([...(cards.get(entry.identity)??[]),...(cards.get(pn)??[])])){
                // A phone-only roster never authorizes learning a LID from
                // someone else's contact card by its secondary number.
                if(entry.identity===pn && lidOf(card.id))continue;
                const who=memberIdentity(card.id,card.phoneNumber,card.lid);
                const lid=lidOf(who?.identity);
                if(!who || card.isMe || card.isBlocked || who.phone && who.phone!==entry.phone ||
                    card.number && card.number!==entry.phone && card.number!==entry.phone.slice(1) ||
                    lid && alias && lid!==alias || own({identity:who.identity,phone:entry.phone})){
                    conflict(entry);
                    break;
                }
                if(lid)alias=lid;
                if(normalized(card.id)===entry.identity)name=memberName(card)||name;
                else if(normalized(card.id)===pn)otherName=memberName(card)||otherName;
            }
            if(!entry.conflict)label(entry,name||otherName);
        }
    }
    // The relay exposes a sender label on the group envelope. No message
    // content, private chats, history batches or decryption are needed.
    function header({attrs}){
        if(!enabled || !attrs)return;
        const sender=entries.get(key(attrs.from,normalized(attrs.participant)));
        const alias=entries.get(key(attrs.from,normalized(attrs.participant_lid)));
        // A changed LID may not be in the identity index. The previously
        // approved phone still identifies which pending lookup to invalidate.
        const hasLid=attrs.participant_lid || lidOf(attrs.participant);
        const pn=hasLid && (number(attrs.participant) || number(attrs.participant_pn));
        const linked=pn && phones.get(key(attrs.from,'+'+pn));
        const entry=sender || alias || linked;
        if(!active(entry))return;
        const who=memberIdentity(attrs.participant,attrs.participant_pn,attrs.participant_lid);
        if(!who || who.phone && who.phone!==entry.phone || who.identity!==entry.identity || own(who)){
            conflict(sender);
            conflict(alias);
            conflict(linked);
            return;
        }
        label(entry,memberName({notify:attrs.notify,participant_username:attrs.participant_username}));
    }
    socket.ev.on('contacts.upsert',contacts);
    socket.ev.on('contacts.update',contacts);
    socket.ws.on('CB:message',header);
    async function lookup(cmd){
        const {request,jid,token,identity,phone,photo,customerPortrait=false}=cmd;
        if(typeof request!=='string' || !/^[0-9a-f]{32}$/.test(request) || !selected(jid,token))return;
        const entry=entries.get(key(jid,identity));
        if(cmd.cancel){
            if(current?.request===request && current.entry===entry)current.controller.abort();
            if(entry?.waitForName===request)entry.waitForName=null;
            return;
        }
        const fields={request,jid,token,identity,phone};
        if(!active(entry) || entry.token!==token || entry.phone!==phone || own(entry) ||
            typeof photo!=='boolean' || typeof cmd.name!=='boolean' ||
            typeof customerPortrait!=='boolean' || customerPortrait && !photo){
            emit('group-profile',{...fields,result:'unavailable',name:'',data:''});
            return;
        }
        current?.controller.abort();
        const controller=new AbortController();
        current={controller,entry,request};
        const valid=()=>!controller.signal.aborted && active(entry) && !own(entry);
        entry.waitForName=null;
        const wantName=cmd.name;
        const failed=status=>{fields.retryPhoto=status===429?'limited':'transient';};
        const [username,data]=await Promise.all([
            wantName && !entry.name?visibleUsername(socket,identity,valid):'',
            photo?portraitData(socket,phone,controller.signal,!customerPortrait,valid,failed):''
        ]);
        if(current?.controller===controller)current=undefined;
        if(!valid())return;
        const name=wantName?entry.name || username:'';
        if(wantName && !name)entry.waitForName=request;
        emit('group-profile',{...fields,result:'ok',name,data});
    }
    function close(){
        prune(null,false);
        socket.ev.off('contacts.upsert',contacts);
        socket.ev.off('contacts.update',contacts);
        socket.ws.off('CB:message',header);
    }
    return {observe,lookup,prune,close,invalidate,get enabled(){return enabled;}};
}
