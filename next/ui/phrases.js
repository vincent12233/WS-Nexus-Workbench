// Same spelling as AssistantPhrases.cs, which rejects a reply that still holds one of these.
export const fields=['{客户姓名}','{助理名称}']
export const phraseLimit=500,batchLimit=200

// Unnamed contacts carry their number as the name. A number is not a form of address.
const known=name=>/\p{L}/u.test(name||'')?name.trim():''

// One pass, so a name that itself looks like a field is never expanded again.
// An unknown name keeps its field in the draft for a person to complete.
export function fillPhrase(body,{customer,assistant}={}){
  const values={'{客户姓名}':known(customer),'{助理名称}':known(assistant)}
  return body.replace(/\{(?:客户姓名|助理名称)\}/g,field=>values[field]||field)
}

export const unfilled=text=>fields.filter(field=>text?.includes(field))

// Split into plain text and fields for display.
export const segments=body=>body.split(/(\{(?:客户姓名|助理名称)\})/).filter(Boolean)

// One phrase per line. Nothing is dropped silently, every line comes back with its state.
export function readPhrases(text,existing=[]){
  const seen=new Set(existing.map(p=>p.body))
  let fresh=0
  return text.split(/\r\n|\r|\n/).map(line=>line.replaceAll('\0','').trim()).filter(Boolean).map(body=>{
    const state=body.length>phraseLimit?'long':seen.has(body)?'repeat':++fresh>batchLimit?'over':'new'
    seen.add(body)
    return {body,state}
  })
}
