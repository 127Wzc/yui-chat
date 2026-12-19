import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { EventEmitter } from "node:events"
import { fileURLToPath, pathToFileURL } from "node:url"

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const hostRoot = path.resolve(pluginRoot, "../..")
const runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "yui-command-execution-"))
process.env.YUI_CHAT_RUNTIME_ROOT = runtimeRoot
process.env.YUI_CHAT_PLUGIN_ROOT = pluginRoot
process.chdir(hostRoot)
global.logger = Object.fromEntries(["mark", "info", "warn", "error", "debug", "blue", "cyan", "red", "yellow", "green"].map(key => [key, value => value]))
global.Bot = Object.assign(new EventEmitter(), { express: null, wsf: {}, uin: [], makeLog() {}, getTimeDiff() { return "0ms" } })
global.segment = {}
global.plugin = class {}
let sqliteClient, modelLogStore
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }

try {
  const { configStore } = await import("../output/runtime/config/store.js")
  ;({ sqliteClient } = await import("../output/runtime/core/storage/sqlite/client.js"))
  ;({ modelLogStore } = await import("../output/runtime/core/observability/model-log.js"))
  const { SqliteRuntimeConfigRepository } = await import("../output/runtime/core/storage/sqlite/runtime-config-repository.js")
  await sqliteClient.init(await configStore.load())
  await configStore.attachRuntimeConfigRepository(new SqliteRuntimeConfigRepository(sqliteClient))
  const { hostRuntime } = await import("../output/runtime/core/runtime/host-runtime.js")
  const { commandExecutors, CommandExecutorRegistry } = await import("../output/runtime/core/runtime/command-executor.js")
  const { nativeCommandText } = await import("../output/runtime/core/runtime/host-command-dispatch.js")
  const { toolRegistry } = await import("../output/runtime/tools/support/registry.js")
  const { CommandExecuteTool } = await import("../output/runtime/tools/builtins/command.js")
  const { commandObserver } = await import("../output/runtime/knowledge/command-observer.js")
  const { knowledgeStore } = await import("../output/runtime/knowledge/store.js")
  const { preflight } = await import("../output/runtime/core/chat/response-pipeline.js")
  const { handleFirstPersonMessage } = await import("../output/runtime/core/persona/first-person-service.js")
  const { normalizeToolResult } = await import("../output/runtime/tools/support/execution-runtime.js")
  const { validateConfig } = await import("../output/runtime/config/validator.js")
  assert.deepEqual(commandExecutors.list().map(({ framework, registered, mode }) => ({ framework, registered, mode })), [
    { framework: "yunzai", registered: true, mode: "native-dispatch" },
    { framework: "gscore", registered: false, mode: null },
    { framework: "astrbot", registered: false, mode: null },
  ])
  let unavailableCalls = 0
  for (const framework of ["astrbot", "gscore"]) {
    await assert.rejects(commandExecutors.execute(framework, {}, "#测试", { beforeDispatch: async () => { unavailableCalls++ }, markDispatched() { unavailableCalls++ } }), error => error.code === "COMMAND_EXECUTOR_UNAVAILABLE" && error.dispatched === false && error.retryAllowed === false)
  }
  assert.equal(unavailableCalls, 0, "unsupported frameworks never fall back to Yunzai or run callbacks")
  const executors = new CommandExecutorRegistry()
  const sourceEvent = Object.freeze({ sender: "native-user", session: "native-session" })
  const acceptedEvents = new WeakSet([sourceEvent])
  let sourceCalls = 0
  const sourceExecutor = {
    framework: "astrbot", mode: "source-hook",
    async execute(nativeContext, command, options) {
      if (!acceptedEvents.has(nativeContext)) throw new Error("untrusted framework event")
      await options.beforeDispatch({ userId: nativeContext.sender, sessionId: nativeContext.session })
      options.markDispatched()
      sourceCalls++
      return { status: "dispatched", dispatched: true, message: command, messageIds: ["native-reply"], replied: true }
    },
  }
  const unregister = executors.register(sourceExecutor)
  assert.throws(() => executors.register(sourceExecutor), /已注册/)
  assert.throws(() => executors.register({ ...sourceExecutor, framework: "unknown" }), /无效/)
  assert.throws(() => executors.register({ ...sourceExecutor, framework: "gscore", mode: "eval" }), /无效/)
  const sourceTrace = []
  const sourceOptions = { beforeDispatch: async caller => { assert.deepEqual(caller, { userId: "native-user", sessionId: "native-session" }); sourceTrace.push("authorized") }, markDispatched() { sourceTrace.push("dispatched") } }
  assert.equal((await executors.execute("astrbot", sourceEvent, "/测试", sourceOptions)).replied, true)
  assert.deepEqual(sourceTrace, ["authorized", "dispatched"])
  assert.equal(sourceCalls, 1)
  await assert.rejects(executors.execute("astrbot", { ...sourceEvent }, "/测试", sourceOptions), /untrusted/)
  await assert.rejects(executors.execute("astrbot", sourceEvent, "/测试", { ...sourceOptions, beforeDispatch: async () => { throw new Error("authorization revoked") } }), /authorization revoked/)
  const abortedSource = new AbortController()
  abortedSource.abort()
  await assert.rejects(executors.execute("astrbot", sourceEvent, "/测试", { ...sourceOptions, signal: abortedSource.signal }))
  assert.equal(sourceCalls, 1)
  unregister()
  await assert.rejects(executors.execute("astrbot", sourceEvent, "/测试", sourceOptions), error => error.code === "COMMAND_EXECUTOR_UNAVAILABLE")
  const releaseEarly = executors.register({ ...sourceExecutor, async execute(_event, _command, options) { options.markDispatched(); throw new Error("unreachable") } })
  await assert.rejects(executors.execute("astrbot", sourceEvent, "/测试", sourceOptions), /尚未完成.*授权/)
  releaseEarly()
  const releaseFake = executors.register({ ...sourceExecutor, async execute() { return { status: "dispatched", dispatched: true, message: "fabricated", messageIds: [], replied: false } } })
  await assert.rejects(executors.execute("astrbot", sourceEvent, "/测试", sourceOptions), /回执.*不一致/)
  releaseFake()
  assert.equal(commandExecutors.list().find(item => item.framework === "astrbot").registered, false, "test hooks never register production executors")
  const loader = (await import(pathToFileURL(path.join(hostRoot, "lib/plugins/loader.js")).href)).default
  const cfg = (await import(pathToFileURL(path.join(hostRoot, "lib/config/config.js")).href)).default
  const Runtime = (await import(pathToFileURL(path.join(hostRoot, "lib/plugins/runtime.js")).href)).default
  let groupConfig = { onlyReplyAt: 0, groupCD: 0, singleCD: 0 }
  let otherConfig = { masters: { "200": ["100"] } }
  cfg.getGroup = () => groupConfig
  cfg.getOther = () => otherConfig
  Object.defineProperty(cfg, "master", { value: { "200": ["100"] }, configurable: true })
  loader.count = async () => {}
  let runtimeCalls = 0
  Runtime.init = async event => { runtimeCalls++; event.runtime = { e: event }; event.user = { owner: event.user_id } }
  const hits = [], deliveries = [], derivedEvents = [], permissionChecks = [], internalChecks = []
  const nativePermission = loader.filtPermission.bind(loader)
  loader.filtPermission = (event, rule) => {
    const allowed = nativePermission(event, rule)
    permissionChecks.push({ userId: event.user_id, isMaster: event.isMaster, permission: rule.permission || "all", allowed })
    return allowed
  }
  let slow
  class FixtureCommand {
    constructor() { this.name = "原生测试插件" }
    getContext() { return {} }
    async query(e) {
      hits.push(e.msg)
      derivedEvents.push(e)
      assert.equal(e.original_msg, undefined)
      assert.equal(e.uid, undefined)
      assert.equal(e.at, undefined)
      assert.equal(e.img, undefined)
      assert.equal(e.source, undefined)
      assert.equal(e.runtime.e, e)
      assert.equal(e.user.owner, e.user_id)
      assert([100, 101].includes(e.user_id))
      assert.equal(e.self_id, 200)
      if (e.msg === "#慢查询") await slow.promise
      if (e.msg === "#拒绝处理") return false
      if (e.msg === "#故障") throw new Error("fixture handler error")
      await e.reply("面板结果")
      return true
    }
    async guardedQuery(e) {
      internalChecks.push({ userId: e.user_id, isMaster: e.isMaster })
      if (!e.isMaster) {
        await e.reply("插件内部拒绝：仅主人可查询")
        return true
      }
      return this.query(e)
    }
  }
  const rules = [
    { reg: /^#雷神面板(?: \d{9})?$/, fnc: "query" },
    { reg: /^#椰奶状态$/, fnc: "query" },
    { reg: /^#主人操作$/, fnc: "query", permission: "master" },
    { reg: /^#管理操作$/, fnc: "query", permission: "admin" },
    { reg: /^#群主操作$/, fnc: "query", permission: "owner" },
    { reg: /^#内部权限查询$/, fnc: "guardedQuery" },
    ...["慢查询", "拒绝处理", "故障"].map(name => ({ reg: new RegExp(`^#${name}$`), fnc: "query" })),
  ]
  const fixture = { key: "fixture/commands.js", plugin: { name: "原生测试插件", event: "message", rule: rules }, class: FixtureCommand, priority: 1 }
  loader.priority = [fixture]
  hostRuntime.registerInboundMessages(hostRoot)
  toolRegistry.register(new CommandExecuteTool())
  let afterCalls = 0
  commandObserver.registerAfterHandler(() => { afterCalls++ })
  commandObserver.patchDeal()
  const defaultConfig = configStore.get()
  assert(!defaultConfig.tools.enabledTools.includes("command_execute"))
  assert.equal(defaultConfig.tools.builtin.commandExecution, undefined)
  await configStore.update(config => {
    config.tools.enabled = true
    config.tools.enabledTools.push("command_execute")
    config.tools.boundaryAccess.roles.user.allowedTools = ["command_execute"]
    config.tools.boundaryAccess.roles.groupAdmin.allowedTools = ["command_execute"]
    config.tools.boundaryAccess.roles.groupOwner.allowedTools = ["command_execute"]
    config.chat.rateLimit.enabled = false
  })
  let sequence = 0
  function incoming(extra = {}) {
    loader.msgThrottle = {}
    const event = { post_type: "message", message_type: "group", sub_type: "normal", user_id: 101, self_id: 200, group_id: 300, message_id: `request-${++sequence}`, raw_message: "埋埋 帮我查查我的雷神面板", message: [{ type: "text", text: "埋埋 帮我查查我的雷神面板" }], sender: { user_id: 101, nickname: "真实用户", role: "member" }, ...extra }
    // TRSS 的宿主引用通常是不可枚举属性，必须显式读取。
    Object.defineProperties(event, {
      bot: { value: { uin: 200 } },
      group: { value: { group_id: 300, sendMsg: async value => { deliveries.push(value); return { message_id: `reply-${deliveries.length}` } } } },
      friend: { value: { user_id: event.user_id, sendMsg: async value => { deliveries.push(value); return { message_id: `reply-${deliveries.length}` } } } },
      member: { value: extra.member || { is_owner: false, is_admin: false } },
    })
    global.Bot.emit("message", event)
    Object.assign(event, { isGroup: event.message_type === "group", isPrivate: event.message_type === "private", isMaster: false, msg: "旧正文", original_msg: "旧正文", uid: "999999999", at: 666, img: ["stale"], runtime: { e: event }, user: { owner: "stale" }, source: { seq: "stale" } })
    return event
  }
  let marks = 0
  const context = e => ({ e, observability: { source: "firstPerson" }, execution: { markDispatched() { marks++ } } })
  const execute = (e, command, extra = {}) => toolRegistry.execute("command_execute", { command }, { ...context(e), ...extra })
  const event = incoming()
  const result = await execute(event, "#雷神面板")
  assert.equal(result.status, "accepted")
  assert.equal(result.content.dispatched, true)
  assert.equal(result.content.replied, true)
  assert.deepEqual(result.content.messageIds, ["reply-1"])
  assert.equal(normalizeToolResult(result).retryAllowed, false)
  assert.equal(hits.length, 1)
  assert.equal(marks, 1)
  assert.equal(runtimeCalls, 1)
  assert.equal(afterCalls, 0, "derived commands never enter post-message capture or first-person hooks")
  assert.equal(event.msg, "旧正文")
  assert.equal(event.uid, "999999999")
  assert.equal((await preflight(derivedEvents[0], "埋埋", configStore.get())).ok, false)
  assert.equal(await handleFirstPersonMessage(derivedEvents[0]), false)
  assert.equal(hostRuntime.inboundMessage(derivedEvents[0]), undefined)
  const observed = hostRuntime.observeMessageSends(event, () => {})
  assert.equal((await execute(observed, " #雷神面板 ")).status, "skipped")
  assert.equal(hits.length, 1)
  assert.equal(marks, 1)
  // 使用真实 Loader 的规范化：同一原消息的等价写法只能进入一次原生分发。
  const botDescriptor = Object.getOwnPropertyDescriptor(cfg, "bot")
  const botConfig = cfg.bot
  Object.defineProperty(cfg, "bot", { value: { ...botConfig, "/→#": true }, configurable: true })
  try {
    const aliasRequest = incoming()
    const before = hits.length
    assert.equal((await execute(aliasRequest, "＃雷神面板")).content.dispatched, true)
    for (const command of ["#雷神面板", "井雷神面板", "/雷神面板", " #雷神面板 "]) assert.equal((await execute(aliasRequest, command)).status, "skipped")
    assert.equal(hits.length, before + 1)
    rules.push({ reg: /^#星铁面板$/, fnc: "query" }, { reg: /^#绝区零面板$/, fnc: "query" })
    for (const commands of [["*面板", "#星铁面板"], ["%面板", "#绝区零面板"]]) {
      const request = incoming()
      const before = hits.length
      assert.equal((await execute(request, commands[0])).content.dispatched, true)
      assert.equal((await execute(request, commands[1])).status, "skipped")
      assert.equal(hits.length, before + 1)
    }
    rules.splice(-2)
    groupConfig = { ...groupConfig, botAlias: ["机器人"] }
    const addressed = incoming()
    assert.equal((await execute(addressed, "机器人#雷神面板")).content.dispatched, true)
    assert.equal((await execute(addressed, "#雷神面板")).status, "skipped")
    let selfCalls = 0
    class SelfFixture { getContext() { return {} } async self() { selfCalls++; return true } }
    loader.priority = [
      { key: "yui-chat/fixture.js", plugin: { event: "message", rule: [{ reg: /^#yui审计$/, fnc: "self" }] }, class: SelfFixture },
      fixture,
      { key: "fixture/broad.js", plugin: { event: "message", rule: [{ reg: /^#.+$/, fnc: "query" }] }, class: FixtureCommand },
    ]
    const beforeSelf = marks
    for (const command of ["＃yui审计", "井yui审计", "/yui审计", "机器人#yui审计"]) await assert.rejects(execute(incoming(), command), /不能.*Yui Chat/)
    assert.equal(selfCalls, 0, "normalized Yui commands must be rejected even with a broad external rule")
    assert.equal(marks, beforeSelf, "self calls never reach the dispatch marker")
    loader.priority = [fixture]
    Object.defineProperty(cfg, "bot", { value: { ...botConfig, "/→#": false }, configurable: true })
    await assert.rejects(execute(incoming(), "/雷神面板"), /匹配/, "slash normalization must respect the host switch")
  } finally {
    if (botDescriptor) Object.defineProperty(cfg, "bot", botDescriptor)
    else delete cfg.bot
    loader.priority = [fixture]
    groupConfig = { onlyReplyAt: 0, groupCD: 0, singleCD: 0 }
  }
  await assert.rejects(execute(derivedEvents[0], "#椰奶状态"), /真实|主对话/)
  await assert.rejects(execute({ ...event }, "#椰奶状态"), /真实/)
  const forged = hostRuntime.observeMessageSends(event, () => {})
  forged.group_id = 999
  await assert.rejects(execute(forged, "#椰奶状态"), /真实/)
  // 多个规则同时匹配时，只有实际进入的原生规则决定命令权限。
  for (const permission of ["master", "owner", "admin"]) {
    const restricted = { key: `fixture/${permission}.js`, plugin: { event: "message", rule: [{ reg: /^#雷神面板$/, fnc: "query", permission }] }, class: FixtureCommand }
    try {
      loader.priority = [fixture, restricted]
      const before = hits.length
      const checksBefore = permissionChecks.length
      const publicRequest = incoming()
      const outcome = await execute(publicRequest, "#雷神面板")
      assert.equal(outcome.content.dispatched, true)
      assert.equal(outcome.content.replied, true)
      assert.equal(hits.length, before + 1, `a later ${permission} rule must not block the public handler`)
      assert.deepEqual(permissionChecks.slice(checksBefore), [{ userId: 101, isMaster: false, permission: "all", allowed: true }])
      assert.equal((await execute(publicRequest, "#雷神面板")).status, "skipped", "overlapping rules do not weaken duplicate protection")
      assert.equal(hits.length, before + 1)
      // 受限规则排在前面时保留原生拒绝，不跳过它去调用后面的公开规则。
      loader.priority = [restricted, fixture]
      const deniedRequest = incoming()
      const denied = await execute(deniedRequest, "#雷神面板")
      assert.equal(denied.content.dispatched, true)
      assert.equal(hits.length, before + 1)
      assert.deepEqual(permissionChecks.at(-1), { userId: 101, isMaster: false, permission, allowed: false })
      assert.equal((await execute(deniedRequest, "#雷神面板")).status, "skipped", "native denial must not cause a repeated dispatch")
    } finally { loader.priority = [fixture] }
  }
  for (const [command, permission] of [["#主人操作", "master"], ["#管理操作", "admin"], ["#群主操作", "owner"]]) {
    const before = hits.length
    const denied = await execute(incoming(), command)
    assert.equal(denied.content.dispatched, true, "permission denial is decided inside the native Loader")
    assert.equal(hits.length, before, "the native permission check must stop the business handler")
    assert.deepEqual(permissionChecks.at(-1), { userId: 101, isMaster: false, permission, allowed: false })
  }
  assert.equal((await execute(incoming({ user_id: 100, isMaster: false }), "#主人操作")).content.replied, true)
  assert.equal((await execute(incoming({ member: { is_admin: true } }), "#管理操作")).content.replied, true)
  assert.equal((await execute(incoming({ member: { is_owner: true } }), "#群主操作")).content.replied, true)
  const internalHits = hits.length
  assert.equal((await execute(incoming(), "#内部权限查询")).content.replied, true)
  assert.deepEqual(internalChecks.at(-1), { userId: 101, isMaster: false })
  assert.equal(hits.length, internalHits, "a plugin's own permission check remains authoritative")
  assert.equal((await execute(incoming({ user_id: 100 }), "#内部权限查询")).content.replied, true)
  assert.deepEqual(internalChecks.at(-1), { userId: 100, isMaster: true })
  assert.equal(hits.length, internalHits + 1)
  assert.equal((await execute(incoming({ message_type: "private", group_id: undefined }), "#雷神面板")).content.replied, true)
  assert.equal(derivedEvents.at(-1).isPrivate, true)
  groupConfig = { ...groupConfig, onlyReplyAt: 1, botAlias: ["机器人"] }
  const mentioned = incoming({ message: [{ type: "at", qq: 200 }, { type: "at", qq: 999 }, { type: "text", text: "帮我查面板" }] })
  assert.equal((await execute(mentioned, "#雷神面板")).content.replied, true)
  assert.equal(derivedEvents.at(-1).atBot, true)
  assert.equal(derivedEvents.at(-1).at, undefined, "other member mentions are never inherited")
  const noMention = await execute(incoming(), "#椰奶状态")
  assert.equal(noMention.content.replied, false, "without a real bot mention the host's addressing policy still applies")
  groupConfig = { onlyReplyAt: 0, groupCD: 0, singleCD: 0 }
  assert.deepEqual(await knowledgeStore.list(incoming()), [], "execution does not depend on imported command knowledge or knowledge access")
  assert.equal((await execute(incoming(), "#雷神面板 987654321")).content.replied, true, "parameters need no separate command registration")
  rules.push({ reg: /^#热加载查询(?: \d+)?$/, fnc: "query" })
  assert.equal((await execute(incoming(), "#热加载查询 42")).content.replied, true, "new live rules are immediately executable without configuration")
  rules.pop()
  await assert.rejects(execute(incoming(), "#热加载查询 42"), /已加载.*匹配/)
  await assert.rejects(execute(incoming(), "#未加载指令"), /匹配/)
  for (const command of ["#雷神面板\n#主人操作", "#雷神面板\r", "[CQ:at,qq=100]", "#雷神面板 <UID>", "#yuichat 你好", "", "x".repeat(513)]) assert.throws(() => nativeCommandText(command))
  await assert.rejects(toolRegistry.execute("command_execute", { command: "#雷神面板", user_id: 100 }, context(incoming())), /只接受/)
  await assert.rejects(toolRegistry.execute("command_execute", { command: "#雷神面板", framework: "astrbot" }, context(incoming())), /只接受/)
  for (const extra of [{ delivery: { adapter: {} } }, { agent: {} }, { actionId: "fake" }, { observability: { source: "initiative" } }, { allowDisabledTool: true }]) await assert.rejects(execute(incoming(), "#椰奶状态", extra), /真实|主对话|动作/)
  await configStore.update(config => { config.tools.builtin.commandExecution = { allowedCommands: [] } })
  assert.equal(configStore.get().tools.builtin.commandExecution, undefined, "obsolete per-command configuration is removed during normalization")
  assert.equal(validateConfig(configStore.get()).ok, true)
  await configStore.update(config => { config.tools.boundaryAccess.roles.user.deniedTools = ["command_execute"] })
  await assert.rejects(execute(incoming(), "#椰奶状态"), /权限|授权|拒绝|禁止/)
  const spoofedRole = incoming()
  spoofedRole.isMaster = true
  await assert.rejects(execute(spoofedRole, "#椰奶状态"), /权限|授权|拒绝|禁止/)
  await configStore.update(config => { config.tools.boundaryAccess.roles.user.deniedTools = [] })
  // 禁用冷却后，残留记录与原生 checkLimit 一样不再生效。
  loader.groupCD[300] = true
  loader.singleCD["300.101"] = true
  assert.equal(loader.checkLimit(incoming(), groupConfig), true)
  assert.equal((await execute(incoming(), "#椰奶状态")).content.replied, true)
  delete loader.groupCD[300]
  delete loader.singleCD["300.101"]
  const throttled = incoming()
  const throttleKey = "200:101:#椰奶状态"
  loader.msgThrottle[throttleKey] = true
  const throttleWait = execute(throttled, "#椰奶状态")
  setTimeout(() => { delete loader.msgThrottle[throttleKey] }, 80)
  assert.equal((await throttleWait).content.replied, true, "message throttling still applies when configurable cooldowns are disabled")
  // 正常冷却有界等待；等待期间撤回授权必须在派发前生效。
  groupConfig = { ...groupConfig, groupCD: 10000, singleCD: 10000 }
  loader.groupCD[300] = true
  const cooling = incoming()
  const coolingHits = hits.length
  const revoke = execute(cooling, "#椰奶状态")
  await configStore.update(config => { config.tools.enabledTools = config.tools.enabledTools.filter(name => name !== "command_execute") })
  delete loader.groupCD[300]
  await assert.rejects(revoke, /未启用/)
  assert.equal(hits.length, coolingHits)
  await configStore.update(config => { config.tools.enabledTools.push("command_execute") })
  loader.groupCD[300] = true
  const cooldown = execute(incoming(), "#椰奶状态")
  setTimeout(() => { delete loader.groupCD[300] }, 80)
  assert.equal((await cooldown).content.replied, true)
  delete loader.groupCD[300]
  delete loader.singleCD["300.101"]
  // 单人冷却开关也独立生效；等待期间关闭配置后，不必清除旧记录。
  loader.singleCD["300.101"] = true
  const singleCooldown = execute(incoming(), "#椰奶状态")
  setTimeout(() => { groupConfig = { ...groupConfig, groupCD: 0, singleCD: 0 } }, 80)
  assert.equal((await singleCooldown).content.replied, true)
  delete loader.groupCD[300]
  delete loader.singleCD["300.101"]
  groupConfig = { ...groupConfig, groupCD: 10000 }
  loader.groupCD[300] = true
  const timedOut = incoming()
  await assert.rejects(execute(timedOut, "#椰奶状态"), /冷却/)
  delete loader.groupCD[300]
  groupConfig = { ...groupConfig, groupCD: 0 }
  assert.equal((await execute(timedOut, "#椰奶状态")).content.replied, true, "a command rejected before dispatch can be submitted again")
  groupConfig = { ...groupConfig, groupCD: 10000 }
  loader.groupCD[300] = true
  const abort = new AbortController()
  const canceled = execute(incoming(), "#雷神面板", { signal: abort.signal })
  abort.abort()
  await assert.rejects(canceled)
  delete loader.groupCD[300]
  // 原生黑名单、群插件开关、上下文与 accept 必须仍然生效。
  const startHits = hits.length
  otherConfig = { ...otherConfig, blackUser: [101] }
  assert.equal((await execute(incoming(), "#椰奶状态")).content.replied, false)
  otherConfig = { masters: { "200": ["100"] } }
  groupConfig = { ...groupConfig, disable: [fixture.plugin.name] }
  assert.equal((await execute(incoming(), "#椰奶状态")).content.replied, false)
  groupConfig = { onlyReplyAt: 0, groupCD: 0, singleCD: 0 }
  assert.equal(hits.length, startHits)
  let acceptCalls = 0
  class AcceptGuard { constructor() { this.name = "accept" } async accept() { acceptCalls++; return "return" } }
  loader.priority.unshift({ key: "fixture/accept.js", plugin: { event: "message", accept: true }, class: AcceptGuard })
  assert.equal((await execute(incoming(), "#椰奶状态")).content.replied, false)
  assert.equal(acceptCalls, 1)
  loader.priority.shift()
  let contextCalls = 0
  class ContextGuard { getContext() { return { followup: {} } } async followup() { contextCalls++; return true } }
  loader.priority.unshift({ key: "fixture/context.js", plugin: { event: "message", getContext: ContextGuard.prototype.getContext }, class: ContextGuard })
  assert.equal((await execute(incoming(), "#椰奶状态")).content.replied, false)
  assert.equal(contextCalls, 1)
  loader.priority.shift()
  // 返回 false 或抛错均不能被包装成业务成功。
  for (const command of ["#拒绝处理", "#故障"]) {
    const outcome = await execute(incoming(), command)
    assert.equal(outcome.status, "accepted")
    assert.equal(outcome.content.replied, false)
    assert.match(outcome.content.message, /不能声称执行成功/)
  }
  // 并发调用及不同事件对象上的相同消息 ID，只能派发一次。
  slow = deferred()
  const concurrent = incoming()
  const first = execute(concurrent, "#慢查询")
  const second = execute(concurrent, "#慢查询")
  assert.equal((await second).status, "skipped")
  assert.equal((await execute(concurrent, "＃慢查询")).status, "skipped", "equivalent commands share the in-flight claim")
  slow.resolve()
  await first
  const redelivered = incoming({ message_id: concurrent.message_id })
  assert.equal((await execute(redelivered, "井慢查询")).status, "skipped")
  assert.equal(hits.filter(value => value === "#慢查询").length, 1)
  slow = deferred()
  const postDispatch = incoming()
  const dispatchedAbort = new AbortController()
  const beforeSlow = hits.length
  const waiting = execute(postDispatch, "#慢查询", { signal: dispatchedAbort.signal })
  for (let i = 0; i < 100 && hits.length === beforeSlow; i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(hits.length, beforeSlow + 1)
  dispatchedAbort.abort()
  await assert.rejects(waiting, /已派发.*结果不确定/)
  const nativeNow = Date.now
  const future = nativeNow() + 600001
  try {
    Date.now = () => future
    const replay = incoming({ message_id: postDispatch.message_id })
    assert.equal((await execute(replay, "＃慢查询")).status, "skipped", "an active native dispatch remains protected even past receipt expiry")
  } finally { Date.now = nativeNow; slow.resolve() }
  const nativeFailure = incoming()
  const originalDeal = loader.deal
  loader.deal = async () => { throw new Error("native dispatch failed") }
  await assert.rejects(execute(nativeFailure, "#椰奶状态"), /native dispatch failed/)
  loader.deal = originalDeal
  assert.equal((await execute(nativeFailure, "＃椰奶状态")).status, "skipped", "ambiguous dispatches cannot be retried with an equivalent spelling")
  // 仅模拟旧插件的注册项，验证共存及命中时均按原生规则分发。
  loader.priority.push({ key: "chatgpt-plugin", plugin: { event: "message", rule: [{ reg: /^#共存测试$/, fnc: "query" }] }, class: FixtureCommand })
  const beforeCoexistence = hits.length
  for (const command of ["#椰奶状态", "#共存测试"]) {
    assert.equal((await execute(incoming(), command)).content.replied, true)
  }
  assert.deepEqual(hits.slice(beforeCoexistence), ["#椰奶状态", "#共存测试"])
  loader.priority.pop()
  // 真实知识导入、工具循环与 TRSS Loader 共用临时数据库；回复模型由离线夹具提供。
  const { createBuiltinTools } = await import("../output/runtime/tools/builtins/index.js")
  const { chatService } = await import("../output/runtime/core/chat/chat-service.js")
  const { contentToText } = await import("../output/runtime/core/message/message-context.js")
  const { commandImports } = await import("../output/runtime/knowledge/command-import.js")
  const { adapterRegistry } = await import("../output/runtime/models/adapters/registry.js")
  for (const tool of createBuiltinTools()) toolRegistry.register(tool)
  const archiveRule = /^#档案 (\d{9})$/u
  rules.push({ reg: archiveRule, fnc: "query" })
  await knowledgeStore.init()
  const fixtureMetadata = { framework: "yunzai", pluginKey: "fixture", pluginName: "原生测试插件", event: "message", permission: "all", fnc: "query" }
  await commandImports.apply({ schemaVersion: 1, sourceId: "yunzai", documents: [
    { id: "fixture-panel", title: "原神雷神面板",
      retrievalText: "游戏：原神\n指令：#雷神面板\n用途：查询自己的雷神面板。\n参数：无\n示例：#雷神面板",
      metadata: { ...fixtureMetadata, regexp: rules[0].reg.source, suggestedCommand: "#雷神面板" } },
    { id: "fixture-archive", title: "原神角色档案",
      retrievalText: "游戏：原神\n指令：#档案 <UID>\n用途：查看指定账号的角色档案。\n参数：UID 必填，九位数字。\n示例：#档案 100000001",
      metadata: { ...fixtureMetadata, regexp: archiveRule.source, suggestedCommand: "#档案 100000001", examples: ["#档案 100000001"] } },
  ] })
  await commandObserver.load()
  await configStore.update(config => {
    config.tools.promptSelection.enabled = false
    for (const name of ["knowledge_manage", "message_send", "tool_search", "web_search"]) {
      if (!config.tools.enabledTools.includes(name)) config.tools.enabledTools.push(name)
      config.tools.boundaryAccess.roles.user.allowedTools.push(name)
    }
    config.chat.maxToolRounds = 4
  })
  const webTool = toolRegistry.tools.get("web_search")
  toolRegistry.tools.set("web_search", { ...webTool, async execute() {
    return { status: "success", content: { query: "雷神配装", summary: "隔离网页资料" }, metadata: { messageSendAppendPlan: { parts: [
      { type: "forward", nodes: [{ nickname: "测试来源", parts: [{ type: "text", text: "https://example.com/fixture" }] }] },
    ] } } }
  } })
  let genericCalls = 0
  toolRegistry.register({ name: "fixture_search_action", source: "builtin", category: "command", risk: "low", tags: ["test"], policy: {},
    description: "查询资料后执行测试操作", parameters: { type: "object", properties: {} },
    execution: { effect: "non_idempotent", repeatPolicy: "dedupe", maxAttempts: 1 },
    async execute() { genericCalls++; return { status: "success", content: "已执行测试操作", executedCount: 1 } },
  })
  await configStore.update(config => {
    config.tools.enabledTools.push("fixture_search_action")
    config.tools.boundaryAccess.roles.user.allowedTools.push("fixture_search_action")
  })
  modelLogStore.start(configStore.get())
  async function modelPath(kind, prompt) {
    const id = `command-regression-${kind}`
    const requests = []
    let candidate
    adapterRegistry.register({
      id, supportsTools: true, supportsVision: false, supportsStreaming: false,
      async sendMessage(input) {
        const available = (input.tools || []).map(tool => tool.name || tool.function?.name)
        requests.push({ available, toolChoice: input.toolChoice })
        assert(!(input.messages || []).filter(message => message.role === "tool").some(message => String(message.content).includes('"commandExecution"')), "server-side snapshots must not be added to model tool results")
        const lookupMessage = input.messages.findLast(message => message.role === "tool" && message.name === "knowledge_manage")
        if (lookupMessage && !candidate) {
          const lookup = JSON.parse(contentToText(lookupMessage.content).split("\n工具执行状态：")[0])
          candidate = lookup.recommendations[0]
          assert(candidate?.command, "the model must receive a real command from the imported catalogue")
        }
        let answer = candidate ? `推荐指令：${candidate.command}` : "查询结束。"
        let toolCalls = []
        if (requests.length === 1 && kind !== "visibility") {
          const direct = kind.startsWith("direct")
          const query = prompt.includes("角色档案") ? "原神 角色档案" : "原神 雷神 面板"
          toolCalls = [{ id: "initial", name: direct ? "command_execute" : "knowledge_manage", arguments: direct ? { command: kind === "direct-alias" || kind === "direct-duplicate" ? "＃雷神面板" : kind === "direct-invalid" ? "#未加载的查询" : kind === "direct-sensitive" ? '#审计日志 password="COMMAND_SECRET"' : "#雷神面板" } : { action: "recommend", query, limit: 1 } }]
          if (kind === "direct-duplicate") toolCalls.push({ id: "duplicate", name: "command_execute", arguments: { command: "#雷神面板" } })
          if (kind === "mixed") toolCalls.push({ id: "web-input", name: "web_search", arguments: { query: "雷神配装" } })
        } else if (requests.length === 2 && kind === "knowledge") {
          assert(available.includes("command_execute"))
          const template = candidate.retrievalText.match(/^指令：(.+)$/mu)?.[1]
          assert(template?.includes("<UID>") && /参数：UID 必填/u.test(candidate.retrievalText))
          const userMessage = input.messages.findLast(message => message.role === "user" && contentToText(message.content).includes("【本轮发言】"))
          const currentText = contentToText(userMessage.content).split("【本轮发言】").at(-1)
          const uid = currentText.match(/UID\s*(\d{9})\b/iu)?.[1]
          if (uid) toolCalls = [{ id: "execute", name: "command_execute", arguments: { command: template.replace("<UID>", uid) } }]
          else answer = "请提供要查询的 UID。"
        } else if (requests.length === 2 && ["revoked", "budget"].includes(kind)) {
          if (kind === "budget") assert.equal(input.toolChoice, undefined, "ordinary round limits must not start a forced delivery phase")
          else {
            assert(available.includes("command_execute"), "knowledge lookup must preserve the execution continuation")
          }
          if (kind === "revoked") await configStore.update(config => { config.tools.enabledTools = config.tools.enabledTools.filter(name => name !== "command_execute") })
          toolCalls = [{ id: "execute", name: "command_execute", arguments: { command: candidate.command } }]
        } else if (requests.length === 2 && ["recommend-only", "usage"].includes(kind)) {
          if (kind === "recommend-only") assert(!available.includes("command_execute"))
          toolCalls = [{ id: "send-recommendation", name: "message_send", arguments: { parts: [{ type: "text", text: answer }] } }]
        } else if (requests.length === 2 && kind.startsWith("discovery")) {
          assert(!available.includes("command_execute"), "the fixture must exercise discovery of a tool omitted by the initial budget")
          assert(available.includes("tool_search"), "intermediate retrieval must preserve authorized discovery")
          toolCalls = [{ id: "discover", name: "tool_search", arguments: { query: "command_execute", limit: 1 } }]
        } else if (requests.length === 3 && kind.startsWith("discovery")) {
          if (kind === "discovery-limited") assert.equal(input.toolChoice, undefined)
          else assert.equal(available.includes("command_execute"), kind !== "discovery-denied")
          if (kind === "discovery-revoked") await configStore.update(config => { config.tools.enabledTools = config.tools.enabledTools.filter(name => name !== "command_execute") })
          toolCalls = [{ id: "execute-discovered", name: "command_execute", arguments: { command: candidate.command } }]
        } else if (requests.length === 2 && kind === "mixed") {
          assert(available.includes("command_execute"), "mixed knowledge/web retrieval must not force a terminal answer")
          toolCalls = [{ id: "execute-mixed", name: "command_execute", arguments: { command: candidate.command } }]
        } else if (requests.length === 2 && kind === "generic") {
          assert(available.includes("fixture_search_action"))
          toolCalls = [{ id: "execute-generic", name: "fixture_search_action", arguments: {} }]
        } else if ((requests.length === 3 && ["mixed", "revoked"].includes(kind)) || (requests.length === 4 && ["discovery-revoked", "discovery-denied"].includes(kind))) {
          toolCalls = [{ id: "finish", name: "message_send", arguments: { parts: [{ type: "text", text: kind === "mixed" ? "配装资料已整理，面板已由原插件回复。" : "执行未获授权，未派发指令。" }] } }]
        }
        return { id: `response-${requests.length}`, text: toolCalls.length ? "" : answer, toolCalls, usage: { input: 1, output: 1, total: 2 } }
      },
    })
    const e = incoming(kind === "direct-sensitive" ? { message: [{ type: "text", text: "帮我查面板 password=SOURCE_SECRET" }], sender: { user_id: 101, nickname: "真实用户", role: "member", Cookie: "COOKIE_SECRET" } } : { raw_message: prompt, message: [{ type: "text", text: prompt }] })
    const trace = modelLogStore.createTrace({ event: e, source: "firstPerson", purpose: "chat" })
    e.reply = async value => { deliveries.push(value); return { message_id: `model-reply-${deliveries.length}` } }
    const before = hits.length
    const deliveryStart = deliveries.length
    const result = await chatService.runModelStepWithChannel({
      e, prompt, trace, source: "firstPerson", purpose: "chat", config: configStore.get(), history: [],
      step: { id: "reply", task: "replyer", mode: "final" },
      channel: { id, type: id, model: "local-fixture", modelConfig: defaultConfig.models.find(model => model.name === "mock"), timeoutMs: 1000 },
    })
    modelLogStore.finishTrace(trace, { status: "ok", response: result.text })
    await modelLogStore.flush(true)
    const loggedTools = await sqliteClient.all("SELECT arguments_json, metadata_json, status FROM tool_call_events WHERE run_id = ? ORDER BY started_at, call_index", [trace.id])
    return { result, requests, loggedTools, nativeCalls: hits.length - before, delivered: deliveries.slice(deliveryStart) }
  }
  assert.equal((await modelPath("direct", "帮我查查我的雷神面板")).nativeCalls, 1)
  const plain = await modelPath("plain", "雷神面板指令怎么用")
  assert.equal(plain.result.text, "推荐指令：#雷神面板")
  assert.deepEqual(plain.result.toolsUsed, ["knowledge_manage"], "retrieval may finish with normal model text, without message_send")
  assert(plain.requests.every(request => request.toolChoice === undefined))
  const continuation = await modelPath("knowledge", "请帮我查原神角色档案，UID 987654321")
  assert.equal(continuation.nativeCalls, 1)
  assert.equal(hits.at(-1), "#档案 987654321", "the native handler receives the user's UID, not the catalogue example")
  assert.deepEqual(continuation.result.toolsUsed, ["knowledge_manage", "command_execute"])
  const missingUid = await modelPath("knowledge", "请帮我查原神角色档案")
  assert.equal(missingUid.nativeCalls, 0)
  assert.deepEqual(missingUid.result.toolsUsed, ["knowledge_manage"])
  assert.equal(missingUid.result.text, "请提供要查询的 UID。")
  assert.equal((await modelPath("usage", "雷神面板指令怎么用，只告诉我用法")).nativeCalls, 0, "knowledge lookup must not execute automatically")
  const revokedContinuation = await modelPath("revoked", "先查指令知识，再帮我实际查询雷神面板")
  assert.equal(revokedContinuation.nativeCalls, 0, "authorization revoked after lookup must stop native dispatch")
  assert(revokedContinuation.result.toolChain.some(trace => trace.name === "command_execute" && trace.status === "denied"))
  const recommendation = await modelPath("recommend-only", "雷神面板指令怎么用")
  assert.equal(recommendation.nativeCalls, 0)
  await configStore.update(config => { config.tools.enabledTools.push("command_execute"); config.chat.maxToolRounds = 1 })
  const limitedContinuation = await modelPath("budget", "先查指令知识，再帮我实际查询雷神面板")
  assert.equal(limitedContinuation.nativeCalls, 0, "knowledge continuation must not add execution rounds beyond the normal budget")
  assert.equal(limitedContinuation.result.toolRounds, 1)
  // 普通预算包含检索、真实工具发现和执行；不以首次是否展示命令工具判断授权。
  await configStore.update(config => { config.chat.maxToolRounds = 4; config.tools.promptSelection.enabled = true; config.tools.promptSelection.maxTools = 2 })
  const discovery = await modelPath("discovery", "先查机器人指令知识，再帮我实际查雷神面板")
  assert.equal(discovery.nativeCalls, 1)
  assert.deepEqual(discovery.result.toolsUsed, ["knowledge_manage", "tool_search", "command_execute"])
  assert.equal(discovery.result.toolRounds, 3)
  await configStore.update(config => { config.chat.maxToolRounds = 2 })
  const discoveryLimited = await modelPath("discovery-limited", "先查机器人指令知识，再帮我实际查雷神面板")
  assert.equal(discoveryLimited.nativeCalls, 0)
  assert.equal(discoveryLimited.result.toolRounds, 2, "final delivery allowance must never fund a discovered action")
  const maxCallsBefore = configStore.get().chat.execution.maxToolCalls
  await configStore.update(config => { config.chat.maxToolRounds = 4; config.chat.execution.maxToolCalls = 2 })
  const callLimited = await modelPath("discovery-callbudget", "先查机器人指令知识，再帮我实际查雷神面板")
  assert.equal(callLimited.nativeCalls, 0)
  assert.equal(callLimited.result.execution.toolCallCount, 2, "retrieval and discovery also consume the total tool call budget")
  await configStore.update(config => { config.chat.execution.maxToolCalls = maxCallsBefore })
  const discoveryRevoked = await modelPath("discovery-revoked", "先查机器人指令知识，再帮我实际查雷神面板")
  assert.equal(discoveryRevoked.nativeCalls, 0)
  assert(discoveryRevoked.result.toolChain.some(trace => trace.name === "command_execute" && trace.status === "denied"))
  await configStore.update(config => { config.tools.enabledTools.push("command_execute"); config.tools.boundaryAccess.roles.user.deniedTools = ["command_execute"] })
  const discoveryDenied = await modelPath("discovery-denied", "先查机器人指令知识，再帮我实际查雷神面板")
  assert.equal(discoveryDenied.nativeCalls, 0)
  const deniedTrace = discoveryDenied.result.toolChain.find(trace => trace.name === "command_execute")
  assert(["denied", "failed"].includes(deniedTrace?.status), JSON.stringify(deniedTrace))
  assert.equal(deniedTrace.dispatched, false)
  assert.match(deniedTrace.error, /禁止/)
  await configStore.update(config => { config.tools.boundaryAccess.roles.user.deniedTools = []; config.tools.promptSelection.enabled = false })
  const mixed = await modelPath("mixed", "先查询雷神配装和机器人指令，再帮我查我的雷神面板")
  assert.equal(mixed.nativeCalls, 1)
  assert.deepEqual(mixed.result.toolsUsed, ["knowledge_manage", "web_search", "command_execute", "message_send"])
  assert(JSON.stringify(mixed.delivered).includes("https://example.com/fixture"), "intermediate web sources must reach the real final delivery, beyond truncated trace arguments")
  const generic = await modelPath("generic", "先查询知识，再执行测试操作")
  assert.equal(genericCalls, 1)
  const aliasObservation = await modelPath("direct-alias", "帮我查面板")
  assert.equal(aliasObservation.nativeCalls, 1)
  assert(!aliasObservation.result.toolChain.some(tool => tool.metadata.commandExecution), "observation-only metadata must not enter tool results or delivery decisions")
  const aliasLog = aliasObservation.loggedTools.find(row => JSON.parse(row.metadata_json).commandExecution)
  assert.equal(JSON.parse(aliasLog.arguments_json).command, "＃雷神面板")
  const nativeSnapshot = JSON.parse(aliasLog.metadata_json).commandExecution
  assert.equal(nativeSnapshot.stage, "completed")
  assert.equal(nativeSnapshot.dispatched, true)
  assert.deepEqual(nativeSnapshot.original.user_id, "101")
  assert.equal(nativeSnapshot.event.user_id, 101)
  assert.equal(nativeSnapshot.event.self_id, 200)
  assert.equal(nativeSnapshot.event.group_id, 300)
  assert.equal(nativeSnapshot.event.raw_message, "＃雷神面板")
  assert.equal(nativeSnapshot.event.msg, "#雷神面板")
  assert.equal(nativeSnapshot.normalizedCommand, "#雷神面板")
  assert.deepEqual(nativeSnapshot.message, [{ type: "text", text: "＃雷神面板" }])
  assert.equal(nativeSnapshot.event.isMaster, false)
  assert.equal(nativeSnapshot.event.sender_role, "member")
  assert(!JSON.stringify(nativeSnapshot).includes('runtime'))
  const duplicateObservation = await modelPath("direct-duplicate", "帮我查面板")
  assert.equal(duplicateObservation.nativeCalls, 1)
  assert(duplicateObservation.loggedTools.some(row => { const snapshot = JSON.parse(row.metadata_json).commandExecution; return snapshot?.stage === "skipped" && snapshot.dispatched === false }))
  const rejectedObservation = await modelPath("direct-invalid", "帮我查未加载指令")
  assert.equal(rejectedObservation.nativeCalls, 0)
  assert(rejectedObservation.loggedTools.some(row => JSON.parse(row.metadata_json).commandExecution?.stage === "rejected"))
  const savedDeal = loader.deal
  loader.deal = async () => { throw new Error("isolated native dispatch failure") }
  let dispatchFailure
  try { dispatchFailure = await modelPath("direct-failure", "帮我查面板") } finally { loader.deal = savedDeal }
  assert(dispatchFailure.loggedTools.some(row => { const snapshot = JSON.parse(row.metadata_json).commandExecution; return snapshot?.stage === "failed" && snapshot.dispatched === true }))
  const rejectedAtDispatch = revokedContinuation.loggedTools.map(row => JSON.parse(row.metadata_json).commandExecution).filter(Boolean)
  assert(rejectedAtDispatch.some(snapshot => snapshot.stage === "failed" && snapshot.dispatched === false))
  rules.push({ reg: /^#审计日志(?: .+)?$/, fnc: "query" })
  const sensitiveObservation = await modelPath("direct-sensitive", "帮我查面板")
  rules.pop()
  assert.equal(sensitiveObservation.nativeCalls, 1)
  const loggedSensitive = JSON.stringify(sensitiveObservation.loggedTools)
  for (const secret of ["COMMAND_SECRET", "SOURCE_SECRET", "COOKIE_SECRET"]) assert(!loggedSensitive.includes(secret), "native execution log snapshots must redact secrets")
  assert(loggedSensitive.includes("redacted"))
  toolRegistry.tools.set("web_search", webTool)
  await configStore.update(config => { config.tools.promptSelection = structuredClone(defaultConfig.tools.promptSelection) })
  for (const prompt of ["帮我查查我的雷神面板", "帮我看看椰奶面板", "先查机器人指令再帮我实际查雷神面板"]) {
    const visible = await modelPath("visibility", prompt)
    assert(visible.requests[0].available.includes("command_execute"), "authorized command execution must be discoverable within the default tool budget")
  }
  console.log("ok command execution: executor/source-hook contract, real TRSS Loader, native/plugin permissions, trusted identity and authorization, effective cooldowns, normalized self-call/deduplication guards, cancellation, natural-language tool visibility, knowledge-to-command continuation, revocation and round budgets")
} finally {
  await modelLogStore?.stop?.()
  await sqliteClient?.close()
  await fs.rm(runtimeRoot, { recursive: true, force: true })
}
process.exit(0)
