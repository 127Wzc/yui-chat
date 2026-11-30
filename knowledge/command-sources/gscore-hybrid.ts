import { execFile } from "node:child_process"
import { promisify } from "node:util"
import path from "node:path"
import { pluginRoot } from "../../config/store.js"
import type { CommandBundle } from "../command-scanner.js"
import { scanGSCore } from "./gscore.js"
import { commandApi } from "./http.js"
import { externalDocument } from "./document.js"

type Row = Record<string, any>
const kinds = new Set(["command","fullmatch","prefix","suffix","keyword","regex"])
const key = (plugin: string, service: string, kind: string, keyword: string) =>
  JSON.stringify([plugin.toLowerCase(), service, kind.replace(/^on_/, ""), keyword])
const run = promisify(execFile)
export async function collectGSAst(root: string): Promise<Row[]> {
  if (!path.isAbsolute(root)) throw new Error("请指定 GSCore 绝对路径")
  const {stdout} = await run("python3", ["-I", path.join(pluginRoot,"scripts","collect-gscore-ast.py"), root],
    {timeout: 20000, maxBuffer: 12*1024*1024, encoding:"utf8"})
  const result = JSON.parse(stdout)
  if (!Array.isArray(result) || result.length > 10000) throw new Error("AST 输出无效")
  return result
}
function arrayStrings(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every(x => typeof x === "string")) throw new Error("GSCore 前缀配置无效")
  return value
}
export function mergeGSCore(runtime: Row[], baseline: CommandBundle, ast: Row[]): CommandBundle {
  const old = new Map<string,Row[]>(), source = new Map<string,Row[]>()
  const add = (map: Map<string,Row[]>, k: string, v: Row) => map.set(k,[...(map.get(k)||[]),v])
  for (const d of baseline.documents) {
    const m=d.metadata
    add(old,key(m.pluginKey,m.service,m.triggerType,m.triggerText),d)
  }
  for (const a of ast) add(source,key(a.plugin,a.service,a.kind,a.keyword),a)
  const documents: Row[] = [], warnings: string[] = [], ids = new Set<string>()
  let unresolved=0, ambiguous=0, linked=0
  for (const p of runtime) {
    const c=p.config
    if(c.enabled!==true) continue
    const pref=[...new Set([...arrayStrings(c.prefix).filter(Boolean),...(c.disable_force_prefix?[]:arrayStrings(c.force_prefix)),...(c.allow_empty_prefix?[""]:[])])].sort()
    for(const s of p.services) {
      if(s.enabled!==true) continue
      const groups=new Map<string,Row[]>()
      for(const x of s.commands) if(kinds.has(x.type)&&typeof x.keyword==="string") add(groups,JSON.stringify([x.type,x.keyword]),x)
      for(const rows of groups.values()) {
        const {type:t,keyword:k}=rows[0], identity=key(p.name,s.name,t,k)
        const prior=old.get(identity)||[], candidates=source.get(identity)||[]
        const o=prior.length===1?prior[0]:undefined
        const a=candidates.length&&new Set(candidates.map(z=>JSON.stringify([z.file,z.method]))).size===1?candidates[0]:undefined
        let prefixes:string[]|undefined
        let evidence="unresolved"
        // Runtime configuration is authoritative. Check all matching decorators, not merely the first.
        if(candidates.length && candidates.every(z=>typeof z.prefix==="boolean")){
          const combined=[...new Set<string>(candidates.flatMap(z=>z.prefix?(pref.length?pref:[""]):[""]))].sort()
          if(combined.length===rows.length){prefixes=combined;evidence="ast-config-count"}
        }
        if(!prefixes && o && Array.isArray(o.metadata.prefixes)){
          const previous=o.metadata.prefixes
          if(previous.length===rows.length && previous.every((v:string)=>v===""||pref.includes(v))){
            prefixes=previous;evidence="static-config-count"
          }
        }
        if(!prefixes && pref.length>1 && pref.length===rows.length){prefixes=pref;evidence="runtime-count-inferred"}
        if(!prefixes && !pref.length && rows.length===1){prefixes=[""];evidence="no-config-prefix-inferred"}
        const uniform=rows.every(x=>x.block===rows[0].block&&x.to_me===rows[0].to_me)
        if(!uniform){prefixes=undefined;evidence="unresolved";ambiguous++}
        if(!prefixes) unresolved++
        if(a) linked++
        const examples=prefixes&&["fullmatch","command"].includes(t)&&!rows.some(x=>x.to_me)?prefixes.map(v=>v+k):[]
        const metadata:Row={...(o?.metadata||{}),framework:"gscore",pluginKey:p.name,pluginName:p.name,service:s.name,
          triggerType:"on_"+t,triggerText:k,activation:"runtime-enabled",event:"message",prefixes:prefixes||[],prefixEvidence:evidence,registeredCount:rows.length,
          block:uniform?rows[0].block:null,to_me:uniform?rows[0].to_me:null,
          pluginPermissionLevel:c.pm,servicePermissionLevel:s.pm,priority:s.priority,area:s.area,pluginArea:c.area,
          description:a?.description||o?.metadata.description||"",examples,suggestedCommand:examples[0]||""}
        // Do not preserve a guessed effective permission as a runtime fact.
        delete metadata.permissionLevel
        if(a) Object.assign(metadata,{fnc:a.method,registrationKey:a.file,origin:{type:"gscore-hybrid",file:a.file,method:a.method}})
        else if(!o) Object.assign(metadata,{registrationKey:s.name,origin:{type:"gscore-runtime",service:s.name}})
        const doc=externalDocument("gscore-runtime-v1",JSON.parse(identity),metadata)
        if(o) doc.id=o.id
        if(!examples.length) doc.title=s.name
        if(ids.has(doc.id)) throw new Error("GSCore 规则 ID 冲突")
        ids.add(doc.id);documents.push(doc)
        if(documents.length>10000)throw new Error("GSCore 指令数量超限")
      }
    }
  }
  warnings.push("运行时规则 "+documents.length+" 条；源码关联 "+linked+" 条；前缀待确认 "+unresolved+" 条；混合触发条件 "+ambiguous+" 条。前缀由源码和配置推导，未发送验证。")
  return {schemaVersion:1,sourceId:"gscore",complete:false,documents,warnings}
}
export async function scanGSCoreHybrid(root:string,address:string,token:string):Promise<CommandBundle>{
  if(!token.trim()) return scanGSCore(root)
  if(!address.trim()) throw new Error("请同时填写 GSCore API 地址和管理员 Token")
  const baseline=await scanGSCore(root)
  let ast:Row[]=[]
  try{ast=await collectGSAst(root)}catch{/* Python optional: retain baseline and report degraded coverage below. */}
  const runtime:Row[]=[]
  try{
    const list=await commandApi(address,"/api/plugins/list",token) as Row
    if(list.status!==0||!Array.isArray(list.data)||list.data.length>100)throw new Error("GSCore 插件列表无效")
    for(const p of list.data){
      if(typeof p.id!=="string")throw new Error("GSCore 插件标识无效")
      const result=await commandApi(address,"/api/plugins/"+encodeURIComponent(p.id),token) as Row
      const d=result.data
      if(result.status!==0||typeof d?.name!=="string"||!d.service_config||!Array.isArray(d.sv_list))throw new Error("GSCore 插件详情无效")
      runtime.push({name:d.name,config:d.service_config,services:d.sv_list})
    }
  }catch{
    return {...baseline,warnings:["GSCore 运行时 API 采集失败，已降级为静态目录采集；请检查地址和管理员 Token",...(baseline.warnings||[])]}
  }
  const bundle=mergeGSCore(runtime,baseline,ast)
  if(!ast.length)bundle.warnings?.push("Python AST 不可用，仅使用原静态规则辅助")
  return bundle
}
