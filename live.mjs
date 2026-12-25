import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'

const server=spawn(process.execPath,['tia.mjs','mcp'],{stdio:['pipe','pipe','inherit']})
const done=once(server,'close')
const lines=createInterface({input:server.stdout})[Symbol.asyncIterator]()
let id=0
async function rpc(method,params) {
  server.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n')
  const res=JSON.parse((await lines.next()).value)
  assert.equal(res.id,id)
  return res.result
}
async function call(name,args={}) {
  const res=await rpc('tools/call',{name,arguments:args})
  const data=JSON.parse(res.content[0].text)
  console.log(name,data)
  return data
}
try {
  await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'live',version:'1'}})
  server.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n')
  const {instance}=await call('sim_create')
  assert.match(instance,/^Agent_/)
  assert.match((await call('sim_power_on',{instance:instance+'x'})).error,/session/)
  assert.equal((await call('sim_power_on',{instance})).state,'Stop')
  const input={instance,address:'I0.1'}
  assert.equal((await call('sim_write_bit',{...input,value:true})).matched,true)
  assert.equal((await call('sim_read_bit',input)).value,true)
  assert.equal((await call('sim_write_bit',{...input,value:false})).matched,true)
  assert.match((await call('sim_run',{instance})).error,/IsEmpty/)
  assert.equal((await call('sim_status',{instance})).state,'Stop')
  assert.equal((await call('sim_release',{instance})).released,true)
  assert.ok(!(await call('sim_instances')).instances.some(i=>i.Name===instance))
} finally {
  server.stdin.end()
  assert.equal((await done)[0],0)
}
