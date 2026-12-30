// Shared labels for private threads, unfiled private chats and group rooms.
// "file" is the all-attachments view; image/video/audio/document narrow it.
export const historyCategories=[
  {key:'',label:'全部记录',kind:'',media:''},
  {key:'image',label:'图片',kind:'image',media:''},
  {key:'document',label:'文件',kind:'document',media:''},
  {key:'link',label:'链接',kind:'link',media:''},
  {key:'video',label:'视频',kind:'video',media:''},
  {key:'audio',label:'音频',kind:'audio',media:''},
  {key:'file',label:'全部附件',kind:'file',media:''},
  {key:'star',label:'星标',kind:'star',media:''},
  {key:'pin',label:'置顶',kind:'pin',media:''},
]

export const messageHistoryCategories=historyCategories.filter(c=>!['star','pin'].includes(c.key))

export function historyCategory(key){
  const found=historyCategories.find(c=>c.key===key)||historyCategories[0]
  return {kind:found.kind,media:found.media}
}

export function historyCategoryKey(filter={}){
  const kind=filter.kind||''
  if(kind==='file'&&filter.media)return filter.media
  return kind
}
