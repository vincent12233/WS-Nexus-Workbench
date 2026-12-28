import {setImmediate as yieldToSocket} from 'node:timers/promises';
import {privateText} from './private-chat.mjs';

const user=/^([1-9]\d{6,14})(?::\d+)?@s\.whatsapp\.net$/;
const lid=/^\d{1,22}(?::\d+)?@lid$/;
const number=jid=>user.exec(jid??'')?.[1];
const base=jid=>typeof jid==='string'?jid.replace(/:\d+(?=@)/,''):'';

// Baileys history is newest first. Reverse only ties before splitting IPC batches
// so recent media keeps priority and the newest text wins each second.
function* historyOrder(messages){
    for(let end=0;end<messages.length;){
        const start=end++,at=Number(messages[start].messageTimestamp);
        while(end<messages.length && Number(messages[end].messageTimestamp)===at)end++;
        for(let i=end;i>start;)yield messages[--i];
    }
}

export function batchNumbers(batch){
    const mappings=new Map();
    function link(a,b){
        if(number(a))[a,b]=[b,a];
        const phone=number(b),alias=base(a);
        if(!phone || !lid.test(alias))return;
        mappings.set(alias,mappings.has(alias) && mappings.get(alias)!==phone?null:phone);
    }
    // Any item may carry the missing number. Resolve the whole page before reading bodies.
    for(const pair of batch.lidPnMappings??[])link(pair.lid,pair.pn);
    for(const chat of batch.chats??[]){
        link(chat.id,chat.lidJid);
        link(chat.id,chat.accountLid);
        link(chat.id,chat.pnJid);
        link(chat.id,chat.phoneNumber);
    }
    for(const {key} of batch.messages??[])if(key?.remoteJidAlt)link(key.remoteJid,key.remoteJidAlt);
    return mappings;
}

// Validate all sources before any listener links an archive, assigns a contact
// or wakes a pending message. Never retry a contradictory row via Signal lookup.
export function checkedHistory(batch,disputed=new Set(),fresh=false){
    const numbers=batchNumbers(batch);
    // Do not use a cached Signal mapping to resolve a disputed alias.
    if(disputed.size){
        const guard=value=>{
            const id=base(value);
            if(disputed.has(id) && !(fresh && numbers.get(id)))numbers.set(id,null);
        };
        for(const pair of batch.lidPnMappings??[])guard(pair.lid);
        for(const c of batch.chats??[]){guard(c.id);guard(c.lidJid);guard(c.accountLid);}
        for(const c of batch.contacts??[]){guard(c.id);guard(c.lid);}
        for(const {key} of batch.messages??[]){guard(key?.remoteJid);guard(key?.remoteJidAlt);}
    }
    const conflicts=new Set();
    for(const [id,phone] of numbers)if(phone===null)conflicts.add(id);
    if(!conflicts.size)return {batch,numbers,conflicts};
    const blocked=id=>conflicts.has(base(id));
    const badChat=c=>blocked(c.id)||blocked(c.lidJid)||blocked(c.accountLid);
    const clean={...batch,
        lidPnMappings:batch.lidPnMappings?.filter(p=>!blocked(p.lid)),
        chats:batch.chats?.filter(c=>!badChat(c)),
        contacts:batch.contacts?.filter(c=>!blocked(c.id)&&!blocked(c.lid)),
        messages:batch.messages?.filter(({key})=>!blocked(key?.remoteJid)&&!blocked(key?.remoteJidAlt))
    };
    return {batch:clean,numbers,conflicts};
}

function historyResolver(batch,lookup){
    const mappings=batchNumbers(batch);
    async function resolve(jid,alt){
        const phone=number(jid);
        if(phone){
            if(lid.test(alt) && mappings.get(base(alt))!==phone)return;
            return !alt || lid.test(alt) || number(alt)===phone?phone:undefined;
        }
        if(!lid.test(jid))return;
        jid=base(jid);
        if(!mappings.has(jid)){
            try{mappings.set(jid,number(await lookup(jid)));}catch{mappings.set(jid,undefined);}
        }
        return mappings.get(jid);
    }
    return {resolve,mappings};
}

// Only real WhatsApp conversations are candidates. Contacts, message bodies,
// unread counters and profile names are never stored in this directory.
export function conversationDirectory({lookup,active,ready,allowed,permits,archived,emit,contacts,selfAddress,onError}){
    const pending=new Map(),sent=new Map();
    let generation=0;
    const limit=10000;
    function header(chat){
        const id=base(chat?.id);
        if((!number(id) && !lid.test(id)) || selfAddress(id))return;
        const pnJid=base(chat.pnJid||chat.phoneNumber),lidJid=base(chat.lidJid||chat.accountLid);
        if(pnJid && (!number(pnJid) || number(id) && id!==pnJid || selfAddress(pnJid)) ||
           lidJid && (!lid.test(lidJid) || lid.test(id) && id!==lidJid || selfAddress(lidJid)) ||
           chat.pnJid && chat.phoneNumber && pnJid!==base(chat.phoneNumber))return;
        return {id,pnJid,lidJid,conversationTimestamp:stamp(chat)};
    }
    function defer(row){
        if(!row)return;
        const {id}=row;
        if(!pending.has(id) && pending.size>=limit)pending.delete(pending.keys().next().value);
        if((pending.get(id)?.conversationTimestamp||0)<=row.conversationTimestamp)pending.set(id,row);
    }
    function stamp(chat){
        const at=Number(chat.conversationTimestamp) || Number(chat.lastMessageRecvTimestamp);
        return Number.isSafeInteger(at) && at>=1230768000 && at<=Date.now()/1000+300?at:0;
    }
    async function read(batch){
        if(!batch.chats?.length)return;
        const grant=generation;
        const current=()=>generation===grant && active();
        const {resolve,mappings}=historyResolver(batch,lookup);
        const rows=new Map(),missing=[];
        async function flush(){
            const chats=[],people=[];
            for(const [phone,{at,id,alias,name}] of rows){
                const peer=phone.slice(1)+'@s.whatsapp.net';
                const regular=permits(peer,alias,at);
                if(!regular && !archived(phone,{remoteJid:id}))continue;
                pending.delete(base(id));
                if(regular && ready())people.push({phone,name});
                const previous=sent.get(phone);
                if(previous && previous.at>=at && previous.regular===regular)continue;
                if(sent.size>=limit)sent.delete(sent.keys().next().value);
                sent.set(phone,{at,regular});
                chats.push(regular?{phone,at}:{phone,at,archived:true});
            }
            rows.clear();
            if(people.length)contacts(people);
            if(chats.length)await emit('private-directory',{chats});
        }
        async function collect(row,chat){
            const {id,pnJid,lidJid,conversationTimestamp:at}=row;
            const alias=lid.test(id)?id:lidJid;
            const pn=await resolve(id,pnJid||alias);
            if(!current() || !pn)return;
            const phone='+'+pn;
            const regular=await allowed(pn+'@s.whatsapp.net',alias,at);
            if(!current())return;
            if(!regular && !archived(phone,{remoteJid:id})){
                if(!ready())defer(row);
                return;
            }
            const name=regular && ready()?String(chat.displayName||chat.name||'').slice(0,160):'';
            if(!rows.has(phone) || rows.get(phone).at<at)rows.set(phone,{id,alias,name,at});
        }
        // A slow Signal lookup must not hide already-resolved numbers.
        for(const page of [batch.chats,missing]){
            let count=0;
            for(const chat of page){
                if(!current())return;
                const row=header(chat);
                if(row && page!==missing && lid.test(row.id) && !mappings.has(row.id)){
                    // A mapping event can arrive while Signal is still looking up this page.
                    defer(row);
                    missing.push(chat);
                }else if(row)await collect(row,chat);
                if(++count%100===0 && current()){
                    await flush();
                    await yieldToSocket();
                }
            }
            if(current())await flush();
        }
    }
    function schedule(batch){
        const grant=generation;
        return read(batch).catch(()=>{if(grant===generation && active())onError();});
    }
    function mapped({lid:id,pn}){
        const chat=pending.get(base(id));
        if(!chat || !number(pn))return;
        if(active())return schedule({chats:[chat],lidPnMappings:[{lid:id,pn}]});
        if(!chat.pnJid)chat.pnJid=base(pn);
    }
    return {
        observe(batch,early=false){
            if(active())return schedule(batch);
            if(!early)return;
            for(const chat of batch.chats??[])defer(header(chat));
            for(const pair of batch.lidPnMappings??[])mapped(pair);
        },
        resume(){
            if(active() && pending.size){
                const chats=[...pending.values()];
                pending.clear();
                return schedule({chats});
            }
        },
        mapped,
        reset(){generation++;pending.clear();sent.clear();}
    };
}

export async function directHistory(batch,lookup,deliver,active,allowed=()=>true,permits=()=>true,archived,{onMedia,onMissing,needsAlias,withReactions,remember,onRead,accept,skipChats=false}={}) {
    if(!active())return;
    const {resolve,mappings}=historyResolver(batch,lookup),directory=new Map();
    if(!skipChats)for(const chat of batch.chats??[]){
        if(!active())return;
        const phone=await resolve(chat.id,chat.pnJid);
        if(!phone || !await allowed(phone+'@s.whatsapp.net',chat.id))continue;
        directory.set(phone,{phone:'+'+phone,name:String(chat.displayName||chat.name||'').slice(0,160),at:Number(chat.conversationTimestamp)||0});
    }
    const all=[...directory.values()];
    for(let i=0;i<all.length && active();i+=100)await deliver({people:all.slice(i,i+100).filter(r=>permits(r.phone.slice(1)+'@s.whatsapp.net')),texts:[]});
    // Keep even a batch of heavily escaped Unicode messages below the native IPC limit.
    let texts=[],items=[],length=0;
    async function flush(){
        if(!active())return;
        const accepted=[];
        const rows=texts.filter((r,i)=>{
            if(accept && !accept(items[i]))return false;
            if(!(r.archived?archived(r.phone):permits(r.phone.slice(1)+'@s.whatsapp.net',null,r.at)))return false;
            remember?.(r.phone,items[i].key,r.at,true);
            if(onRead)accepted.push(items[i]);
            return true;
        });
        if(rows.length){
            const drain=deliver({people:[],texts:rows});
            accepted.forEach((item,i)=>onRead(item,rows[i]));
            await drain;
        }
        texts=[];items=[];length=0;
    }
    const messages=batch.messages??[];
    let processed=0;
    for(const msg of batch.syncType==null?messages:historyOrder(messages)){
        if(++processed%128===0)await yieldToSocket();
        if(!active())return;
        if(accept && !accept(msg))continue;
        const jid=msg.key?.remoteJid;
        const phone=await resolve(jid,msg.key?.remoteJidAlt);
        if(!active())return;
        if(accept && !accept(msg))continue;
        if(!phone){
            if(lid.test(jid) && !msg.key.remoteJidAlt && mappings.get(base(jid))===undefined)onMissing?.(msg);
            continue;
        }
        const alias=lid.test(jid)?jid:lid.test(msg.key.remoteJidAlt)?msg.key.remoteJidAlt:'';
        // An unmatched archived LID may belong to this phone. Keep the
        // original pending until its reverse mapping can be checked.
        if(!alias && onMissing && needsAlias?.(jid)){onMissing(msg);continue;}
        const regular=await allowed(phone+'@s.whatsapp.net',alias,msg.messageTimestamp);
        if(!active())return;
        if(!regular && !archived?.('+'+phone,msg.key))continue;
        const peer=phone+'@s.whatsapp.net';
        const original=msg.reactions?.length && withReactions?await withReactions(msg,peer):msg;
        if(!active())return;
        if(accept && !accept(msg))continue;
        const row=privateText(original,peer,base(alias));
        if(!row){onMedia?.(original,'+'+phone,!regular);continue;}
        if(!regular)row.archived=true;
        const size=JSON.stringify(row).length;
        if(texts.length && (length+size>240000 || texts.length>=96))await flush();
        texts.push(row);length+=size;
        if(remember || onRead || accept)items.push(msg);
    }
    if(texts.length && active())await flush();
}
