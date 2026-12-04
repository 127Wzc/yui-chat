import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const root = await fs.mkdtemp(path.join(os.tmpdir(), "yui-command-game-"))
process.env.YUI_CHAT_RUNTIME_ROOT = root
global.logger = { info(){}, warn(){}, error(){}, debug(){} }
const originalFetch = global.fetch
let networkCalls = 0, sqliteClient, jobs, logs
global.fetch = async () => { networkCalls++; throw Error("game regression must not request external services") }
try {
  const { resolveCommandGame, commandGameText, commandMatchesGame } = await import("../output/runtime/knowledge/command-game.js")
  const { requestActionText } = await import("../output/runtime/knowledge/command-request.js")
  assert(!requestActionText("看看我导入的抽卡记录").positive.includes("导入"), "completed import is a modifier of the records being viewed")
  assert(requestActionText("查看抽卡记录导入方法").positive.includes("导入方法"), "actual import instructions retain their intent")
  for (const [query, game] of [["本月原石收入", "genshin"], ["星琼收入", "starrail"], ["菲林收入", "zzz"], ["铭文出装", "honor"], ["喵呜快报", "nte"], ["声骸权重", "waves"], ["YH抽卡记录", "nte"], ["ww抽卡记录", "waves"]]) assert.deepEqual(resolveCommandGame(query).games, [game], query)
  assert.deepEqual(resolveCommandGame("星铁原石收入", "原神札记").games, ["starrail"], "explicit game outranks a compatibility alias and previous topic")
  assert.deepEqual(resolveCommandGame("抽卡记录", "明确承接鸣潮话题").games, ["waves"])
  assert.deepEqual(resolveCommandGame("抽卡记录", "上文在查原石收入").games, ["genshin"])
  assert.deepEqual(resolveCommandGame("NTEUID体力").games, ["nte"])
  assert.deepEqual(resolveCommandGame("nte幻塔签到历史").games, ["huanta"], "technical prefix does not replace the instruction's explicit game")
  assert(!commandMatchesGame({ pluginKey: "NTEUID", title: "NTE幻塔签到日历" }, resolveCommandGame("异环签到日历")))
  assert(commandMatchesGame({ pluginKey: "NTEUID", title: "NTE幻塔签到日历" }, resolveCommandGame("幻塔签到日历")))
  assert(!resolveCommandGame("rc抽卡记录", "", [{ prefixes: ["rc"] }]).needsClarification, "unlisted games retain their collected command prefixes")
  assert(resolveCommandGame("抽卡记录").needsClarification)
  assert(resolveCommandGame("nte 鸣潮 抽卡记录").needsClarification, "a collected prefix cannot hide conflicting game names")
  assert(resolveCommandGame("不是原神，抽卡记录", "上文在查原神").needsClarification, "an excluded game cannot re-enter through old context")
  assert.deepEqual(resolveCommandGame("不是 NTE，是鸣潮，抽卡记录").games, ["waves"])
  assert(resolveCommandGame("抽卡记录", "有人聊原神，也有人聊星铁，未确认话题").needsClarification)
  assert.deepEqual(resolveCommandGame("原神和星铁抽卡记录分别怎么查").games, ["genshin", "starrail"])
  assert(!resolveCommandGame("原神和星铁抽卡记录分别怎么查").needsClarification)
  assert.deepEqual(resolveCommandGame("不是原神，是星铁，查看本月星琼收入").games, ["starrail"])
  assert(!resolveCommandGame("#喵喵抽卡记录").needsClarification, "a complete command is not an ambiguous natural-language request")
  assert.deepEqual(resolveCommandGame("worldwide ntetool 字段").games, [], "Latin fragments do not establish game scope")
  assert.deepEqual(resolveCommandGame("Yui我的记忆", "上文查询原神").games, [], "unrelated requests do not inherit a game")
  assert.equal(commandGameText("YH抽卡记录 ww菜单 SR面板 ZZZ体力"), "异环 抽卡记录 鸣潮 菜单 星铁 面板 绝区零 体力")
  assert(commandMatchesGame({ pluginKey: "genshin", title: "原神与星铁体力查询" }, resolveCommandGame("星铁体力")))
  assert(!commandMatchesGame({ pluginKey: "genshin", title: "绝区零体力查询" }, resolveCommandGame("原神体力")))

  const { configStore } = await import("../output/runtime/config/store.js")
  ;({ sqliteClient } = await import("../output/runtime/core/storage/sqlite/client.js"))
  const { knowledgeStore } = await import("../output/runtime/knowledge/store.js")
  const { commandImports } = await import("../output/runtime/knowledge/command-import.js")
  const { buildCommandDoc, boundedCommandMatch } = await import("../output/runtime/knowledge/command-document-builder.js")
  const { recommendCommandHybrid } = await import("../output/runtime/knowledge/command-hybrid-retrieval.js")
  const { findCommandMatches } = await import("../output/runtime/knowledge/command-query-service.js")
  ;({ knowledgeIndexJobs: jobs } = await import("../output/runtime/knowledge/index-jobs.js"))
  ;({ modelLogStore: logs } = await import("../output/runtime/core/observability/model-log.js"))
  await configStore.load()
  await configStore.update(c => { c.logging.enabled = false; c.logging.langfuse.enabled = false; c.knowledge.commandRetrieval.mode = "lexical"; c.knowledge.retrieval.rerankEnabled = false })
  jobs.stop(); jobs.scheduleAvailable = () => {}
  await knowledgeStore.init()
  for (const file of ["commands-prepared.json", "gscore-commands-prepared.json", "astrbot-commands-prepared.json"]) {
    const bundle = JSON.parse(await fs.readFile(new URL(`../resources/command-examples/${file}`, import.meta.url), "utf8"))
    await commandImports.apply({ ...bundle, complete: false })
  }
  const commands = (await commandImports.list()).map(row => {
    const c = { ...row.metadata, id: row.id, sourceId: row.sourceId, framework: row.sourceId, title: row.title, retrievalText: row.retrievalText, imported: true, enabled: row.enabled }
    return { ...buildCommandDoc(c), ...c }
  })
  assert.equal(commands.length, 1890)
  const observer = { searchableCommands: () => commands }
  const event = { isMaster: true, isGroup: true, user_id: "game-regression", group_id: "game-regression" }
  const seed = JSON.parse(await fs.readFile(new URL("../resources/benchmarks/command-retrieval-current.json", import.meta.url), "utf8"))
  const targets = new Map(seed.targets.map(target => [target.id, target]))
  const cases = seed.cases.filter(c => c.id.startsWith("game-"))
  assert.equal(cases.length, 18)
  for (const c of cases) {
    const result = await recommendCommandHybrid(observer, c.query, { event, framework: c.context.framework, gameContext: c.context.gameContext, limit: seed.k })
    assert.equal(result.query, c.query, "original user query is retained alongside the search projection")
    if (c.kind === "ambiguous") {
      assert.equal(result.count, 0, c.id)
      assert(result.clarification, c.id)
      assert.equal(result.retrieval.relevancePolicy, "game-clarification")
    } else if (c.kind === "positive") {
      const accepted = c.expected.relevantGroups.flat().map(id => targets.get(id))
      const matches = result.results.some(row => accepted.some(t => t.selector.commandId
        ? t.selector.framework === row.sourceId && t.selector.commandId === row.id
        : row.sourceId === "yunzai" && t.selector.pluginKey === row.pluginKey && t.selector.fnc === row.fnc && boundedCommandMatch(row.regexp, t.example, false, row.regexpFlags)))
      assert(matches, `${c.id}: ${JSON.stringify({ scope: result.gameScope, results: result.results.map(r => ({ id: r.id, title: r.title, command: r.suggestedCommand })), lexical: findCommandMatches(commands,c.query,{gameContext:c.context.gameContext,limit:100}).slice(0,12).map(r=>({title:r.title,relevance:r.lexicalRelevance})) })}`)
      assert(!result.clarification, c.id)
    } else assert.deepEqual(result.gameScope.games, ["genshin", "starrail"], "multi-game comparison does not choose an arbitrary game")
    assert(result.results.every(row => commandMatchesGame(row, result.gameScope)), c.id)
  }
  const unbound = await recommendCommandHybrid(observer, "抽卡记录怎么看", { event: { ...event, groupWindow: "其他群友刚提及原神" } })
  assert(unbound.clarification, "raw group events do not establish a confirmed continuation")
  const afterAnotherGame = await recommendCommandHybrid(observer, "抽卡记录怎么看", { event })
  assert(afterAnotherGame.clarification, "previous calls do not persist a player game label")
  assert.equal(networkCalls, 0)
  console.log("ok command game: six sampled games, explicit names/clues/confirmed context, exclusions/multiple games, no group or persistent guessing, 18 current-bank cases over 1890 commands, no external calls")
} finally {
  global.fetch = originalFetch
  await jobs?.waitForIdle?.()
  await logs?.stop?.({ flush: false })
  await sqliteClient?.close?.()
  await fs.rm(root, { recursive: true, force: true })
}
