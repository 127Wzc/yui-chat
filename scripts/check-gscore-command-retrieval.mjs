import assert from "node:assert/strict"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { spawn } from "node:child_process"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"

// Local corpus evaluation only: real importer, SQLite FTS and recommendation
// pipeline; no host handlers, online configuration or external model requests.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(import.meta.url)
const args = process.argv.slice(2)
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback
const output = path.resolve(root, option("--output", "gscore-retrieval-results.json"))
const firstRun = args.includes("--first-run")
if (firstRun) await fs.stat(output).then(() => { throw new Error("First-run report already exists; use a different output for regressions") }, error => { if (error.code !== "ENOENT") throw error })
const fixtureFile = path.resolve(root, option("--fixture", "resources/benchmarks/command-retrieval-current.json"))
const fixtureText = await fs.readFile(fixtureFile, "utf8")
let fixture = JSON.parse(fixtureText)
if (fixture.targets) {
  const corpora = ["commands-prepared.json", "gscore-commands-prepared.json", "astrbot-commands-prepared.json"].map(name => ({ file: `resources/command-examples/${name}`, documentIds: "all" }))
  const documents = []
  for (const source of corpora) {
    const bundle = JSON.parse(await fs.readFile(path.join(root, source.file), "utf8"))
    source.sourceId = bundle.sourceId
    documents.push(...bundle.documents.map(d => ({ ...d, sourceId: bundle.sourceId })))
  }
  const targets = new Map(fixture.targets.map(t => [t.id, t]))
  const commandId = id => {
    const target = targets.get(id), selector = target.selector
    if (selector.commandId) return selector.commandId
    const doc = documents.find(d => d.sourceId === "yunzai" && d.metadata.pluginKey === selector.pluginKey && d.metadata.fnc === selector.fnc && d.metadata.regexp === selector.regexp && (d.metadata.regexpFlags || "") === (selector.regexpFlags || ""))
    assert(doc, `Unbound regression target ${id}`)
    return doc.id
  }
  fixture = { version: 1, k: fixture.k, corpora, cases: fixture.cases.filter(c => c.regression).map(c => ({
    id: c.id, family: c.family, split: c.split, scope: c.scope || "recommend", query: c.query, framework: c.context.framework,
    expected: { acceptableIds: c.expected.relevantGroups.flat().map(commandId), forbiddenIds: c.expected.forbiddenTargets.map(commandId), requireHit: c.regression.requireHit, requireFirstHit: c.regression.requireFirstHit, empty: c.regression.empty, ...(c.regression.acceptableCommands.length ? { acceptableCommands: c.regression.acceptableCommands } : {}), ...(c.regression.framework ? { framework: c.regression.framework } : {}) },
  })) }
}
const split = option("--split", "all")
assert(["all", "development", "evaluation"].includes(split), "Unknown split")
const cases = fixture.cases.filter(row => split === "all" || row.split === split)
assert(cases.length, "Selected split is empty")
const digest = value => crypto.createHash("sha256").update(value).digest("hex")
const retrievalSources = ["command-framework", "command-game", "command-request", "command-query-text", "command-query-service", "command-retrieval-text", "command-hybrid-retrieval", "document-retrieval"].map(name => `knowledge/${name}.ts`)
const retrievalSourceSha256 = Object.fromEntries(await Promise.all(retrievalSources.map(async file => [file, digest(await fs.readFile(path.join(root, file)))])))
const frozenFile = option("--frozen-inputs", "")
const frozen = frozenFile ? JSON.parse(await fs.readFile(path.resolve(root, frozenFile), "utf8")) : null
// 直接使用正式源文件；摘要清单用于固定本轮回归输入，不回退旧快照。
const assertFrozenInputs = async () => {
  for (const [file, hash] of Object.entries(frozen?.files || {})) {
    assert.equal(digest(await fs.readFile(path.resolve(root, file))), hash, `Frozen input changed: ${file}`)
  }
}
await assertFrozenInputs()
assert.equal(fixture.version, 1)
assert.equal(new Set(fixture.cases.map(row => row.id)).size, fixture.cases.length)
await fs.mkdir(path.join(root, "output"), { recursive: true })
const privateRoot = await fs.mkdtemp(path.join(root, "output/.gscore-retrieval-"))
const runtimeRoot = path.join(privateRoot, "runtime")
process.env.YUI_CHAT_RUNTIME_ROOT = privateRoot
process.env.YUI_CHAT_PLUGIN_ROOT = root
let sqliteClient, indexJobs, modelLogs
let networkCalls = 0
globalThis.fetch = async () => { networkCalls++; throw new Error("External requests disabled in local retrieval evaluation") }
const run = (command, argv) => new Promise((resolve, reject) => {
  const child = spawn(command, argv, { cwd: root, stdio: "inherit" })
  child.once("error", reject)
  child.once("exit", code => code === 0 ? resolve() : reject(new Error(`Temporary compilation exited with ${code}`)))
})
const runtime = relative => import(pathToFileURL(path.join(runtimeRoot, relative)).href)
try {
  // Syntax transpilation is deliberately separate from the repository type check.
  // The disposable tree contains unchanged current production source, not mocks.
  await run(process.execPath, [require.resolve("typescript/bin/tsc"), "-p", "tsconfig.build.json", "--noCheck", "--declaration", "false", "--outDir", runtimeRoot])
  for (const name of ["migrations", "vector-migrations"]) await fs.cp(path.join(root, "core/storage/sqlite", name), path.join(runtimeRoot, "core/storage/sqlite", name), { recursive: true })
  const { configStore } = await runtime("config/store.js")
  ;({ sqliteClient } = await runtime("core/storage/sqlite/client.js"))
  const { commandImports } = await runtime("knowledge/command-import.js")
  const { knowledgeStore } = await runtime("knowledge/store.js")
  ;({ knowledgeIndexJobs: indexJobs } = await runtime("knowledge/index-jobs.js"))
  ;({ modelLogStore: modelLogs } = await runtime("core/observability/model-log.js"))
  const { validateCollectedExamples } = await runtime("knowledge/command-example-validation.js")
  const { cleanCommandRetrievalText } = await runtime("knowledge/command-retrieval-text.js")
  const { buildCommandDoc } = await runtime("knowledge/command-document-builder.js")
  const { buildCommandRecommendations, findCommandMatches } = await runtime("knowledge/command-query-service.js")
  const { commandQueryTerms } = await runtime("knowledge/command-query-text.js")
  const { recommendCommandHybrid } = await runtime("knowledge/command-hybrid-retrieval.js")
  const { searchKnowledgeDetailed } = await runtime("knowledge/document-retrieval.js")
  await configStore.load()
  assert(configStore.get().apiProviders.every(provider => provider.type === "mock"), "Fresh isolated configuration must not contain real providers")
  await configStore.update(config => {
    config.logging.enabled = false; config.logging.langfuse.enabled = false
    config.knowledge.commandRetrieval.mode = "lexical"
    config.knowledge.retrieval.rerankEnabled = false
  })
  indexJobs.stop()
  indexJobs.scheduleAvailable = () => {}
  await knowledgeStore.init()
  const corpus = [], known = new Map(), importSummaries = []
  for (const source of fixture.corpora) {
    const raw = await fs.readFile(path.join(root, source.file), "utf8")
    const bundle = JSON.parse(raw)
    assert.equal(bundle.sourceId, source.sourceId)
    const selected = source.documentIds === "all" ? bundle.documents : bundle.documents.filter(row => source.documentIds.includes(row.id))
    if (source.documentIds !== "all") assert.equal(selected.length, source.documentIds.length)
    await validateCollectedExamples(selected)
    const result = await commandImports.apply({ ...bundle, complete: false, documents: selected })
    importSummaries.push({ sourceId: source.sourceId, ...result.summary })
    corpus.push({ file: source.file, sha256: digest(raw), documents: selected.length })
    for (const row of selected) known.set(row.id, { ...row, sourceId: source.sourceId })
  }
  for (const row of fixture.cases) for (const id of [...row.expected.acceptableIds, ...row.expected.forbiddenIds]) assert(known.has(id), `Unknown expected ID: ${row.id}`)
  for (const row of fixture.cases) for (const example of row.expected.acceptableCommands || []) assert(row.expected.acceptableIds.some(id => (known.get(id).metadata.examples || []).includes(example)), `Expected command is not a collected example: ${row.id}`)
  const imported = await commandImports.list()
  assert.equal(imported.length, known.size)
  const commands = imported.map(row => {
    const command = { ...row.metadata, id: row.id, title: row.title, metadata: row.metadata, retrievalText: cleanCommandRetrievalText(row.retrievalText, row.metadata), sourceId: row.sourceId, framework: row.sourceId, suggestedCommand: row.metadata.suggestedCommand, description: row.metadata.description || row.title, imported: true, enabled: row.enabled }
    return { ...buildCommandDoc(command), ...command }
  })
  const observer = {
    searchableCommands() { return commands.filter(row => row.enabled !== false) },
    recommendCommands(query, options) { return buildCommandRecommendations(this.searchableCommands(), query, { ...options, minRelevance: configStore.get().knowledge.retrieval.minRelevance }) },
  }
  const event = { user_id: "gscore-local-evaluation", isMaster: true, isGroup: false }
  const rows = []
  for (const test of cases) {
    if (test.id === option("--trace-case", "")) {
      const matches = findCommandMatches(commands, test.query, { framework: test.framework, minRelevance: 0, limit: 100, prioritizeCommands: false })
      console.log(JSON.stringify({ traceCase: test.id, terms: commandQueryTerms(test.query), matches: matches.filter((row, index) => index < 8 || test.expected.acceptableIds.includes(row.id)).map(row => ({ title: row.title, relevance: row.lexicalRelevance, score: row.lexicalScore })), targets: commands.filter(row => test.expected.acceptableIds.includes(row.id)).slice(0, 1) }))
    }
    const started = performance.now()
    const options = { framework: test.framework, signal: AbortSignal.timeout(30000), limit: fixture.k }
    const found = test.scope === "search"
      ? await searchKnowledgeDetailed(event, test.query, { ...options, knowledgeBaseIds: ["builtin-commands"], useVector: false, rerank: false })
      : await recommendCommandHybrid(observer, test.query, { ...options, event })
    const results = found.results.map(row => {
      const id = String(row.commandId || row.id), original = known.get(id)
      assert(original, `Returned unknown document ID: ${id}`)
      return { id, title: original.title, framework: original.sourceId, suggestedCommand: row.recommendation?.command || row.suggestedCommand || original.metadata.suggestedCommand, score: row.fusionScore ?? row.lexicalRelevance ?? row.score }
    })
    const returned = results.map(row => row.id)
    const first = returned.findIndex(id => test.expected.acceptableIds.includes(id))
    const forbidden = returned.filter(id => test.expected.forbiddenIds.includes(id))
    const expectedFramework = test.expected.framework || test.framework
    const frameworkLeaks = results.filter(row => expectedFramework && row.framework !== expectedFramework).map(row => row.id)
    const commandMismatches = test.expected.acceptableCommands ? results.filter(row => test.expected.acceptableIds.includes(row.id) && !test.expected.acceptableCommands.includes(row.suggestedCommand)).map(row => row.suggestedCommand) : []
    const empty = results.length === 0
    const expectEmpty = test.expected.empty === true || test.family === "negative"
    const passed = (!test.expected.requireHit || first >= 0) && (!test.expected.requireFirstHit || first === 0) && !forbidden.length && !frameworkLeaks.length && !commandMismatches.length && (!expectEmpty || empty)
    rows.push({ caseId: test.id, family: test.family, split: test.split, scope: test.scope, query: test.query, status: "ok", latencyMs: performance.now() - started, requireHit: test.expected.requireHit, hit: first >= 0, firstHit: first === 0, firstRank: first < 0 ? null : first + 1, forbidden, frameworkLeaks, commandMismatches, expectEmpty, empty, passed, results, retrieval: found.retrieval })
    if (rows.length % 25 === 0) console.log(JSON.stringify({ completed: rows.length, total: cases.length }))
  }
  const groups = {}
  for (const family of new Set(rows.map(row => row.family))) {
    const selected = rows.filter(row => row.family === family), positives = selected.filter(row => row.requireHit)
    groups[family] = { cases: selected.length, positives: positives.length, hits: positives.filter(row => row.hit).length, firstHits: positives.filter(row => row.firstHit).length, hitAt5: positives.length ? positives.filter(row => row.hit).length / positives.length : null, top1: positives.length ? positives.filter(row => row.firstHit).length / positives.length : null, forbiddenCases: selected.filter(row => row.forbidden.length).length, frameworkLeaks: selected.reduce((sum, row) => sum + row.frameworkLeaks.length, 0), nonempty: selected.filter(row => !row.empty).length }
  }
  assert.equal(networkCalls, 0)
  await assertFrozenInputs()
  for (const [file, hash] of Object.entries(retrievalSourceSha256)) assert.equal(digest(await fs.readFile(path.join(root, file))), hash, `Retrieval source changed during run: ${file}`)
  const report = { version: 1, mode: "production-lexical", fixture: path.relative(root, fixtureFile), fixtureSha256: digest(fixtureText), retrievalSourceSha256, selectedSplit: split, fullFixtureCases: fixture.cases.length, corpus, importedDocuments: imported.length, importSummaries, completed: rows.length, planned: cases.length, externalModelCalls: 0, realCommandExecutions: 0, compilation: "temporary TypeScript transpilation; not a full type check", limitations: ["No real embedding or reranker was used; these scores describe local lexical retrieval only", "Knowledge retrieval of a pending entry is not permission to recommend an unverified executable example", "Forbidden near-neighbor candidates are reported separately from target hits"], summary: groups, rows }
  await fs.writeFile(output, JSON.stringify(report, null, 2) + "\n", { flag: firstRun ? "wx" : "w" })
  console.log(JSON.stringify({ output: path.relative(root, output), completed: rows.length, summary: groups }))
  if (args.includes("--assert-quality")) {
    const failures = rows.filter(row => !row.passed)
    assert.deepEqual(failures.map(row => row.caseId), [], "Retrieval quality regressed; inspect the saved per-case report")
  }
} finally {
  indexJobs?.stop()
  if (modelLogs) await modelLogs.stop({ flush: false })
  if (sqliteClient) await sqliteClient.close()
  await fs.rm(privateRoot, { recursive: true, force: true })
}
