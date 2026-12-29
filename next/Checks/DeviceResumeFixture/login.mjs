// Offline receiver lock fixture. No network or WhatsApp dependency.
import {createInterface} from 'node:readline'
import {createHash, randomUUID} from 'node:crypto'
import {existsSync, writeFileSync} from 'node:fs'

const restoring=existsSync('device.sealed')
const sourceIdentity=createHash('sha256').update('WSNexus/inbox/1/12025550121').digest('hex')
const connectionId=randomUUID()
function online(){
    writeFileSync('device.sealed','fixture')
    console.log('WSN1 '+JSON.stringify({state:'online',sourceIdentity,connectionId}))
}
for await(const line of createInterface({input:process.stdin})){
    const request=JSON.parse(line)
    if(request.key){
        if(!restoring)online()
        else {
            const timer=setInterval(()=>{
                if(!existsSync('release'))return
                clearInterval(timer)
                online()
            },20)
            timer.unref()
        }
    } else if(request.action==='add') {
        writeFileSync(restoring?'resumed':'connected',request.phone)
    }
}
