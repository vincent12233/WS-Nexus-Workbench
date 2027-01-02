// A poll names its question and choices once. Each vote arrives later in a packet of its
// own, sealed with a secret that only the poll itself carries. The helper keeps neither:
// the desktop stores the secret beside the poll and opens the votes there.
const text=(value,max)=>typeof value==='string' && !!value.trim() && value.length<=max && !value.includes('\0');

function bytes(value,length){
    if(!(value instanceof Uint8Array) && typeof value!=='string')return;
    const data=Buffer.from(value,typeof value==='string'?'base64':undefined);
    return length===undefined || data.length===length?data:undefined;
}

// Message is the payload after its envelope and visibility checks. An optional field that
// fails a check removes the poll, never the message that it belongs to.
export function pollCard(item,message){
    const poll=message?.pollCreationMessage ?? message?.pollCreationMessageV2 ??
        message?.pollCreationMessageV3 ?? message?.pollCreationMessageV5;
    const options=Array.isArray(poll?.options)?poll.options.map(row=>row?.optionName):[];
    if(!text(poll?.name,1000) || !options.length || options.length>32 || !options.every(name=>text(name,300)) ||
        new Set(options).size!==options.length)return;
    const limit=poll.selectableOptionsCount;
    const secret=[message,item.message,item].map(source=>bytes((source.messageContextInfo??source).messageSecret,32)).find(Boolean);
    return {name:poll.name,options,max:Number.isInteger(limit) && limit>0 && limit<options.length?limit:0,
        ...secret && {secret:secret.toString('base64')}};
}

function milliseconds(value){
    const at=value==null || typeof value==='boolean'?0:Number(value);
    return Number.isSafeInteger(at) && at>0 && at<=253402300799999?at:0;
}

// The sealed choice inside a live packet. The key in it only names the poll.
export function pollVote(item){
    const update=item?.message?.pollUpdateMessage,key=update?.pollCreationMessageKey;
    const iv=bytes(update?.vote?.encIv,12),payload=bytes(update?.vote?.encPayload);
    const at=milliseconds(update?.senderTimestampMs) || milliseconds(Number(item?.messageTimestamp)*1000);
    if(!key || typeof item.key?.fromMe!=='boolean' || typeof key.fromMe!=='boolean' || item.messageStubType ||
        !iv || !payload || payload.length<16 || payload.length>4096 || !at)return;
    return {target:key,mine:item.key.fromMe,at,iv:iv.toString('base64'),payload:payload.toString('base64')};
}

// History from the phone can carry the votes that it has already opened, as digests of the choices.
export function storedVotes(item){
    if(!Array.isArray(item?.pollUpdates))return [];
    return item.pollUpdates.slice(0,1024).flatMap(row=>{
        const key=row?.pollUpdateMessageKey,at=milliseconds(row?.senderTimestampMs);
        const chosen=Array.isArray(row?.vote?.selectedOptions)?row.vote.selectedOptions.map(value=>bytes(value,32)):undefined;
        if(typeof key?.fromMe!=='boolean' || !at || !chosen || chosen.length>32 || !chosen.every(Boolean))return [];
        return [{key,mine:key.fromMe,at,chosen:chosen.map(value=>value.toString('base64'))}];
    });
}
