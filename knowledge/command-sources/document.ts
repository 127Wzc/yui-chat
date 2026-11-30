import crypto from "node:crypto"
import { frameworkText } from "../command-framework.js"
type Row = Record<string, any>
export function externalDocument(source: string, identity: unknown[], metadata: Row): Row {
  const id = "cmd-" + crypto.createHash("sha256").update(JSON.stringify([source, ...identity])).digest("hex")
  const title = String(metadata.suggestedCommand || metadata.service || metadata.fnc || metadata.pluginName)
  const examples: string[] = metadata.examples || []
  return { id, title, metadata, retrievalText: frameworkText([
    "插件名称：" + metadata.pluginName, "插件标识：" + metadata.pluginKey,
    "指令：" + (examples.length ? examples.join(" / ") : "待核实（触发规则）"),
    "用途：" + (String(metadata.description || "待核实").replace(/\s+/gu," ")), "参数：待核实",
    ...(examples.length ? examples.map(value => "示例：" + value) : ["示例：待核实（无法确认可靠发送示例）"])
  ].join("\n"),metadata.framework) }
}

/** Detect accidental source-field edits during external整理; not an authentication signature. */
export function collectionFingerprint(sourceId: string, document: Row): string {
  const { suggestedCommand, examples, collectionFingerprint: _fingerprint, ...facts }=document.metadata
  const canonical = (value: any): any => Array.isArray(value) ? value.map(canonical) :
    value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().filter(k=>value[k]!==undefined).map(k=>[k,canonical(value[k])])) : value
  return crypto.createHash("sha256").update(JSON.stringify([sourceId,document.id,canonical(facts)])).digest("hex")
}
