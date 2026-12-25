// Live MCP integration test: creates a project and, by default, a virtual CPU.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {readProject} from './project.mjs'
const compile=process.argv.includes('--compile')
const project=readProject('tank.project.json')
const server=spawn(process.execPath,['tia.mjs','mcp'],{stdio:['pipe','pipe','inherit']})
const closed=once(server,'close')
const lines=createInterface({input:server.stdout})[Symbol.asyncIterator]()
let id=0
async function rpc(method,params) {
  server.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n')
  const response=JSON.parse((await lines.next()).value)
  assert.equal(response.id,id)
  return response.result
}
try {
  await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'tank-test',version:'1'}})
  server.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n')
  for(const name of ['project_validate',compile?'project_compile':'project_run']) {
    const msg=await rpc('tools/call',{name,arguments:{project}})
    const data=JSON.parse(msg.content[0].text)
    console.log(name,data.order,data.report,data.cases)
    if(msg.isError) throw Error(data.error+'\n'+data.stdout)
    assert.deepEqual(data.order,['TankData','UpdateTank','Main'])
    if(name==='project_validate') continue
    assert.equal(data.passed,true)
    assert.equal(data.steps.length,compile?0:7)
    assert.deepEqual(JSON.parse(readFileSync(data.report,'utf8')),data)
    if(compile) assert.doesNotMatch(data.stdout,/PowerOn|Download option/)
    else assert.match(data.stdout,/OFF verified/)
  }
} finally {
  server.stdin.end()
  assert.equal((await closed)[0],0)
}
