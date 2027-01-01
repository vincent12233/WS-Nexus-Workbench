import assert from 'node:assert/strict'
import test from 'node:test'
import {ownReaction,reactionGroups} from './room-reactions.mjs'

test('group reactions are counted per emoji and keep arrival order on a tie',()=>{
  const rows=[['+1','🙏'],['+2','👍'],['S','👍'],['9@lid','❤️']].map(([sender,emoji])=>({sender,emoji}))
  assert.deepEqual(reactionGroups(rows,'S'),[
    {emoji:'👍',names:['我','+2'],mine:true},{emoji:'🙏',names:['+1'],mine:false},{emoji:'❤️',names:['9@lid'],mine:false}])
  assert.equal(ownReaction(rows,'S'),'👍')
  assert.equal(ownReaction(rows,'V'),'')
  assert.deepEqual(reactionGroups(undefined,'S'),[])
})
