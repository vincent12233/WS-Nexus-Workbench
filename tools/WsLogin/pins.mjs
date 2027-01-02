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
