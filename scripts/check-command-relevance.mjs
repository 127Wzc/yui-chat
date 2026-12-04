import assert from "node:assert/strict"
import { commandRetrievalValues, isSendableCommand } from "../output/runtime/knowledge/command-retrieval-text.js"
import { findCommandMatches, selectRelevantCommandCandidates, buildCommandRecommendations, buildCommandRecommendationResult, buildPluginHelpRecommendations, withPluginHelp } from "../output/runtime/knowledge/command-query-service.js"
import { commandQueryTerms } from "../output/runtime/knowledge/command-query-text.js"
import { resolveCommandQueryFramework } from "../output/runtime/knowledge/command-framework.js"

// Synthetic documents exercise policy behavior; these are not collected plugin commands.
const document = (id, plugin, title, purpose, extra = {}) => ({
  id, pluginKey: plugin, pluginName: plugin, title, description: title,
  framework: "gscore", sourceId: "gscore", event: "message", suggestedCommand: `#fixture-${id}`,
  retrievalText: `框架：GSCore\n插件名称：${plugin}\n插件标识：${plugin}\n指令：#fixture-${id}\n用途：${purpose}\n参数：无\n示例：#fixture-${id}`,
  ...extra,
})
const ids = result => result.results.map(row => row.id)
const quota = document("quota", "CloudKit", "云端流量配额", "查看云端流量配额。")
const cloudStatus = document("cloud-status", "CloudKit", "云端连接状态", "查看云端连接状态。")
const cloudSettings = document("cloud-settings", "CloudKit", "云端设置", "设置云端连接。")
assert.equal(buildCommandRecommendations([cloudStatus, quota, cloudSettings], "查看云端流量配额").results[0]?.id, quota.id, "the requested object ranks before other domain entries without requiring top-one-only filtering")
assert.deepEqual(ids(selectRelevantCommandCandidates([cloudStatus, quota], "查看云端连接状态和流量配额")), [cloudStatus.id, quota.id], "different requested objects retain their separate read entries")
for (const query of ["先看看云端连接状态，再看一下流量配额", "查看云端连接状态，顺便看看流量配额", "查看云端连接状态；然后查看流量配额"]) {
  assert.deepEqual(ids(selectRelevantCommandCandidates([cloudStatus, quota], query)), [cloudStatus.id, quota.id], "clause-separated read requests retain both objects")
}
const quotaAlternative = document("quota-alternative", "CloudKit", "云端流量查询", "查看云端流量的余额与限额。")
const quotaMatches = selectRelevantCommandCandidates([quota, quotaAlternative, cloudStatus], "查看云端流量配额")
assert([quota.id, quotaAlternative.id].every(id => ids(quotaMatches).includes(id)), "a reasonable alternative survives weaker literal coverage")
assert([quota.id, quotaAlternative.id].every(id => ids(selectRelevantCommandCandidates(quotaMatches.results, "查看云端流量配额")).includes(id)), "repeated selection does not erase an alternative with shared business words")
assert.equal(buildCommandRecommendationResult({ ...cloudStatus, vectorSimilarity: .9 }).vectorSimilarity, .9, "candidate projection preserves independent vector evidence")
const monthlyIncome = document("monthly-income", "IncomeKit", "星铁单月收入", "查看星铁星琼的单月收入。")
const resourceRecord = document("resource-record", "IncomeKit", "星铁资源记录", "查看星铁星琼、体力与充值记录。")
assert.deepEqual(ids(selectRelevantCommandCandidates([resourceRecord, monthlyIncome], "星铁本月的星琼收入")), [monthlyIncome.id], "resource records do not substitute for a monthly income report")
const ownedSkins = document("owned-skins", "SkinKit", "王者皮肤墙", "展示账号已拥有的皮肤。")
const skinCalendar = document("skin-calendar", "SkinKit", "王者皮肤日历", "查看皮肤上新日历。")
assert.deepEqual(ids(selectRelevantCommandCandidates([skinCalendar, ownedSkins], "看看我的皮肤有哪些")), [ownedSkins.id], "a personal owned-skin request does not ask for a release calendar")
const ordinaryRecords = document("ordinary-records", "RecordKit", "游戏抽卡记录", "查看原神或星铁玩家已有的抽卡记录明细，支持查看已导入的记录。")
const allRecords = document("all-records", "RecordKit", "游戏全部抽卡记录", "查看原神或星铁玩家全部范围的已有抽卡记录。")
assert.deepEqual(ids(selectRelevantCommandCandidates([allRecords, ordinaryRecords], "原神祈愿分析怎么查")), [ordinaryRecords.id], "completed import is a data condition; a default read does not request all records")
assert.deepEqual(ids(selectRelevantCommandCandidates([ordinaryRecords, allRecords], "原神全部祈愿记录怎么查")), [allRecords.id], "an explicit all-records scope retains its own entry")
const contextReset = document("context-reset", "builtin_commands", "AstrBot清空对话上下文", "清空 AstrBot 当前对话的上下文。", { suggestedCommand: "/reset", framework: "astrbot", sourceId: "astrbot" })
assert.deepEqual(ids(selectRelevantCommandCandidates([contextReset], "AstrBot 能直接重置我银行卡的支付密码吗", [], .2)), [], "a matching reset verb cannot substitute a conversation context for a real account")
assert.deepEqual(ids(selectRelevantCommandCandidates([contextReset], "AstrBot 清空对话上下文")), [contextReset.id])
const action = document("help-action", "ExampleKit", "查看记录", "查看已经导入的记录。")
const generalHelp = document("general-help", "ExampleKit", "帮助", "查看 ExampleKit 功能帮助。", { suggestedCommand: "example帮助", description: "" })
const featureHelp = document("feature-help", "ExampleKit", "导入帮助", "查看记录导入方法。", { suggestedCommand: "example记录导入帮助" })
const otherFrameworkHelp = { ...generalHelp, id: "other-framework-help", sourceId: "astrbot", framework: "astrbot", suggestedCommand: "/help" }
const rawHelp = JSON.stringify(generalHelp)
const navigation = buildPluginHelpRecommendations([featureHelp, otherFrameworkHelp, generalHelp], [action], "查看记录")
assert.deepEqual(navigation.map(row => row.id), [generalHelp.id], "navigation selects a same-framework same-plugin help instead of import tutorials")
assert.equal(navigation[0].description, "查看 ExampleKit 功能帮助。", "curated purpose is displayed when collected description is empty")
assert.equal(JSON.stringify(generalHelp), rawHelp, "collected metadata must remain unchanged")
assert.deepEqual(buildPluginHelpRecommendations([{ ...generalHelp, enabled: false }, { ...generalHelp, suggestedCommand: "" }, { ...generalHelp, event: "notice.group.poke" }, otherFrameworkHelp], [action]), [])
assert.deepEqual(buildPluginHelpRecommendations([generalHelp], [generalHelp]), [], "do not repeat an already returned help entry")
assert.equal(buildPluginHelpRecommendations([generalHelp], [], "ExampleKit 未收录功能")[0]?.id, generalHelp.id, "an explicitly named plugin can supply navigation without a false function hit")
assert.deepEqual(buildPluginHelpRecommendations([generalHelp], [], "OtherExampleKit 未收录功能"), [], "name fragments cannot create plugin navigation")
const decorated = withPluginHelp([buildCommandRecommendationResult(action)], navigation)
assert.equal(decorated.length, 1)
assert(decorated[0].recommendation.nextSteps.some(step => step.includes("example帮助")))
const structured = "插件标识：工具甲\n用途：读取 https://example.com/a:b\n示例：#fixture"
assert.equal(commandRetrievalValues(structured), "工具甲\n读取 https://example.com/a:b\n#fixture")
assert.equal(structured, "插件标识：工具甲\n用途：读取 https://example.com/a:b\n示例：#fixture")
const incidental = document("incidental", "工具甲", "手动签到", "手动签到。")
assert.equal(findCommandMatches([incidental], "手动重载插件 插件标识").length, 0, "field names cannot supply business relevance")
const value = document("value", "工具甲", "配置说明", "说明插件标识的格式。")
assert.equal(findCommandMatches([value], "插件标识 格式").length, 1, "business field values remain searchable")
const withStatus = { ...incidental, retrievalText: incidental.retrievalText + "\n可信状态：配置已解析；未验证运行结果。" }
assert.deepEqual(findCommandMatches([withStatus], "配置"), [], "collection status cannot supply configuration intent")
assert(withStatus.retrievalText.includes("配置已解析"), "projection must not rewrite stored facts")
for (const noun of ["用法", "用量", "里程"]) assert(commandQueryTerms(`请查一下${noun}`).includes(noun), `function-word removal must preserve ${noun}`)
assert.equal(resolveCommandQueryFramework("更新GSCore依赖的入口在哪里"), "gscore")
assert.equal(resolveCommandQueryFramework("AstrBot 指令帮助", "gscore"), "gscore", "explicit scope has precedence")
assert.equal(resolveCommandQueryFramework("比较 GSCore 与 AstrBot 的帮助"), undefined, "multiple named frameworks do not invent a single scope")
assert.equal(resolveCommandQueryFramework("XGSCoreExtra 的帮助"), undefined, "identifier fragments cannot name a framework")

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
  assert.deepEqual(ids(selectRelevantCommandCandidates(candidates, `${plugin} 我只想查看缓存，不刷新`)), [read.id], "a positive operation and a separate exclusion have explicit scope")
  assert.deepEqual(ids(selectRelevantCommandCandidates(candidates, `${plugin} 更新缓存内容，别用强制刷新`)), [normal.id])
  assert.deepEqual(ids(selectRelevantCommandCandidates(candidates, `${plugin} 不刷新缓存`)), [], "a lone negation still cannot imply the opposite action")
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
  assert.deepEqual(ids(selectRelevantCommandCandidates([normal, otherObject], `${plugin} 刷新缓存`)), [normal.id], "a session refresh cannot fill a cache-refresh recommendation")
  assert.deepEqual(ids(selectRelevantCommandCandidates([normal, { ...otherObject, vectorSimilarity: .9 }], `${plugin} 刷新缓存`)), [normal.id, otherObject.id], "independent vector evidence is not rejected for weaker lexical object coverage")
  const otherPlugin = make(`${framework}-other-plugin`, "OtherToolkit", "OtherToolkit强制刷新缓存", "强制刷新缓存。")
  assert.deepEqual(ids(selectRelevantCommandCandidates([normal, otherPlugin], "刷新缓存")), [normal.id, otherPlugin.id], "do not invent sibling relations across plugins when the plugin is unspecified")
  assert.deepEqual(ids(selectRelevantCommandCandidates([normal, otherPlugin], `${plugin} 刷新缓存`)), [normal.id], "an explicitly named plugin is part of the requested evidence")
  assert.equal(selectRelevantCommandCandidates([normal, forced]).results.length, 2, "no query means no semantic exclusion")
  assert.deepEqual(ids(selectRelevantCommandCandidates([normal, { ...forced, exactCommandMatch: true }], `${plugin} 刷新缓存`)), [forced.id], "exact registered command evidence does not admit unrelated neighbors")

  const preview = make(`${framework}-preview`, plugin, "群分析报告模板预览", "查看所有报告模板及预览图。")
  const template = make(`${framework}-template`, plugin, "群分析选择报告模板", "选择报告所用的模板。")
  const format = make(`${framework}-format`, plugin, "群分析报告输出格式", "设置报告输出格式，支持 image、html。")
  const templates = [template, format, preview]
  assert.deepEqual(ids(selectRelevantCommandCandidates(templates, `${plugin} 群分析报告模板预览`)), [preview.id], "the 分析 topic and 所有 in a template list cannot change its read operation")
  assert.deepEqual(ids(selectRelevantCommandCandidates(templates, `${plugin} 我想换群分析报告模板，先看设置入口`)), [template.id], "another setting object cannot substitute for the requested template")
  assert.deepEqual(ids(selectRelevantCommandCandidates(templates, `${plugin} 如何选择image和html输出`)), [format.id], "explicit values must belong to the candidate")
  assert.deepEqual(ids(selectRelevantCommandCandidates(templates, `${plugin} 我想换报告模板，不是调整输出格式`)), [template.id], "negative clauses bind to their own object instead of excluding every setting")
  const ungrouped = [template, format].map(row => ({ ...row, pluginKey: "", pluginName: "" }))
  assert.deepEqual(ids(selectRelevantCommandCandidates(ungrouped, "选择报告模板")), ungrouped.map(row => row.id), "missing plugin identities cannot establish sibling settings")
  const enabled = make(`${framework}-enabled`, plugin, "开启自动备份", "开启自动备份。")
  const disabled = make(`${framework}-disabled`, plugin, "关闭自动备份", "关闭自动备份。")
  assert.deepEqual(ids(selectRelevantCommandCandidates([enabled, disabled], `${plugin} 我不想继续自动备份了`)), [disabled.id])
  assert.deepEqual(ids(selectRelevantCommandCandidates([enabled, disabled], `${plugin} 不关闭自动备份`)), [])

  const noticeRead = make(`${framework}-notice-read`, plugin, "查看通知", "查看通知。")
  const subscribe = make(`${framework}-subscribe`, plugin, "订阅通知", "订阅通知。")
  const unsubscribe = make(`${framework}-unsubscribe`, plugin, "退订通知", "取消订阅通知。")
  const notices = [subscribe, unsubscribe, noticeRead]
  assert.deepEqual(ids(buildCommandRecommendations(notices, `${plugin} 我只需要看看通知，不订阅消息`)), [noticeRead.id], "recall and selection share positive/negative clause scope")
  assert.deepEqual(ids(buildCommandRecommendations(notices, `取消 ${plugin} 的通知订阅怎么操作`)), [unsubscribe.id], "a separated cancellation verb still binds to subscription")
  assert.deepEqual(ids(buildCommandRecommendations(notices, `${plugin} 通知怎么订阅起来`)), [subscribe.id], "aspect particles cannot become an operation object")
  assert.deepEqual(ids(buildCommandRecommendations(notices, `${plugin} 想知道当前通知，别替我退订`)), [noticeRead.id], "a positive information request is distinct from the excluded operation")
  assert.deepEqual(ids(buildCommandRecommendations(notices, `${plugin} 别替我退订通知`)), [], "an assistant pronoun cannot hide a standalone negation")

  const baseEntry = make(`${framework}-base-entry`, plugin, "Orbit补签", "基础补签入口。")
  const specificEntry = make(`${framework}-specific-entry`, plugin, "Orbit幻塔补签", "幻塔补签入口。")
  assert.deepEqual(ids(buildCommandRecommendations([specificEntry, baseEntry], "Orbit 补签")), [baseEntry.id], "Latin identifiers must not cause the following Han scope words to disappear")

  const settingsRead = make(`${framework}-settings-read`, plugin, "查看推送筛选设置", "查看推送筛选设置。")
  const settingsWrite = make(`${framework}-settings-write`, plugin, "设置推送筛选条件", "设置推送筛选条件。")
  assert.deepEqual(ids(selectRelevantCommandCandidates([settingsWrite, settingsRead], `${plugin} 推送筛选设置我只读一读`)), [settingsRead.id], "postposed read-only intent overrides 设置 used as an object noun")

  const management = make(`${framework}-management`, plugin, "缓存管理设置", "管理缓存设置；status 查看状态，enable 启用缓存，reload 重载配置并重新安排缓存任务。", {
    suggestedCommand: "#fixture-manage enable", examples: ["#fixture-manage enable", "#fixture-manage status", "#fixture-manage reload"],
  })
  const managementSnapshot = JSON.stringify(management)
  const selected = selectRelevantCommandCandidates([management], `${plugin} 我想查看缓存启用状态`)
  assert.equal(selected.results[0]?.recommendation.command, "#fixture-manage status", "a read request must use the explicitly documented and collected status example")
  const incremental = make(`${framework}-incremental-state`, plugin, "缓存增量状态", "查看缓存增量任务的执行状态。")
  assert.deepEqual(ids(selectRelevantCommandCandidates([incremental, management], `${plugin} 查看缓存启用状态`)), [management.id], "an enabled-state qualifier is not a second action and cannot be replaced by incremental-task status")
  const analysisSettings = { ...management, title: "群分析管理设置", retrievalText: management.retrievalText.replaceAll("缓存", "群分析") }
  const analysisIncrement = { ...incremental, title: "群分析增量状态", retrievalText: incremental.retrievalText.replaceAll("缓存", "群分析") }
  assert.deepEqual(ids(selectRelevantCommandCandidates([analysisIncrement, analysisSettings], `${plugin} 管理员想查看群分析的启用状态`)), [management.id], "分析 in a feature name is not an additional requested operation")
  assert.equal(JSON.stringify(management), managementSnapshot, "example selection must not mutate the saved default")
  assert.equal(selectRelevantCommandCandidates([management], `${plugin} 缓存是否启用，查看状态`).results[0]?.recommendation.command, "#fixture-manage status", "asking whether enabled is a status read, not an enable request")
  assert.equal(selectRelevantCommandCandidates([management], `${plugin} 重载配置`).results[0]?.recommendation.command, "#fixture-manage reload", "documented secondary effects do not hide the collected reload entry")
  assert.equal(selectRelevantCommandCandidates([management], `${plugin} 重新加载缓存的配置`).results[0]?.recommendation.command, "#fixture-manage reload", "argument matching compares the object independently of the action's wording")
  const noStatusExample = { ...management, examples: ["#fixture-manage enable"] }
  assert(!selectRelevantCommandCandidates([noStatusExample], `${plugin} 查看缓存启用状态`).results.some(row => row.recommendation?.command === "#fixture-manage status"), "a documented argument without a collected sendable example cannot be invented")
  assert.deepEqual(selectRelevantCommandCandidates([noStatusExample], `${plugin} 查看缓存启用状态`).results, [], "a pending requested variant cannot fall back to the opposite default action")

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
        assert.notEqual(selectRelevantCommandCandidates([unrelated], `${longer}角色面板 格式`, [specificPending], .2).policy, "best-match-unverified", "a name fragment inside a longer identifier must not establish plugin scope")
      }
    }
  }
}

const imported = document("imported-no-prefix", "ExampleKit", "示例实时体力", "查看实时体力信息。", {
  imported: true, suggestedCommand: "example体力", examples: ["example体力"],
  retrievalText: "框架：GSCore\n插件名称：ExampleKit\n用途：查看实时体力信息。\n示例：example体力",
})
assert.equal(findCommandMatches([imported], "我想看ExampleKit里的实时体力，在哪查看")[0]?.id, imported.id, "a verified imported example does not need a Yunzai command prefix")
assert.equal(buildCommandRecommendations([imported], "ExampleKit 实时体力").results[0]?.recommendation.command, "example体力")
assert.deepEqual(findCommandMatches([{ ...imported, suggestedCommand: "", examples: [] }], "ExampleKit 实时体力"), [], "natural language recall cannot invent a pending example")
assert.deepEqual(findCommandMatches([imported], "GSCore 护照预约"), [], "framework identity is not business relevance")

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
for (const [file, sourceId, plugin, fnc, expected] of [
  ["commands-prepared.json", "yunzai", "miao-plugin", "detail", "#喵喵帮助"],
  ["gscore-commands-prepared.json", "gscore", "NTEUID", "nte_my_gacha_cmd", "nte抽卡帮助"],
  ["gscore-commands-prepared.json", "gscore", "XutheringWavesUID", "send_gacha_log_card_info", "ww帮助"],
]) {
  const bundle = JSON.parse(await fs.readFile(new URL(`../resources/command-examples/${file}`, import.meta.url), "utf8"))
  const catalogue = bundle.documents.map(row => ({ ...row.metadata, id: row.id, sourceId, framework: sourceId, title: row.title, retrievalText: row.retrievalText }))
  const matched = catalogue.find(row => row.pluginKey === plugin && row.fnc === fnc)
  assert(matched)
  assert.equal(buildPluginHelpRecommendations(catalogue, [matched], "查看抽卡记录")[0]?.suggestedCommand, expected, "matching topic help is preferred; import-only tutorials fall back to the general menu")
  if (plugin === "miao-plugin") {
    const query = "用喵喵查看原神角色池的抽卡记录明细"
    const recalled = findCommandMatches(catalogue, query, { minRelevance: .2, limit: 30 }).map(row => buildCommandRecommendationResult(row, query))
    const first = selectRelevantCommandCandidates(recalled, query, catalogue, .2)
    const second = selectRelevantCommandCandidates(first.results, query, catalogue, .2)
    assert(first.results.some(row => row.id === matched.id))
    assert.deepEqual(ids(second), ids(first), "a feature label named 抽卡记录 is not an exclusive plugin identity during repeated selection")
  }
}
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
