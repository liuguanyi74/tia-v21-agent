import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
const calls=[
  ['initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}}],
  ['notifications/initialized'],
  ['tools/list'],
  ['tools/call',{name:'tia_processes'}],
  ['tools/call',{name:'sim_read_bit',arguments:{instance:'PLC',address:'Q0.8'}}],
  ['tools/call',{name:'sim_write_bit',arguments:{instance:'PLC',address:'Q0.0',value:true}}],
  ['tools/call',{name:'sim_write_bit',arguments:{instance:'PLC',address:'I0.0',value:'false'}}],
  ['tools/call',{name:'sim_stop',arguments:{instance:'PLC',extra:1}}],
  ['ping']
]
const input=calls.map(([method,params],i)=>JSON.stringify({jsonrpc:'2.0',id:i===1?undefined:i,method,params})).join('\n')+'\n'
const proc=spawnSync(process.execPath,['tia.mjs','mcp'],{input,encoding:'utf8',timeout:40000})
assert.equal(proc.status,0,proc.stderr)
const rows=proc.stdout.trim().split(/\r?\n/).map(s=>JSON.parse(s))
assert.deepEqual(rows.map(r=>r.id),[0,2,3,4,5,6,7,8])
const [init,list,tia,invalid,write,badBool,extra,ping]=rows.map(r=>r.result)
assert.equal(init.protocolVersion,'2025-06-18')
assert.equal(list.tools.length,18)
assert.equal(list.tools.find(t=>t.name==='modular_loop').annotations.readOnlyHint,false)
assert.equal(list.tools.find(t=>t.name==='lad_loop').annotations.readOnlyHint,false)
assert.equal(list.tools.find(t=>t.name==='gate_loop').annotations.readOnlyHint,false)
assert.ok(Array.isArray(JSON.parse(tia.content[0].text).processes))
assert.ok([invalid,write,badBool,extra].every(r=>r.isError))
assert.equal(list.tools.filter(t=>t.annotations.readOnlyHint).length,6)
assert.deepEqual(ping,{})
console.log('MCP smoke test passed')
