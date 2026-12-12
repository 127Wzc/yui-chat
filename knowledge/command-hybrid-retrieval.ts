import { commandAvailability, readCommandAvailability } from "./command-availability.js"
import { configStore } from "../config/store.js"
import { knowledgeRepository } from "./repository.js"
import { resolveKnowledgeResultLimit, searchKnowledgeDetailed, type KnowledgeResult } from "./document-retrieval.js"
import { assertKnowledgeAccess } from "./access.js"
import { rerankKnowledge } from "./retrieval-rerank.js"
import { buildCommandRecommendationResult, buildPluginHelpRecommendations, withPluginHelp, findCommandMatches, selectRelevantCommandCandidates } from "./command-query-service.js"
import { commandFramework, resolveCommandQueryFramework } from "./command-framework.js"
import { commandPrefixes } from "../core/message/command-prefixes.js"
import { orderEquivalentCommandMatches, collapseEquivalentCommandMatches } from "./command-document-builder.js"
import { isSendableCommand } from "./command-retrieval-text.js"
import { resolveCommandGame, commandMatchesGame, hasGameCatalogue } from "./command-game.js"

type UnknownRecord = Record<string, unknown>

interface HybridOptions extends UnknownRecord {
  limit?: unknown
  lexicalLimit?: unknown
  signal?: AbortSignal
}

interface CommandObserverLike {
  searchableCommands(): UnknownRecord[]
}

interface FusedEntry {
  item: UnknownRecord
  score: number
  methods: Set<string>
}

const BUILTIN_COMMANDS_ID = "builtin-commands"

function record(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : {}
}

function text(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "")
}

function numberValue(value: unknown, fallback = 0): number {
  const result = Number(value)
  return Number.isFinite(result) ? result : fallback
}

/**
 * 指令混合召回：并发全文与向量任务，精确匹配补充词法路，再经 RRF、可选重排和冲突排序。
 * 向量不可用或配置不完整时返回纯关键词结果，不把 embedding 故障传播到聊天入口。
 */
export async function recommendCommandHybrid(observer: CommandObserverLike, query: unknown, opts: HybridOptions = {}): Promise<UnknownRecord> {
  opts.signal?.throwIfAborted()
  const event = record(opts.event)
  if (opts.event) await assertKnowledgeAccess(event, [BUILTIN_COMMANDS_ID])
  const limit = resolveKnowledgeResultLimit(opts.limit)
  const config = record(configStore.get())
  const knowledge = record(config.knowledge)
  const strategy = record(knowledge.commandRetrieval)
  const base = await knowledgeRepository.getBase(BUILTIN_COMMANDS_ID)
  const mode = text(strategy.mode || "hybrid").toLowerCase()
  const baseConfig = record(base?.config)
  const modelName = text(baseConfig.embeddingModel)
  const dimensions = numberValue(baseConfig.dimensions, 0)
  const commands = new Map(observer.searchableCommands().map(item => [text(item.id), item]))
  const framework = resolveCommandQueryFramework(query, opts.framework)
  const catalogue = [...commands.values()].filter(command => !framework || (commandFramework(command.sourceId) || command.framework) === framework)
  const gameScope = resolveCommandGame(query, opts.gameContext, catalogue)
  if (gameScope.needsClarification && hasGameCatalogue(catalogue)) return { query: text(query), count: 0, results: [], pluginHelp: [], gameScope, clarification: gameScope.clarification, summary: gameScope.clarification,
    retrieval: { mode, configuredMode: mode, vectorAvailable: false, rerank: "disabled", relevancePolicy: "game-clarification", candidates: 0, filtered: 0, fallbackReasons: [] } }
  const searchQuery = gameScope.searchQuery
  const evidence = catalogue.filter(command => commandMatchesGame(command, gameScope))
  const candidateLimit = Math.max(limit, Math.min(100, numberValue(opts.lexicalLimit, 30)))
  const searchEvent = opts.event ? event : { isMaster: true, isGroup: false, user_id: "command-retrieval" }
  // 向量任务先启动；等待 embedding 的同时执行全文与本地精确匹配。
  const vectorPromise = mode !== "lexical" && modelName && dimensions && commands.size
    ? searchKnowledgeDetailed(searchEvent, query, { knowledgeBaseIds: [BUILTIN_COMMANDS_ID], useVector: true, vectorOnly: true, rerank: false, prioritizeCommands: false, signal: opts.signal, sendableCommandsOnly: true, framework, gameContext: opts.gameContext,
      vectorCandidateLimit: numberValue(strategy.vectorCandidateLimit || record(knowledge.retrieval).vectorCandidateLimit, 30), limit: 30 })
    : Promise.resolve(null)
  const lexicalPromise = (async () => {
    // 此处只召回，合并所有路径后统一执行一次语义筛选。
    const localRows = findCommandMatches(evidence, query, { ...opts, framework, commandPrefixes: commandPrefixes(configStore.get()), minRelevance: record(knowledge.retrieval).minRelevance, prioritizeCommands: false, limit: candidateLimit })
      .map(command => buildCommandRecommendationResult(command, query, { gameContext: opts.gameContext }))
    let indexed: UnknownRecord[] = []
    let fallback = ""
    try {
      const searched = await searchKnowledgeDetailed(searchEvent, query, { knowledgeBaseIds: [BUILTIN_COMMANDS_ID], useVector: false, rerank: false, prioritizeCommands: false, candidateLimit, limit: 30, sendableCommandsOnly: true, framework, gameContext: opts.gameContext, signal: opts.signal })
      indexed = searched.results.flatMap(item => {
        const command = commands.get(text(item.commandId || item.metadata.commandId))
        return command && isSendableCommand(command) ? [{ ...buildCommandRecommendationResult(command, query, { score: item.lexicalRelevance || 0, reason: "全文匹配指令说明与示例", gameContext: opts.gameContext }), lexicalRelevance: item.lexicalRelevance, exactCommandMatch: item.exactCommandMatch }] : []
      })
      fallback = searched.retrieval.fallbackReasons?.join(";") || ""
    } catch { fallback = "fts_search_failed" }
    const combined = [...localRows.filter(item => item.exactCommandMatch), ...indexed, ...localRows]
    const results = [...new Map(combined.map(item => [text(item.id), item])).values()]
      .sort((a, b) => Number(Boolean(b.exactCommandMatch)) - Number(Boolean(a.exactCommandMatch)) || numberValue(b.lexicalRelevance) - numberValue(a.lexicalRelevance) || numberValue(b.lexicalScore) - numberValue(a.lexicalScore))
      .slice(0, candidateLimit)
    return { results, fallback }
  })()
  const [lexicalSettled, vectorSettled] = await Promise.allSettled([lexicalPromise, vectorPromise])
  opts.signal?.throwIfAborted()
  const lexical = lexicalSettled.status === "fulfilled" ? lexicalSettled.value : { query, results: [], fallback: "keyword_search_failed" }

  const finish = async (candidates: UnknownRecord[], retrieval: UnknownRecord): Promise<UnknownRecord> => {
    const state = await readCommandAvailability()
    const consistent = selectRelevantCommandCandidates(candidates.filter(item => commandMatchesGame(item, gameScope)), searchQuery, evidence, numberValue(record(knowledge.retrieval).minRelevance, 0.55)).results
    const exactFirst = [...consistent.filter(item => item.exactCommandMatch), ...consistent.filter(item => !item.exactCommandMatch)]
    const matches = collapseEquivalentCommandMatches(orderEquivalentCommandMatches(exactFirst.filter(item => commandAvailability(text(item.id), text(item.sourceId || "yunzai"), item, state).enabled))).slice(0, limit)
    const pluginHelp = buildPluginHelpRecommendations(evidence.filter(item => commandAvailability(text(item.id), text(item.sourceId || item.framework || "yunzai"), item, state).enabled), matches, query)
    const results = withPluginHelp(matches, pluginHelp)
    return { query: text(query), generatedAt: new Date().toISOString(), count: results.length, results, pluginHelp, gameScope,
      knowledgeBase: { id: BUILTIN_COMMANDS_ID, name: base?.name || "内置指令知识库", description: base?.description || "", fieldDescription: baseConfig.fieldDescription || "" },
      summary: results.length ? results.map((item, index) => `${index + 1}. ${text(record(item.recommendation).command || item.suggestedCommand)}：${text(record(item.recommendation).reason || item.reason || "匹配指令知识库")}`).join("\n") : retrieval.relevancePolicy === "best-match-unverified" ? "匹配的指令示例待核实，暂不推荐其他功能代替。" : retrieval.relevancePolicy === "ambiguous-request" ? "请求包含否定条件，暂不推荐可能相反的操作。" : "没有找到匹配的指令。",
      retrieval: { candidates: candidates.length, ...retrieval, fallbackReasons: [...(Array.isArray(retrieval.fallbackReasons) ? retrieval.fallbackReasons : []), ...(retrieval.relevancePolicy === "best-match-unverified" ? ["best_match_unverified"] : [])], configuredMode: mode, commandOrdering: "relevance-with-command-priority" },
    }
  }
  const rerankRelevant = async (candidates: UnknownRecord[]): Promise<{ results: UnknownRecord[]; state: string; policy: string; filtered: number }> => {
    const state = await readCommandAvailability()
    const enabled = (item: UnknownRecord): boolean => commandAvailability(text(item.id), text(item.sourceId || "yunzai"), item, state).enabled
    const available = collapseEquivalentCommandMatches(orderEquivalentCommandMatches(candidates.filter(enabled)))
    const selected = selectRelevantCommandCandidates(available.filter(item => commandMatchesGame(item, gameScope)), searchQuery, evidence.filter(enabled), numberValue(record(knowledge.retrieval).minRelevance, 0.55))
    const reranked = await rerankKnowledge(event, searchQuery, selected.results.map(item => ({ ...item, id: text(item.id), title: text(item.title || item.suggestedCommand), content: text(item.retrievalText || item.description) + (item.retrievalText ? "" : "\n" + text(item.body)), score: numberValue(item.fusionScore), knowledgeBaseId: BUILTIN_COMMANDS_ID, fieldDescription: text(baseConfig.fieldDescription) })), record(knowledge.retrieval), opts.signal)
    const validated = ["applied", "cached"].includes(reranked.state)
    const exact = selected.results.filter(item => item.exactCommandMatch)
    const results = [...exact, ...reranked.results.filter(item => !exact.some(match => match.id === item.id))]
    return { results, state: reranked.state, policy: selected.policy === "hybrid-candidates" && validated ? "rerank-validated" : selected.policy, filtered: candidates.length - results.length }
  }
  const localResult = async (reason?: string): Promise<UnknownRecord> => {
    const candidates: UnknownRecord[] = ((Array.isArray(lexical.results) ? lexical.results : []) as UnknownRecord[]).map((item, index) => ({ ...item, retrievalMethod: "keyword", fusionScore: 1 / (60 + index + 1) }))
    const reranked = await rerankRelevant(candidates)
    return finish(reranked.results, { mode: "lexical", model: modelName, vectorAvailable: false, fallbackReasons: [reason, lexical.fallback].filter(Boolean), rerank: reranked.state, relevancePolicy: reranked.policy, relevanceFiltered: reranked.filtered, filtered: reranked.filtered })
  }
  if (mode === "lexical" || !modelName || !dimensions || !commands.size) return localResult(mode === "lexical" ? undefined : "embedding_not_configured")

  if (vectorSettled.status === "rejected") return localResult("vector_search_failed")
  const searched = vectorSettled.value
  const vectorResults: KnowledgeResult[] = searched?.results || []
  const vectorState: UnknownRecord = (searched ? { ...searched.retrieval } : null) || { vectorAvailable: false, fallbackReasons: [] }
  if (lexical.fallback) vectorState.fallbackReasons = [...(Array.isArray(vectorState.fallbackReasons) ? vectorState.fallbackReasons : []), lexical.fallback]
  const fused = new Map<string, FusedEntry>()
  const lexicalWeight = numberValue(strategy.lexicalWeight, 1)
  const vectorWeight = numberValue(strategy.vectorWeight, 0.65)
  const lexicalResults = Array.isArray(lexical.results) ? lexical.results.filter(item => item && typeof item === "object" && !Array.isArray(item)) as UnknownRecord[] : []
  for (const [rank, item] of lexicalResults.entries()) {
    if (lexicalWeight <= 0) break
    const itemId = text(item.id)
    if (!itemId) continue
    const current = fused.get(itemId) || { item, score: 0, methods: new Set<string>() }
    current.score += lexicalWeight / (60 + rank + 1)
    current.methods.add("keyword")
    current.item = { ...current.item, retrievalMethod: "keyword" }
    fused.set(itemId, current)
  }
  const seenCommands = new Set<string>()
  for (const [rank, item] of vectorResults.entries()) {
    if (vectorWeight <= 0) break
    const commandId = text(item.commandId || item.metadata.commandId)
    const command = commands.get(commandId)
    if (!command || !isSendableCommand(command) || seenCommands.has(commandId)) continue
    seenCommands.add(commandId)
    const current = fused.get(commandId) || {
      item: buildCommandRecommendationResult(command, query, {
        score: Math.max(1, numberValue(item.score, 0) * 10),
        reason: "语义匹配指令说明与示例",
        gameContext: opts.gameContext,
      }),
      score: 0,
      methods: new Set<string>(),
    }
    current.score += vectorWeight / (60 + rank + 1)
    current.methods.add("vector")
    current.item = {
      ...current.item,
      retrievalMethod: [...current.methods].join("+") || "vector",
      retrievalScore: numberValue(item.score, 0),
      vectorSimilarity: item.vectorSimilarity,
      distance: item.distance,
      distanceMetric: item.distanceMetric,
      reason: text(current.item.reason) || "语义匹配指令说明与示例",
    }
    fused.set(commandId, current)
  }
  const candidates: UnknownRecord[] = [...fused.values()]
    .sort((a, b) => Number(Boolean(b.item.exactCommandMatch)) - Number(Boolean(a.item.exactCommandMatch)) || b.score - a.score)
    .map(({ item, score }) => ({ ...item, fusionScore: score }))
  const reranked = await rerankRelevant(candidates)
  return finish(reranked.results, { ...vectorState, mode: vectorState.vectorAvailable ? "hybrid" : "lexical", model: modelName, vectorAvailable: Boolean(vectorState.vectorAvailable), vectorResults: vectorResults.length, rerank: reranked.state, relevancePolicy: reranked.policy, relevanceFiltered: reranked.filtered, filtered: numberValue(vectorState.filtered) + reranked.filtered })
}
