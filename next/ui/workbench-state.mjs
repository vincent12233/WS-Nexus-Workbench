// Inbox rows are hints. A reply is always bound to the loaded thread and its
// current account generation, never to a customer's display name or phone alone.
export function conversationKey({role,account,generation,kind,target}) {
  return JSON.stringify([role,account,generation,kind,target])
}

export function acceptResult(active,incoming,epoch) {
  return !!active && !!incoming && Number.isSafeInteger(epoch) && active.epoch===epoch &&
    (incoming.epoch===undefined||incoming.epoch===epoch) && conversationKey(active)===conversationKey(incoming)
}

export function activeSender(ref,device) {
  return ref.role==='assistant' && ref.kind==='thread' && Number.isSafeInteger(ref.target) && ref.target>0 &&
    Number.isSafeInteger(ref.generation) && ref.generation>0 && device?.generation===ref.generation &&
    device.account===ref.account && device.role===ref.role && device.transport==='device' &&
    device.engine==='baileys' && device.phase==='online' && !device.archiveWaiting &&
    !!device.phone && !!device.ticket && Number.isSafeInteger(device.approval) && device.approval>=0
}

// An absent, loading or stale translation is not permission to send the source.
export function selectedText(draft,choice) {
  if(!choice?.ready || typeof choice.text!=='string' || !draft.trim() || choice.text.length>16000)return ''
  if(choice.mode==='original')return choice.text.trim()===draft.trim()?draft.trim():''
  return choice.mode==='translated'?choice.text.trim():''
}

// Compare the stored file identity, not just the visible name. The same name
// and byte count can belong to a different attachment after a draft edit.
function matchesPayload(proof,preview,file,pending) {
  const caption=proof.expectedDraft.trim()
  if(!file)return !proof.expectedFile&&!preview.fileToken&&!preview.filename&&!preview.size&&
    !!preview.text&&preview.text===(proof.outgoingText??caption)
  return !proof.quoteId&&!preview.quote&&proof.outgoingText===undefined&&
    typeof file.token==='string'&&/^[0-9a-f]{32}$/i.test(file.token)&&
    proof.expectedFile===file.token&&preview.fileToken===file.token&&
    typeof file.filename==='string'&&!!file.filename.trim()&&file.filename===preview.filename&&
    Number.isSafeInteger(file.size)&&file.size>0&&file.size<=8*1024*1024&&preview.size===file.size&&
    preview.text===caption&&(caption.length<=1024||pending)
}

export function checkPreview(proof,preview,sender,pending=false,file=null) {
  if(pending&&!preview?.unconfirmedAt)
    throw Error('这份草稿与上次未确认的消息不一致，已阻止发送。请先在手机核对。')
  if(!preview?.operation || !sender || preview.sender!==sender || preview.account!==proof.account ||
     preview.generation!==proof.generation || preview.phone!==proof.phone || preview.threadId!==proof.threadId ||
     !matchesPayload(proof,preview,file,pending))
    throw Error('发送预览与当前账号、收件人或外发内容不一致，已取消。请重新核对。')
}

export function checkReceipt({account,role},operation,receipt) {
  if(!operation || receipt?.ticket!==operation || receipt.account!==account || receipt.role!==role ||
      !['sending','sent','failed','unknown'].includes(receipt.phase))
    throw Error('回执与提交的消息不一致，请先核对手机，勿重复发送。')
}
