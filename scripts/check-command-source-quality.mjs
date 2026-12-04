import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import crypto from "node:crypto"

// Real importer, SQLite and production recommendation; no host handlers or network.
const args = process.argv.slice(2)
const recordOnly = args.includes("--record")
const datasetFile = args.includes("--dataset") ? args[args.indexOf("--dataset") + 1] : ""
const output = args.includes("--output") ? args[args.indexOf("--output") + 1] : "output/command-source-quality.json"
const firstRun = args.includes("--first-run")
if (firstRun) await fs.stat(output).then(() => { throw new Error("First-run report already exists; do not overwrite its results") }, error => { if (error.code !== "ENOENT") throw error })
const frozenFile = args.includes("--frozen-inputs") ? args[args.indexOf("--frozen-inputs") + 1] : ""
const frozen = frozenFile ? JSON.parse(await fs.readFile(frozenFile, "utf8")) : null
const digest = value => crypto.createHash("sha256").update(value).digest("hex")
const assertFrozenInputs = async () => {
  for (const [file, sha256] of Object.entries(frozen?.files || {})) assert.equal(digest(await fs.readFile(file)), sha256, `Frozen input changed: ${file}`)
}
await assertFrozenInputs()
const datasetSha256 = datasetFile ? digest(await fs.readFile(datasetFile)) : ""
const root = await fs.mkdtemp(path.join(os.tmpdir(), "yui-source-quality-"))
process.env.YUI_CHAT_RUNTIME_ROOT = root
global.logger = { info(){}, warn(){}, error(){}, debug(){} }
let sqliteClient, jobs, logs, networkCalls = 0
const fetch = global.fetch
global.fetch = async () => { networkCalls++; throw Error("external requests forbidden in source quality regression") }
try {
  const { configStore } = await import("../output/runtime/config/store.js")
  ;({ sqliteClient } = await import("../output/runtime/core/storage/sqlite/client.js"))
  const { knowledgeStore } = await import("../output/runtime/knowledge/store.js")
  const { commandImports } = await import("../output/runtime/knowledge/command-import.js")
  const { buildCommandDoc, boundedCommandMatch, collapseEquivalentCommandMatches } = await import("../output/runtime/knowledge/command-document-builder.js")
  const { validateCollectedExamples } = await import("../output/runtime/knowledge/command-example-validation.js")
  const { recommendCommandHybrid } = await import("../output/runtime/knowledge/command-hybrid-retrieval.js")
  ;({ knowledgeIndexJobs: jobs } = await import("../output/runtime/knowledge/index-jobs.js"))
  ;({ modelLogStore: logs } = await import("../output/runtime/core/observability/model-log.js"))
  await configStore.load()
  await configStore.update(c => { c.logging.enabled = false; c.logging.langfuse.enabled = false; c.knowledge.commandRetrieval.mode = "lexical"; c.knowledge.retrieval.rerankEnabled = false; if (args.includes("--min-relevance")) c.knowledge.retrieval.minRelevance = Number(args[args.indexOf("--min-relevance") + 1]) })
  jobs.stop(); jobs.scheduleAvailable = () => {}
  await knowledgeStore.init()
  const sources = []
  for (const file of ["commands-prepared.json", "gscore-commands-prepared.json", "astrbot-commands-prepared.json"]) {
    const raw = await fs.readFile(new URL(`../resources/command-examples/${file}`, import.meta.url), "utf8")
    const bundle = JSON.parse(raw)
    await validateCollectedExamples(bundle.documents)
    await commandImports.apply({ ...bundle, complete: false })
    sources.push({ file, sha256: crypto.createHash("sha256").update(raw).digest("hex") })
  }
  const commands = (await commandImports.list()).map(row => {
    const c = { ...row.metadata, id: row.id, sourceId: row.sourceId, framework: row.sourceId, title: row.title, retrievalText: row.retrievalText, imported: true, enabled: row.enabled }
    return { ...buildCommandDoc(c), ...c }
  })
  assert.equal(commands.length, 1890)
  {
    const helps = commands.filter(c => c.pluginKey === "XutheringWavesUID" && c.fnc === "send_gacha_log_help")
    assert.equal(helps.length, 7)
    assert.equal(collapseEquivalentCommandMatches(helps).length, 1, "equivalent help aliases occupy one functional slot")
    assert.equal(collapseEquivalentCommandMatches([helps[0], { ...helps[0], id: "other-permission", servicePermissionLevel: 0 }]).length, 2, "different permissions remain independent")
    assert.equal(collapseEquivalentCommandMatches([helps[0], { ...helps[0], id: "other-input", retrievalText: helps[0].retrievalText.replace("参数：无", "参数：角色名必填") }]).length, 2, "different input requirements remain independent")
    const records = commands.filter(c => c.pluginKey === "XutheringWavesUID" && c.fnc === "send_gacha_log_card_info")
    assert.equal(collapseEquivalentCommandMatches(records).length, 3, "record viewing, analysis and statistics remain distinct")
  }
  const observer = { searchableCommands: () => commands }
  {
    const { buildCommandRecommendationResult, selectRelevantCommandCandidates } = await import("../output/runtime/knowledge/command-query-service.js")
    const { commandMonth } = await import("../output/runtime/knowledge/command-request.js")
    const now = new Date("2026-12-04T04:00:00Z")
    const ledger = commands.find(c => c.pluginKey === "genshin" && c.fnc === "ledger")
    const monthly = commands.find(c => c.pluginKey === "ZZZ-Plugin" && c.fnc === "monthly")
    const before = JSON.stringify([ledger, monthly])
    for (const [command, query, date, expected] of [
      [ledger, "查看原神上个月的原石收入", now, "#原石11月"],
      [ledger, "查看原神十一月的原石收入", now, "#原石11月"],
      [monthly, "查看绝区零本月菲林收入", now, "#绝区零月报2026年12月"],
      [monthly, "查看绝区零去年十一月菲林收入", now, "#绝区零月报2025年11月"],
      [monthly, "查看绝区零上月菲林收入", now, "#绝区零收入上月"],
      [ledger, "查看原神上月原石收入", new Date("2027-01-04T04:00:00Z"), "#原石12月"],
    ]) {
      const result = buildCommandRecommendationResult(command, query, { now: date })
      assert.equal(result.suggestedCommand, expected, "recommended sample preserves the requested month")
      assert.equal(result.recommendation.command, expected)
      assert(boundedCommandMatch(command.regexp, expected, true, command.regexpFlags))
    }
    assert.deepEqual(commandMonth("二月收入", now), { year: 2026, month: 2 })
    assert.equal(commandMonth("近十二个月收入", now), null)
    assert.deepEqual(selectRelevantCommandCandidates(commands.filter(c => c.pluginKey === "genshin" && ["ledger", "ledgerCount", "ledgerCountHistory"].includes(c.fnc)), "查看原神十一月原石收入").results.map(c => c.fnc), ["ledger"])
    assert.equal(JSON.stringify([ledger, monthly]), before, "query-time argument selection does not rewrite source knowledge")
  }
  const { searchKnowledgeDetailed } = await import("../output/runtime/knowledge/retrieval.js")
  const { normalizeEvaluationDataset, scoreEvaluation } = await import("../output/runtime/knowledge/evaluation.js")
  const input = JSON.parse(await fs.readFile(datasetFile || new URL("../resources/benchmarks/command-retrieval-current.json", import.meta.url), "utf8"))
  const seed = normalizeEvaluationDataset(input.dataset || input)
  const cases = datasetFile ? seed.cases : seed.cases.filter(c => /^(quality-|game-|boundary-)/u.test(c.id) || ["miao-gacha-1", "miao-gacha-3", "miao-gacha-4", "gs-ledger-4", "negative-1", "near-negative-gscore", "near-negative-astrbot"].includes(c.id))
  const dataset = { ...seed, cases }, runs = { search: [], recommend: [] }
  assert(!cases.some(c => c.context.deletedTargets?.length), "deleted-catalogue scenarios require the management evaluation worker")
  const byId = new Map(commands.map(c => [c.id, c]))
  for (const c of cases) {
    const options = { event: { isMaster: c.context.role === "master", user_id: "source-quality" }, framework: c.context.framework, gameContext: c.context.gameContext, limit: seed.k }
    for (const mode of ["search", "recommend"]) {
      const started = performance.now()
      const response = mode === "search"
        ? await searchKnowledgeDetailed(options.event, c.query, { ...options, knowledgeBaseIds: ["builtin-commands"], useVector: false, rerank: false, sendableCommandsOnly: true })
        : await recommendCommandHybrid(observer, c.query, options)
      const results = response.results.map(r => {
        const id = r.commandId || r.id, command = byId.get(id)
        assert(command, `unknown command ${id}`)
        return { id, framework: command.framework, commandId: id, pluginKey: command.pluginKey, fnc: command.fnc, regexp: command.regexp, regexpFlags: command.regexpFlags || "", suggestedCommand: r.recommendation?.command || r.suggestedCommand || command.suggestedCommand, title: r.title }
      })
      runs[mode].push({ caseId: c.id, status: "ok", latencyMs: performance.now() - started, retrieval: response.retrieval, clarification: Boolean(response.clarification || response.retrieval.clarification), results })
    }
  }
  const interfaces = {}
  for (const mode of ["search", "recommend"]) {
    // Use the same scorer as the management evaluation, including kind-based denominators.
    const scored = scoreEvaluation({ dataset, runs: { lexical: runs[mode] } })
    const rows = scored.modes.lexical.map(row => {
      const c = cases.find(c => c.id === row.caseId)
      return { ...row, id: row.caseId, query: c.query, kind: c.kind, top1: row.firstHit,
        violations: row.matchedIds.filter(id => c.expected.forbiddenTargets.includes(id)) }
    })
    interfaces[mode] = { metrics: scored.metrics.lexical.all, clarified: rows.filter(r => r.kind === "ambiguous" && r.clarification && !r.results.length).length, forbidden: rows.reduce((n, r) => n + r.violations.length, 0), rows }
  }
  const rows = interfaces.recommend.rows
  // Separate recall guards, outside the scored bank: each requested object must survive.
  // A larger return limit distinguishes filtering from competition for the default five slots.
  const scopeQueries = [
    ["原神和星铁的本月收入分别怎么查", ["genshin.ledger", "StarRail-plugin.month"]],
    ["原神、星铁、绝区零各自的月度收入", ["genshin.ledger", "StarRail-plugin.month", "ZZZ-Plugin.monthly"]],
    ["原神和星铁体力分别怎么查", ["genshin.note", "StarRail-plugin.note"]],
    ["异环先看看体力，再看看抽卡记录", ["NTEUID.nte_realtime", "NTEUID.nte_my_gacha_cmd"]],
    ["异环查看体力、抽卡记录", ["NTEUID.nte_realtime", "NTEUID.nte_my_gacha_cmd"]],
    ["查看鸣潮声骸列表，顺便看看评分权重", ["XutheringWavesUID.send_echo_list_msg", "XutheringWavesUID.cmd_view"]],
    ["查看鸣潮声骸列表；然后看看评分权重", ["XutheringWavesUID.send_echo_list_msg", "XutheringWavesUID.cmd_view"]],
    ["原神本月收入以及树脂便笺", ["genshin.ledger", "genshin.note"]],
    ["查看王者已拥有皮肤和战绩日报", ["GloryOfKings-Plugin.skinWall", "GloryOfKings-Plugin.daily"]],
    ["鸣潮抽卡记录在哪，最好能看网页", ["XutheringWavesUID.send_gacha_log_card_info", "XutheringWavesUID.send_gacha_web_link"]],
    ["星铁的月度收入在哪看", ["StarRail-plugin.month", "genshin.ledger"]],
    ["原神最近三个月的原石收入怎么查", ["genshin.ledger"]],
  ]
  const scopeChecks = []
  const defaultLimit = configStore.get().knowledge.retrieval.resultLimit
  await configStore.update(config => { config.knowledge.retrieval.resultLimit = 20 })
  for (const [query, required] of scopeQueries) for (const mode of ["search", "recommend"]) {
    const event = { isMaster: true, user_id: "source-quality-scope" }
    const options = { event, limit: 20 }
    const response = mode === "search"
      ? await searchKnowledgeDetailed(event, query, { ...options, knowledgeBaseIds: ["builtin-commands"], useVector: false, rerank: false, sendableCommandsOnly: true })
      : await recommendCommandHybrid(observer, query, options)
    const results = response.results.map(row => {
      const command = byId.get(row.commandId || row.id)
      return { id: command.id, title: command.title, handler: `${command.pluginKey}.${command.fnc}` }
    })
    scopeChecks.push({ query, mode, required, missing: required.filter(handler => !results.some(row => row.handler === handler)), results })
  }
  await configStore.update(config => { config.knowledge.retrieval.resultLimit = defaultLimit })
  await assertFrozenInputs()
  if (datasetFile) assert.equal(digest(await fs.readFile(datasetFile)), datasetSha256, "Annotations changed during evaluation")
  const report = { mode: "lexical-no-external-models", scoring: "knowledge/evaluation.scoreEvaluation", generatedAt: new Date().toISOString(), datasetFile: datasetFile || "resources/benchmarks/command-retrieval-current.json", datasetSha256, frozenInputs: frozenFile, frozenInputsSha256: frozenFile ? digest(await fs.readFile(frozenFile)) : "", datasetFingerprint: crypto.createHash("sha256").update(JSON.stringify(dataset)).digest("hex"), minRelevance: configStore.get().knowledge.retrieval.minRelevance, sources, cases: cases.length,
    positives: interfaces.recommend.metrics.positive, hitAt5: interfaces.recommend.metrics.hits,
    top1: rows.filter(r => r.kind === "positive" && r.firstHit).length, forbidden: interfaces.recommend.forbidden,
    ambiguous: interfaces.recommend.clarified, networkCalls, rows, interfaces, scopeChecks }
  await fs.mkdir(path.dirname(output), { recursive: true })
  await fs.writeFile(output, JSON.stringify(report, null, 2) + "\n", { flag: firstRun ? "wx" : "w" })
  console.log(JSON.stringify({ cases: report.cases, networkCalls, search: { ...interfaces.search.metrics, clarified: interfaces.search.clarified, forbidden: interfaces.search.forbidden }, recommend: { ...interfaces.recommend.metrics, clarified: interfaces.recommend.clarified, forbidden: interfaces.recommend.forbidden } }))
  console.log(JSON.stringify({ scopeChecks: scopeChecks.length, failed: scopeChecks.filter(row => row.missing.length).map(row => ({ query: row.query, mode: row.mode, missing: row.missing })) }))
  if (!recordOnly) for (const row of scopeChecks) assert.deepEqual(row.missing, [], `${row.mode}: ${row.query}: reasonable requested entries were removed`)
  if (!recordOnly) for (const mode of ["search", "recommend"]) for (const row of interfaces[mode].rows) {
    if (row.kind === "positive") assert(row.hit, `${mode}: ${row.id}: ${JSON.stringify(row.results)}`)
    assert.equal(row.violations.length, 0, `${mode}: ${row.id}: forbidden candidates`)
    if (row.kind === "negative") assert.equal(row.results.length, 0, `${mode}: ${row.id}: unsupported request`)
    if (row.kind === "ambiguous") assert(row.clarification && !row.results.length, `${mode}: ${row.id}`)
    if (["miao-gacha-3", "gs-ledger-4"].includes(row.id)) assert(row.firstHit, `${mode}: ${row.id}: default scope and documented equivalent monthly entry`)
    if (seed.cases.find(c => c.id === row.id).expected.checks.some(s => s.includes("首条必须"))) assert(row.top1, `${mode}: ${row.id}: exact command must be first`)
  }
  if (!recordOnly) {
    // Adversarial model scores exercise real orchestration and final constraints;
    // this is a stubbed adapter regression, not an external-model quality result.
    const { adapterRegistry } = await import("../output/runtime/models/adapters/registry.js")
    const { addModelsToProvider } = await import("../output/runtime/models/configuration/editor.js")
    let cfg = await configStore.load()
    cfg.apiProviders.push({ name: "quality-rank", type: "openai-compatible", baseURL: "https://fixture.invalid/v1", authType: "none" })
    cfg = addModelsToProvider(cfg, "quality-rank", ["quality-rerank"], { purpose: "rerank" })
    cfg.knowledge.retrieval.rerankEnabled = true
    cfg.knowledge.retrieval.rerankModel = cfg.models.find(m => m.purpose === "rerank").name
    cfg.knowledge.retrieval.rerankMinScore = 0.5
    await configStore.save(cfg)
    const rank = adapterRegistry.rerank
    let calls = 0, rejectAll = false
    adapterRegistry.rerank = async request => {
      calls++
      if (request.query.includes("本月")) assert(request.documents.every(d => !/年度|近十二个月/u.test(d)), "monthly scope holds before model scoring")
      return { results: request.documents.map((body, index) => ({ index, score: rejectAll || !body.includes("单月收入") ? 0.01 : 0.9 })) }
    }
    try {
      const event = { isMaster: true, user_id: "source-quality" }
      const monthly = await recommendCommandHybrid(observer, "查看原神本月原石收入", { event })
      assert.equal(monthly.retrieval.rerank, "applied")
      assert(monthly.results.some(r => r.fnc === "ledger"))
      assert(monthly.results.every(r => !["ledgerCount", "ledgerCountHistory"].includes(r.fnc)))
      const { selectRelevantCommandCandidates, buildCommandRecommendationResult } = await import("../output/runtime/knowledge/command-query-service.js")
      const ledger = commands.filter(c => c.pluginKey === "genshin" && ["ledger", "ledgerCountHistory"].includes(c.fnc))
      assert.deepEqual(selectRelevantCommandCandidates(ledger, "查看原神2026年12月原石收入").results.map(c => c.fnc), ["ledger"], "a year attached to a specific month does not request annual totals")
      assert.equal(buildCommandRecommendationResult(ledger.find(c => c.fnc === "ledger"), "星铁本月星琼收入").suggestedCommand, "#星铁星琼", "shared handlers choose an already verified game-specific example")
      rejectAll = true
      const exact = await recommendCommandHybrid(observer, "#喵喵抽卡记录", { event })
      assert.equal(exact.retrieval.rerank, "applied")
      assert.equal(exact.results[0]?.suggestedCommand, "#喵喵抽卡记录", "exact collected command survives an unrelated model cutoff")
      assert.equal(exact.results[0]?.fnc, "detail")
      assert.equal(calls, 2)
    } finally { adapterRegistry.rerank = rank }
  }
  assert.equal(networkCalls, 0)
} finally {
  global.fetch = fetch
  await jobs?.waitForIdle?.(); await logs?.stop?.({ flush: false }); await sqliteClient?.close?.()
  await fs.rm(root, { recursive: true, force: true })
}
