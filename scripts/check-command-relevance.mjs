import assert from "node:assert/strict"
import { commandRetrievalValues, isSendableCommand } from "../output/runtime/knowledge/command-retrieval-text.js"
import { findCommandMatches, selectRelevantCommandCandidates, buildCommandRecommendations, buildCommandRecommendationResult } from "../output/runtime/knowledge/command-query-service.js"

// Synthetic documents exercise policy behavior; these are not collected plugin commands.
const document = (id, plugin, title, purpose, extra = {}) => ({
  id, pluginKey: plugin, pluginName: plugin, title, description: title,
  framework: "gscore", sourceId: "gscore", event: "message", suggestedCommand: `#fixture-${id}`,
  retrievalText: `框架：GSCore\n插件名称：${plugin}\n插件标识：${plugin}\n指令：#fixture-${id}\n用途：${purpose}\n参数：无\n示例：#fixture-${id}`,
  ...extra,
})
const ids = result => result.results.map(row => row.id)
const structured = "插件标识：工具甲\n用途：读取 https://example.com/a:b\n示例：#fixture"
assert.equal(commandRetrievalValues(structured), "工具甲\n读取 https://example.com/a:b\n#fixture")
assert.equal(structured, "插件标识：工具甲\n用途：读取 https://example.com/a:b\n示例：#fixture")
const incidental = document("incidental", "工具甲", "手动签到", "手动签到。")
assert.equal(findCommandMatches([incidental], "手动重载插件 插件标识").length, 0, "field names cannot supply business relevance")
const value = document("value", "工具甲", "配置说明", "说明插件标识的格式。")
assert.equal(findCommandMatches([value], "插件标识 格式").length, 1, "business field values remain searchable")

for (const framework of ["gscore", "astrbot", "yunzai"]) {
  const plugin = `Toolkit_${framework}`
  const make = (...args) => ({ ...document(...args), framework, sourceId: framework })
  const normal = make(`${framework}-normal`, plugin, `${plugin}刷新缓存`, "刷新缓存。")
  const forced = make(`${framework}-forced`, plugin, `${plugin}强制刷新缓存`, "强制刷新缓存。", { fusionScore: 999 })
  const read = make(`${framework}-read`, plugin, `${plugin}查看缓存`, "查看缓存。")
  const candidates = [forced, read, normal]
  const snapshot = JSON.stringify(candidates)
  assert.deepEqual(ids(selectRelevantCommandCandidates(candidates, `${plugin} 刷新缓存`)), [normal.id])
  assert.deepEqual(ids(selectRelevantCommandCandidates(candidates, `${plugin} 强制刷新缓存`)), [forced.id])
  assert.deepEqual(ids(selectRelevantCommandCandidates(candidates, `${plugin} 查看缓存`)), [read.id])
  for (const negation of ["不要强制", "不强制", "非强制", "不能强制", "别强制"]) {
    const question = `${plugin} ${negation}刷新缓存`
    assert.deepEqual(ids(selectRelevantCommandCandidates(candidates, question)), [], "uncertain negation cannot release opposite actions")
    assert.deepEqual(buildCommandRecommendations(candidates, question).results, [], "recall scores cannot turn a negated operation into the only recommendation")
  }
  const aliases = make(`${framework}-alias`, plugin, `${plugin}查看别名`, "查看别名列表。")
  assert.deepEqual(ids(selectRelevantCommandCandidates([aliases], `${plugin} 查看别名`)), [aliases.id], "a noun containing 别 is not a negated request")
  for (const operation of ["禁止成员发言", "禁止上传文件", "禁止自动播放"]) {
    const declared = make(`${framework}-${operation}`, plugin, `${plugin}${operation}`, `${operation}。`)
    const question = `${plugin} ${operation}`
    assert.deepEqual(ids(selectRelevantCommandCandidates([declared], question)), [declared.id], "a declared prohibitive business operation is not a negated request")
    assert.deepEqual(buildCommandRecommendations([declared], question).results.map(row => row.id), [declared.id])
    const purposeOnly = { ...declared, title: `${plugin}管理`, retrievalText: declared.retrievalText.replace(`用途：${operation}。`, `用途：[仅群聊] ${operation}。`) }
    assert.deepEqual(ids(selectRelevantCommandCandidates([purposeOnly], question)), [declared.id], "a leading purpose also supplies explicit business evidence")
    assert.deepEqual(ids(selectRelevantCommandCandidates([declared], `${plugin} 不要${operation}`)), [], "declared business evidence cannot cancel an explicit outer negation")
    assert.deepEqual(ids(selectRelevantCommandCandidates([...candidates, declared], `${plugin} 禁止强制刷新缓存`)), [], "an unrelated prohibition cannot release a forbidden operation")
  }
  const restricted = make(`${framework}-restricted`, plugin, `${plugin}刷新缓存`, "刷新缓存；禁止普通用户操作。")
  assert.equal(selectRelevantCommandCandidates([restricted], `${plugin} 禁止普通用户操作`).policy, "ambiguous-request", "internal permission conditions cannot be mistaken for a declared business action")
  assert.deepEqual(ids(selectRelevantCommandCandidates(candidates, `${plugin} 查看和刷新缓存`)), candidates.map(row => row.id), "multiple actions retain ambiguity")
  assert.equal(JSON.stringify(candidates), snapshot, "selection must not mutate documents")

  const remove = make(`${framework}-remove`, plugin, `${plugin}解除账号关联`, "解除账号的绑定关系。")
  const clear = make(`${framework}-clear`, plugin, `${plugin}清空账号关联`, "清空全部账号关联。")
  const bind = make(`${framework}-bind`, plugin, `${plugin}建立账号关联`, "为账号建立绑定关系。")
  const change = make(`${framework}-switch`, plugin, `${plugin}切换当前账号`, "切换绑定记录，指定当前账号。")
  const account = [clear, change, remove, bind]
  assert.deepEqual(ids(selectRelevantCommandCandidates(account, `${plugin} 绑定账号`)), [bind.id])
  assert.deepEqual(ids(selectRelevantCommandCandidates(account, `${plugin} 切换绑定账号`)), [change.id])
  assert.deepEqual(ids(selectRelevantCommandCandidates(account, `${plugin} 删除账号绑定`)), [remove.id])
  assert.deepEqual(ids(selectRelevantCommandCandidates(account, `${plugin} 账号绑定删除`)), [remove.id], "binding can be the object before the main verb")
  assert.deepEqual(ids(selectRelevantCommandCandidates(account, `${plugin} 删除全部账号关联`)), [clear.id])
  const misleading = buildCommandRecommendationResult({ ...bind, description: "切换账号的旧说明" })
  assert.deepEqual(ids(selectRelevantCommandCandidates([misleading, change], `${plugin} 绑定账号`)), [bind.id], "curated title survives candidate construction and takes precedence over conflicting collected description")

  const otherObject = make(`${framework}-other-object`, plugin, `${plugin}强制刷新会话`, "强制刷新会话。")
  assert.deepEqual(ids(selectRelevantCommandCandidates([normal, otherObject], `${plugin} 刷新缓存`)), [normal.id, otherObject.id], "a different object is not a conflicting branch")
  const otherPlugin = make(`${framework}-other-plugin`, "OtherToolkit", "OtherToolkit强制刷新缓存", "强制刷新缓存。")
  assert.deepEqual(ids(selectRelevantCommandCandidates([normal, otherPlugin], `${plugin} 刷新缓存`)), [normal.id, otherPlugin.id], "do not invent sibling relations across plugins")
  assert.equal(selectRelevantCommandCandidates([normal, forced]).results.length, 2, "no query means no semantic exclusion")
  assert.equal(selectRelevantCommandCandidates([normal, { ...forced, exactCommandMatch: true }], `${plugin} 刷新缓存`).results.length, 2, "exact registered command evidence is preserved")

  const pending = make(`${framework}-pending`, plugin, `${plugin}角色面板查询`, "查询角色面板。", {
    suggestedCommand: "", examples: [],
    retrievalText: `框架：${framework}\n插件名称：${plugin}\n插件标识：${plugin}\n指令：角色面板<后续内容>\n用途：查询角色面板。\n参数：角色标识的格式待核实。\n示例：待核实（无法确认可靠发送示例）`,
  })
  const refresh = make(`${framework}-panel-refresh`, plugin, `${plugin}刷新角色面板`, "刷新角色面板数据。")
  const question = `${plugin} 角色面板 角色标识 格式`
  const guarded = selectRelevantCommandCandidates([refresh], question, [pending])
  assert.equal(guarded.policy, "best-match-unverified")
  assert.deepEqual(guarded.results, [])
  for (const excluded of [{ ...pending, enabled: false }, { ...pending, event: "notice.group.poke" }, { ...pending, pluginKey: "OtherToolkit", pluginName: "OtherToolkit" }]) {
    assert.deepEqual(ids(selectRelevantCommandCandidates([refresh], question, [excluded])), [refresh.id], "disabled, event and unrelated plugin evidence cannot block a valid recommendation")
  }
  assert.deepEqual(ids(selectRelevantCommandCandidates([{ ...refresh, exactCommandMatch: true }], question, [pending])), [refresh.id])
  assert.deepEqual(ids(selectRelevantCommandCandidates([pending], question)), [], "pending evidence never becomes executable")
  const specific = { ...pending, regexp: "^#fixture-panel\\s+(.+)$", fnc: "panelHandler" }
  assert.equal(isSendableCommand(specific), false, "a specific regex does not verify an unknown argument or example")
  assert.deepEqual(ids(selectRelevantCommandCandidates([specific], question)), [])
  assert.equal(selectRelevantCommandCandidates([refresh], question, [specific]).policy, "best-match-unverified")
  const direct = buildCommandRecommendations([pending, refresh], question, { framework })
  assert.deepEqual(direct.results, [])
  assert.equal(direct.retrieval.relevancePolicy, "best-match-unverified")
  assert.match(direct.summary, /待核实/u)
  assert.equal(pending.suggestedCommand, "")
  assert.deepEqual(pending.examples, [])

  // Plugin identity may touch Chinese query text, but must not match inside a
  // longer identifier. Exercise both Latin keys and Chinese display names.
  for (const name of [plugin, "工具甲", "Toolkit.+(β)"]) {
    const unrelated = make(`${framework}-unrelated`, "OtherToolkit", "其他面板功能", "其他面板功能。")
    for (const title of [`${name}角色面板查询`, "角色面板查询"]) {
      const specificPending = { ...pending, pluginKey: name, pluginName: name, title }
      for (const question of [`${name} 角色面板 格式`, `${name}角色面板 格式`, `查看${name}角色面板 格式`]) {
        assert.equal(selectRelevantCommandCandidates([unrelated], question, [specificPending], .2).policy, "best-match-unverified", "Chinese adjacency must preserve plugin identity and business evidence even when the title omits the plugin name")
      }
      for (const longer of [`X${name}`, `${name}Extra`, `${name}2`, `${name}-extra`, `${name}_extra`, `${name}é`, `${name}β`]) {
        assert.deepEqual(ids(selectRelevantCommandCandidates([unrelated], `${longer}角色面板 格式`, [specificPending], .2)), [unrelated.id], "a name fragment inside a longer identifier must not establish plugin scope")
      }
    }
  }
}

const corePending = document("core-pending", "core_command", "GSCore强制更新插件", "强行强制更新插件，目标标识格式待核实。", {
  suggestedCommand: "", examples: [],
  retrievalText: "框架：GSCore\n指令：强行强制更新插件\n用途：强行强制更新插件，目标标识格式待核实。\n参数：目标标识格式待核实。\n示例：待核实（无法确认可靠发送示例）",
})
const batch = document("core-batch", "core_command", "GSCore强制批量更新", "强行强制批量更新。")
const genericName = document("generic-name", "other", "更新说明", "更新其他内容。", { sourceId: "yunzai", framework: "yunzai", pluginName: "更新" })
const coreQuery = "GSCore 强行强制更新插件 目标标识"
assert.equal(selectRelevantCommandCandidates([batch], coreQuery, [corePending, genericName], .2).policy, "best-match-unverified", "a common action word cannot name another framework's plugin")
assert.equal(selectRelevantCommandCandidates([batch], coreQuery, [corePending, { ...genericName, sourceId: "gscore", framework: "gscore" }], .2).policy, "best-match-unverified", "action-only plugin names cannot steal scope within a framework either")

// Integration: the real FTS/fusion path uses the catalogue as evidence and never
// invokes the independently exposed semantic recommendation entry point.
const fs = await import("node:fs/promises"), os = await import("node:os"), path = await import("node:path")
const root = await fs.mkdtemp(path.join(os.tmpdir(), "yui-command-policy-"))
process.env.YUI_CHAT_RUNTIME_ROOT = root
let sqliteClient
try {
  const { configStore } = await import("../output/runtime/config/store.js")
  ;({ sqliteClient } = await import("../output/runtime/core/storage/sqlite/client.js"))
  const { knowledgeRepository: repo } = await import("../output/runtime/knowledge/repository.js")
  const { recommendCommandHybrid } = await import("../output/runtime/knowledge/command-hybrid-retrieval.js")
  await configStore.load()
  await configStore.update(c => { c.knowledge.commandRetrieval.mode = "lexical"; c.knowledge.retrieval.minRelevance = .2; c.knowledge.retrieval.rerankEnabled = false })
  await repo.upsertBase({ id: "builtin-commands", name: "Policy fixture" })
  await repo.setGrant({ knowledgeBaseId: "builtin-commands", principalType: "role", principalId: "master" })
  const pending = document("strict-pending", "Toolkit", "角色面板查询", "查询角色面板。", {
    sourceId: "yunzai", framework: "yunzai", regexp: "^#fixture-panel\\s+(.+)$", fnc: "panelHandler", suggestedCommand: "", examples: [],
    retrievalText: "插件名称：Toolkit\n指令：角色面板查询\n用途：查询角色面板。\n参数：角色标识格式待核实。\n示例：待核实（无法确认可靠发送示例）",
  })
  const observer = { searchableCommands: () => [pending], recommendCommands() { throw Error("hybrid must not execute semantic selection in a recall branch") } }
  await repo.replaceDocument({ knowledgeBaseId: "builtin-commands", sourceKey: pending.id, title: pending.title, content: pending.retrievalText, contentHash: "fixture", metadata: { commandId: pending.id, importSourceId: pending.sourceId, command: pending }, chunks: [{ content: pending.retrievalText, contentHash: "fixture" }] })
  for (const question of ["Toolkit 角色面板", "Toolkit角色面板", "查看Toolkit角色面板"]) {
    const result = await recommendCommandHybrid(observer, question)
    assert.equal(result.count, 0)
    assert.equal(result.retrieval.relevancePolicy, "best-match-unverified")
    assert(!result.summary.includes("panelHandler"))
  }
  const prohibition = document("prohibition", "Toolkit", "禁止成员发言", "禁止成员发言。", { sourceId: "yunzai", framework: "yunzai" })
  observer.searchableCommands = () => [prohibition]
  await repo.replaceDocument({ knowledgeBaseId: "builtin-commands", sourceKey: prohibition.id, title: prohibition.title, content: prohibition.retrievalText, contentHash: "prohibition-fixture", metadata: { commandId: prohibition.id, importSourceId: prohibition.sourceId, command: prohibition }, chunks: [{ content: prohibition.retrievalText, contentHash: "prohibition-fixture" }] })
  assert.equal((await recommendCommandHybrid(observer, "禁止成员发言")).results[0]?.id, prohibition.id, "declared prohibitions survive FTS/fusion selection")
  assert.equal((await recommendCommandHybrid(observer, "不要禁止成员发言")).count, 0, "outer negation remains effective after FTS recall")
  const available = document("readable", "Toolkit", "缓存说明", "查看缓存说明。")
  observer.searchableCommands = () => [available]
  const found = await recommendCommandHybrid(observer, "Toolkit 缓存说明")
  assert.equal(found.count, 1)
  assert.equal(found.results[0].title, available.title, "fusion and rerank preserve the curated title")
} finally { await sqliteClient?.close(); await fs.rm(root, { recursive: true, force: true }) }
console.log("ok command relevance: field values, actions, force/scope, noun binding, declared prohibitions/outer negation, Chinese-adjacent plugin identities/longer identifiers, exact commands and unverified evidence in three frameworks")
