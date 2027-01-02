import {memberIdentity} from './contact.mjs';

// Lines such as "A added B" or "A changed the group name" in a watched group.
// They come from the platform's own notification, never from a message body.
const children=node=>Array.isArray(node?.content)?node.content:[];
const people={add:'add',remove:'remove',leave:'leave',promote:'promote',demote:'demote'};
const settings=new Set(['description','announcement','not_announcement','locked','unlocked']);

function person(jid,phone,lid,own){
    const who=memberIdentity(jid,phone,lid);
    if(!who)return;
    return own(who)?{me:true}:{identity:who.identity,...who.phone && {phone:who.phone}};
}
const same=(a,b)=>!!(a?.me && b?.me || a?.identity && a.identity===b?.identity || a?.phone && a.phone===b?.phone);

export function roomNotices(node,jid,own){
    const attrs=node?.attrs??{},at=Number(attrs.t);
    if(node?.tag!=='notification' || attrs.type!=='w:gp2' || attrs.from!==jid || typeof attrs.id!=='string' ||
        !/^[^\s\p{Cc}]{1,150}$/u.test(attrs.id) || !/^\d{10,12}$/.test(attrs.t) || at<1230768000 || at>Date.now()/1000+86400)return [];
    const actor=person(attrs.participant??attrs.participant_pn??attrs.participant_lid,attrs.participant_pn,attrs.participant_lid,own);
    const rows=[];
    for(const [index,action] of children(node).slice(0,16).entries()){
        const row={id:attrs.id+'/'+index,at,...actor && {actor}},kind=Object.hasOwn(people,action?.tag) && people[action.tag];
        if(kind){
            // A damaged member is left out. Nobody else is blamed for it.
            const members=children(action).filter(p=>p?.tag==='participant')
                .map(({attrs:p={}})=>person(p.jid,p.phone_number,p.lid,own)).filter(Boolean);
            const unique=members.filter((p,i)=>members.findIndex(q=>same(p,q))===i);
            if(!unique.length)continue;
            const self=unique.length===1 && same(unique[0],actor);
            // Joining by link and leaving both name the member as their own actor.
            row.kind=kind==='add' && (self || !actor || action.attrs?.reason==='invite')?'join':
                kind==='remove' && self?'leave':kind;
            row.people=unique.slice(0,50);
            row.total=unique.length;
        }else if(action?.tag==='subject'){
            const text=typeof action.attrs?.subject==='string'?action.attrs.subject.replace(/\p{Cc}/gu,' ').trim():'';
            if(!text || text.length>120)continue;
            Object.assign(row,{kind:'subject',text});
        }else if(settings.has(action?.tag))row.kind=action.tag;
        else continue;
        rows.push(row);
    }
    return rows;
}

// Every "@number" of the text that the sender actually addressed. A number that
// only looks like a mention stays ordinary text.
export function roomMentions(body,context,own){
    if(typeof body!=='string' || !Array.isArray(context?.mentionedJid))return;
    const found=new Map();
    for(const value of context.mentionedJid.slice(0,1024)){
        const who=typeof value==='string' && value.length<=64?memberIdentity(value.replace(/@c\.us$/,'@s.whatsapp.net')):undefined;
        const token=who?.identity.split('@')[0];
        if(!token || found.size>=50 || !new RegExp('@'+token+'(?!\\d)').test(body))continue;
        found.set(token,{token,...own(who)?{me:true}:who.phone && {phone:who.phone}});
    }
    return found.size?[...found.values()]:undefined;
}

// The text carries "@number". Send a real mention only to people who are in the group now.
export async function mentionTargets(socket,jid,text,phones){
    if(!Array.isArray(phones) || !phones.length || phones.length>50 || new Set(phones).size!==phones.length ||
        !phones.every(p=>typeof p==='string' && /^\+[1-9]\d{6,14}$/.test(p) && new RegExp('@'+p.slice(1)+'(?!\\d)').test(text)))
        throw Error('invalid mentions');
    const meta=await socket.groupMetadata(jid);
    if(meta?.id!==jid || !Array.isArray(meta.participants))throw Error('group mismatch');
    const members=new Set(meta.participants.map(p=>memberIdentity(p?.id,p?.phoneNumber,p?.lid)?.phone).filter(Boolean));
    if(!phones.every(p=>members.has(p)))throw Error('mentioned member left');
    return phones.map(p=>p.slice(1)+'@s.whatsapp.net');
}
