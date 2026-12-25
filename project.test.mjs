import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {readProject,fromPreset,prepare} from './project.mjs'
const tank=readProject('tank.project.json')
const valid=prepare(tank,true)
assert.deepEqual(valid.blocks.map(b=>b.name),['TankData','UpdateTank','Main'])
assert.equal(valid.tests.length,7)
for(const [key,n] of [['modular_loop',27],['gate_loop',6],['lad_loop',13]]) {
  const p=prepare(fromPreset(key),true)
  assert.equal(p.tests.length,n)
  if(n===27) {
    assert.match(p.blocks.find(b=>b.name==='DB_Motor1').source,/"FB_Motor"/)
    assert.equal(p.blocks.at(-1).name,'Main')
  }
}
function reject(change,reason) {
  const p=structuredClone(tank)
  change(p)
  assert.throws(()=>prepare(p,true),reason)
}
reject(p=>p.blocks[2].dependsOn=['Main'],/cycle/)
reject(p=>p.blocks[1].dependsOn=['Missing'],/missing dependency/)
reject(p=>p.blocks.push({...p.blocks[1]}),/duplicate name/)
reject(p=>p.blocks[0].name='../Escape',/identifier/)
reject(p=>p.blocks[0].file='Main.scl',/unknown property/)
reject(p=>p.blocks[0].source='invalid',/expected one/)
reject(p=>p.variables.Foo={address:'%Q1.3'},/duplicate address/)
reject(p=>p.variables.Foo={address:'%I2.0'},/bytes/)
reject(p=>p.variables.Foo={address:'UnknownDB.Status'},/DB.field/)
reject(p=>p.tests[0].set.FillValve=false,/read-only/)
reject(p=>p.tests[0].set.Level=40000,/requires Int/)
reject(p=>p.tests[0].expect.FillValve=1,/requires Bool/)
reject(p=>p.tests[0].expect.Bad=true,/unknown signal/)
reject(p=>p.tests[0].timeoutMs=20,/timeout too short/)
reject(p=>p.forbid=[{}],/empty condition/)
reject(p=>p.tests=[],/needs at least/)
assert.equal(prepare({...tank,tests:[]}).tests.length,0)
const input=[tank,{...tank,name:'../bad'}].map((project,id)=>JSON.stringify({
  jsonrpc:'2.0',id,method:'tools/call',params:{name:'project_validate',arguments:{project}}
})).join('\n')+'\n'
const r=spawnSync(process.execPath,['tia.mjs','mcp'],{input,encoding:'utf8',timeout:10000})
assert.equal(r.status,0,r.stderr)
const [ok,bad]=r.stdout.trim().split(/\r?\n/).map(line=>JSON.parse(line).result)
assert.equal(ok.isError,false)
assert.deepEqual(JSON.parse(ok.content[0].text).order,['TankData','UpdateTank','Main'])
assert.equal(bad.isError,true)
console.log('Project validation, presets and MCP tests passed')
