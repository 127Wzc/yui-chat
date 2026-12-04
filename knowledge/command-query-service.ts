import { actionWords, negatedRequest, actionEvidence, requestActionText, commandMonth, type ActionEvidence } from "./command-request.js"
import { commandFramework, mentionedCommandFrameworks, resolveCommandQueryFramework } from "./command-framework.js"
import { commandLexicalText, commandQueryTerms, commandObjectTerms, commandQueryText, commandTermCoverage, commandTermWeights } from "./command-query-text.js"
import { commandRetrievalValues, isSendableCommand } from "./command-retrieval-text.js"
import { evaluateCommandCompleteness, type CommandCompleteness } from "./command-completeness.js"
import { commandHead } from "../core/message/command-prefixes.js"
import { resolveCommandGame, commandMatchesGame, commandGameTerms, hasGameCatalogue } from "./command-game.js"
import {
  normalizeSearchQuery,
  preferredCommandText,
  safeText,
  tokenize,
  commandPriorityMetadata,
  orderEquivalentCommandMatches,
  collapseEquivalentCommandMatches,
  buildCommandRetrievalText,
  boundedCommandMatch,
} from "./command-document-builder.js"

type UnknownRecord = Record<string, unknown>
type Command = UnknownRecord
type CountMap = Record<string, number>

interface QueryOptions extends UnknownRecord {
  limit?: unknown
  commandPrefixes?: unknown
  usageCounts?: unknown
  score?: unknown
  reason?: unknown
  matchedTokens?: unknown
  stats?: unknown
  observer?: unknown
  prioritizeCommands?: boolean
  minRelevance?: unknown
  capture?: unknown
}

interface QualityRow extends Command, CommandCompleteness {
  issues: string[]
  qualityScore: number
  usageCount: number
  completenessStatus: "complete" | "incomplete" | "needs-review"
}

export { COMMAND_COMPLETENESS_ISSUE_LABELS } from "./command-completeness.js"

interface PluginQualitySummary {
  pluginName: string
  commands: number
  issueCommands: number
  issues: CountMap
}

function record(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : {}
}

function records(value: unknown): UnknownRecord[] {
  return Array.isArray(value) ? value.filter(item => item && typeof item === "object" && !Array.isArray(item)) as UnknownRecord[] : []
}

function values(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function strings(value: unknown): string[] {
  return values(value).map(item => safeText(item)).filter(Boolean)
}

function text(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "")
}

function numberValue(value: unknown, fallback = 0): number {
  const result = Number(value)
  return Number.isFinite(result) ? result : fallback
}

function commandGuide(command: Command): UnknownRecord {
  return record(command.usageGuide)
}

function commandHeads(command: Command): string[] {
  return strings(command.commandHeads || commandGuide(command).heads)
}

function commandIntents(command: Command): string[] {
  return strings(command.intentHints || commandGuide(command).intents)
}

function commandParameters(command: Command): UnknownRecord[] {
  return records(command.parameterHints || commandGuide(command).parameters)
}

function commandExamples(command: Command): string[] {
  return strings(command.examples)
}

function executableCommandText(command: Command): string {
  // 外部框架的已导入示例已经过采集校验，不能再用 Yunzai 的前缀形态丢弃。
  return command.imported && commandFramework(command.sourceId) && isSendableCommand(command)
    ? text(command.suggestedCommand).trim() : preferredCommandText(command)
}

function countBy(items: readonly Command[], pick: (item: Command) => unknown): CountMap {
  const counts: CountMap = {}
  for (const item of items) {
    const key = text(pick(item)) || "unknown"
    counts[key] = (counts[key] || 0) + 1
  }
  return counts
}

function countValues(items: readonly unknown[]): CountMap {
  const counts: CountMap = {}
  for (const item of items) {
    const key = text(item) || "unknown"
    counts[key] = (counts[key] || 0) + 1
  }
  return counts
}

function topCounts(counts: CountMap = {}, limit = 12): Array<{ key: string; count: number }> {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([key, count]) => ({ key, count }))
}

function commandSection(command: Command): { key: string; label: string; rank: number } {
  const textValue = safeText([
    command.pluginKey,
    command.pluginName,
    command.description,
    command.summary,
    command.fnc,
    command.suggestedCommand,
    command.example,
    ...commandExamples(command),
    ...commandHeads(command),
    ...commandIntents(command),
  ].map(text).join(" ")).toLowerCase()
  const hasAny = (words: readonly string[]) => words.some(word => textValue.includes(word.toLowerCase()))
  if (hasAny(["#yui", "#yuichat", "#yuihelp", "yui chat", "ai面板", "人格", "mcp", "skill", "渲染", "工具调用", "对话", "智能体", "openai", "claude", "gemini"])) {
    return { key: "ai", label: "AI 相关", rank: 0 }
  }
  if (hasAny(["体力", "原神", "绝区零", "星铁", "米游社", "角色", "深渊", "uid", "绑定", "cookie", "攻略", "抽卡", "签到", "战绩"])) {
    return { key: "game", label: "游戏查询与绑定", rank: 1 }
  }
  if (hasAny(["群管", "禁言", "撤回", "踢", "审批", "权限", "设置主人", "管理员", "白名单", "黑名单"])) {
    return { key: "group-admin", label: "群管与配置", rank: 2 }
  }
  if (hasAny(["戳一戳", "戳", "表情", "meme", "互动", "娱乐", "随机", "poke"])) {
    return { key: "other-fun", label: "其他互动", rank: 9 }
  }
  return { key: "other", label: "其他功能", rank: 8 }
}

function commandView(command: Command): Command {
  const section = commandSection(command)
  return {
    id: command.id,
    sourceId: command.sourceId,
    framework: commandFramework(command.sourceId) || command.framework,
    pluginKey: command.pluginKey,
    pluginName: command.pluginName,
    description: command.description,
    summary: command.summary,
    fnc: command.fnc,
    registrationKey: command.registrationKey,
    area: command.area,
    servicePermissionLevel: command.servicePermissionLevel,
    pluginPermissionLevel: command.pluginPermissionLevel,
    pluginArea: command.pluginArea,
    triggerType: command.triggerType,
    regexp: command.regexp,
    regexpFlags: command.regexpFlags || "",
    suggestedCommand: command.suggestedCommand,
    examples: commandExamples(command),
    commandHeads: commandHeads(command),
    intentHints: commandIntents(command),
    parameterHints: commandParameters(command),
    usageGuide: command.usageGuide,
    permission: command.permission,
    event: command.event,
    ...commandPriorityMetadata(command),
    origin: command.origin,
    runtimeMetadata: command.runtimeMetadata,
    sourceRuleKey: command.sourceRuleKey,
    sourceStatus: command.sourceStatus,
    needsReview: command.needsReview,
    dynamic: Boolean(command.dynamic || command.pluginKey === "observed"),
    manual: Boolean(command.manual || command.pluginKey === "manual"),
    observed: command.observed,
    usageCount: numberValue(command.usageCount, 0),
    sectionKey: section.key,
    sectionLabel: section.label,
    sectionRank: section.rank,
    updatedAt: command.updatedAt,
  }
}

function confidenceForCommand(command: Command): "manual" | "observed" | "high" | "medium" | "low" {
  const score = numberValue(command.score, 0)
  if (command.manual || command.pluginKey === "manual") return "manual"
  if (command.dynamic || command.pluginKey === "observed") return "observed"
  if (score >= 24 || numberValue(command.usageCount, 0) >= 3) return "high"
  if (score >= 10 || values(command.matchedTokens).length || commandHeads(command).length) return "medium"
  return "low"
}

function nextStepsForCommand(command: Command): string[] {
  const steps: string[] = []
  const suggested = text(command.suggestedCommand || command.example)
  const parameters = commandParameters(command)
  if (suggested) steps.push(`可先尝试：${suggested}`)
  if (parameters.length) steps.push(`补齐参数：${parameters.map(item => text(item.name)).join("、")}`)
  if (command.permission && command.permission !== "all") steps.push(`注意权限：${text(command.permission)}`)
  if (command.dynamic || command.pluginKey === "observed") steps.push("这是动态观察到的指令，建议管理员补充静态说明。")
  return steps.slice(0, 5)
}

function explainCommandRecommendation(command: Command, query: unknown = ""): Command {
  const executableCommand = executableCommandText(command)
  const matchedSignals = [
    ...values(command.matchedTokens).map(token => `关键词 ${text(token)}`),
    ...commandIntents(command).slice(0, 3).map(intent => `意图 ${intent}`),
    ...commandHeads(command).slice(0, 3).map(head => `触发头 ${head}`),
  ]
  if (command.usageCount) matchedSignals.push(`近期触发 ${text(command.usageCount)} 次`)
  const reason = text(command.reason) || (matchedSignals.length ? `匹配${matchedSignals.slice(0, 3).join("、")}` : "匹配插件规则或帮助文档")
  return {
    query: safeText(query),
    command: executableCommand,
    reason,
    confidence: confidenceForCommand(command),
    score: numberValue(command.score, 0),
    matchedSignals: [...new Set(matchedSignals)].slice(0, 10),
    nextSteps: nextStepsForCommand(command),
    parameterHints: commandParameters(command),
    examples: commandExamples(command).length ? commandExamples(command) : strings([command.example]),
  }
}

export function buildCommandRecommendationResult(command: Command = {}, query: unknown = "", opts: QueryOptions = {}): Command {
  const score = numberValue(opts.score ?? command.score, 0)
  const reason = text(opts.reason || command.reason).trim()
  const matchedTokens = values(opts.matchedTokens || command.matchedTokens)
  const game = resolveCommandGame(query, opts.gameContext)
  const requested = actionEvidence(requestActionText(text(query)).positive)
  // 共用入口只选择已收录且游戏一致的示例；不由游戏名拼接命令。
  const gameExample = !command.exactCommandMatch && !commandExamples(command).includes(text(query).trim()) && game.games.length === 1 ? commandExamples(command).find(example => {
    const scope = resolveCommandGame(example)
    const action = actionEvidence(example)
    return scope.games.length === 1 && scope.games[0] === game.games[0] && (!requested || !action || requested.action === action.action && requested.force === action.force && requested.all === action.all)
  }) : undefined
  let example = gameExample || command.suggestedCommand || command.example || preferredCommandText(command)
  const now = opts.now instanceof Date ? opts.now : new Date()
  const period = commandMonth(text(query), now)
  // 年/月仅替换已收录日期示例中的同名槽位，并重新核验原始规则；不改动源示例。
  if (period && /收入|收支|原石|星琼|菲林|札记|月历|月报/u.test(text(query)) && !command.exactCommandMatch && !commandExamples(command).includes(text(query).trim())) {
    const samePeriod = (value: string): boolean => {
      const month = commandMonth(value, now)
      return Boolean(month && month.month === period.month && (!/\d{4}年|上个?月|下个?月|本月|这个月/u.test(value) || month.year === period.year))
    }
    const sameGame = (value: string): boolean => !game.games.length || commandMatchesGame({ title: value }, game)
    const examples = commandExamples(command).filter(sameGame)
    const current = commandMonth("本月", now)!
    const defaultCurrent = period.year === current.year && period.month === current.month && /默认本月/u.test(text(command.retrievalText)) && !commandMonth(text(example), now)
    const dated = examples.find(value => samePeriod(value)) || examples.map(value => value
      .replace(/\d{4}年/u, `${period.year}年`).replace(/(?<!\d)\d{1,2}月/u, `${period.month}月`))
      .find(value => samePeriod(value) && command.regexp && boundedCommandMatch(command.regexp, value, true, text(command.regexpFlags)))
    if (!defaultCurrent && dated) example = dated
  }
  const item: Command = {
    ...command,
    // 整理后的逐指令用途比采集时的插件级 description 更具体；不改写采集原文。
    description: text(command.retrievalText).match(/^\s*用途[：:][ \t]*(.+)$/mu)?.[1].trim() || command.description,
    score,
    reason,
    matchedTokens,
    suggestedCommand: example,
  }
  return {
    ...commandView(item),
    title: item.title,
    body: item.body,
    retrievalText: buildCommandRetrievalText(item),
    lexicalScore: item.lexicalScore,
    lexicalRelevance: item.lexicalRelevance,
    exactCommandMatch: item.exactCommandMatch === true,
    vectorSimilarity: item.vectorSimilarity,
    keywords: values(item.keywords),
    matchedTokens: item.matchedTokens,
    score,
    reason: reason || "匹配插件规则或帮助文档",
    recommendation: explainCommandRecommendation(item, query),
  }
}

function usageCount(usageCounts: unknown, id: unknown): number {
  if (usageCounts instanceof Map) return numberValue(usageCounts.get(id) ?? usageCounts.get(text(id)), 0)
  return numberValue(record(usageCounts)[text(id)], 0)
}

export function buildCommandCaptureDigest(events: readonly Command[] = [], limit = 20): UnknownRecord {
  const byMatchType = countBy(events, item => item.matchType || (values(item.exactMatches).length ? "exact" : item.observedCommandId ? "observed" : values(item.matches).length ? "fuzzy" : "unmatched"))
  const byPrefix = countBy(events, item => item.commandPrefix || text(commandHead(item.text)).slice(0, 1) || "unknown")
  const withHandler = events.filter(item => item.handledBy).length
  const withExact = events.filter(item => values(item.exactMatches).length).length
  const observed = events.filter(item => item.observedCommandId).length
  return {
    total: events.length,
    withHandler,
    withExact,
    observed,
    exactCoverageRatio: events.length ? Number((withExact / events.length).toFixed(4)) : 0,
    handlerCoverageRatio: events.length ? Number((withHandler / events.length).toFixed(4)) : 0,
    observedRatio: events.length ? Number((observed / events.length).toFixed(4)) : 0,
    byMatchType: topCounts(byMatchType, limit),
    byPrefix: topCounts(byPrefix, limit),
  }
}

export function findCommandMatches(commands: readonly Command[] = [], query: unknown = "", opts: QueryOptions = {}): Command[] {
  const limit = Math.max(1, Math.min(100, numberValue(opts.limit, 10) || 10))
  const gameScope = resolveCommandGame(query, opts.gameContext, commands)
  const rawText = safeText(gameScope.source === "query" ? gameScope.searchQuery : query).toLowerCase()
  const searchText = normalizeSearchQuery(rawText) || rawText
  const framework = resolveCommandQueryFramework(query, opts.framework)
  const queryHead = commandHead(rawText, opts.commandPrefixes || [])
  const tokens = commandQueryTerms(searchText)
  const meaningfulTokens = tokens.filter(token => !["查询", "指令", "命令", "功能", "使用", "方法"].includes(token))
  const coverageTokens = meaningfulTokens.length ? meaningfulTokens : tokens
  const documents = commands.map(command => commandLexicalText(commandEvidenceText(command)))
  const termWeights = commandTermWeights(coverageTokens, documents)
  const hintTokens = gameScope.games.length ? commandQueryTerms(gameScope.searchQuery) : coverageTokens
  const hintWeights = commandTermWeights(hintTokens, documents)
  const threshold = Math.max(0, Math.min(1, numberValue(opts.minRelevance, 0.55)))
  const commandName = (value: unknown): string => safeText(value).trim()
  const queryName = commandName(/^[#/*!]/u.test(safeText(query)) ? query : searchText)
  const scored: Command[] = commands.filter(command=>command.enabled !== false && isSendableCommand(command) && commandMatchesGame(command, gameScope) && (!framework || (commandFramework(command.sourceId)||command.framework)===framework)).map<Command>(command => {
    const guide = commandGuide(command)
    const indexed = typeof command.retrievalText === "string"
    const indexedText = indexed ? commandRetrievalValues(command.retrievalText).toLowerCase() : ""
    const heads = commandHeads(command).filter(head => !indexed || indexedText.includes(head.toLowerCase()))
    const exactCommandMatch = queryName.length >= 2 && [...heads, command.suggestedCommand, ...commandExamples(command)].some(head => (!indexed || indexedText.includes(safeText(head).toLowerCase())) && commandName(head) === queryName)
    const intents = commandIntents(command).filter(intent => !indexed || indexedText.includes(intent.toLowerCase()))
    const parameters = commandParameters(command)
    const haystack = commandLexicalText(indexed ? `${text(command.title)}\n${indexedText}` : safeText([
      command.pluginName,
      command.description,
      command.retrievalText,
      command.summary,
      command.fnc,
      command.regexp,
      command.permission,
      command.example,
      command.suggestedCommand,
      ...commandExamples(command),
      ...heads,
      ...intents,
      ...parameters.map(item => `${text(item.name)} ${text(item.description)}`),
    ].map(text).join(" ")))
    const keywordSet = new Set(tokenize(haystack))
    let score = 0
    let lexicalScore = 0
    const matchedTokens: string[] = []
    for (const token of tokens) {
      let matched = false
      if (haystack.includes(token)) {
        score += token.length
        lexicalScore += token.length
        matched = true
      }
      if (keywordSet.has(token)) {
        score += token.length
        lexicalScore += token.length
        matched = true
      }
      if (heads.some(head => head.toLowerCase().includes(token))) {
        score += token.length + 2
        lexicalScore += token.length + 2
        matched = true
      }
      if (intents.some(intent => intent.toLowerCase().includes(token))) {
        score += token.length + 1
        lexicalScore += token.length + 1
        matched = true
      }
      if (matched) matchedTokens.push(token)
    }
    if (queryHead && heads.includes(queryHead)) {
      score += 18
      lexicalScore += 18
    }
    if (!indexed && searchText && text(command.regexp).includes(searchText.replace(/^#/, ""))) {
      score += 8
      lexicalScore += 8
    }
    if ((!indexed || indexedText.includes(searchText)) && command.suggestedCommand && searchText && text(command.suggestedCommand).toLowerCase().includes(searchText.replace(/^#/, ""))) {
      score += 12
      lexicalScore += 12
    }
    if (!indexed && text(command.description).toLowerCase().includes(searchText) && searchText.length >= 2) {
      score += 8
      lexicalScore += 8
    }
    const title = commandLexicalText(command.title || command.description)
    const titleQuery = commandQueryText(searchText).replace(/\s+/gu, "")
    if (titleQuery.length >= 2 && title.replace(/\s+/gu, "").includes(titleQuery)) { score += 20; lexicalScore += 20 }
    const recentUsage = usageCount(opts.usageCounts, command.id)
    score += Math.min(8, recentUsage)
    if (!executableCommandText(command)) score -= 6
    const hasQueryMatch = lexicalScore > 0 || Boolean(queryHead && heads.includes(queryHead))
    // 推断出的游戏名只提供增益；旧资料只写“树脂”等业务词时仍保留原查询覆盖率。
    const lexicalRelevance = (queryHead && heads.includes(queryHead)) || (searchText.length >= 2 && haystack.includes(searchText))
      ? 1
      : Math.max(commandTermCoverage(coverageTokens, haystack, termWeights), commandTermCoverage(hintTokens, haystack, hintWeights))
    const reason = matchedTokens.length
      ? `匹配关键词：${[...new Set(matchedTokens)].slice(0, 6).join("、")}`
      : recentUsage
        ? `该指令近期触发过 ${recentUsage} 次`
        : "匹配插件规则或帮助文档"
    return {
      ...command,
      usageCount: recentUsage,
      score,
      lexicalScore,
      lexicalRelevance,
      exactCommandMatch,
      executableCommand: executableCommandText(command),
      hasQueryMatch,
      matchedTokens: [...new Set(matchedTokens)].slice(0, 12),
      reason,
      usageGuide: guide,
    }
  })
  const matched = scored
    .filter(command => command.hasQueryMatch && numberValue(command.lexicalRelevance) >= threshold && numberValue(command.score) > 0 && command.executableCommand)
    .sort((a, b) => numberValue(b.lexicalRelevance) - numberValue(a.lexicalRelevance) || numberValue(b.lexicalScore) - numberValue(a.lexicalScore) || numberValue(b.score) - numberValue(a.score) || text(a.id).localeCompare(text(b.id)))
  return (opts.prioritizeCommands !== false ? orderEquivalentCommandMatches(matched) : matched)
    .slice(0, limit)
    .map(command => ({
      ...command,
      suggestedCommand: command.executableCommand || command.suggestedCommand,
    }))
}

function commandPrimaryText(command: Command): string {
  const body = text(command.retrievalText)
  const purpose = body.match(/^用途[：:](.*)$/mu)?.[1] || ""
  return `${text(command.title || command.description)}\n${purpose}`
}
/** 只去掉没有业务对象交集的词法候选，不因另一个入口覆盖更多词而删除合理替代。 */
function filterBusinessMatches(candidates: Command[], query: string): Command[] {
  const identities = new Set(commandObjectTerms(commandGameTerms(resolveCommandGame(query)).join(" ")))
  for (const command of candidates) for (const term of commandObjectTerms(command.pluginKey)) identities.add(term)
  const terms = commandObjectTerms(query.replace(actionWords, " ")).filter(term => !identities.has(term) && !commandFramework(term))
  const matching = new Set(candidates.filter(command => {
    const primary = commandLexicalText(commandPrimaryText(command))
    const words = new Set(commandObjectTerms(primary))
    return terms.some(term => /^[a-z0-9_-]+$/u.test(term) ? words.has(term) : primary.includes(term))
  }))
  // 没有字面对象证据时保持召回；不能把已匹配的共同业务词抹掉后再删除替代入口。
  if (!matching.size) return candidates
  return candidates.filter(command => command.exactCommandMatch || Number.isFinite(command.vectorSimilarity) || matching.has(command))
}
function hasAmbiguousNegation(query: string, commands: readonly Command[]): boolean {
  if (negatedRequest.test(query)) return true
  if (!query.includes("禁止")) return false
  let remaining = query
  for (const command of commands) {
    const [title, purpose] = commandPrimaryText(command).split("\n")
    // 标题或用途开头声明的“禁止…”可以是功能本身，不能把说明中的限制条件当作动作。
    const leadingPurpose = purpose.trim().replace(/^(?:\[[^\]\n]*\]\s*)*/u, "")
    for (const value of [title, leadingPurpose.startsWith("禁止") ? leadingPurpose : ""]) {
      for (const match of value.toLowerCase().matchAll(/禁止[\p{L}\p{N}]+/gu)) {
        remaining = remaining.replaceAll(match[0], "")
      }
    }
  }
  return remaining.includes("禁止")
}
function commandAction(command: Command): ActionEvidence | null {
  const title = text(command.title || command.description)
  const purpose = requestActionText(text(command.retrievalText).match(/^用途[：:](.*)$/mu)?.[1] || "").positive
  const titleActions = [...title.matchAll(actionWords)]
  // “群分析趣味漫画”等标题的分析是栏目名，用途中的显式动作才说明要执行什么。
  if (titleActions.length && titleActions.every(match => match[0] === "分析") && titleActions[0].index! > 0) return actionEvidence(purpose) || actionEvidence(title)
  return titleActions.length ? actionEvidence(title) : actionEvidence(purpose) || (/开关/u.test(title) ? { action: "toggle", force: false, all: false } : null)
}

/** 仅按已收录示例及用途对参数动作的明确说明选择变体，不猜参数。 */
function requestedExample(command: Command, query: string, requested: ActionEvidence | null): { example: string; action: ActionEvidence } | undefined {
  if (!requested) return undefined
  const purpose = text(command.retrievalText).match(/^用途[：:](.*)$/mu)?.[1] || ""
  let pending = false
  if (["enable", "disable"].includes(requested.action) && /开关/u.test(text(command.title))) {
    const example = commandExamples(command).find(value => actionEvidence(value)?.action === requested.action)
    if (example) return { example, action: requested }
  }
  for (const declaration of purpose.matchAll(/(?:^|[，,；;])\s*([a-z][a-z_-]*)\s+([^，,；;。]+)/giu)) {
    const [, argument, label] = declaration
    const action = actionEvidence(label)
    const terms = commandObjectTerms(label.split(/并且|同时|然后|并/u)[0].replace(actionWords, " "))
    if (action?.action !== requested.action || !terms.every(term => commandLexicalText(query).includes(term))) continue
    if (action.force !== requested.force || action.all !== requested.all) { pending = true; continue }
    const example = commandExamples(command).find(value => value.match(/\s+([a-z][a-z_-]*)$/iu)?.[1]?.toLowerCase() === argument.toLowerCase())
    if (example) return { example, action }
    pending = true
  }
  return pending ? { example: "", action: requested } : undefined
}
function commandGroup(command: Command): string {
  const plugin = command.pluginKey || command.pluginName
  return plugin ? JSON.stringify([commandFramework(command.sourceId) || command.framework || command.sourceId || "", plugin]) : ""
}
function commandEvidenceText(command: Command): string {
  return `${text(command.title || command.description)}\n${commandRetrievalValues(command.retrievalText || command.body)}`.toLowerCase()
}

/** 帮助是插件导航，不作为用户所问功能的命中候选，也不执行帮助指令。 */
export function buildPluginHelpRecommendations(commands: readonly Command[], matches: readonly Command[], query: unknown = ""): Command[] {
  const queryText = text(query).toLowerCase()
  const named = (value: unknown): boolean => {
    const name = text(value).toLowerCase()
    if (name.replace(/帮助|菜单|help|插件|plugin/giu, "").trim().length < 2) return false
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
    return new RegExp(`(?:(?<![\\p{L}\\p{N}_-])|(?<=\\p{Script=Han}))${escaped}(?:(?![\\p{L}\\p{N}_-])|(?=\\p{Script=Han}))`, "u").test(queryText)
  }
  const eligible = commands.filter(command => command.enabled !== false && isSendableCommand(command))
  const groups = [...new Set((matches.length ? matches : eligible.filter(command => [command.pluginKey, command.pluginName].some(named))).map(commandGroup).filter(Boolean))].slice(0, 3)
  const generalHelp = (command: Command): boolean => /功能帮助|帮助与菜单|帮助菜单|插件帮助|帮助信息/u.test(text(command.retrievalText).match(/^\s*用途[：:]([^\n]*)/mu)?.[1] || text(command.description))
    || /(?:[:：_-]|插件|^)[^:：_-]*帮助$/u.test(text(command.pluginName))
  return groups.flatMap(group => {
    const topical = (help: Command): boolean => matches.some(match => {
      if (commandGroup(match) !== group) return false
      const topic = commandPrimaryText(match), guide = commandPrimaryText(help)
      if (/导入|教程/u.test(guide) && !/导入/u.test(topic)) return false
      return ["抽卡", "权重", "攻略", "面板替换"].some(term => topic.includes(term) && guide.includes(term))
    })
    const helps = eligible.filter(command => commandGroup(command) === group && /帮助|菜单|help$/iu.test(text(command.suggestedCommand)) &&
      (generalHelp(command) || topical(command) || matches.some(match => commandGroup(match) === group && command.pluginName && command.pluginName !== command.pluginKey && command.pluginName === match.pluginName)))
      // 有对应专题才优先专题，否则选总帮助；导入教程不能冒充记录查看帮助。
      .sort((a, b) => Number(topical(b)) - Number(topical(a)) || Number(generalHelp(b)) - Number(generalHelp(a)) || text(a.suggestedCommand).length - text(b.suggestedCommand).length)
    const help = orderEquivalentCommandMatches(helps)[0]
    if (!help || matches.some(command => command.id === help.id && commandGroup(command) === group)) return []
    return [buildCommandRecommendationResult(help, query, { reason: "同插件已收录的帮助入口；具体功能和前置条件以帮助内容为准" })]
  })
}

export function withPluginHelp(results: Command[], pluginHelp: Command[]): Command[] {
  return results.map(command => {
    const help = pluginHelp.find(help => commandGroup(help) === commandGroup(command))
    if (!help) return command
    const recommendation = record(command.recommendation)
    const steps = strings(recommendation.nextSteps)
    return { ...command, recommendation: { ...recommendation, nextSteps: [...steps.slice(0, 1), `插件帮助：${text(help.suggestedCommand)}（权限：${text(help.permission) || "未知"}）`, ...steps.slice(1)] } }
  })
}

/** 相似度不代替动作证据；无明确语义冲突时仍保留其他已通过门槛的候选。 */
export function selectRelevantCommandCandidates(candidates: readonly Command[], query: unknown = "", evidence: readonly Command[] = [], minRelevance = 0.55): { results: Command[]; policy: string; filtered: number } {
  let sendable = candidates.filter(command => command.enabled !== false && isSendableCommand(command))
  const result = (results: Command[], policy = "hybrid-candidates") => {
    const selected = filterBusinessMatches(results, queryText)
    return { results: selected, policy: selected.length < results.length ? "business-object-consistent" : policy, filtered: candidates.length - selected.length }
  }
  const originalQuery = normalizeSearchQuery(query)
  const request = requestActionText(originalQuery)
  const queryText = request.positive
  if (!queryText) return result(sendable)
  const exact = sendable.filter(command => command.exactCommandMatch)
  if (exact.length) return result(exact, "exact-command")
  const compound = /[，,；;、]|和|与|及|同时|顺便|然后/u.test(queryText) || [...queryText.matchAll(actionWords)]
    .filter(match => actionEvidence(match[0])?.action === "read" && !queryText.slice(match.index! + match[0].length).startsWith("状态")).length > 1
  // 时间范围是用户的显式条件，不交给相似度把单月收入替换成年度/跨月汇总。
  if (commandMonth(queryText) && /收入|收支|原石|星琼|菲林|札记|月历|月报/u.test(queryText) && !/年度|全年/u.test(queryText)) {
    sendable = sendable.filter(command => !/年度|全年|近十二个月|近12个月|最近十二个月|最近12个月|收入汇总/u.test(commandPrimaryText(command)))
    const income = (command: Command): boolean => /收入|收支|札记|月历|月报/u.test(commandPrimaryText(command))
    if (!compound && /收入|收支|札记|月历|月报/u.test(queryText) && sendable.some(income)) sendable = sendable.filter(income)
  }
  // 否定的作用范围尚未确认时不推荐操作，不能把歧义当成全部放行的理由。
  if (hasAmbiguousNegation(queryText, sendable)) return result([], "ambiguous-request")
  const requested = actionEvidence(queryText)
  if (/个人账号/u.test(queryText) && !/群/u.test(queryText)) sendable = sendable.filter(command => !/本群|群内/u.test(commandPrimaryText(command)))
  // “重置”动作相同不代表对象相同；会话上下文入口不提供凭据或现实账户操作。
  if (/密码|银行卡|网银/u.test(queryText) && !/对话|会话|上下文/u.test(queryText)) {
    sendable = sendable.filter(command => !/(?:对话|会话).*上下文/u.test(commandPrimaryText(command)))
  }
  if (requested?.action === "read" && /导入(?:过)?的/u.test(originalQuery)) {
    sendable = sendable.filter(command => commandAction(command)?.action !== "导入" && !/获取或更新[^。]*保存/u.test(commandPrimaryText(command)))
  }
  if (!compound && /皮肤/u.test(queryText)) {
    const ownership = (value: string): string => /尚未拥有|未拥有|缺少.*皮肤|缺皮肤/u.test(value) ? "missing" : /已拥有|拥有的皮肤|我的皮肤|皮肤墙/u.test(value) ? "owned" : ""
    const wanted = ownership(queryText)
    if (wanted) {
      const hasMatchingScope = sendable.some(command => ownership(commandPrimaryText(command)) === wanted)
      sendable = sendable.filter(command => ownership(commandPrimaryText(command)) === wanted || !hasMatchingScope && !ownership(commandPrimaryText(command)))
    }
  }
  const queryActions = [...queryText.matchAll(actionWords)]
  // 长问题不能只凭一个“周期/记录”等公共词命中完全不同的业务对象。
  // 短问句和明确指令沿用原判定，不为具体无匹配题增加领域黑名单。
  const objects = commandObjectTerms(queryText.replace(actionWords, " ")).filter(term => !commandFramework(term) && !["具体", "参数", "专用", "有没有", "直接"].includes(term) && !/^(?:\d{4}年|\d{1,2}月|[一二两三四五六七八九十]{1,3}月|月)$/u.test(term))
  if (!requested && queryActions.length) return result(sendable)
  const terms = tokenize(queryText)
  const businessTerms = commandObjectTerms(queryText).filter(term => !commandFramework(term) && !["实际", "具体", "参数"].includes(term))
  const coverage = (command: Command): number => {
    const haystack = commandLexicalText(commandEvidenceText(command))
    return businessTerms.filter(term => haystack.includes(term)).length / Math.max(1, businessTerms.length)
  }
  const frameworks = mentionedCommandFrameworks(queryText)
  const inFramework = (command: Command): boolean => {
    const framework = commandFramework(command.sourceId) || commandFramework(command.framework)
    return !frameworks.length || Boolean(framework && frameworks.includes(framework))
  }
  const pluginMatches = new Map<string, boolean>()
  const namedPlugin = (value: unknown): boolean => {
    const name = text(value).toLowerCase()
    if (pluginMatches.has(name)) return pluginMatches.get(name)!
    if (name.length < 2 || !name.replace(actionWords, "").trim()) return false
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
    // 中文可直接衔接插件名；其他字母、数字和标识连接符仍属于同一个名称。
    const identifier = "[\\p{L}\\p{N}_-]"
    const matches = new RegExp(`(?:(?<!${identifier})|(?<=\\p{Script=Han}))${escaped}(?:(?!${identifier})|(?=\\p{Script=Han}))`, "u").test(queryText)
    pluginMatches.set(name, matches)
    return matches
  }
  const scoped = [...sendable, ...evidence].filter(inFramework)
  // “抽卡记录”等功能栏目也可能被采集为 pluginName；跨插件共用的业务名不限定实现。
  const namedGroups = new Set(scoped.filter(command => namedPlugin(command.pluginKey) || namedPlugin(command.pluginName) &&
    !scoped.some(other => commandGroup(other) !== commandGroup(command) && commandPrimaryText(other).toLowerCase().includes(text(command.pluginName).toLowerCase()))).map(commandGroup))
  const inScope = (command: Command): boolean => inFramework(command) && (!namedGroups.size || namedGroups.has(commandGroup(command)))
  sendable = sendable.filter(inScope)
  const eligibleEvidence = evidence.filter(command => command.enabled !== false && inScope(command))
  const bestSendable = Math.max(0, ...sendable.map(coverage))
  const unverified = eligibleEvidence.some(command => {
    if (isSendableCommand(command) || /^(notice|request|meta_event)(\.|$)/u.test(text(command.event))) return false
    if ([command.pluginKey, command.pluginName].some(value => {
      const identity = text(value).toLowerCase()
      return identity.length >= 2 && queryText.includes(identity) && !namedPlugin(identity)
    })) return false
    const strength = coverage(command)
    if (strength < minRelevance || strength <= bestSendable) return false
    // 未指定插件的泛问可能同时适用多个实现，不能凭另一个插件的待核实说明阻断。
    const confident = sendable.filter(other => coverage(other) >= minRelevance)
    if (!namedGroups.size && confident.length && !confident.some(other => commandGroup(other) && commandGroup(other) === commandGroup(command))) return false
    const primary = `${commandPrimaryText(command)}\n${text(command.retrievalText).match(/^指令[：:](.*)$/mu)?.[1] || ""}`.toLowerCase()
    // 参数格式可以增强证据，但不能只凭参数或公共身份词阻断其他功能。
    const identities = [command.pluginKey, command.pluginName, command.framework, command.sourceId].map(value => text(value).toLowerCase())
    // 已确认的身份与中文连写等同于用空格分隔；业务词仍须在标题、用途或指令中出现。
    const businessQuery = identities.filter(namedPlugin).reduce((value, identity) => value.replaceAll(identity, " "), queryText)
    const primaryTerms = [...terms, ...tokenize(businessQuery)]
    return primaryTerms.some(term => term.length >= 2 && !identities.includes(term) &&
      !["参数", "格式", "取值", "标识", "目标", "指令", "命令"].includes(term) && term.replace(actionWords, "").trim() && primary.includes(term))
  })
  if (unverified) return result([], "best-match-unverified")
  if (objects.length >= 3 && !sendable.some(command => Number.isFinite(command.vectorSimilarity)) && !sendable.some(command => {
    const primary = commandLexicalText(commandPrimaryText(command))
    const matches = objects.filter(term => primary.includes(term)).length
    return matches >= 2 || matches === 1 && requested && commandAction(command)?.action === requested.action
  })) return result([], "no-business-match")
  const focus = commandQueryTerms(queryText.match(/(?:什么|哪些|哪种)([\p{L}\p{N}]+)/u)?.[1] || "")
    .filter(term => !["参数", "格式", "功能", "方法"].includes(term))
  const literals = (queryText.match(/[a-z][a-z0-9_-]*/gu) || []).filter(term =>
    !commandFramework(term) && ![...evidence, ...sendable].some(command => [command.pluginKey, command.pluginName].some(value => text(value).toLowerCase() === term)))
  const focusTerms = [...new Set([...focus, ...literals])]
  if (!compound) for (const match of queryText.matchAll(/([\p{Script=Han}]{2})状态/gu)) focusTerms.push(match[1], "状态")
  const matchesFocus = (command: Command): boolean => {
    const body = commandLexicalText(commandEvidenceText(command))
    return inFramework(command) && focusTerms.every(term => body.includes(term))
  }
  // 明确问“什么权重/哪些模板”或给出 image、html 等值时，不能用同领域的其他功能填满候选。
  if (!compound && focusTerms.length && sendable.some(matchesFocus)) sendable = sendable.filter(matchesFocus)
  if (!requested) {
    const named = (command: Command): boolean => {
      // 问句可在实体与功能词之间插入修饰语，不能要求跨词双字片段也连续出现。
      const title = commandQueryText(command.title || command.description).replace(/[^\p{L}\p{N}]/gu, "")
      const input = commandQueryText(queryText).replace(/[^\p{L}\p{N}]/gu, "")
      let position = 0
      for (const character of title) {
        position = input.indexOf(character, position)
        if (position < 0) return false
        position++
      }
      return title.length >= 2
    }
    const groups = new Set(sendable.filter(named).map(commandGroup).filter(Boolean))
    return result(sendable.filter(command => !groups.has(commandGroup(command)) || named(command)))
  }
  const variants = new Map(sendable.map(command => [command, requestedExample(command, queryText, requested)]))
  if (sendable.some(command => variants.get(command)?.example === "" && inScope(command) && coverage(command) >= bestSendable)) return result([], "best-match-unverified")
  sendable = sendable.filter(command => variants.get(command)?.example !== "")
  const profiles = new Map(sendable.map(command => [command, variants.get(command)?.action || commandAction(command)]))
  const objectTerms = new Map<Command, { query: string[]; primary: Set<string> }>()
  const sameObject = (command: Command, exactTitle = false, objectQuery = queryText): boolean => {
    const identities = [command.pluginKey, command.pluginName, command.framework, command.sourceId, commandPrimaryText(command).match(/^[a-z][a-z0-9_-]*/iu)?.[0]].map(value => text(value).toLowerCase()).filter(Boolean)
    const objectText = (value: string): string => {
      let output = value.toLowerCase().replace(actionWords, " ").replace(/强制|强行|全部|所有|批量|批处理|全量|普通|常规|指令|命令|功能|方法|使用/gu, " ")
      for (const identity of identities) output = output.replaceAll(identity, "")
      return output
    }
    const objects = commandObjectTerms(objectText(objectQuery))
    if (!exactTitle && objectQuery === queryText) objectTerms.set(command, { query: objects, primary: new Set(commandObjectTerms(objectText(commandPrimaryText(command)))) })
    if (exactTitle) {
      const purpose = text(command.retrievalText).match(/^用途[：:](.*)$/mu)?.[1]?.split(/[，,；;。]/u)[0].replace(/^\s*(?:\[[^\]\n]*\]\s*)*/u, "") || ""
      return objects.length > 0 && [command.title || command.description, purpose].some(value => objects.join("|") === commandObjectTerms(objectText(text(value))).join("|"))
    }
    const primary = commandLexicalText(objectText(commandPrimaryText(command))).replace(/\s+/gu, "")
    return !objects.length || objects.filter(object => primary.includes(object)).length / objects.length >= 2 / 3
  }
  const exactSettingGroups = new Set(sendable.filter(command => {
    const profile = profiles.get(command)
    return requested.action === "set" && profile?.action === requested.action && profile.force === requested.force && profile.all === requested.all && sameObject(command, true)
  }).map(commandGroup).filter(Boolean))
  const results = sendable.filter(command => {
    const actual = profiles.get(command)
    const group = commandGroup(command)
    // “采用什么权重”等问句已明确只读对象；不能依靠多个查看别名占位来隐藏修改分支。
    if (requested.action === "read" && focus.length && actual && actual.action !== "read" && group &&
      focus.every(term => commandLexicalText(commandPrimaryText(command)).includes(term)) &&
      sendable.some(other => commandGroup(other) === group && profiles.get(other)?.action === "read" && focus.every(term => commandLexicalText(commandPrimaryText(other)).includes(term)))) return false
    if (exactSettingGroups.has(group) && !sameObject(command, true)) return false
    if (actual && request.excluded.some(excluded => actual.action === excluded.action && (!excluded.force || actual.force) && (!excluded.all || actual.all) && sameObject(command, false, excluded.text))) return false
    // 只有同插件存在明确匹配的替代分支时才排除相反动作，避免收紧泛问和独立语义候选。
    const peer = Boolean(group) && sendable.some(other => {
      const profile = profiles.get(other)
      return commandGroup(other) === group && sameObject(other) && profile?.action === requested.action && profile.force === requested.force && profile.all === requested.all
    })
    if (peer && actual && actual.action !== requested.action && sameObject(command) === false) {
      const terms = objectTerms.get(command)!
      if (terms.query.some(term => terms.primary.has(term))) return false
    }
    // 明确设置某个对象时不替换成其他设置；只读请求不混入其他对象的修改动作。
    if (peer && !sameObject(command) && (requested.action === "set" || (requested.action === "read" && actual?.action !== "read"))) return false
    if (!actual || !group || !sameObject(command)) return true
    return !peer || (actual.action === requested.action && actual.force === requested.force && actual.all === requested.all)
  })
  // 同插件的只读分支都完整覆盖查询对象时，少带额外业务词的分支优先，避免“权重帮助”压过“查看权重”。
  const readGroups = new Map<string, Command[]>(), readKeys = new Map<Command, string>()
  if (requested.action === "read") for (const command of results) {
    sameObject(command)
    const terms = objectTerms.get(command)!, profile = profiles.get(command), group = commandGroup(command)
    if (!group || profile?.action !== "read" || !terms.query.length || !terms.query.every(term => terms.primary.has(term))) continue
    const key = JSON.stringify([group, profile.force, profile.all])
    readKeys.set(command, key)
    readGroups.set(key, [...(readGroups.get(key) || []), command])
  }
  for (const rows of readGroups.values()) rows.sort((a, b) => {
    const extra = (command: Command): number => { const terms = objectTerms.get(command)!; return [...terms.primary].filter(term => !terms.query.includes(term)).length }
    return extra(a) - extra(b)
  })
  const offsets = new Map<string, number>()
  const ordered = results.map(command => {
    const key = readKeys.get(command)
    if (!key) return command
    const index = offsets.get(key) || 0
    offsets.set(key, index + 1)
    return readGroups.get(key)![index]
  })
  return result(ordered.map(command => {
    const variant = variants.get(command)
    return variant ? buildCommandRecommendationResult({ ...command, suggestedCommand: variant.example }, query) : command
  }), results.length === sendable.length ? "hybrid-candidates" : "action-scope-consistent")
}

export function buildCommandRecommendations(commands: readonly Command[] = [], query: unknown = "", opts: QueryOptions = {}): UnknownRecord {
  const limit = Math.max(1, Math.min(20, numberValue(opts.limit, 5) || 5))
  const matches = findCommandMatches(commands, query, { ...opts, limit: 100 })
  const evidence = commands.filter(command => command.enabled !== false && (!opts.framework || (commandFramework(command.sourceId) || command.framework) === opts.framework))
  const gameScope = resolveCommandGame(query, opts.gameContext, evidence)
  const clarify = gameScope.needsClarification && hasGameCatalogue(evidence)
  const selected = selectRelevantCommandCandidates(matches, query, evidence, numberValue(opts.minRelevance, 0.55))
  const selectedMatches = clarify ? [] : collapseEquivalentCommandMatches(selected.results).slice(0, limit).map(command => buildCommandRecommendationResult(command, query, { gameContext: opts.gameContext }))
  const pluginHelp = clarify ? [] : buildPluginHelpRecommendations(evidence.filter(command => commandMatchesGame(command, gameScope)), selectedMatches, query)
  const results = withPluginHelp(selectedMatches, pluginHelp)
  return {
    query: safeText(query),
    generatedAt: new Date().toISOString(),
    count: results.length,
    results,
    pluginHelp,
    gameScope,
    clarification: clarify ? gameScope.clarification : "",
    summary: clarify ? gameScope.clarification : results.length
      ? results.map((item, index) => `${index + 1}. ${text(record(item.recommendation).command || item.suggestedCommand || item.fnc)}：${text(record(item.recommendation).reason)}`).join("\n")
      : selected.policy === "best-match-unverified" ? "匹配的指令示例待核实，暂不推荐其他功能代替。" : selected.policy === "ambiguous-request" ? "请求包含否定条件，暂不推荐可能相反的操作。" : "没有找到匹配的指令。",
    retrieval: { relevancePolicy: selected.policy, relevanceFiltered: selected.filtered },
  }
}

export function buildCommandDigest(commands: readonly Command[] = [], events: readonly Command[] = [], opts: QueryOptions = {}): UnknownRecord {
  const limit = Math.max(1, Math.min(100, numberValue(opts.limit, 20) || 20))
  const commandsWithUsage: Command[] = commands.map<Command>(command => ({ ...command, usageCount: usageCount(opts.usageCounts, command.id) }))
  const dynamicCommands = commandsWithUsage.filter(item => item.dynamic || item.pluginKey === "observed")
  const manualCommands = commandsWithUsage.filter(item => item.manual || item.pluginKey === "manual")
  const commandsWithExamples = commandsWithUsage.filter(item => item.suggestedCommand || item.example || values(item.examples).length)
  const commandsWithHeads = commandsWithUsage.filter(item => commandHeads(item).length)
  const commandsWithParameterHints = commandsWithUsage.filter(item => commandParameters(item).length)
  const topUsed = commandsWithUsage
    .filter(item => numberValue(item.usageCount) > 0)
    .sort((a, b) => numberValue(b.usageCount) - numberValue(a.usageCount))
    .slice(0, limit)
    .map(commandView)
  return {
    generatedAt: new Date().toISOString(),
    stats: {
      ...record(opts.stats),
      dynamicCommands: dynamicCommands.length,
      manualCommands: manualCommands.length,
      commandsWithExamples: commandsWithExamples.length,
      commandsWithHeads: commandsWithHeads.length,
      commandsWithParameterHints: commandsWithParameterHints.length,
      exampleCoverageRatio: commandsWithUsage.length ? Number((commandsWithExamples.length / commandsWithUsage.length).toFixed(4)) : 0,
      commandHeadCoverageRatio: commandsWithUsage.length ? Number((commandsWithHeads.length / commandsWithUsage.length).toFixed(4)) : 0,
      parameterHintCoverageRatio: commandsWithUsage.length ? Number((commandsWithParameterHints.length / commandsWithUsage.length).toFixed(4)) : 0,
      uniquePermissions: new Set(commandsWithUsage.map(item => text(item.permission || "all"))).size,
      uniqueEvents: new Set(commandsWithUsage.map(item => text(item.event || "message"))).size,
    },
    observer: record(opts.observer),
    capture: record(opts.capture),
    distributions: {
      plugins: topCounts(countBy(commandsWithUsage, item => item.pluginName || item.pluginKey), limit),
      pluginKeys: topCounts(countBy(commandsWithUsage, item => item.pluginKey), limit),
      permissions: topCounts(countBy(commandsWithUsage, item => item.permission || "all"), limit),
      events: topCounts(countBy(commandsWithUsage, item => item.event || "message"), limit),
      intents: topCounts(countValues(commandsWithUsage.flatMap(item => commandIntents(item).length ? commandIntents(item) : ["unknown"])), limit),
      commandHeads: topCounts(countValues(commandsWithUsage.flatMap(item => commandHeads(item).length ? commandHeads(item) : ["unknown"])), limit),
      dynamicHandlers: topCounts(countBy(dynamicCommands, item => record(item.observed).handledBy || item.fnc || "observed"), limit),
    },
    topUsed,
    dynamicCommands: dynamicCommands
      .sort((a, b) => text(record(b.observed).lastSeenAt || b.updatedAt).localeCompare(text(record(a.observed).lastSeenAt || a.updatedAt)))
      .slice(0, limit)
      .map(commandView),
    recentEvents: [...events].slice(-limit).reverse(),
    sampleCommands: commandsWithUsage.slice(0, limit).map(commandView),
  }
}

export function commandQuality(command: Command, usageCounts: unknown = {}): QualityRow {
  const usage = usageCount(usageCounts, command.id)
  return { ...commandView({ ...command, usageCount: usage }), ...evaluateCommandCompleteness(command), usageCount: usage }
}

export function buildCommandQualityReport(commands: readonly Command[] = [], opts: QueryOptions = {}): UnknownRecord {
  const limit = Math.max(1, Math.min(100, numberValue(opts.limit, 30) || 30))
  const rows = commands.map(command => commandQuality(command, opts.usageCounts))
  const issueCounts = countValues(rows.flatMap(row => row.issues.length ? row.issues : ["ok"]))
  const byPluginMap = rows.reduce<Record<string, PluginQualitySummary>>((acc, row) => {
    const key = text(row.pluginName || row.pluginKey || "unknown")
    const current = acc[key] || { pluginName: key, commands: 0, issueCommands: 0, issues: {} }
    current.commands += 1
    if (row.issues.length) current.issueCommands += 1
    for (const issue of row.issues) current.issues[issue] = (current.issues[issue] || 0) + 1
    acc[key] = current
    return acc
  }, {})
  const byPlugin = Object.values(byPluginMap)
    .sort((a, b) => b.issueCommands - a.issueCommands || b.commands - a.commands)
    .slice(0, limit)
  const weakRows = rows
    .filter(row => row.issues.length)
    .sort((a, b) => a.qualityScore - b.qualityScore || text(a.id).localeCompare(text(b.id)))
    .slice(0, limit)
  const recommendations: string[] = []
  if (issueCounts["missing-command"]) recommendations.push("在 retrievalText 的“指令”行写明触发文本、带参模板或事件触发方式，避免函数名和正则碎片。")
  if (issueCounts["missing-purpose"] || issueCounts["pending-purpose"]) recommendations.push("在 retrievalText 的“用途”行说明具体功能，不用插件名称代替说明。")
  if (["missing-example", "example-invalid", "example-mismatch", "example-unverified"].some(code => issueCounts[code])) recommendations.push("在 retrievalText 的“示例”行提供具体示例值，注明已知的前置条件；格式完整不代表执行成功。")
  if (issueCounts["missing-parameters"] || issueCounts["pending-parameters"]) recommendations.push("在 retrievalText 的“参数”行说明参数；无需参数时明确写“无”，不必补充重复元数据。")
  if (issueCounts["pending-verification"]) recommendations.push("先核对正文中的待核实或待补充项，不要为提高完整度编造信息。")
  return {
    generatedAt: new Date().toISOString(),
    summary: {
      scoreMeaning: "retrieval-text-completeness",
      ruleVersion: "command-completeness-v2",
      commands: rows.length,
      issueCommands: rows.filter(row => row.issues.length).length,
      okCommands: rows.filter(row => !row.issues.length).length,
      averageQualityScore: rows.length ? Number((rows.reduce((sum, row) => sum + row.qualityScore, 0) / rows.length).toFixed(2)) : 0,
      issues: issueCounts,
    },
    recommendations,
    byPlugin,
    weakCommands: weakRows,
  }
}
