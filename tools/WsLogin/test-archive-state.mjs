import test from 'node:test';
import assert from 'node:assert/strict';
import {archiveGate} from './archive.mjs';

const phone='+12025550112',peer='12025550112@s.whatsapp.net',lid='1122@lid';
const otherPhone='+12025550113',other='12025550113@s.whatsapp.net';

test('phone-facing snapshots and deltas expose only confirmed private archive state',()=>{
    const gate=archiveGate([],()=>{},()=>100);
    gate.observe({id:peer,archived:true});
    assert.deepEqual(gate.drain(),[{phone,archived:true}]);
    assert.deepEqual(gate.drain(),[]);
    assert.deepEqual(gate.archivedPhones(),[phone]);
    gate.snapshot([peer]);
    assert.deepEqual(gate.archivedPhones(),[phone]);
    gate.observe({id:peer,archived:false});
    assert.deepEqual(gate.drain(),[{phone,archived:false}]);
    assert.deepEqual(gate.archivedPhones(),[]);
    assert.deepEqual(gate.drain(),[]);
});

test('LID archive state resolves through its phone alias exactly once',()=>{
    const gate=archiveGate([],()=>{},()=>100);
    gate.link(lid,peer);
    gate.observe({id:lid,archived:true});
    assert.deepEqual(gate.drain(),[{phone,archived:true}]);
    assert.deepEqual(gate.archivedPhones(),[phone]);
    gate.observe({id:lid,archived:false});
    assert.deepEqual(gate.drain(),[{phone,archived:false}]);
    assert.deepEqual(gate.archivedPhones(),[]);
});

test('a saved LID state is exported after linking and cleared by an authoritative snapshot',()=>{
    const gate=archiveGate([[lid,-1]],()=>{},()=>100);
    gate.link(lid,peer);
    assert.deepEqual(gate.archivedPhones(),[phone]);
    assert.deepEqual(gate.drain(),[{phone,archived:true}]);
    gate.snapshot([]);
    assert.deepEqual(gate.archivedPhones(),[]);
    assert.deepEqual(gate.drain(),[{phone,archived:false}]);
    assert.deepEqual(gate.drain(),[]);
});

test('history pages cannot replace a live archive change and unresolvable LIDs are not published',()=>{
    const gate=archiveGate([],()=>{},()=>100);
    gate.observe({id:peer,archived:true});
    gate.observe({id:peer,archived:false},true);
    assert.deepEqual(gate.drain(),[{phone,archived:true}]);
    gate.snapshot([]);
    assert.equal(gate.archived(peer),true);
    gate.observe({id:peer,archived:false});
    gate.observe({id:peer,archived:true},true);
    assert.equal(gate.archived(peer),false);
    gate.observe({id:lid,archived:true});
    assert.deepEqual(gate.drain(),[{phone,archived:false}]);
    gate.observe({id:'9988@lid',archived:true});
    assert.deepEqual(gate.drain(),[]);
});

test('linking an existing partner after an unarchive reports the unarchived phone state',()=>{
    const gate=archiveGate([[peer,100],[lid,-1]],undefined,()=>200);
    gate.link(lid,peer);
    assert.deepEqual(gate.archivedPhones(),[]);
    const rows=gate.drain();
    assert.deepEqual(rows,[{phone,archived:false}]);
});

test('separate gates keep account and connection archive state isolated',()=>{
    const first=archiveGate(),second=archiveGate();
    first.snapshot([]);
    second.snapshot([]);
    first.observe({id:peer,archived:true});
    second.observe({id:other,archived:true});
    assert.deepEqual(first.archivedPhones(),[phone]);
    assert.deepEqual(second.archivedPhones(),[otherPhone]);
    first.observe({id:peer,archived:false});
    assert.deepEqual(first.archivedPhones(),[]);
    assert.deepEqual(second.archivedPhones(),[otherPhone]);
});

test('conflicting aliases never move an archive to a second phone',()=>{
    const gate=archiveGate();
    gate.snapshot([lid]);
    gate.link(lid,peer);
    assert.deepEqual(gate.drain(),[{phone,archived:true}]);
    gate.link(peer,lid);
    assert.deepEqual(gate.drain(),[]);
    gate.link(lid,other);
    assert.deepEqual(gate.archivedPhones(),[]);
    const rows=gate.drain();
    assert.ok(rows.every(row=>!row.archived));
    assert.ok(rows.some(row=>row.phone===phone));
});

test('pin and mute changes publish only changed fields in Unix seconds',()=>{
    const gate=archiveGate([],()=>{},()=>100);
    gate.observe({id:peer,pinned:1730000000});
    assert.deepEqual(gate.drainFlags(),[{phone,pinned:true}]);
    assert.deepEqual(gate.drainFlags(),[]);
    gate.observe({id:peer,muteEndTime:1730000000000});
    assert.deepEqual(gate.drainFlags(),[{phone,muteUntil:1730000000}]);
    gate.observe({id:peer,pinned:null});
    assert.deepEqual(gate.drainFlags(),[{phone,pinned:false}]);
    gate.observe({id:peer,muteEndTime:null});
    assert.deepEqual(gate.drainFlags(),[{phone,muteUntil:0}]);
    gate.observe({id:peer,muteEndTime:-1});
    assert.deepEqual(gate.drainFlags(),[{phone,muteUntil:-1}]);
    gate.observe({id:peer,pinned:0,muteEndTime:-1});
    assert.deepEqual(gate.drainFlags(),[]);
});

test('pin and mute flags follow LID aliases and ignore ambiguous numbers',()=>{
    const gate=archiveGate();
    gate.observe({id:lid,pinned:1730000000,muteEndTime:1730000000000});
    assert.deepEqual(gate.drainFlags(),[]);
    gate.link(lid,peer);
    assert.deepEqual(gate.drainFlags(),[{phone,pinned:true,muteUntil:1730000000}]);
    gate.observe({id:peer,pinned:null});
    assert.deepEqual(gate.drainFlags(),[{phone,pinned:false}]);
    gate.observe({id:lid,pinned:1730000000});
    assert.deepEqual(gate.drainFlags(),[{phone,pinned:true}]);
    gate.observe({id:lid,muteEndTime:null});
    assert.deepEqual(gate.drainFlags(),[{phone,muteUntil:0}]);
    gate.link(lid,other);
    gate.observe({id:peer,pinned:1730000000,muteEndTime:1730000000000});
    assert.deepEqual(gate.drainFlags(),[]);
});

test('pin and mute flags accept protobuf Long values and omit unknown fields',()=>{
    const gate=archiveGate();
    gate.observe({id:peer,pinned:0,muteEndTime:0});
    assert.deepEqual(gate.drainFlags(),[{phone,pinned:false,muteUntil:0}]);
    gate.observe({id:peer,muteEndTime:{low:1000,high:0}});
    assert.deepEqual(gate.drainFlags(),[{phone,muteUntil:1}]);
    gate.observe({id:peer,muteEndTime:{low:-1,high:-1}});
    assert.deepEqual(gate.drainFlags(),[{phone,muteUntil:-1}]);
    gate.observe({id:peer,muteEndTime:{low:0,high:0,toNumber:()=>1730000000000}});
    assert.deepEqual(gate.drainFlags(),[{phone,muteUntil:1730000000}]);
    gate.observe({id:peer,pinned:'invalid',muteEndTime:'invalid'});
    assert.deepEqual(gate.drainFlags(),[]);
    gate.observe({id:'12345@g.us',pinned:1730000000,muteEndTime:1730000000000});
    assert.deepEqual(gate.drainFlags(),[]);
});

test('late history can fill missing fields but cannot undo live pin or mute changes via an alias',()=>{
    const gate=archiveGate();
    gate.observe({id:peer,pinned:null});
    gate.observe({id:peer,pinned:12,muteEndTime:-1},true);
    assert.deepEqual(gate.drainFlags(),[{phone,pinned:false,muteUntil:-1}]);
    gate.link(lid,peer);
    gate.observe({id:lid,muteEndTime:null});
    gate.observe({id:lid,pinned:34},true);
    gate.observe({id:peer,muteEndTime:-1},true);
    assert.deepEqual(gate.drainFlags(),[{phone,muteUntil:0}]);
    gate.observe({id:lid,pinned:56});
    assert.deepEqual(gate.drainFlags(),[{phone,pinned:true}]);
});

test('flag republication re-emits current state and separate gates stay isolated',()=>{
    const first=archiveGate(),second=archiveGate();
    first.observe({id:peer,pinned:1730000000,muteEndTime:1730000000000});
    assert.deepEqual(first.drainFlags(),[{phone,pinned:true,muteUntil:1730000000}]);
    assert.deepEqual(second.drainFlags(),[]);
    first.republishFlags();
    assert.deepEqual(first.drainFlags(),[{phone,pinned:true,muteUntil:1730000000}]);
    assert.deepEqual(first.drainFlags(),[]);
    second.observe({id:other,muteEndTime:0});
    assert.deepEqual(second.drainFlags(),[{phone:otherPhone,muteUntil:0}]);
    assert.deepEqual(first.drainFlags(),[]);
});
