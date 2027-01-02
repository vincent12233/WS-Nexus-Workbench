import {memberIdentity} from './contact.mjs';

// WhatsApp only reports presence to a linked device that is shown as online
// itself. The desktop therefore asks for one open conversation at a time, and
// this account goes offline again soon after it is closed.
const address=phone=>phone.slice(1)+'@s.whatsapp.net';
const base=jid=>typeof jid==='string'?jid.replace(/:\d+(?=@)/,''):'';
const isLid=jid=>/^\d{1,22}@lid$/.test(jid);
const groupJid=/^[0-9]{5,20}(?:-[0-9]{5,20})?@g\.us$/;
const states=new Set(['available','unavailable','composing','recording']);

// One request at a time. Moving between conversations must not flicker this
// account's own state, so it stays online for a moment after a release.
function foreground(socket,{connectionId,active,delay}){
    let target,idle,online=false;
    function release(){
        target=undefined;
        clearTimeout(idle);
        if(online)idle=setTimeout(async()=>{
            if(target || !online)return;
            online=false;
            if(active())try{await socket.sendPresenceUpdate('unavailable');}catch{/* A closed socket is offline already. */}
        },delay).unref();
    }
    return {
        release,
        get target(){return target;},
        // Returns the new request, if this command starts one.
        begin({connectionId:id,request,watch},item){
            if(!active() || id!==connectionId || typeof request!=='string' || !/^[0-9a-f]{32}$/.test(request) || typeof watch!=='boolean')return;
            if(!watch){
                if(target?.request===request)release();
                return;
            }
            const next=item();
            if(!next)return;
            release();
            return target={request,...next};
        },
        drop(item){if(target===item)release();},
        async announce(){
            clearTimeout(idle);
            online=true;
            await socket.sendPresenceUpdate('available');
        },
        close(){
            target=undefined;online=false;
            clearTimeout(idle);
        }
    };
}

export function peerPresence(socket,{connectionId,emit,active,ready,permits,allowed,includes,own,trusted,named,delay=3000}){
    const front=foreground(socket,{connectionId,active,delay});
    const mapping=()=>socket.signalRepository.lidMapping;
    const live=item=>front.target===item && active() && ready() && includes(item.phone) && permits(item.jid,item.lid) &&
        !own({phone:item.phone,identity:item.jid});
    const report=(item,data)=>emit('desktop-presence',{connectionId,request:item.request,phone:item.phone,...data});
    async function watch(cmd){
        const item=front.begin(cmd,()=>typeof cmd.phone==='string' && /^\+[1-9]\d{6,14}$/.test(cmd.phone) &&
            {phone:cmd.phone,jid:address(cmd.phone)});
        if(!item)return;
        try{
            if(!live(item) || !await allowed(item.jid))throw Error('outside approved conversations');
            try{
                const lid=base(await mapping().getLIDForPN(item.jid));
                if(isLid(lid) && trusted(lid))item.lid=lid;
            }catch{/* The phone address remains available. */}
            if(!live(item))throw Error('conversation changed');
            // The SDK silently ignores both requests until the account name is known.
            if(!named()){report(item,{result:'unnamed'});throw Error('account name unknown');}
            await front.announce();
            if(live(item))await socket.presenceSubscribe(item.jid);
            if(live(item) && item.lid)await socket.presenceSubscribe(item.lid);
            if(!live(item))throw Error('conversation changed');
        }catch{front.drop(item);}
    }
    async function update({id,presences}){
        const item=front.target,from=base(id),row=presences?.[id];
        if(!item || !row || !states.has(row.lastKnownPresence))return;
        if(from!==item.jid && from!==item.lid){
            // The mapping can arrive after the subscription.
            if(!isLid(from) || item.lid || !trusted(from))return;
            let phone;
            try{phone=base(await mapping().getPNForLID(from));}catch{return;}
            if(phone!==item.jid || front.target!==item)return;
            item.lid=from;
        }
        if(item.lid && !trusted(item.lid))return;
        if(!live(item))return front.drop(item);
        const seen=row.lastKnownPresence==='unavailable' && Number.isSafeInteger(row.lastSeen) && row.lastSeen>0?row.lastSeen:undefined;
        report(item,{result:'ok',presence:row.lastKnownPresence,lastSeen:seen});
    }
    socket.ev.on('presence.update',update);
    return {watch,close(){front.close();socket.ev.off('presence.update',update);}};
}

// Who is writing in the one open group. Only typing signals leave this module:
// a member's online state or the group's online count never does.
export function roomPresence(socket,{connectionId,emit,active,selected,own,named,delay=3000}){
    const front=foreground(socket,{connectionId,active,delay});
    const live=item=>front.target===item && active() && selected(item.jid,item.token);
    const report=(item,data)=>emit('group-presence',{connectionId,request:item.request,jid:item.jid,token:item.token,...data});
    async function watch(cmd){
        const {jid,token}=cmd;
        const item=front.begin(cmd,()=>typeof jid==='string' && groupJid.test(jid) && typeof token==='string' && token && {jid,token});
        if(!item)return;
        try{
            if(!live(item))throw Error('outside watched groups');
            if(!named()){report(item,{result:'unnamed'});throw Error('account name unknown');}
            await front.announce();
            if(live(item))await socket.presenceSubscribe(jid);
            if(!live(item))throw Error('group changed');
        }catch{front.drop(item);}
    }
    // Looking up a number must not let "stopped" overtake "typing".
    let work=Promise.resolve();
    function update({id,presences}){
        const item=front.target;
        if(!item || id!==item.jid || !presences || typeof presences!=='object')return;
        for(const [participant,row] of Object.entries(presences).slice(0,32)){
            const state=row?.lastKnownPresence;
            if(!states.has(state))continue;
            work=work.then(async()=>{
                if(front.target!==item)return;
                const who=memberIdentity(participant);
                if(!who)return;
                let phone=who.phone;
                if(!phone)try{
                    phone=memberIdentity(base(await socket.signalRepository.lidMapping.getPNForLID(who.identity)))?.phone??'';
                }catch{/* The member stays without a number. */}
                if(!live(item))return front.drop(item);
                if(own({identity:who.identity,phone}))return;
                report(item,{result:'ok',identity:who.identity,phone,typing:state==='composing' || state==='recording'?state:''});
            });
        }
    }
    socket.ev.on('presence.update',update);
    return {watch,close(){front.close();socket.ev.off('presence.update',update);}};
}
