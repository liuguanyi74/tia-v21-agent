import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {readFileSync} from 'node:fs'
import {once} from 'node:events'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {existsSync,statSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'

const bridge = fileURLToPath(new URL('./bridge.ps1',import.meta.url))
const shell = 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
const target = {instance:{type:'string',minLength:1,maxLength:256}}
const address = regions=>({type:'string',pattern:'^['+regions+'][0-9]{1,5}\\.[0-7]$'})
function tool(name,description,properties={},readOnlyHint=true) {
  return {name,description,annotations:{readOnlyHint},
    inputSchema:{type:'object',properties,required:Object.keys(properties),additionalProperties:false}}
}
const tools = [
  tool('modular_loop','Build DualMotor with LAD OB1, SCL FC/FB, UDT and global/instance DBs. Run 27 local Softbus tests.',{},false),
  tool('lad_loop','Build a native LAD MotorLAD project from Main.s7dcl, export it and run 13 Softbus checks.',{},false),
  tool('gate_loop','Create and compile a fresh GateTest V21 project from local Main.scl. Download to a new virtual card and test six Softbus samples. Requires Openness.',{},false),
  tool('doctor','Check TIA and simulation connectivity. Inspect tiaError and simError.'),
  tool('tia_processes','List local TIA Portal processes.'),
  tool('sim_instances','List local PLCSIM Advanced instances and network mode.'),
  tool('sim_status','Get operating state by exact name.',target),
  tool('sim_read_bit','Read simulated I, Q or M bit.',{...target,address:address('IQM')}),
  tool('sim_create','Register one new local Softbus test CPU for this session. Returns instance name.',{},false),
  ...Object.entries({power_on:'Power on',run:'Request RUN (requires program)',stop:'Request STOP',
    power_off:'Power off',release:'Stop, power off and unregister'}).map(([op,label])=>
    tool('sim_'+op,label+' this session’s test CPU.',target,false)),
  tool('sim_write_bit','Write I or M on this session’s test CPU. Check matched for immediate readback.',
    {...target,address:address('IM'),value:{type:'boolean'}},false)
]
let worker, lines, closed, owned
const loops = {
  gate_loop: {args:[],count:6,language:'SCL'},
  lad_loop: {args:['--lad'],count:13,language:'LAD'},
  modular_loop: {args:['--modular'],count:27,language:'LAD+SCL'}
}
async function runLoop(name) {
  const {args,count,language}=loops[name]
  const cwd=fileURLToPath(new URL('.',import.meta.url))
  const exe=join(cwd,'Loop.exe')
  try {
    if(!existsSync(exe) || statSync(exe).mtimeMs<statSync(join(cwd,'Loop.cs')).mtimeMs) {
      await promisify(execFile)(shell,['-NoProfile','-NonInteractive','-File',join(cwd,'build.ps1')],{cwd,windowsHide:true})
    }
    const {stdout}=await promisify(execFile)(exe,args,{cwd,windowsHide:true,maxBuffer:8*1024*1024})
    const cases=stdout.match(/^CASE .* PASS\r?$/gm)??[]
    if(!stdout.trimEnd().endsWith(name.toUpperCase()+'_PASS') || cases.length!==count)
      return {error:'Missing verification evidence',stdout}
    const project=stdout.match(/^Project (.+\.ap21)\r?$/m)?.[1]
    const root=stdout.match(/^Root (.+)\r?$/m)?.[1]
    if(!root || !project) return {error:'Missing project path',stdout}
    const report=join(root,'report.json')
    const result={passed:true,language,project,report,cases:cases.map(x=>x.trim()),stdout}
    if(name==='modular_loop') {
      result.exportDirectory=join(root,'Export')
      result.blocks=[...stdout.matchAll(/^BLOCK (\S+) (\S+) (\d+) (\S+)/gm)]
        .map(([,name,type,number,language])=>({name,type,number:Number(number),language}))
      result.blocks.unshift({name:'Main',type:'OB',number:1,language:'LAD'})
      result.dataTypes=['UDT_Motor']
      for(const block of result.blocks) {
        if(block.type==='InstanceDB') block.instanceOf='FB_Motor'
      }
      if(result.blocks.length!==6 || ![...result.blocks.map(b=>b.name),...result.dataTypes]
        .every(id=>existsSync(join(result.exportDirectory,id+'.xml'))))
        return {error:'Missing modular block exports',passed:false,stdout}
    }
    writeFileSync(report,JSON.stringify(result,null,2),{flag:'wx'})
    return result
  } catch(e) {
    const details=e.stderr || e.message
    return {error:details.includes('Siemens TIA Openness')?'Check Openness membership and sign out/in to refresh Windows token':details,
      passed:false,stdout:e.stdout,details}
  }
}
async function invoke(name,args={}) {
  const schema=tools.find(t=>t.name===name)?.inputSchema
  if(!schema || !args || typeof args!=='object' || Array.isArray(args) ||
    Object.keys(args).length!==schema.required.length || schema.required.some(k=>{
      const v=args[k], p=schema.properties[k]
      return typeof v!==p.type || (p.pattern && !new RegExp(p.pattern).test(v)) ||
        v.length<p.minLength || v.length>p.maxLength
    })) return {error:'Invalid tool or arguments'}
  if(Object.hasOwn(loops,name)) return owned ? {error:'Release the session CPU first'} : runLoop(name)
  if(!worker) {
    worker=spawn(shell,['-NoProfile','-NonInteractive','-File',bridge],{windowsHide:true,stdio:['pipe','pipe','inherit']})
    closed=once(worker,'close').catch(()=>[1])
    worker.stdin.on('error',()=>{})
    lines=createInterface({input:worker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  }
  const timer=setTimeout(()=>worker.kill(),60000)
  try {
    worker.stdin.write(JSON.stringify({name,arguments:args})+'\n')
    const line=await lines.next()
    if(line.done) throw Error('Bridge stopped or timed out. Check instance state before retrying.')
    const data=JSON.parse(line.value)
    if(name==='sim_create' && data.instance) owned=data.instance
    if(data.released) owned=undefined
    return data
  } catch(e) {return {error:e.message}}
  finally {clearTimeout(timer)}
}
async function rpc(req) {
  const {id,method,params}=req??{}
  const fail=(code,message)=>({jsonrpc:'2.0',id:id??null,error:{code,message}})
  if(req?.jsonrpc!=='2.0'||typeof method!=='string') return fail(-32600,'Invalid request')
  if(id===undefined) return
  let result
  switch(method) {
    case 'initialize':
      result={protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'tia-local',version:'0.5.0'}}
      break
    case 'ping': result={}; break
    case 'tools/list': result={tools}; break
    case 'tools/call': {
      const data=await invoke(params?.name,params?.arguments)
      result={isError:!!data.error,content:[{type:'text',text:JSON.stringify(data)}]}
      break
    }
    default: return fail(-32601,'Method not found')
  }
  return {jsonrpc:'2.0',id,result}
}

const [cmd,...args]=process.argv.slice(2)
async function batch(path) {
  const steps=JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''))
  if(!Array.isArray(steps) || !steps.length) throw Error('Expected non-empty JSON array')
  const results=[]
  for(const step of steps) {
    const params=step?.arguments
    const data=await invoke(step?.name,params?.instance==='$created' ? {...params,instance:owned} : params)
    results.push({name:step?.name,...data})
    if(data.error || data.tiaError || data.simError || data.matched===false) return {error:'Step failed',results}
  }
  return {results}
}
try {
  if(cmd==='mcp') {
    for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
      let request
      try {request=JSON.parse(line)} catch {
        console.log(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}}))
        continue
      }
      const response=await rpc(request)
      if(response) console.log(JSON.stringify(response))
    }
  } else {
    let data
    try {
      if(!cmd || cmd==='--help') data={tools,usage:'node tia.mjs modular_loop | lad_loop | gate_loop | batch example.json | mcp | sim_read_bit NAME Q0.0'}
      else if(cmd==='batch' && args.length===1) data=await batch(args[0])
      else if(Object.hasOwn(loops,cmd) && !args.length) data=await invoke(cmd)
      else if(tools.find(t=>t.name===cmd)?.annotations.readOnlyHint===false) data={error:'Use batch or mcp for session operations'}
      else if(args.length>2) data={error:'Invalid argument count'}
      else data=await invoke(cmd,Object.fromEntries(args.map((v,i)=>[['instance','address'][i],v])))
    } catch(e) {data={error:e.message}}
    if(owned) {
      data.cleanup=await invoke('sim_release',{instance:owned})
      if(data.cleanup.error) data.error='Cleanup failed'
    }
    console.log(JSON.stringify(data))
    if(data.error || data.tiaError || data.simError) process.exitCode=1
  }
} finally {
  if(worker) {
    worker.stdin.end()
    if((await closed)[0]!==0) process.exitCode=1
  }
}
