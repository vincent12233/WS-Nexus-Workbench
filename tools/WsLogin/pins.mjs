// A message that somebody pinned for everyone on a phone. Only the message's id, who pinned it
// and for how long leave the helper. The desktop shows its own stored copy of the message.
const LONGEST=30*86400; // The phone's longest choice, for a pin that does not say how long.

function whole(value,max){
    const number=value==null || typeof value==='boolean'?0:Number(value);
    return Number.isSafeInteger(number) && number>0 && number<=max?number:0;
}
const milliseconds=value=>whole(value,253402300799999);
const duration=(type,value)=>type===1?whole(value,366*86400)||LONGEST:0;

function content(item){
    const message=item?.message,inner=message?.ephemeralMessage?.message;
    return inner?.pinInChatMessage?inner:message;
}
export const isPin=item=>!!content(item)?.pinInChatMessage;

// The nested key is the sender's view of the original, unlike the key of the packet itself.
export function pinChange(item){
    const message=content(item),{key,type,senderTimestampMs}=message?.pinInChatMessage??{};
    const at=milliseconds(senderTimestampMs) || milliseconds(Number(item?.messageTimestamp)*1000);
    if(!key || ![1,2].includes(type) || typeof item.key?.fromMe!=='boolean' || item.messageStubType || !at)return;
    const length=(message.messageContextInfo ?? item.message.messageContextInfo)?.messageAddOnDurationInSecs;
    return {target:key,mine:item.key.fromMe,at,seconds:duration(type,length)};
}

// History from the phone names the current pin on the row of the pinned message itself.
export function storedPin(item){
    const {type,key,senderTimestampMs,serverTimestampMs,messageAddOnContextInfo:info}=item?.pinInChat??{};
    const at=milliseconds(senderTimestampMs) || milliseconds(serverTimestampMs);
    if(![1,2].includes(type) || !at)return;
    // Only the key of the pin's own packet tells who sent it. A key that repeats the message does not.
    const by=key?.id && key.id!==item.key?.id && typeof key.fromMe==='boolean'?key:undefined;
    return {by,at,seconds:duration(type,info?.messageAddOnDurationInSecs)};
}

// The phone's own choices. Zero takes the pin off again.
export const pinLength=seconds=>[0,86400,7*86400,LONGEST].includes(seconds);

// Only the server's acknowledgement and the exact packet confirm a pin made here. Phones drop a pin by a
// member without the right to edit a locked group, so the caller checks that before anything is sent.
export async function sendPin(socket,key,id,seconds,from,dispatch){
    const type=seconds?1:2;
    dispatch();
    const [ack,sent]=await Promise.all([socket.waitForMessage(id,20000),
        socket.sendMessage(key.remoteJid,{pin:key,type,...seconds && {time:seconds}},{messageId:id})]);
    const attrs=ack?.attrs,packet=sent?.message,pin=packet?.pinInChatMessage,at=milliseconds(pin?.senderTimestampMs);
    if(ack?.tag!=='ack' || attrs?.class!=='message' || attrs.id!==id || attrs.error || !from(attrs) ||
        sent?.key?.id!==id || sent.key.remoteJid!==key.remoteJid || sent.key.fromMe!==true ||
        ['remoteJid','id','fromMe','participant'].some(name=>(pin?.key?.[name]||undefined)!==(key[name]||undefined)) ||
        pin.type!==type || !at || Number(packet.messageContextInfo?.messageAddOnDurationInSecs??0)!==seconds)
        throw Error('unconfirmed pin');
    return at;
}

// In a locked group only an admin may pin. Whoever that is comes from a fresh answer of the server.
export async function mayPin(socket,jid,read,wait=10000){
    let timer;
    const late=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('group unavailable')),wait);});
    try{
        const info=read(await Promise.race([socket.groupMetadata(jid),late]),jid);
        return info.restrict===false || ['owner','admin'].includes(info.myRole);
    }finally{clearTimeout(timer);}
}
