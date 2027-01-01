// The seat's own reaction is stored under its account code. Keep it first in each name list.
export function reactionGroups(rows,account){
  const groups=new Map()
  for(const {sender,emoji} of rows||[]){
    const group=groups.get(emoji)||{emoji,names:[],mine:false}
    if(sender===account){group.mine=true;group.names.unshift('我')}
    else group.names.push(sender)
    groups.set(emoji,group)
  }
  return [...groups.values()].sort((a,b)=>b.names.length-a.names.length)
}

export const ownReaction=(rows,account)=>rows?.find(r=>r.sender===account)?.emoji||''
