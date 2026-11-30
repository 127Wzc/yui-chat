import { collectionFingerprint } from "./document.js"
import { commandFramework, frameworkText } from "../command-framework.js"
import type { CommandBundle } from "../command-scanner.js"
import { scanAstrBot } from "./astrbot.js"
import { scanGSCoreHybrid } from "./gscore-hybrid.js"
export interface CommandSourceField { key: string; label: string; type: "text" | "password"; defaultValue?: string }
export interface CommandSourceAdapter {
  id: string
  label: string
  fields: readonly CommandSourceField[]
  collect(options: Record<string, unknown>): Promise<CommandBundle>
}
const adapters = new Map<string, CommandSourceAdapter>()
export function registerCommandSource(adapter: CommandSourceAdapter): void {
  if (adapters.has(adapter.id)) throw new Error("重复采集来源")
  adapters.set(adapter.id,adapter)
}
registerCommandSource({id:"yunzai",label:"TRSS / Yunzai",fields:[],collect:async()=> (await import("../command-observer.js")).commandObserver.collectLoadedCommands()})
registerCommandSource({id:"astrbot",label:"AstrBot API",fields:[{key:"address",label:"API 地址",type:"text",defaultValue:"http://127.0.0.1:6185"},{key:"token",label:"Dashboard JWT",type:"password"}],collect:o=>scanAstrBot(String(o.address||""),String(o.token||""))})
registerCommandSource({id:"gscore",label:"GSCore 混合采集",fields:[{key:"root",label:"GSCore 项目绝对路径",type:"text"},{key:"address",label:"API 地址（可选）",type:"text",defaultValue:"http://127.0.0.1:8765"},{key:"token",label:"管理员 Token（可选）",type:"password"}],collect:o=>scanGSCoreHybrid(String(o.root||""),String(o.address||""),String(o.token||""))})
export function listCommandSources() { return [...adapters.values()].map(({id,label,fields})=>({id,label,fields})) }
export async function collectCommandSource(id: string, options: Record<string,unknown>): Promise<CommandBundle> {
  const adapter=adapters.get(id)
  if(!adapter) throw new Error("未知采集来源")
  const bundle = await adapter.collect(options)
  const framework=commandFramework(id)
  if(framework) for(const document of bundle.documents){
    document.metadata.framework=framework
    document.retrievalText=frameworkText(document.retrievalText,framework)
    document.metadata.collectionFingerprint=collectionFingerprint(bundle.sourceId,document)
  }
  return bundle
}
