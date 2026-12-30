import {memberIdentity,memberName} from './contact.mjs';

// A read-only group snapshot for a support/VIP seat. The paired account's own
// WhatsApp connection answers it for the currently watched group; this module
// never asks the monitor account for a roster and never changes WhatsApp state.
const groupJid=/^[0-9]{5,20}(?:-[0-9]{5,20})?@g\.us$/;
const limit=4096;

function clipped(value,max,multiline=false){
    if(typeof value!=='string')return '';
    const text=value.trim();
    if(text.length>max)return '';
    for(const ch of text){
        const code=ch.codePointAt(0);
        if((code<32 && !(multiline && (ch==='\n'||ch==='\r'||ch==='\t'))) || code===127)return '';
    }
    return text;
}

function flag(value){return typeof value==='boolean'?value:null;}
function number(value,min,max){return Number.isInteger(value) && value>=min && value<=max?value:null;}

function roleOf(row){
    if(row?.admin==='superadmin' || row?.isSuperAdmin===true)return 'owner';
    if(row?.admin==='admin' || row?.isAdmin===true)return 'admin';
    if(row?.admin==null || row?.admin==='')return 'member';
    throw Error('invalid participant role');
}

function member(row){
    if(!row || typeof row!=='object' || Array.isArray(row))throw Error('invalid participant');
    const who=memberIdentity(row.id,row.phoneNumber,row.lid);
    if(!who)throw Error('invalid member identity');
    return {identity:who.identity,phone:who.phone,name:memberName(row),
        username:clipped(row.username,64),role:roleOf(row)};
}

// Keep only the fields that the desktop can present or search. Avatars,
// invite codes and raw platform payloads stay out of the desktop pipe.
export function groupInfo(meta,jid,own){
    if(!meta || typeof meta!=='object' || Array.isArray(meta))throw Error('invalid group');
    if(meta.id!==jid || !groupJid.test(jid))throw Error('group mismatch');
    if(!Array.isArray(meta.participants) || meta.participants.length>limit)throw Error('invalid members');
    const members=meta.participants.map(member);
    const identities=new Set(),phones=new Set();
    for(const person of members){
        if(identities.has(person.identity) || person.phone && phones.has(person.phone))throw Error('duplicate member');
        identities.add(person.identity);
        if(person.phone)phones.add(person.phone);
    }
    let owner='',ownerPhone='';
    if(typeof meta.owner==='string' && meta.owner){
        const who=memberIdentity(meta.owner,meta.ownerPn);
        if(!who)throw Error('invalid group owner');
        owner=who.identity;ownerPhone=who.phone;
    }
    const self=own?members.findIndex(person=>own(person)):-1;
    const myRole=members[self]?.role||'';
    const declared=number(meta.size,0,1_000_000);
    return {
        id:jid,
        title:clipped(meta.subject,120),
        description:clipped(meta.desc,2048,true),
        owner,ownerPhone,
        size:declared,
        complete:declared!==null && declared===members.length,
        members,myRole,self,
        announce:flag(meta.announce),
        restrict:flag(meta.restrict),
        memberAdd:flag(meta.memberAddMode),
        joinApproval:flag(meta.joinApprovalMode),
        ephemeral:number(meta.ephemeralDuration,0,1_000_000_000),
        community:typeof meta.linkedParent==='string' && groupJid.test(meta.linkedParent)?meta.linkedParent:'',
        created:number(meta.creation,1,Math.floor(Date.now()/1000)+86400)
    };
}

// One foreground panel per connection. Superseded reads must never publish
// over a newer refresh, even if the user reopened the same group.
export function groupInfoReader(socket,{selected,emit,own}){
    let closed=false,active;
    function stop(){
        clearTimeout(active?.timer);
        active=undefined;
    }
    return {
        read(jid,token,request){
            if(closed || typeof jid!=='string' || !groupJid.test(jid) || typeof token!=='string' ||
                typeof request!=='string' || !/^[0-9a-f]{32}$/.test(request) || !selected(jid,token))return false;
            stop();
            const current=active={request};
            function finish(data){
                if(active!==current)return;
                stop();
                if(!closed && selected(jid,token))
                    emit('group-info',{jid,token,request,...(data?{ok:true,data}:{ok:false})});
            }
            current.timer=setTimeout(()=>finish(),12000);
            void (async()=>{
                try{
                    const meta=await socket.groupMetadata(jid);
                    if(active===current)finish(groupInfo(meta,jid,own));
                }catch{finish();}
            })();
            return true;
        },
        cancel(request){if(active && active.request===request)stop();},
        close(){closed=true;stop();}
    };
}
