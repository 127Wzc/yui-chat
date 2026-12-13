import assert from "node:assert/strict"
import fs from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { once } from "node:events"
import express from "express"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
await fs.mkdir(path.join(root, "cache"), { recursive: true })
const runtimeRoot = await fs.mkdtemp(path.join(root, "cache/log-workspace-"))
process.env.YUI_CHAT_PLUGIN_ROOT = root
process.env.YUI_CHAT_RUNTIME_ROOT = runtimeRoot
process.chdir(path.resolve(root, "../.."))
global.logger = Object.fromEntries(["mark", "info", "warn", "error", "debug"].map(name => [name, () => {}]))
global.Bot = { express: null, wsf: {}, uin: [] }
global.plugin = class {}
let sqliteClient, server
try {
  const { defaults } = await import("../output/runtime/config/defaults.js")
  const { configStore } = await import("../output/runtime/config/store.js")
  ;({ sqliteClient } = await import("../output/runtime/core/storage/sqlite/client.js"))
  const { SqliteRuntimeConfigRepository } = await import("../output/runtime/core/storage/sqlite/runtime-config-repository.js")
  await configStore.load()
  await sqliteClient.init(defaults)
  await configStore.attachRuntimeConfigRepository(new SqliteRuntimeConfigRepository(sqliteClient))
  await configStore.update(config => { config.web.authToken = "log-workspace-fixture" })
  const { registerObservabilityRoutes } = await import("../output/runtime/web/http/routes/observability.js")
  const { artifactStore } = await import("../output/runtime/tools/support/artifact-store.js")
  const { modelLogStore } = await import("../output/runtime/core/observability/model-log.js")
  const now = Date.now()
  await sqliteClient.transaction(Array.from({ length: 56 }, (_, index) => ({
    sql: "INSERT INTO ai_runs(id, source, purpose, user_id, group_id, status, started_at, prompt_text, response_text, metadata_json) VALUES(?,?,?,?,?,?,?,?,?,?)",
    params: [`daily-${String(index).padStart(3, "0")}`, index < 55 ? "dailyStill.decision" : "firstPerson", "decision", "fixture-user", index < 54 ? "fixture-group" : "other-group", index === 0 ? "error" : "ok", now, index === 1 ? "测试输入正文" : "", index === 2 ? "测试返回正文" : "", JSON.stringify(index === 0 ? { error: "决策请求失败（403）：authentication_error" } : {})],
  })))
  for (let index = 0; index < 127; index++) {
    const scope = artifactStore.open({ key: `fixture-${index}`, sessionId: `session-${index}`, userId: index % 2 ? "member-a" : "member-b", groupId: "fixture-group" })
    scope.create({ kind: index % 2 ? "memory" : "text", title: `参考资料 ${index}`, source: index % 2 ? "memory_manage" : "web_search", value: index % 2 ? { scope: "self" } : { text: "完整内容" } })
  }
  const app = express()
  app.use(express.json())
  registerObservabilityRoutes(app)
  server = app.listen(0, "127.0.0.1")
  await once(server, "listening")
  const base = `http://127.0.0.1:${server.address().port}`
  const get = async url => {
    const response = await fetch(base + url, { headers: { "yui-chat-token": "log-workspace-fixture" } })
    const result = await response.json()
    assert.equal(response.status, 200, JSON.stringify(result))
    return result
  }
  assert.equal((await fetch(base + "/api/artifacts?pageSize=20")).status, 401)
  assert.equal((await fetch(base + "/api/logs/runs")).status, 401)
  const seen = new Set()
  let cursor = ""
  do {
    const result = await get(`/api/logs/runs?source=dailyStill.decision&groupId=fixture-group&limit=10&cursor=${encodeURIComponent(cursor)}`)
    for (const item of result.items) { assert(!seen.has(item.id)); seen.add(item.id); assert.equal(item.source, "dailyStill.decision") }
    cursor = result.nextCursor
  } while (cursor)
  assert.equal(seen.size, 54, "same-timestamp cursor pages must neither repeat nor lose daily records")
  const failed = await get("/api/logs/runs?source=dailyStill.decision&status=error&query=authentication_error")
  assert.equal(failed.items.length, 1)
  assert((await get(`/api/logs/runs/${failed.items[0].id}`)).run.error_message.includes("403"))
  for (const query of ["测试输入正文", "测试返回正文"]) assert.equal((await get(`/api/logs/runs?query=${encodeURIComponent(query)}`)).items.length, 1)
  assert.equal(modelLogStore.matchesRun({ metadata_json: '{"error":"authentication_error"}' }, { query: "authentication_error" }), true)
  assert.equal((await get(`/api/logs/runs?from=${now + 1}`)).items.length, 0)
  const summaryUrl = `/api/logs/summary?from=${now - 1000}&to=${now + 1000}`
  const toolTotals = totals => Object.fromEntries(["toolCalls", "toolSuccesses", "toolFailures", "toolSuccessRate"].map(key => [key, totals[key]]))
  const emptyTools = { toolCalls: 0, toolSuccesses: 0, toolFailures: 0, toolSuccessRate: null }
  assert.deepEqual(toolTotals((await get(summaryUrl)).summary.totals), emptyTools, "model/run records without tool calls have no tool rate")
  const insertTool = (id, status, { runId = "daily-001", startedAt = now, endedAt = now + 1 } = {}) => sqliteClient.run(
    "INSERT INTO tool_call_events(id, run_id, tool_name, status, started_at, ended_at) VALUES(?,?,?,?,?,?)",
    [id, runId, id, status, startedAt, endedAt],
  )
  for (const status of ["accepted", "queued", "pending", "running", "skipped"]) await insertTool(`excluded-${status}`, status)
  await insertTool("unfinished-ok", "ok", { endedAt: 0 })
  assert.deepEqual(toolTotals((await get(summaryUrl)).summary.totals), emptyTools, "non-final background records and skipped calls do not count, even with ended_at set")
  for (const status of ["ok", "partial", "error", "denied", "failed", "ambiguous", "canceled", "interrupted", "blocked"]) {
    await insertTool(`terminal-${status}`, status, { runId: status === "error" ? "daily-000" : "daily-001" })
  }
  await insertTool("other-group-ok", "ok", { runId: "daily-054" })
  await insertTool("first-person-failed", "failed", { runId: "daily-055" })
  await insertTool("outside-before", "ok", { startedAt: now - 8 * 86400000 })
  await insertTool("outside-after", "ok", { startedAt: now + 2 * 86400000 })
  const mixedSummary = (await get(summaryUrl)).summary
  assert.deepEqual(toolTotals(mixedSummary.totals), { toolCalls: 11, toolSuccesses: 2, toolFailures: 9, toolSuccessRate: 2 / 11 * 100 }, "rate comes from final tool records, not model calls or ai_runs counters")
  assert.equal(mixedSummary.totals.calls, 0, "tool records must not create model usage")
  assert.deepEqual(toolTotals((await get("/api/logs/summary")).summary.totals), toolTotals(mixedSummary.totals), "default seven-day range excludes old and future tool calls")
  assert.deepEqual(toolTotals((await get(summaryUrl + "&source=dailyStill.decision&groupId=fixture-group")).summary.totals), { toolCalls: 9, toolSuccesses: 1, toolFailures: 8, toolSuccessRate: 1 / 9 * 100 }, "tool summary respects run source and group filters")
  const failedToolTotals = (await get(summaryUrl + "&source=firstPerson")).summary.totals
  assert.deepEqual(toolTotals(failedToolTotals), { toolCalls: 1, toolSuccesses: 0, toolFailures: 1, toolSuccessRate: 0 }, "all failed is a real zero, not missing data")
  assert.equal((await get(summaryUrl + "&status=error")).summary.totals.toolCalls, 1, "run-status filters remain effective")
  assert.equal((await get(summaryUrl + "&query=terminal-ok")).summary.totals.toolCalls, 8, "text search selects matching runs before summarizing their tools")
  assert.deepEqual(toolTotals((await get(summaryUrl + "&query=excluded-queued&source=firstPerson")).summary.totals), emptyTools, "empty filtered results have no rate")
  const refs = new Set()
  for (let page = 1; page <= 7; page++) {
    const result = await get(`/api/artifacts?pageSize=20&page=${page}`)
    assert.equal(result.total, 127)
    for (const item of result.items) { assert(!refs.has(item.id)); refs.add(item.id); assert(!Object.hasOwn(item, "value")) }
  }
  assert.equal(refs.size, 127, "references beyond 100 must remain reachable")
  const filtered = await get("/api/artifacts?pageSize=20&kind=memory&source=memory_manage&userId=member-a&groupId=fixture-group")
  assert.equal(filtered.total, 63)
  assert.equal(filtered.items.length, 20)
  assert.equal((await get("/api/artifacts?pageSize=20&page=99&query=不存在")).page, 1)
  assert.equal((await get(`/api/artifacts?pageSize=20&from=${now + 60000}`)).total, 0)
  assert.equal((await get("/api/artifacts")).items.length, 127, "existing unpaged clients keep their complete list")

  global.location = { pathname: "/yui-chat", hash: "", search: "" }
  global.localStorage = { getItem: () => null }
  const { createSSRApp } = await import("vue")
  const { renderToString } = await import("vue/server-renderer")
  const { components } = await import("../output/runtime/web/client/ui/components.js")
  const { LogsTab, sourceLabel, purposeLabel, logSourceOptions, logPurposeOptions } = await import("../output/runtime/web/client/features/logs/logs-tab.js")
  const { DailyStillTab } = await import("../output/runtime/web/client/features/daily-still/daily-still-tab.js")
  const { OverviewTab } = await import("../output/runtime/web/client/features/overview/overview-tab.js")
  const clientSource = await fs.readFile(path.join(root, "output/runtime/web/client/features/daily-still/daily-still-tab.js"), "utf8")
  const clientVersion = clientSource.match(/store\.js(\?v=[^"\']+)/)?.[1] || ""
  const { store } = await import("../output/runtime/web/client/app/store/store.js" + clientVersion)
  store.config = structuredClone(defaults)
  store.dailyStill = { status: { scheduler: { attempts: 8, sent: 3, lastError: "403 <unsafe> authentication_error" } } }
  const render = async (component, props = {}) => {
    const app = createSSRApp(component, props)
    for (const [name, value] of Object.entries(components)) app.component(name, name === "SideDrawer" ? { props: ["open"], template: '<div v-if="open"><slot /><slot name="actions" /></div>' } : value)
    return renderToString(app)
  }
  for (const [totals, expected] of [
    [{ calls: 601 }, "暂无数据"],
    [{ ...emptyTools, calls: 601 }, "暂无数据"],
    [failedToolTotals, "0.0%"],
    [mixedSummary.totals, "18.2%"],
    [{ toolSuccessRate: 100, toolFailures: 0 }, "100.0%"],
  ]) {
    store.logsSummary = { totals }
    assert.equal(OverviewTab.setup().metrics.value.find(item => item.label === "工具成功率").value, expected)
    assert((await render(OverviewTab)).includes(expected), "overview renders no-data separately from actual percentages")
  }
  for (const [key, label] of [
    ["firstPersonContinuation", "自然续聊"], ["initiativeGreeting", "主动问候"],
    ["memory-portrait", "聊天画像"], ["memory-maintenance", "记忆整理"],
    ["knowledge-document-update", "知识库文档向量更新"], ["web-test", "网页对话测试"],
    ["action-web-test", "网页动作测试"], ["subagent", "子代理任务"],
  ]) {
    assert.equal(sourceLabel(key), label)
    assert.equal(logSourceOptions.find(option => option.value === key)?.label, label)
    assert.equal(purposeLabel(key), label, "legacy purpose equal to source should also be localized")
  }
  assert.equal(purposeLabel("decision"), "决策判断")
  assert.equal(purposeLabel("model-test"), "模型测试")
  for (const option of [...logSourceOptions, ...logPurposeOptions]) assert(/[\u4e00-\u9fff]/u.test(option.label), "built-in filter labels must be Chinese")
  assert.equal(sourceLabel("custom-extension"), "custom-extension", "custom identifiers remain distinguishable")
  assert.equal(purposeLabel("custom-purpose"), "custom-purpose")
  assert.equal(sourceLabel(), "-")
  assert.equal(purposeLabel(), "-")
  await sqliteClient.run("INSERT INTO ai_runs(id, source, purpose, status, started_at) VALUES(?,?,?,?,?)", ["continuation-fixture", "firstPersonContinuation", "chat", "ok", now])
  const continuation = await get("/api/logs/runs?source=firstPersonContinuation&purpose=chat")
  assert.equal(continuation.items.length, 1)
  assert.equal(continuation.items[0].source, "firstPersonContinuation", "localized options must still query unchanged raw identifiers")
  const localized = await render({ ...LogsTab, setup() {
    const state = LogsTab.setup()
    state.moreFilters.value = true
    state.state.runs = [continuation.items[0], { id: "decision-fixture", source: "dailyStill.decision", purpose: "decision", status: "ok", started_at: now }]
    state.drawerOpen.value = true
    state.state.detail = { run: continuation.items[0], childRuns: [{ id: "child-fixture", source: "initiativeGreeting", status: "ok" }], modelCalls: [], toolCalls: [] }
    return state
  } })
  assert(localized.includes('class="cell-title">自然续聊</div>'))
  assert(localized.includes('class="muted tiny">决策判断'))
  assert(localized.includes('value="firstPersonContinuation">自然续聊</option>'))
  assert(localized.includes('value="decision">决策判断</option>'))
  assert(localized.includes('class="badge">自然续聊</span>'), "run detail source")
  assert(localized.includes("主动问候 · 成功"), "child run source")
  const commandSnapshot = { framework: "yunzai", stage: "completed", dispatched: true, normalizedCommand: "#雷神面板",
    original: { user_id: "101", self_id: "200", group_id: "300", message_id: "original-message", text: "帮我查面板" },
    event: { user_id: 101, self_id: 200, group_id: 300, raw_message: "＃雷神面板", msg: "#雷神面板", isMaster: false, sender_role: "member" },
    message: [{ type: "text", text: "＃雷神面板" }],
  }
  await sqliteClient.run("INSERT INTO tool_call_events(id, run_id, tool_name, status, arguments_json, metadata_json, started_at, ended_at) VALUES(?,?,?,?,?,?,?,?)",
    ["native-command-log", "continuation-fixture", "command_execute", "accepted", JSON.stringify({ command: "＃雷神面板" }), JSON.stringify({ commandExecution: commandSnapshot }), now, now + 1])
  const commandDetail = await get("/api/logs/runs/continuation-fixture")
  const commandRow = commandDetail.toolCalls.find(tool => tool.id === "native-command-log")
  assert.deepEqual(commandRow.metadata.commandExecution, commandSnapshot, "log API preserves the native parameter snapshot")
  const commandHtml = await render({ ...LogsTab, setup() {
    const state = LogsTab.setup()
    state.conversationOpen.value = true
    state.conversationDetail.value = { available: true, session: {}, items: [commandDetail.run] }
    state.conversationTurnDetail.value = commandDetail
    return state
  } })
  assert(commandHtml.includes("模型工具入参") && commandHtml.includes("代码回填的宿主消息参数（已脱敏）"))
  assert(commandHtml.includes("normalizedCommand") && commandHtml.includes("original-message") && commandHtml.includes("sender_role"), "log view renders model arguments separately from native identity and command fields")
  const main = await render(LogsTab)
  assert(main.includes('aria-label="日志与用量分区"') && !main.includes("参考资料按用户"), "the default log view must not render the artifact table")
  const sessionDescriptor = Object.getOwnPropertyDescriptor(global, "sessionStorage")
  try {
    Object.defineProperty(global, "sessionStorage", { configurable: true, value: {
      getItem: key => key.endsWith(":section:logs") ? "artifacts" : null,
    } })
    assert((await render(LogsTab)).includes("参考资料按用户"), "standalone logs restore the artifact table")
    const embedded = await render({ ...LogsTab, setup(props) {
      const state = LogsTab.setup(props)
      assert.equal(state.section.value, "logs", "embedded history stays on decision logs")
      return state
    } }, { embedded: true, sourceScope: "dailyStill.decision" })
    assert(embedded.includes("判断记录") && !embedded.includes("日志统计总量") && !embedded.includes('aria-label="日志与用量分区"') && !embedded.includes('class="ui-page-header"'))
    assert(!embedded.includes("参考资料按用户"))
  } finally {
    if (sessionDescriptor) Object.defineProperty(global, "sessionStorage", sessionDescriptor)
    else delete global.sessionStorage
  }
  const daily = await render({ ...DailyStillTab, setup() { store.dailyStill = {status:{scheduler:{attempts:8,sent:3,lastError:"403 <unsafe> authentication_error"}}}; const state = DailyStillTab.setup(); state.statusOpen.value = true; return state } })
  assert(daily.includes("历史记录"), "daily history entry")
  assert(daily.includes("403 &lt;unsafe&gt; authentication_error"), "complete errors are escaped and visible")
  assert(!daily.includes("403 <unsafe>"))
  console.log("ok log workspace: authenticated HTTP, daily history/details, cursor paging, body/error search, 127 artifacts, filters and Vue rendering")

  if (process.argv.includes("--serve")) {
    app.use("/assets", express.static(path.join(root, "output/runtime/web/client")))
    app.get("/", (_req, res) => res.type("html").send(`<!doctype html><html lang="zh-CN" data-theme="light"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/app.css"><script type="importmap">{"imports":{"vue":"/assets/vendor/vue.esm-browser.prod.js"}}</script><div id="app"></div><script type="module">import {createApp,ref} from 'vue';import {components} from '/assets/ui/components.js';import {store} from '/assets/app/store/store.js${clientVersion}';import {LogsTab} from '/assets/features/logs/logs-tab.js';import {DailyStillTab} from '/assets/features/daily-still/daily-still-tab.js';store.token='log-workspace-fixture';store.config=${JSON.stringify(defaults).replace(/</g,"\\u003c")};store.dailyStill={status:{scheduler:{attempts:8,sent:3,lastError:'403 authentication_error'}}};const app=createApp({components:{LogsTab,DailyStillTab},setup(){return {view:ref('logs')}},template:${JSON.stringify(`<main style="max-width:1440px;margin:auto;padding:24px"><RadioGroup v-model="view" :options="[{value:'logs',label:'日志与用量'},{value:'daily',label:'日常定格'}]" label="测试页面"/><LogsTab v-if="view==='logs'"/><DailyStillTab v-else/></main>`)}});for(const [name,c] of Object.entries(components))app.component(name,c);app.mount('#app')</script></html>`))
    console.log(`preview ${base}`)
    await new Promise(resolve => process.once("SIGTERM", resolve))
  }
} finally {
  if (server) await new Promise(resolve => server.close(resolve))
  await sqliteClient?.close()
  await fs.rm(runtimeRoot, { recursive: true, force: true })
}
