import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {randomUUID} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,realpathSync,statSync,writeFileSync} from 'node:fs'
import {dirname,join,relative,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'

const home=fileURLToPath(new URL('.',import.meta.url))
const id={type:'string',pattern:'^[A-Za-z_][A-Za-z0-9_]{0,63}$'}
const str={type:'string',minLength:1}
const integer=(minimum,maximum)=>({type:'integer',minimum,maximum})
const obj=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false})
const array=(items,maxItems=256)=>({type:'array',items,maxItems})
const map=additionalProperties=>({type:'object',additionalProperties})
const values=map({type:['integer','boolean']})
const timing={timeoutMs:integer(10,60000),stable:integer(1,100)}
const block=obj({
  name:id, kind:{type:'string',enum:['OB','FB','FC','UDT','GlobalDB','InstanceDB']},
  source:{...str,description:'One inline SCL, DB, UDT or LAD SIMATIC SD source. InstanceDB can omit this.'},
  language:{type:'string',enum:['SCL','LAD']},instanceOf:id,dependsOn:array(id)
},['name','kind'])
const variable=obj({address:{...str,description:'%I0.0, %Q1.7, %M0.0 or DB_Name.Field. Outputs are read-only.'},type:{type:'string',enum:['Bool','Int','DInt']},
  writable:{type:'boolean'},tag:{type:'boolean'}},['address'])
export const projectSchema=obj({
  name:id,table:id,blocks:array(block),variables:map(variable),intervalMs:integer(5,1000),
  ...timing,forbid:array(values),
  tests:array(obj({name:str,set:values,expect:values,...timing},['name','expect']),1000)
},['name','blocks','variables'])
function check(ok,path,message) { if(!ok) throw Error(path+': '+message) }
function validate(value,schema,path) {
  const kind=Array.isArray(value)?'array':value===null?'null':Number.isInteger(value)?'integer':typeof value
  check([schema.type].flat().includes(kind),path,'expected '+schema.type)
  if(schema.enum) check(schema.enum.includes(value),path,'expected '+schema.enum.join(' | '))
  if(kind==='integer' && schema.minimum!=null)
    check(value>=schema.minimum && value<=schema.maximum,path,'range '+schema.minimum+'..'+schema.maximum)
  if(kind==='string') {
    check(!schema.pattern || new RegExp(schema.pattern).test(value),path,'invalid identifier')
    check(!schema.minLength || value.trim(),path,'empty string')
  }
  if(kind==='array') {
    check(value.length<=schema.maxItems,path,'too many entries')
    value.forEach((v,i)=>validate(v,schema.items,path+'['+i+']'))
  }
  if(kind==='object') {
    for(const k of schema.required??[]) check(Object.hasOwn(value,k),path,'missing '+k)
    for(const [k,v] of Object.entries(value)) {
      const sub=Object.hasOwn(schema.properties??{},k)?schema.properties[k]:schema.additionalProperties
      check(sub,path,'unknown property '+k)
      validate(v,sub,path+'.'+k)
    }
  }
}
const ext=b=>b.language==='LAD'?'.s7dcl':b.kind==='UDT'?'.udt':b.kind.endsWith('DB')?'.db':'.scl'
const reserved=/^(?:con|prn|aux|nul|com\d|lpt\d|__proto__|constructor|prototype|__type)$/i
function identifier(s) {
  validate(s,id,'name')
  check(!reserved.test(s),s,'reserved name')
}
function read(path) {
  check(statSync(path).isFile() && statSync(path).size<=4*1024*1024,path,'expected a file up to 4 MiB')
  return readFileSync(path,'utf8').replace(/^\uFEFF/,'')
}
// Only local CLI manifests can refer to files. MCP inline projects carry their own sources.
export function readProject(path) {
  const base=dirname(realpathSync(path))
  const spec=JSON.parse(read(path))
  for(const b of spec.blocks??[]) {
    if(!Object.hasOwn(b,'file')) continue
    check(!Object.hasOwn(b,'source') && typeof b.file==='string' &&
      /^[\w./-]+$/.test(b.file) && !b.file.split('/').includes('..') &&
      !b.file.startsWith('/') && b.file.endsWith(ext(b)),b.name,'invalid source file or extension')
    const src=realpathSync(join(base,b.file))
    const rel=relative(base,src)
    check(!rel.startsWith('..'+sep) && resolve(base,rel)===src && !rel.includes(':'),b.name,'source outside project')
    b.source=read(src)
    delete b.file
  }
  return spec
}
export function prepare(project,run=false) {
  validate(project,projectSchema,'project')
  check(Buffer.byteLength(JSON.stringify(project))<=4*1024*1024,'project','size exceeds 4 MiB')
  const spec=structuredClone(project)
  const {name,table='Signals',variables,blocks,tests=[],forbid=[],intervalMs=40}=spec
  identifier(name);identifier(table)
  check(!['input','export','card'].includes(name.toLowerCase()),name,'reserved directory')
  const names=new Set(), byName=new Map()
  function claim(key) {
    identifier(key)
    check(!names.has(key.toLowerCase()),key,'duplicate name')
    names.add(key.toLowerCase())
  }
  for(const b of blocks) {
    claim(b.name)
    byName.set(b.name,b)
    b.dependsOn??=[]
    if(b.kind==='InstanceDB') {
      check(b.instanceOf,b.name,'missing instanceOf')
      if(!b.dependsOn.includes(b.instanceOf)) b.dependsOn.push(b.instanceOf)
      b.source??='DATA_BLOCK "'+b.name+'"\nVERSION : 0.1\n"'+b.instanceOf+'"\nBEGIN\nEND_DATA_BLOCK\n'
    } else check(!b.instanceOf,b.name,'instanceOf requires InstanceDB')
    check(b.source,b.name,'missing source')
    if(['FC','FB','OB'].includes(b.kind)) b.language??='SCL'
    else check(!b.language,b.name,'language only applies to OB/FC/FB')
    const keyword={OB:'ORGANIZATION_BLOCK',FB:'FUNCTION_BLOCK',FC:'FUNCTION',UDT:'TYPE',InstanceDB:'DATA_BLOCK',GlobalDB:'DATA_BLOCK'}[b.kind]
    const headers=[...b.source.matchAll(/^\s*(ORGANIZATION_BLOCK|FUNCTION_BLOCK|FUNCTION|TYPE|DATA_BLOCK)\s+"([^"]+)"/gmi)]
    check(headers.length===1 && headers[0][1].toUpperCase()===keyword && headers[0][2]===b.name,b.name,'expected one '+keyword+' "'+b.name+'"')
    b.file=b.name+ext(b)
  }
  check(byName.get('Main')?.kind==='OB','blocks','expected OB named Main')
  const sorted=[],seen=new Set(),stack=[]
  function visit(key) {
    if(seen.has(key)) return
    check(!stack.includes(key),'cycle',[...stack,key].join(' -> '))
    const b=byName.get(key)
    check(b,stack.at(-1),'missing dependency '+key)
    stack.push(key)
    for(const d of b.dependsOn) visit(d)
    if(b.instanceOf) check(byName.get(b.instanceOf).kind==='FB',key,'instanceOf must reference FB')
    stack.pop();seen.add(key);sorted.push(b)
  }
  for(const b of blocks) visit(b.name)
  const addresses=new Set()
  for(const [key,v] of Object.entries(variables)) {
    claim(key)
    const a=v.address
    const io=/^%([IQM])(0|[1-9]\d{0,3})\.[0-7]$/.exec(a)
    v.type??='Bool'
    v.tag??=!!io
    v.writable??=!!io && io[1]!=='Q'
    if(io) {
      check(v.type==='Bool' && +io[2]<=(io[1]==='M'?8191:1),key,'expected Bool on I/Q bytes 0..1 or M 0..8191')
      check(io[1]!=='Q'||!v.writable,key,'outputs are read-only')
    } else {
      check(!v.tag && /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*(?:\[\d+\])?)+$/.test(a) &&
        ['GlobalDB','InstanceDB'].includes(byName.get(a.split('.')[0])?.kind),key,'expected DB.field or %I/%Q/%M bit')
    }
    check(!addresses.has(a.toLowerCase()),key,'duplicate address '+a)
    addresses.add(a.toLowerCase())
  }
  function verify(entries,label,write=false) {
    check(write || Object.keys(entries).length,label,'empty condition')
    for(const [key,value] of Object.entries(entries)) {
      check(Object.hasOwn(variables,key),label,'unknown signal '+key)
      const v=variables[key]
      check(!write || v.writable,label,'read-only signal '+key)
      const range=v.type==='Int'?32768:2147483648
      check(v.type==='Bool'?typeof value==='boolean':Number.isInteger(value)&&value>=-range&&value<range,label,key+' requires '+v.type)
    }
  }
  forbid.forEach((f,i)=>verify(f,'forbid['+i+']'))
  const labels=new Set()
  for(const step of tests) {
    check(!labels.has(step.name) && !/[\r\n]/.test(step.name),step.name,'duplicate or multiline step')
    labels.add(step.name)
    step.set??={}
    verify(step.set,step.name,true);verify(step.expect,step.name)
    step.timeoutMs??=spec.timeoutMs??3000
    step.stable??=spec.stable??5
    check(step.timeoutMs>intervalMs*step.stable,step.name,'timeout too short for required samples')
  }
  check(!run || tests.length,'tests','project_run needs at least one assertion')
  return {name,table,variables,blocks:sorted,tests,forbid,intervalMs}
}

export async function execute(action,spec) {
  const run=action==='project_run'
  const {blocks,...rest}=prepare(spec,run)
  const order=blocks.map(b=>b.name)
  const dependencies=Object.fromEntries(blocks.map(b=>[b.name,b.dependsOn]))
  if(action==='project_validate') return {valid:true,order,dependencies,variables:Object.keys(rest.variables),tests:rest.tests.length}
  const id=randomUUID().replaceAll('-','')
  const root=join(home,'runs',id), input=join(root,'Input')
  const report=join(root,'report.json')
  mkdirSync(input,{recursive:true})
  const plan={...rest,blocks:blocks.map(({source,...b})=>{
    writeFileSync(join(input,b.file),source,{flag:'wx'})
    return b
  })}
  writeFileSync(join(root,'plan.json'),JSON.stringify(plan,null,2))
  writeFileSync(join(root,'project.json'),JSON.stringify(spec,null,2))
  const result={passed:false,action,report,order,dependencies,language:[...new Set(blocks.map(b=>b.language).filter(Boolean))].sort().join('+')}
  let stdout='',failure
  try {
    const exe=join(home,'Loop.exe')
    const opts={cwd:home,windowsHide:true,maxBuffer:16*1024*1024}
    if(!existsSync(exe) || ['Loop.cs','Engine.cs','build.ps1'].some(f=>statSync(join(home,f)).mtimeMs>statSync(exe).mtimeMs)) {
      await promisify(execFile)('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
        ['-NoProfile','-NonInteractive','-File',join(home,'build.ps1')],opts)
    }
    const processResult=await promisify(execFile)(exe,[run?'--run':'--compile',id],opts)
    stdout=processResult.stdout
  } catch(e) {stdout=e.stdout??'';failure=e.stderr||e.message}
  result.stdout=stdout
  try {
    const records=prefix=>stdout.split(/\r?\n/).filter(s=>s.startsWith(prefix)).map(s=>JSON.parse(s.slice(prefix.length)))
    result.blocks=records('BLOCK ')
    result.dataTypes=[...stdout.matchAll(/^TYPE (\w+)/gm)].map(m=>m[1])
    const build=stdout.match(/^Compile (\w+) errors=(\d+) warnings=(\d+)/m)
    if(build) result.compile={state:build[1],errors:Number(build[2]),warnings:Number(build[3])}
    result.steps=records('RESULT ')
    result.cases=result.steps.map(s=>'CASE '+s.name+' '+(s.passed?'PASS':'FAIL'))
    result.project=join(root,plan.name,plan.name+'.ap21')
    result.exportDirectory=join(root,'Export')
    if(failure) throw Error(failure)
    if(!stdout.trimEnd().endsWith(run?'PROJECT_PASS':'PROJECT_COMPILED') || result.compile?.errors!==0 ||
       result.blocks.length+result.dataTypes.length!==order.length ||
       !existsSync(result.project) || !order.every(n=>existsSync(join(result.exportDirectory,n+'.xml'))) ||
       (run && (result.steps.length!==plan.tests.length || !result.steps.every((s,i)=>s.passed && s.name===plan.tests[i].name))))
      throw Error('Missing project, export or test evidence')
    result.passed=true
  } catch(e) { result.error=e.message; result.details=e.message }
  writeFileSync(report,JSON.stringify(result,null,2),{flag:'wx'})
  return result
}
export const presets={gate_loop:'gate.project.json',lad_loop:'lad.project.json',modular_loop:'modular.project.json'}
export function fromPreset(name) { return readProject(join(home,presets[name])) }

