const current=['waiting','connections','trend','inbox','events','agenda','summary']
const former='trend,connections,inbox,events,agenda,summary'

// Card orders saved before the waiting list existed gain it at the top. An
// untouched former default becomes the current default.
export function homeCards(saved){
  const cards=(saved||[]).filter(key=>current.includes(key))
  if(!cards.length||cards.join()===former)return [...current]
  return cards.includes('waiting')?cards:['waiting',...cards]
}
