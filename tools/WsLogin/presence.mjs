// WhatsApp only reports a contact's presence to a linked device that is shown
// as online itself. The desktop therefore asks for one open conversation at a
// time, and this account goes offline again soon after it is closed.
const address=phone=>phone.slice(1)+'@s.whatsapp.net';
const base=jid=>typeof jid==='string'?jid.replace(/:\d+(?=@)/,''):'';
const isLid=jid=>/^\d{1,22}@lid$/.test(jid);
const states=new Set(['available','unavailable','composing','recording']);

export function peerPresence(socket,{connectionId,emit,active,ready,permits,allowed,includes,own,trusted,named,delay=3000}){
    let target,idle,online=false;
    const mapping=()=>socket.signalRepository.lidMapping;
    const live=item=>target===item && active() && ready() && includes(item.phone) && permits(item.jid,item.lid) &&
        !own({phone:item.phone,identity:item.jid});
    const report=(item,data)=>emit('desktop-presence',{connectionId,request:item.request,phone:item.phone,...data});
    // Moving between conversations must not flicker this account's own state.
    function release(){
        target=undefined;
        clearTimeout(idle);
        if(online)idle=setTimeout(async()=>{
            if(target || !online)return;
            online=false;
            if(active())try{await socket.sendPresenceUpdate('unavailable');}catch{/* A closed socket is offline already. */}
        },delay).unref();
    }
    async function watch({connectionId:id,request,phone,watch:on}){
        if(!active() || id!==connectionId || typeof request!=='string' || !/^[0-9a-f]{32}$/.test(request) || typeof on!=='boolean')return;
        if(!on){
            if(target?.request===request)release();
            return;
        }
        if(typeof phone!=='string' || !/^\+[1-9]\d{6,14}$/.test(phone))return;
        release();
        const item=target={request,phone,jid:address(phone)};
        try{
            if(!live(item) || !await allowed(item.jid))throw Error('outside approved conversations');
            try{
                const lid=base(await mapping().getLIDForPN(item.jid));
                if(isLid(lid) && trusted(lid))item.lid=lid;
            }catch{/* The phone address remains available. */}
            if(!live(item))throw Error('conversation changed');
            // The SDK silently ignores both requests until the account name is known.
            if(!named()){report(item,{result:'unnamed'});throw Error('account name unknown');}
            clearTimeout(idle);
            online=true;
            await socket.sendPresenceUpdate('available');
            if(live(item))await socket.presenceSubscribe(item.jid);
            if(live(item) && item.lid)await socket.presenceSubscribe(item.lid);
            if(!live(item))throw Error('conversation changed');
        }catch{
            if(target===item)release();
        }
    }
    async function update({id,presences}){
        const item=target,from=base(id),row=presences?.[id];
        if(!item || !row || !states.has(row.lastKnownPresence))return;
        if(from!==item.jid && from!==item.lid){
            // The mapping can arrive after the subscription.
            if(!isLid(from) || item.lid || !trusted(from))return;
            let phone;
            try{phone=base(await mapping().getPNForLID(from));}catch{return;}
            if(phone!==item.jid || target!==item)return;
            item.lid=from;
        }
        if(item.lid && !trusted(item.lid))return;
        if(!live(item)){
            if(target===item)release();
            return;
        }
        const seen=row.lastKnownPresence==='unavailable' && Number.isSafeInteger(row.lastSeen) && row.lastSeen>0?row.lastSeen:undefined;
        report(item,{result:'ok',presence:row.lastKnownPresence,lastSeen:seen});
    }
    socket.ev.on('presence.update',update);
    function close(){
        target=undefined;online=false;
        clearTimeout(idle);
        socket.ev.off('presence.update',update);
    }
    return {watch,close};
}
