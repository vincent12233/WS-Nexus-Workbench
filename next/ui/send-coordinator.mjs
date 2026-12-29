import {acceptResult} from './workbench-state.mjs'

// The .NET bridge retains one private send approval per open workspace. Hold
// that slot through confirmation and the start RPC, never through polling.
// Nothing is queued for later submission, even if the connection is restored.
export function createSendCoordinator(now=Date.now) {
  let owner,locked=false
  function reserve(ref) {
    if(locked)throw Error('工作区已锁定，请重新打开。')
    if(owner)throw Error('另有一条回复正在核对，当前草稿已保留。')
    const start=now()
    const expected={...ref}
    let submitted=false
    function cancel(){
      if(owner===cancel)owner=null
    }
    owner=cancel
    function check(active){
      if(locked||submitted||owner!==cancel||!acceptResult(active,expected,expected.epoch)||now()-start>=120000)
        throw Error('发送确认已失效，请重新核对会话和草稿。')
    }
    return {
      check,
      cancel(){if(!submitted)cancel()},
      async submitPrivate(active,submit){
        check(active)
        submitted=true
        try{return await submit()}
        finally{cancel()}
      }
    }
  }
  return {reserve,lock(){locked=true;owner=null}}
}
