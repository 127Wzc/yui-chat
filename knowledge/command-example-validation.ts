import { execFile } from "node:child_process"
import { inspectCommandRegexp, type CommandRegexpCheck } from "./command-regexp-examples.js"

type Row = Record<string, any>
type CheckInput = { metadata: Row; examples: string[] }
const pythonResults = new Map<string, CommandRegexpCheck>()
const unverified: CommandRegexpCheck = {state:"unverified",matches:[],reason:"budget"}
const sampleKey = (m: Row, examples: readonly string[]) => JSON.stringify([m.triggerText,m.prefixes,examples])
const pythonScript = `
import sys,json,re
out=[]
for pattern,prefixes,samples in json.load(sys.stdin):
 try:
  r=re.compile(pattern)
  out.append(dict(state="verified",matches=[any(s.startswith(p) and bool(r.findall(s[len(p):].strip())) for p in prefixes) for s in samples]))
 except re.error:out.append(dict(state="invalid",matches=[]))
json.dump(out,sys.stdout)
`
export function inspectFrameworkExamples(m: Row, examples: readonly string[], execute = true): CommandRegexpCheck {
  if(m.framework==="gscore"){
    if(!Array.isArray(m.prefixes)||!m.prefixes.length||typeof m.triggerText!=="string")return unverified
    if(m.triggerType==="on_regex")return pythonResults.get(sampleKey(m,examples)) || unverified
    const k=m.triggerText
    const match=(sample:string,p:string):boolean=>{
      const value=sample.trim()
      if(!value.startsWith(p))return false
      const body=value.slice(p.length).trimStart()
      switch(m.triggerType){
        case "on_fullmatch":return body===k
        case "on_command":return body.startsWith(k)
        case "on_prefix":return body.startsWith(k)&&Boolean(body.slice(k.length).trim())
        case "on_suffix":return body.endsWith(k)&&body!==k
        case "on_keyword":return value.includes(k)
        default:return false
      }
    }
    return {state:"verified",matches:examples.map(s=>m.prefixes.some((p:string)=>match(s,p)))}
  }
  if(m.framework==="astrbot"){
    if(typeof m.effectiveCommand!=="string"||!Array.isArray(m.wakePrefixes)||!m.wakePrefixes.length)return unverified
    // Only the effective registered command is authoritative; raw aliases may be leaf fragments.
    const heads=m.wakePrefixes.map((p:string)=>p+m.effectiveCommand)
    return {state:"verified",matches:examples.map(s=>heads.some((head:string)=>s===head||s.startsWith(head+" ")))}
  }
  return inspectCommandRegexp(String(m.regexp||""),String(m.regexpFlags||""),examples,execute)
}
/** Batch Python regex checks once, with the same process boundary as AST collection. */
export async function prepareExternalExamples(inputs: readonly CheckInput[]): Promise<void> {
  const pending=new Map<string,CheckInput>()
  for(const input of inputs){
    const m=input.metadata
    if(m.framework==="gscore"&&m.triggerType==="on_regex"&&typeof m.triggerText==="string"&&Array.isArray(m.prefixes)&&m.prefixes.length&&input.examples.length&&input.examples.length<=64&&input.examples.every(s=>s.length<=8192)){
      const key=sampleKey(m,input.examples)
      if(!pythonResults.has(key))pending.set(key,input)
    }
  }
  if(!pending.size)return
  const entries=[...pending.entries()]
  const payload=JSON.stringify(entries.map(([,v])=>[v.metadata.triggerText,v.metadata.prefixes,v.examples]))
  try {
    const checks=await new Promise<CommandRegexpCheck[]>((resolve,reject)=>{
      const child=execFile("python3",["-I","-c",pythonScript],{timeout:5000,maxBuffer:2*1024*1024,encoding:"utf8"},(error,stdout)=>{
        if(error)reject(error);else {try{resolve(JSON.parse(stdout))}catch(cause){reject(cause)}}
      })
      child.stdin?.on("error",()=>{/* process exit is reported by execFile */})
      child.stdin?.end(payload)
    })
    if(checks.length!==entries.length)return
    for(const [i,[key]] of entries.entries()){
      if(pythonResults.size>=4096)pythonResults.delete(pythonResults.keys().next().value!)
      pythonResults.set(key,checks[i])
    }
  } catch {/* Python unavailable or timed out: leave checks explicitly unverified. */}
}
export function commandSampleValues(m: Row, retrievalText: string): string[] {
  return [...new Set([...retrievalText.split("\n").filter(line=>/^示例[：:]/u.test(line)).map(line=>line.replace(/^示例[：:]/u,"")),m.suggestedCommand, ...(Array.isArray(m.examples)?m.examples:[])]
    .filter((v):v is string=>typeof v==="string"&&Boolean(v.trim())&&!/^(?:待核实|无[（(])/u.test(v)))]
}
export async function validateCollectedExamples(documents: readonly Row[]): Promise<void> {
  // Legacy imports retain their existing review behavior. Newly collected external facts support direct validation.
  const inputs=documents.filter(d=>d.metadata.collectionFingerprint&&["gscore","astrbot"].includes(d.metadata.framework))
    .map(d=>({metadata:d.metadata,examples:commandSampleValues(d.metadata,d.retrievalText),id:d.id})).filter(d=>d.examples.length)
  await prepareExternalExamples(inputs)
  for(const input of inputs){
    const check=inspectFrameworkExamples(input.metadata,input.examples)
    if(check.state==="invalid"||check.matches.some(value=>!value))throw new Error("指令示例不匹配采集规则："+input.id)
    if(check.state==="unverified")throw new Error("指令示例无法核验，请留空待核实："+input.id)
  }
}
