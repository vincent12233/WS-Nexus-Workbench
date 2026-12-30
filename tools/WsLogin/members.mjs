import {memberIdentity,memberName} from './contact.mjs';
import {privateMessage,privacyPlaceholder} from './private-chat.mjs';

// Decode sender metadata only within the scope selected by the caller.
const children = node => Array.isArray(node?.content) ? node.content : [];
const lid = /^(\d{1,22})(?::\d+)?@lid$/;
function member(node) {
    const a = node.attrs ?? {};
    const who=memberIdentity(a.jid,a.phone_number,a.lid);
    if(!who)throw new Error('invalid member identity');
    const name=memberName(a);
    return {...who,
        ...(name?{name}:{}),
        ...(typeof a.photo==='string' && a.photo.length<=3*1024*1024 && a.photo.startsWith('data:image/')?{photo:a.photo}:{})};
}

export function liveGroupSpeech(item,type) {
    const key=item?.key;
    if(type!=='notify' || !key || key.fromMe!==false || !key.id || key.id.length>160)return;
    const alt=key.participantAlt;
    const who=lid.test(alt)?memberIdentity(key.participant,undefined,alt):memberIdentity(key.participant,alt);
    if(!who)return;
    if(item.messageStubType)return;
    const parsed=privateMessage(item,key.remoteJid,'');
    const msg=parsed?.message,visibility=parsed?.kind;
    if(!msg && !visibility)return;
    const at=Number(item.messageTimestamp);
    if(!Number.isSafeInteger(at) || at<=0 || at>253402300799)return;
    if(visibility)
        return {jid:key.remoteJid,id:key.id,body:privacyPlaceholder(visibility),at,...who};
    const text=msg.conversation??msg.extendedTextMessage?.text??msg.imageMessage?.caption??msg.videoMessage?.caption??
        msg.documentMessage?.caption;
    const kind=msg.imageMessage?'图片':msg.videoMessage?'视频':msg.audioMessage?'语音':msg.documentMessage?'文件':'';
    const body=typeof text==='string' && text.trim()?text:kind?'['+kind+']':'';
    if(!body || body.length>65536 || !Number.isSafeInteger(at) || at<=0 || at>253402300799)return;
    return {jid:key.remoteJid,id:key.id,body,at,...who};
}

export async function readRoster(query, jid, {withRoles=false,exclude,confirmedSelf}={}) {
    const at = Math.floor(Date.now()/1000);
    const response = await query({tag:'iq', attrs:{to:jid,type:'get',xmlns:'w:g2'},
        content:[{tag:'query',attrs:{request:'interactive'}}]}, 20000);
    const nodes=children(response);
    const groups=nodes.filter(n=>n?.tag==='group');
    if(response?.attrs?.type==='error' || nodes.some(n=>n?.tag==='error') || groups.length!==1)
        throw new Error('invalid roster response');
    const [group]=groups;
    if (![jid,jid.split('@')[0]].includes(group.attrs?.id)) throw new Error('group mismatch');
    if (group.content != null && !Array.isArray(group.content)) throw new Error('invalid roster payload');
    const people = children(group).filter(p => p.tag==='participant').map(p=>{
        const row=member(p);
        if(withRoles)row.role=p.attrs.type==='superadmin'?'owner':p.attrs.type==='admin'?'admin':'member';
        return row;
    });
    if (people.length>4096 || new Set(people.map(p=>p.identity)).size!==people.length)
        throw new Error('invalid roster');
    // The server count includes the monitor. Only a single verified self
    // exclusion is harmless. Do not infer departures from any other filtering.
    let complete = typeof group.attrs.size==='string' && /^(0|[1-9]\d*)$/.test(group.attrs.size) && Number(group.attrs.size)===people.length;
    const rows=[],phones=new Set();
    let skipped=0;
    for(const person of people){
        if(person.phone && phones.has(person.phone))complete=false;
        if(person.phone)phones.add(person.phone);
        if(exclude?.(person)){
            if(++skipped>1 || confirmedSelf?.(person)!==true)complete=false;
            continue;
        }
        if(withRoles && !person.phone)complete=false;
        rows.push(person);
    }
    // Large inline avatars must not exceed the desktop pipe's per-packet limit.
    // Members without an inline image may still be checked individually.
    let available=4*1024*1024;
    for(const row of rows)if(row.photo){
        const bytes=Buffer.byteLength(JSON.stringify(row.photo));
        if(bytes>available)delete row.photo;
        else available-=bytes;
    }
    return {jid,at,people:rows,complete};
}

// A remove stanza also represents leaving voluntarily. Only compare verified ids of the same address type.
function departureCause(actor,participant){
    const who=memberIdentity(actor.participant??actor.participant_pn??actor.participant_lid,
        actor.participant_pn,actor.participant_lid);
    if(!who)return {unknown:true};
    if(who.identity===participant.identity || who.phone && who.phone===participant.phone)return {};
    if(who.phone && participant.phone || lid.test(who.identity) && lid.test(participant.identity))return {removed:true};
    return {unknown:true};
}
export function membershipNotice(node,jid,onIssue) {
    if (node.tag!=='notification' || node.attrs.from!==jid || node.attrs.type!=='w:gp2') return [];
    const source=node.attrs.id, at=Number(node.attrs.t);
    if (typeof source!=='string' || !source || source.length>160 || /[\s\p{Cc}]/u.test(source) ||
        !Number.isSafeInteger(at) || at<=0)throw new Error('invalid event source');
    const events=[],blocked=new Set(),byId=new Map(),byPhone=new Map();
    function reject(row){
        if(!onIssue)throw new Error('invalid member identity');
        if(row?.identity)blocked.add(row.identity);
        if(row?.phone)blocked.add(row.phone);
        onIssue(row);
    }
    for (const action of children(node)) {
        if (!['add','remove','leave'].includes(action?.tag)) continue;
        const participants=children(action).filter(p=>p?.tag==='participant');
        if(!participants.length && onIssue)onIssue();
        for (const p of participants){
            let person;
            try{person=member(p);}catch{
                // Exclude every claimed address of a malformed participant.
                // An unrelated member in this same notification is still usable.
                reject();
                for(const id of [p.attrs?.jid,p.attrs?.phone_number,p.attrs?.lid]){
                    const partial=memberIdentity(id);
                    if(partial)reject(partial);
                }
                continue;
            }
            const event={jid,at,source,kind:action.tag==='add'?'进群':'退群',...person,
                ...(action.tag==='remove'?departureCause(node.attrs,person):{})};
            const prior=byId.get(event.identity),peer=byPhone.get(event.phone);
            if(prior && (event.kind!==prior.kind || event.phone!==prior.phone || event.removed!==prior.removed ||
                event.unknown!==prior.unknown)){
                reject(prior);reject(event);
            }
            if(peer && peer.identity!==event.identity){
                reject(peer);reject(event);
            }
            if(event.phone)byPhone.set(event.phone,event);
            byId.set(event.identity,event);
            if(!prior)events.push(event);
        }
    }
    return events.filter(event=>!blocked.has(event.identity) && !blocked.has(event.phone));
}
