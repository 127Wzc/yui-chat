import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const root = await fs.mkdtemp(path.join(os.tmpdir(), "yui-memory-retrieval-"))
process.env.YUI_CHAT_RUNTIME_ROOT = root
global.logger = { mark() {}, info() {}, warn() {}, error() {}, debug() {} }
global.Bot = { express: null, wsf: {}, uin: [] }
global.segment = { at: String, image: String, record: String, reply: String }
global.plugin = class {}
let sqliteClient, vectorRecall, modelLogStore
try {
  const { defaults } = await import("../output/runtime/config/defaults.js")
  const { configStore } = await import("../output/runtime/config/store.js")
  ;({ sqliteClient } = await import("../output/runtime/core/storage/sqlite/client.js"))
  const { SqliteRuntimeConfigRepository } = await import("../output/runtime/core/storage/sqlite/runtime-config-repository.js")
  const { memoryRepository } = await import("../output/runtime/memory/repository.js")
  const { sqliteMemoryStore } = await import("../output/runtime/memory/sqlite-store.js")
  ;({ vectorRecall } = await import("../output/runtime/memory/vector-recall.js"))
  ;({ modelLogStore } = await import("../output/runtime/core/observability/model-log.js"))
  const { retrieveMemory, fuseMemoryCandidates } = await import("../output/runtime/memory/retrieval.js")
  const { MemoryManageTool } = await import("../output/runtime/tools/builtins/memory.js")
  const { adapterRegistry } = await import("../output/runtime/models/adapters/registry.js")
  const { validateConfig } = await import("../output/runtime/config/validator.js")
  const { addModelsToProvider } = await import("../output/runtime/models/configuration/editor.js")
  const { fitFullMemoryRead, isFullOwnMemoryRequest, parseMemoryCursor } = await import("../output/runtime/memory/full-read.js")
  const { createExecutionRuntime } = await import("../output/runtime/tools/support/execution-runtime.js")
  const { enforcePromptBudgetDetailed, estimateTokens } = await import("../output/runtime/core/chat/token-budget.js")
  await configStore.load()
  await sqliteClient.init(defaults)
  await configStore.attachRuntimeConfigRepository(new SqliteRuntimeConfigRepository(sqliteClient))
  // 全部使用构造的群消息和真实 SQLite，专门检查进入请求的事实，而非仅检查回复措辞。
  {
    const { resolveMemoryRecallPlan } = await import("../output/runtime/memory/retrieval.js")
    const { recentContextStore } = await import("../output/runtime/core/chat/recent-context.js")
    const { buildMemoryPrompt } = await import("../output/runtime/memory/prompt.js")
    const group = "recall-test"
    const a = "60001", b = "60002", c = "60003"
    const e = { user_id: a, group_id: group, isGroup: true, self_id: "60000" }
    const at = { ...e, message: [{ type: "at", data: { qq: b } }] }
    const time = Date.now()
    const message = async (user, name, body, index) => {
      const id = `context-${index}`
      await sqliteClient.run("INSERT INTO group_memory_messages(id,group_id,message_id,sender_id,sender_name,sent_at,text_content,content_hash) VALUES(?,?,?,?,?,?,?,?)",
        [id, group, id, user, name, time + index, body, id])
      return { sourceType: `group-message:${group}`, sourceEventId: id, messageId: id }
    }
    const pref = (ownerId, text, source, global = false) => memoryRepository.insert({
      scopeType: global ? "user" : "user_group", groupId: global ? "" : group, ownerId, text, factKey: "preference.food", source: "group-window:fixture",
    }, { evidence: source ? [source] : [] })
    await sqliteClient.run("INSERT INTO group_memory_policies(group_id,enabled,created_at,updated_at) VALUES(?,1,?,?)", [group,time,time])
    await message(b, "小白", "旧名", 1)
    await message(c, "小白", "旧名", 2)
    await pref(a, "用户不能吃辣", await message(a, "小明", "我不能吃辣", 3))
    const source = await message(b, "阿白", "我能吃辣", 4)
    await pref(b, "用户能吃辣", source)
    await pref(b, "用户喜欢咖啡", await message(b, "阿白", "我喜欢咖啡", 5), true)
    await pref(b, "用户今天想吃清淡点", null)
    await pref(c, "用户能吃辣", null, true)
    await pref(c, "用户喜欢香菜", await message(c, "小安", "我喜欢香菜", 6))
    const members = async memberQuery => (await sqliteMemoryStore.getGroupWorkspace(group, { memberQuery })).members
    const byName = await members("小白")
    assert.deepEqual(byName.map(row => [row.name, row.memoryCount, row.matchedAlias]), [["阿白",2,"小白"],["小安",1,"小白"]])
    assert.equal((await members("小")).find(row => row.userId === b).memoryCount, 2)
    assert.deepEqual(await members("%"), [])
    assert.deepEqual(await members("_"), [])
    assert.equal((await members(b))[0].name, "阿白")
    assert.equal((await sqliteMemoryStore.getGroupWorkspace(group, { memberLimit: 1 })).hasMore, true)
    const query = async (event, prompt, context = {}) => {
      const recall = { ...context, diagnostics: {} }
      const content = await sqliteMemoryStore.buildPrompt(event, prompt, recall)
      return { ...recall, content }
    }
    for (const [event, prompt] of [[at, "能吃辣吗"], [e, "阿白能吃辣吗"], [e, "阿白喜欢吃辣吗"]]) {
      const result = await query(event, prompt)
      assert.deepEqual(result.plan.targetUserIds, [b])
      assert.match(result.content, /用户能吃辣/)
      assert(!result.content.includes(a))
      assert(!JSON.stringify(result.diagnostics).includes(b))
    }
    const literal = { ...e, msg: `[CQ:at,qq=${b}] 能吃辣吗`, message: [{ type: "text", text: `[CQ:at,qq=${b}] 能吃辣吗` }] }
    assert.deepEqual((await resolveMemoryRecallPlan(literal, "能吃辣吗")).targetUserIds, [])
    for (const prompt of ["你看我能吃辣吗", "今天天气怎么样", "明天下雨吗", "？", ""]) {
      assert.deepEqual((await resolveMemoryRecallPlan(at, prompt, { messages: [{ id: "old", text: "阿白能吃辣吗", author: c }] })).targetUserIds, [], prompt)
    }
    const first = { id: "one", text: "火锅能吃多辣", author: a }
    const second = { id: "two", text: "算我一个", author: b, replyTo: "one" }
    const batch = async (prompts, mode, ids, ctx = {}, event = e) => {
      for (const prompt of prompts) {
        const plan = await resolveMemoryRecallPlan(event, prompt, ctx)
        assert.equal(plan.mode, mode, prompt)
        assert.deepEqual(plan.targetUserIds, ids, prompt)
        if (mode !== "speaker" && mode !== "comparison") assert(!plan.scopes.some(scope => scope.ownerId === a), prompt)
      }
    }
    await batch(["阿白能吃辣吗", "阿白会做饭吗", "阿白想要什么", "给阿白点什么", "阿白以前说过啥", "阿白有忌口吗", "阿白最喜欢谁", "阿白适合玩什么", "阿白要不要参加", "阿白有什么偏好", "阿白怎么选", "阿白能不能喝咖啡"], "target", [b])
    await batch(["他呢", "那他呢？", "那她呢", "他怎么样", "你怎么看", "你觉得呢", "你觉得怎么样", "怎么样", "那行吗", "他点啥", "那他点什么", "那他能行吗"], "target", [b], { messages: [first, second], quote: second })
    await batch(["大家能吃辣吗", "大家有没有忌口", "大家要吃什么", "大家要喝什么", "大家想吃什么", "咱们怎么选", "我们点什么", "一起买什么", "大伙喜欢啥", "各位想要什么", "聚餐怎么安排", "组队玩什么"], "participants", [b], { messages: [second, { id: "third", author: c, text: "我也去" }, { id: "last", author: c, text: "我不去了" }] })
    await batch(["群里谁能吃辣", "群内谁喜欢桌游", "本群谁玩这个", "咱群谁爱打球", "大家谁喝咖啡", "群里有人喜欢茶吗", "群里哪些人能吃辣", "群里哪位会画画", "谁喜欢读书", "有没有人能吃辣", "群里谁说过自己喜欢辣", "有谁想去爬山"], "group", [])
    await batch(["我能吃辣吗", "我喜欢什么", "你觉得我适合吃什么", "我想要什么", "帮我选一个", "给我推荐一款游戏", "我有没有忌口", "我之前说过什么", "快看", "过来看看这个", "在吗", "你好"], "speaker", [], {}, at)
    const follow = await query(e, "那他呢", { messages: [first, second], quote: second })
    assert.equal(follow.plan.targetSource, "reply")
    assert.match(follow.content, /用户能吃辣/)
    const tool = new MemoryManageTool()
    for (const q of ["喜欢吃辣吗", "吃辣"]) {
      const output = await tool.execute({ action: "search", query: q }, { e, prompt: "那他呢", memoryPlan: follow.plan })
      assert(output.includes(b) && !output.includes(a))
    }
    for (const context of [{ e: { ...e, group_id: "elsewhere" }, prompt: "那他呢" }, { e: { ...e, user_id: c }, prompt: "那他呢" }, { e, prompt: "我能吃辣吗" }]) {
      const output = await tool.execute({ action: "search", query: "吃辣" }, { ...context, memoryPlan: follow.plan })
      assert(!output.includes(b), "不能跨群、跨人或跨问题复用检索目标")
    }
    const self = await tool.execute({ action: "search", query: "阿白喜欢吃辣吗" }, { e, prompt: "我能吃辣吗" })
    assert(!self.includes(b))
    assert.equal((await query(e, "那他呢")).plan.mode, "unresolved")
    const order = { id: "order", author: b, text: "我要特辣的" }
    const implicit = await query(e, "你觉得他能行吗", { messages: [{ id: "dinner", author: a, text: "今晚一起去吃火锅吧" }, order] })
    assert.deepEqual(implicit.plan.targetUserIds, [b])
    assert.match(implicit.content, /用户能吃辣/)
    const competing = await query(e, "你觉得他能行吗", { messages: [order, { id: "another", author: c, text: "我想吃凉的" }] })
    assert.equal(competing.plan.mode, "unresolved")
    const ask = { id: "three", text: "阿白能吃辣吗", author: c }
    assert.match((await query(e, "你觉得呢", { messages: [ask] })).content, /用户能吃辣/)
    assert.equal((await query(e, "你觉得呢", { messages: [first, ask] })).plan.mode, "unresolved")
    assert.equal((await query(e, "给我推荐一台显示器", { messages: [ask] })).plan.semanticQuery, "给我推荐一台显示器")
    const compare = await query(e, "我和阿白谁能吃辣")
    assert(compare.content.includes(a) && compare.content.includes(b))
    const party = await query(e, "大家能吃辣吗", { messages: [second, { id: "four", author: c, text: "菜单给你们" }] })
    assert.deepEqual(party.plan.targetUserIds, [b])
    assert.match(party.content, /用户能吃辣/)
    for (const q of ["群里谁能吃辣", "群里谁说过自己能吃辣", "群里谁喜欢咖啡？"]) {
      const result = await query(e, q)
      assert.equal(result.plan.mode, "group", q)
      assert(result.content.includes(b) && result.content.includes("阿白") && !result.content.includes(a) && !result.content.includes(c), q)
    }
    await memoryRepository.insert({ scopeType: "user", ownerId: b, text: "用户说过自己有痔疮，不能吃辣", factKey: "health.history" })
    await memoryRepository.insert({ scopeType: "user", ownerId: b, text: "私聊提过吃辣", type: "episode" })
    await memoryRepository.insert({ scopeType: "user", ownerId: b, text: "私聊提过吃辣的约定", source: "explicit-user" })
    for (const prompt of ["阿白说过自己有痔疮吗", "阿白能吃辣吗", "我和阿白谁能吃辣"]) {
      assert.doesNotMatch((await query(e, prompt)).content, /痔疮|私聊/)
    }
    const thirdParty = await tool.execute({ action: "search", query: "痔疮" }, { e, prompt: "阿白能吃辣吗" })
    assert.match(thirdParty, /用户能吃辣/)
    assert.doesNotMatch(thirdParty, /痔疮|私聊/)
    assert.match((await query({ user_id: b }, "我说过自己有痔疮吗")).content, /痔疮/)
    await sqliteClient.run("UPDATE group_memory_messages SET expires_at=1 WHERE id=?", [source.sourceEventId])
    assert(!(await query(e, "群里谁能吃辣")).content.includes(b))
    await sqliteClient.run("UPDATE group_memory_policies SET enabled=0 WHERE group_id=?", [group])
    assert(!(await query(e, "群里谁喜欢咖啡")).content.includes(b))
    const noTarget = await query(e, "小安喜欢咖啡吗")
    assert(!noTarget.content.includes(a) && !noTarget.content.includes(b))
    await message(c, "阿白", "同名", 7)
    assert.equal((await query(e, "阿白能吃辣吗")).plan.mode, "unresolved")
    const scope = { scopeType: "user", ownerId: a, groupId: "" }
    for (let i=0; i<23; i++) await memoryRepository.insert({ ...scope, type: "episode", source: "interaction", text: `奶茶 ${i}` })
    await memoryRepository.insert({ ...scope, text: "用户平时喜欢香芋口味的奶茶" })
    assert.match((await query(e, "我喜欢什么奶茶")).content, /香芋/)
    const tiny = buildMemoryPrompt({ memories: [{ text: "很长的".repeat(90) + "不喝奶茶" }], tokenBudget: 60 })
    assert.equal(tiny, "", "never cut off a condition or negation")
    recentContextStore.clear()
    for (const row of [first, second]) {
      assert(recentContextStore.record({ ...e, message_id: row.id, user_id: row.author, msg: row.text, reply_id: row.replyTo }))
    }
    const recall = {}
    recentContextStore.buildReference({ ...e, reply_id: "two" }, "那他呢", { recall, maxTokens: 1200 })
    assert.equal(recall.quote?.author, b)
    assert.match((await query(e, "那他呢", recall)).content, /用户能吃辣/)
    recentContextStore.clear()
    // 第六条仍能提供话题，更早的另一个问题不能造成歧义。
    for (const [i, msg] of ["有人喝茶吗", "火锅能吃多辣", "算我一个", "好啊", "等下", "马上到", "来了"].entries()) {
      assert(recentContextStore.record({ ...e, message_id: String(i), user_id: i === 2 ? b : a, msg }))
    }
    const window = {}
    recentContextStore.buildReference({ ...e, reply_id: "2" }, "那他呢", { recall: window, maxTokens: 1200 })
    assert.deepEqual(window.messages.map(row => row.id), ["1", "2", "3", "4", "5", "6"])
    assert.match((await query(e, "那他呢", window)).content, /用户能吃辣/)
    recentContextStore.clear()
  }
  const event = { user_id: "caller", isGroup: true, group_id: "current" }
  const scopes = [{ scopeType: "user", ownerId: "caller", groupId: "" }]
  const now = Date.now()
  const own = Array.from({ length: 260 }, (_, i) => ({ id: `own-${String(i).padStart(3, "0")}`, text: `我喜欢咖啡口味${i}` }))
  const rows = [...own,
    { id: "local", scope: "user_group", group: "current" },
    { id: "cold", confirmed: now - 700 * 86400000 },
    { id: "other-group", scope: "user_group", group: "elsewhere" },
    { id: "other-user", owner: "other" },
    { id: "public", scope: "group", owner: "current", group: "current" },
    { id: "expired", expires: now - 1 }, { id: "archived", status: "archived" }, { id: "deleted", status: "deleted" },
    { id: "decayed", confirmed: now - 2000 * 86400000 },
    { id: "interaction", type: "episode", source: "interaction" },
    { id: "short", type: "short" }, { id: "profile", type: "profile", text: "{}" },
  ]
  await sqliteClient.transaction(rows.map(row => ({ sql: "INSERT INTO memory_items(id,scope_type,owner_id,group_id,type,text,normalized_key,status,source,last_confirmed_at,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", params: [row.id, row.scope || "user", row.owner || "caller", row.group || "", row.type || "fact", row.text || row.id, row.id, row.status || "active", row.source || "explicit-user", row.confirmed || now, row.expires || 0, now, now] })))

  const tool = new MemoryManageTool()
  const context = { e: event, prompt: "请查询我的全部记忆并总结" }
  assert(isFullOwnMemoryRequest(context.prompt))
  for (const value of ["可以帮我查询我的全部记忆并总结吗？", "请把我的记忆全部列出来", "请查看全部关于我的记忆"]) assert(isFullOwnMemoryRequest(value), value)
  for (const value of ["不要查询我的全部记忆", "你可以查询我的全部记忆吗？", "查询他的全部记忆", "查一下我的咖啡偏好", "帮我查询张三的全部记忆并总结", "我不想看全部记忆，只查咖啡偏好", "帮我查她的全部记忆", "解释查询我的全部记忆这句话", "查询我的记忆和他的全部记忆"]) {
    assert(!isFullOwnMemoryRequest(value), value)
    assert.match(await tool.execute({ action: "list", all: true }, { e: event, prompt: value }), /明确要求/, "model arguments must not override a missing user authorization")
  }
  assert(!(await tool.execute({ action: "list" }, context)).startsWith('{"kind":"memory_full_read"'), "list without all=true must remain bounded")
  assert(!(await tool.execute({ action: "search", query: "咖啡" }, context)).startsWith('{"kind":"memory_full_read"'), "search never silently upgrades to a full read")
  assert.match(await tool.execute({ action: "search", all: true }, context), /action=list/)
  const fullText = await tool.execute({ action: "list", all: true, limit: 1 }, context)
  const full = JSON.parse(fullText)
  assert.equal(full.total, 263, "full read must bypass the old 200-row list cap and relevance selection")
  assert.equal(full.complete, true)
  assert.equal(full.returned, 263)
  assert.equal(full.items.find(item => item.id === "cold").status, "cold")
  assert(full.items.some(item => item.id === "local"))
  assert.equal(full.items.find(item=>item.id==="decayed").status,"cold","old facts remain valid and searchable without new evidence of expiry")
  for (const id of ["other-group", "other-user", "public", "expired", "archived", "deleted", "interaction", "short", "profile"]) assert(!full.items.some(item => item.id === id), id)
  assert.equal((await sqliteMemoryStore.listOwnMemories({ user_id: "caller" })).items.length, 262, "private chat must not include personal group memories")
  await assert.rejects(() => sqliteMemoryStore.listOwnMemories({}), /识别/)
  assert.match(await tool.execute({ action: "list", all: true }, { e: event, prompt: "你好" }), /明确要求/)
  assert.match(await tool.execute({ action: "list", all: true, offset: 1000 }, context), /cursor/)
  const regular = await tool.execute({ action: "list" }, { e: event, prompt: "查看我的记忆" })
  assert.equal((regular.match(/\n   id:/g) || []).length, 12)
  const ids = []
  let cursor
  do {
    const packet = JSON.parse(await tool.execute({ action: "list", all: true, ...(cursor ? { cursor } : {}), pageSize: 70 }, context))
    ids.push(...packet.items.map(item => item.id))
    cursor = packet.nextCursor
    assert.equal(packet.complete, cursor === null)
  } while (cursor !== null)
  assert.deepEqual(ids, full.items.map(item => item.id), "successive pages must cover every authorized record exactly once")
  const fitted = JSON.parse(fitFullMemoryRead(fullText, 500, estimateTokens))
  assert.equal(fitted.complete, false)
  assert.equal(fitted.returned, fitted.items.length)
  assert.equal(parseMemoryCursor(fitted.nextCursor).offset, fitted.items.length)
  assert.equal(parseMemoryCursor(fitted.nextCursor).afterId, fitted.items.at(-1).id)
  const resumed = JSON.parse(await tool.execute({ action: "list", all: true, cursor: fitted.nextCursor }, context))
  assert.deepEqual([...fitted.items, ...resumed.items].map(item => item.id), full.items.map(item => item.id), "compressed content resumes after the last item actually retained")
  const twice = JSON.parse(fitFullMemoryRead(JSON.stringify(fitted), 350, estimateTokens))
  assert.equal(twice.complete, false)
  if (twice.nextCursor) assert.equal(parseMemoryCursor(twice.nextCursor).afterId, twice.items.at(-1).id)
  const tiny = JSON.parse(fitFullMemoryRead(fullText, 96, estimateTokens))
  assert.equal(tiny.complete, false)
  assert(estimateTokens(JSON.stringify(tiny)) <= 96)
  assert.deepEqual(fitted.items, full.items.slice(0, fitted.returned))
  assert(estimateTokens(JSON.stringify(fitted)) <= 500)
  const execution = createExecutionRuntime()
  const wrappedText = execution.formatToolResult({ content: fullText, status: "success" })
  const wrappedFit = fitFullMemoryRead(wrappedText, 800, estimateTokens)
  assert(wrappedFit.includes("工具执行状态："))
  assert.equal(JSON.parse(wrappedFit.split("\n工具执行状态：")[0]).complete, false, "actual Registry result framing must preserve the partial marker")
  const messages = [{ role: "system", content: "memory tool rules" }, { role: "user", content: context.prompt }, { role: "assistant", content: "", tool_calls: [{ id: "full", type: "function", function: { name: "memory_manage", arguments: '{"action":"list","all":true}' } }] }, { role: "tool", tool_call_id: "full", content: wrappedText }]
  assert.equal(enforcePromptBudgetDetailed(messages, { chat: { inputTokenBudget: 100000 } }).messages.at(-1).content, wrappedText)
  const compressed = enforcePromptBudgetDetailed(messages, { chat: { inputTokenBudget: 1500 } })
  assert.equal(JSON.parse(compressed.messages.find(item => item.role === "tool").content.split("\n工具执行状态：")[0]).complete, false, "context compression must not leave a misleading complete=true")

  let vectorCalls = 0, rankCalls = 0, duringRank = null
  const originalEnabled = vectorRecall.enabled, originalQuery = vectorRecall.queryMemoryVectors, originalSearch = memoryRepository.search, originalRerank = adapterRegistry.rerank
  const candidates = await memoryRepository.getMany(own.slice(0, 4).map(item => item.id))
  const byId = new Map(candidates.map(item => [item.id, item]))
  const ordered = own.slice(0, 4).map(item => byId.get(item.id))
  const lexical = ordered.slice(0, 3).map((item, index) => ({ ...item, score: 1e6 - index }))
  const semantic = [ordered[3], ordered[1]].map(item => ({ ...item, score: 0.8 }))
  assert.equal(fuseMemoryCandidates(lexical, semantic, scopes)[0].id, ordered[1].id, "a hit in both routes must outrank a high raw lexical score")
  assert.equal(fuseMemoryCandidates([...lexical, lexical[0]], [], scopes)[0].fusionScore, 1 / 61, "duplicates within a route must not add RRF votes")
  try {
    vectorRecall.enabled = () => true
    vectorRecall.queryMemoryVectors = async () => { vectorCalls++; return semantic }
    memoryRepository.search = async () => lexical
    assert.equal((await retrieveMemory(event, "我以前喜欢什么", { scopes, allowVector: true }))[0].id, ordered[1].id)
    assert.equal(vectorCalls, 1, "vector route must run even when FTS already meets the configured count")
    memoryRepository.search = async () => memoryRepository.getMany(own.slice(0, 6).map(item => item.id))
    assert.equal((await retrieveMemory(event, "咖啡", { scopes, allowVector: false })).length, 5)
    memoryRepository.search = async () => lexical
    assert.equal(vectorCalls, 1, "ordinary unrelated chat must not incur embedding")
    await configStore.update(config => { config.memory.retrieval.resultLimit = 2; config.memory.injectProfile = false })
    const prompt = await sqliteMemoryStore.buildPrompt(event, "我的咖啡喜好")
    assert.equal((prompt.match(/长期记忆（QQ/g) || []).length, 2, "automatic prompt uses configured default count")
    const beforeFull = vectorCalls
    assert.match(await sqliteMemoryStore.buildPrompt(event, context.prompt), /all=true/)
    assert.equal(vectorCalls, beforeFull, "full read must bypass vector and rerank calls")
    let firstPage
    for (const mutate of [
      () => memoryRepository.insert({ id: "new-before-cursor", scopeType: "user", ownerId: "caller", type: "fact", text: "新增的合成记忆" }),
      () => memoryRepository.update("own-001", { text: "修改后的合成记忆" }),
      () => memoryRepository.hardDelete(firstPage.items[0].id),
    ]) {
      firstPage = JSON.parse(await tool.execute({ action: "list", all: true, pageSize: 1 }, context))
      await mutate()
      const changed = JSON.parse(await tool.execute({ action: "list", all: true, cursor: firstPage.nextCursor }, context))
      assert.equal(changed.complete, false)
      assert.equal(changed.restartRequired, true)
      assert.equal(changed.returned, 0, "stale cursor must not skip or mix records from a different revision")
    }
    const foreign = JSON.parse(await tool.execute({ action: "list", all: true, cursor: firstPage.nextCursor }, { ...context, e: { ...event, user_id: "other" } }))
    assert.equal(foreign.restartRequired, true)
    assert.deepEqual(foreign.items, [])
    const invalidCursor = JSON.parse(await tool.execute({ action: "list", all: true, cursor: "invalid" }, context))
    assert.equal(invalidCursor.complete, false)
    assert.equal(invalidCursor.restartRequired, true)
    const fresh = JSON.parse(await tool.execute({ action: "list", all: true }, context))
    assert.equal(fresh.complete, true)
    assert(fresh.items.some(item => item.text === "修改后的合成记忆"))
    // Restore the retrieval fixture after the mutation checks.
    await memoryRepository.update("own-001", { text: own[1].text })
    let cfg = structuredClone(configStore.get())
    cfg.apiProviders.push({ name: "ranks", type: "openai-compatible", baseURL: "https://example.invalid/v1" })
    cfg = addModelsToProvider(cfg, "ranks", ["memory-ranker", "rag-ranker"], { purpose: "rerank" })
    const memoryModel = cfg.models.find(item => item.modelIdentifier === "memory-ranker").name
    const ragModel = cfg.models.find(item => item.modelIdentifier === "rag-ranker").name
    cfg.modelTasks.rerank.modelList = [ragModel]
    Object.assign(cfg.knowledge.retrieval, { rerankEnabled: true, rerankModel: ragModel })
    Object.assign(cfg.memory.retrieval, { rerankEnabled: true, rerankModel: memoryModel, rerankCacheTtlMs: 0, rerankMinScore: 0 })
    assert.equal(validateConfig(cfg).ok, true)
    await configStore.save(cfg)
    adapterRegistry.rerank = async request => {
      rankCalls++
      assert.equal(request.channel.model, "memory-ranker", "memory must not inherit the RAG model/task")
      assert.equal(request.source, "memory-rerank")
      if (duringRank) { const action = duringRank; duringRank = null; await action() }
      return { results: request.documents.map((_, index) => ({ index, score: index === 2 ? 0.9 : 0 })), model: request.channel.model }
    }
    const ranked = await retrieveMemory(event, "我以前喜欢什么", { scopes, allowVector: true })
    assert.equal(rankCalls, 1)
    assert.equal(ranked[0].id, ordered[3].id, "independent reranker must determine final order")
    assert.equal(ranked.length, 2, "zero minimum score must retain zero-score candidates")
    duringRank = () => memoryRepository.hardDelete(ordered[3].id)
    assert(!(await retrieveMemory(event, "我以前喜欢什么，重新检查", { scopes, allowVector: true })).some(item => item.id === ordered[3].id), "withdrawal during model call must be rechecked")
    adapterRegistry.rerank = async () => { throw new Error("fixture timeout") }
    assert.equal((await retrieveMemory(event, "超时后我以前喜欢什么", { scopes, allowVector: true }))[0].id, ordered[1].id, "rerank failure retains local fusion")
    const invalid = structuredClone(configStore.get())
    invalid.memory.retrieval.rerankModel = ""
    assert(validateConfig(invalid).errors.some(issue => issue.path === "memory.retrieval.rerankModel"), "enabled memory rerank must require its own model")
    invalid.memory.retrieval.rerankModel = ragModel
    assert.equal(validateConfig(invalid).ok, true, "explicitly sharing a chosen model is allowed")
    await configStore.update(config => { config.memory.retrieval.adaptiveVector = true })
    assert.equal(configStore.get().memory.retrieval.adaptiveVector, undefined, "obsolete adaptive FTS trigger must not survive normalization")
  } finally {
    vectorRecall.enabled = originalEnabled; vectorRecall.queryMemoryVectors = originalQuery
    memoryRepository.search = originalSearch; adapterRegistry.rerank = originalRerank
  }

  // 客户端组件的渲染和保存契约；不访问浏览器或真实管理端。
  global.location = { hash: "", pathname: "/yui-chat", search: "" }
  global.localStorage = { getItem() { return null } }
  const { createSSRApp, compile } = await import("vue")
  const { renderToString } = await import("vue/server-renderer")
  const { LogContextView } = await import("../output/runtime/web/client/features/logs/log-context-display.js")
  const logged = { mode: "target", targetSource: "reply", targets: 1, contextMessages: 2, lexical: 2, semantic: 0, vectorState: "disabled",
    fused: 2, rerank: "skipped", invalidated: 0, injected: 2, selected: 2, elapsedMs: 5, retained: true }
  const snapshot = { request: { metadata: { memoryRecall: logged } }, messages: [] }
  const logApp = createSSRApp(LogContextView, { snapshot })
  const { components } = await import("../output/runtime/web/client/ui/components.js")
  for (const [name, component] of Object.entries(components)) logApp.component(name, component)
  const logHtml = await renderToString(logApp)
  assert(logHtml.includes("指定成员") && logHtml.includes("引用") && logHtml.includes("注入 2 条"))
  const advancedUrl = new URL("../output/runtime/web/client/features/advanced/advanced-tab.js", import.meta.url)
  const storeImport = (await fs.readFile(advancedUrl, "utf8")).match(/from "([^"]*app\/store\/store\.js[^"]*)"/)[1]
  const { store: clientStore } = await import(new URL(storeImport, advancedUrl))
  const { AdvancedTab } = await import("../output/runtime/web/client/features/advanced/advanced-tab.js")
  const templateErrors = []
  compile(AdvancedTab.template, { onError: error => templateErrors.push(error.message), onWarn() {} })
  assert.deepEqual(templateErrors, [])
  clientStore.config = structuredClone(configStore.get())
  clientStore.activeTab = "advanced"
  clientStore.systemSettingsSection = "memory-capture"
  let view
  await renderToString(createSSRApp({ setup() { view = AdvancedTab.setup(); return () => null } }))
  const options = view.memoryRerankModelOptions.value
  assert(options.some(item => item.value === clientStore.config.memory.retrieval.rerankModel))
  assert(options.filter(item => item.value).every(item => clientStore.config.models.find(model => model.name === item.value)?.purpose === "rerank"))
  clientStore.systemSettingsSection = "memory-capture/rerank"
  const clientApp = createSSRApp({ setup() {
    view = AdvancedTab.setup()
    view.draft.memoryRerankCandidates = 11
    view.draft.memoryRerankMinScore = 0
    assert.equal(clientStore.dirtyScopes["system:memory-rerank"], true)
    return view
  }, template: AdvancedTab.template })
  for (const [name, component] of Object.entries({ ...components, ...AdvancedTab.components })) clientApp.component(name, component)
  const html = await renderToString(clientApp)
  assert(html.includes("记忆向量模型") && html.includes("记忆重排模型") && html.includes("全部记忆"))
  const originalFetch = global.fetch
  let savedPatch
  let clientConfig = structuredClone(configStore.get())
  const ragBefore = JSON.stringify(clientConfig.knowledge)
  global.fetch = async (_url, request = {}) => {
    if (request.method === "PATCH") {
      savedPatch = JSON.parse(request.body).patch
      for (const [key, value] of Object.entries(savedPatch)) {
        const parts = key.split("."); let target = clientConfig
        for (const part of parts.slice(0, -1)) target = target[part]
        target[parts.at(-1)] = value
      }
    }
    return { ok: true, json: async () => ({ config: clientConfig, capture: { defaultPolicy: {} }, summary: {}, backups: [] }) }
  }
  try {
    await view.saveCaptureDefaults()
    assert.equal(savedPatch["memory.retrieval.rerankMaxCandidates"], 11)
    assert(!Object.hasOwn(savedPatch, "memory.retrieval.rerankMinScore"), "unchanged zero threshold must not be resubmitted")
    assert.equal(clientConfig.memory.retrieval.rerankMinScore, 0)
    assert(!Object.hasOwn(savedPatch, "memory.retrieval.rerankModel"), "unchanged model selection must not be resubmitted")
    assert(Object.keys(savedPatch).every(key => key.startsWith("memory.")))
    assert.equal(JSON.stringify(clientConfig.knowledge), ragBefore, "saving memory controls must leave RAG configuration untouched")
    assert.equal(clientStore.dirtyScopes["system:memory-rerank"], undefined)
  } finally { global.fetch = originalFetch }

  console.log("ok memory-retrieval: dual recall/RRF, independent rerank/fallback, default injection count, uncapped own full reads, pagination, budget honesty and scope/lifecycle isolation")
} finally {
  if (vectorRecall?.dirtyTimer) clearTimeout(vectorRecall.dirtyTimer)
  await modelLogStore?.stop({ flush: true }).catch(() => {})
  await sqliteClient?.close().catch(() => {})
  await fs.rm(root, { recursive: true, force: true })
}
