import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';

const source=pathToFileURL(path.resolve(process.argv[2]??import.meta.dirname,'auth.mjs'));
const {openAuth,inboxIdentity,inboxPhone}=await import(source);
// Exercise the pinned SDK locally. A working filter after login cannot
// retroactively negotiate phone history in the original pairing request.
const sdk=await import(pathToFileURL(createRequire(source).resolve('@whiskeysockets/baileys')));
for(const syncFullHistory of [false,true]){
    const registration=sdk.generateRegistrationNode(sdk.initAuthCreds(),{
        ...sdk.DEFAULT_CONNECTION_CONFIG,browser:sdk.Browsers.windows('Desktop'),syncFullHistory
    });
    const props=sdk.proto.DeviceProps.decode(registration.devicePairingData.deviceProps);
    assert.equal(props.os,'Windows');
    assert.equal(props.requireFullSync,syncFullHistory);
}
console.log('PASS offline SDK registration with and without phone history');
const phone={id:'12025550101:2@s.whatsapp.net'};
assert.equal(inboxPhone({id:'12025550101:2@s.whatsapp.net'}),'+12025550101');
assert.equal(inboxPhone(phone,{id:'12025550102@s.whatsapp.net'}),'');
assert.equal(inboxPhone({id:'1001@lid'}),'');
assert.equal(inboxIdentity(phone),inboxIdentity({id:'12025550101:9@s.whatsapp.net'}));
assert.equal(inboxIdentity(phone,{id:'12025550102@s.whatsapp.net'}),'');
assert.equal(inboxIdentity({id:'1001@lid'}),'');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'WSNexus-SyntheticAuth-'));
try{
    const key=randomBytes(32);
    let auth=openAuth(dir,key);
    const marker='synthetic-session-marker';
    auth.save({me:{id:marker}});
    assert.equal(auth.historyRetry(),0);
    auth.markHistoryRequested(1000,2);
    await auth.state.keys.set({'pre-key':{'7':{private:Buffer.from(marker)}}});
    const persisted=fs.readFileSync(path.join(dir,'device.sealed'));
    assert.ok(!persisted.includes(Buffer.from(marker)));
    auth=openAuth(dir,key);
    assert.equal(auth.state.creds.me.id,marker);
    assert.equal(auth.historyRetry(),2);
    auth.clearHistoryRetry();
    auth=openAuth(dir,key);
    assert.equal(auth.historyRequested(),1000);
    assert.equal(auth.historyRetry(),0);
    auth.markHistoryRequested(2000,1);
    auth.markHistoryRequested(3000);
    assert.equal(openAuth(dir,key).historyRetry(),0);
    assert.equal((await auth.state.keys.get('pre-key',['7']))['7'].private.toString(),marker);
    assert.throws(()=>openAuth(dir,randomBytes(32)));
    await auth.state.keys.set({'pre-key':{'7':null}});
    assert.equal((await openAuth(dir,key).state.keys.get('pre-key',['7']))['7'],undefined);
    // Antivirus and search indexing on Windows can hold the saved file for a moment.
    const {renameSync}=fs;
    let refusals=3;
    for(const code of ['EPERM','EACCES','EBUSY']){
        refusals=3;
        fs.renameSync=(...args)=>{
            if(refusals-->0)throw Object.assign(Error('held by another program'),{code});
            return renameSync(...args);
        };
        try{auth.save({platform:code});}finally{fs.renameSync=renameSync;}
        assert.equal(openAuth(dir,key).state.creds.platform,code);
    }
    // A file that stays locked, or any other error, is still reported and keeps the previous session.
    let tries=0;
    fs.renameSync=()=>{tries++;throw Object.assign(Error('no space'),{code:'ENOSPC'});};
    try{assert.throws(()=>auth.save({platform:'lost'}),/no space/);}finally{fs.renameSync=renameSync;}
    assert.equal(tries,1);
    assert.equal(openAuth(dir,key).state.creds.platform,'EBUSY');
    console.log('PASS session save waits for a file held by another program');
    auth.revoke();
    assert.equal(openAuth(dir,key).state.creds.me,undefined);
    console.log('PASS encrypted persistence, reconnect state, key deletion, wrong-key rejection and revocation');
}finally{
    for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));
    fs.rmdirSync(dir);
}
