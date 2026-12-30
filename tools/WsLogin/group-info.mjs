import {memberIdentity,memberName} from './contact.mjs';

// A group snapshot and its narrowly scoped setting editor for a support/VIP
// seat. The paired account's own connection answers for the watched group;
// this module never asks the monitor account for a roster or uses its grant.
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
    let self=-1;
    if(own)for(const [i,person] of members.entries()){
        if(!own(person))continue;
        if(self!==-1)throw Error('ambiguous self');
        self=i;
    }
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

const editable=new Set(['announce','restrict']);
const privileged=new Set(['owner','admin']);

// Only the currently watched group and its freshly verified owner/admin role
// can issue one setting update. The update is never retried: a timeout or
// error is reported as uncertain for the caller to verify with a new read.
export function groupInfoEditor(socket,{selected,emit,own,timeouts={}}){
    let editing,closed=false;
    const readTimeout=timeouts.read??10000,editTimeout=timeouts.edit??15000;
    return {
        edit(jid,token,request,field,before,value,role){
            if(closed || typeof jid!=='string' || !groupJid.test(jid) ||
                typeof token!=='string' || !token || typeof request!=='string' || !/^[0-9a-f]{32}$/.test(request) ||
                !editable.has(field) || typeof before!=='boolean' || typeof value!=='boolean' ||
                !privileged.has(role) || !selected(jid,token))return false;
            if(editing){
                if(editing.request!==request && selected(jid,token))
                    emit('group-info-edit',{jid,token,request,field,before,value,role,result:'busy'});
                return true;
            }
            if(before===value){
                emit('group-info-edit',{jid,token,request,field,before,value,role,result:'invalid',reason:'nochange'});
                return true;
            }
            const operation=editing={request,settled:false,writing:false};
            let timer;
            const allowed=()=>!closed && selected(jid,token);
            function finish(result,extra={},keepBusy=false){
                if(operation.settled)return;
                operation.settled=true;
                if(!keepBusy && editing===operation)editing=undefined;
                clearTimeout(timer);
                if(!allowed())return;
                emit('group-info-edit',{jid,token,request,field,before,value,role,result,...extra});
            }
            function metadataWithin(ms){
                return new Promise(resolve=>{
                    let done=false;
                    const settle=value=>{if(!done){done=true;clearTimeout(wait);resolve(value);}};
                    const wait=setTimeout(()=>settle({timeout:true}),ms);
                    try{
                        Promise.resolve(socket.groupMetadata(jid)).then(
                            meta=>settle({meta}),()=>settle({failed:true}));
                    }catch{settle({failed:true});}
                });
            }
            void(async()=>{
                try{
                    if(!allowed()){finish('unavailable');return;}
                    const read=await metadataWithin(readTimeout);
                    if(operation.settled)return;
                    if(read.timeout || read.failed){finish('unavailable',{reason:'metadata'});return;}
                    let info;
                    try{info=groupInfo(read.meta,jid,own);}catch{finish('unavailable',{reason:'metadata'});return;}
                    if(!allowed()){finish('uncertain',{reason:'disconnected'});return;}
                    if(info.myRole!==role || !privileged.has(info.myRole)){
                        finish('stale',{reason:'role',currentRole:info.myRole});return;
                    }
                    const current=field==='announce'?info.announce:info.restrict;
                    if(typeof current!=='boolean'){finish('unavailable',{reason:'missing'});return;}
                    if(current!==before){finish('stale',{current});return;}
                    if(!allowed()){finish('uncertain',{reason:'disconnected'});return;}
                    const setting=field==='announce'
                        ?(value?'announcement':'not_announcement')
                        :(value?'locked':'unlocked');
                    let update;
                    operation.writing=true;
                    try{update=socket.groupSettingUpdate(jid,setting);}
                    catch{finish('uncertain',{reason:'error'});return;}
                    if(!update || typeof update.then!=='function'){finish('uncertain',{reason:'error'});return;}
                    // Reporting a timeout cannot stop an SDK call already on the wire.
                    timer=setTimeout(()=>finish('uncertain',{reason:'timeout'},true),editTimeout);
                    Promise.resolve(update).then(()=>finish('accepted'),()=>finish('uncertain',{reason:'error'}))
                        .finally(()=>{if(editing===operation)editing=undefined;});
                }catch{finish('unavailable',{reason:'metadata'});}
            })();
            return true;
        },
        cancel(request){
            if(editing && editing.request===request && !editing.writing){
                editing.settled=true;
                editing=undefined;
            }
        },
        close(){closed=true;editing=undefined;}
    };
}
