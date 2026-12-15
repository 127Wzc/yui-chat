import { defaults } from "../config/defaults.js"
import { configStore } from "../config/store.js"
import { sqliteClient } from "../core/storage/sqlite/client.js"
import { memoryRepository } from "./repository.js"
import { groupKey, userKey, type MemoryScope } from "./scopes.js"
import { containsSensitiveMemoryData } from "./write-policy.js"
import { resolveMemoryRecallPlan, type MemoryRecallPlan } from "./recall-plan.js"
import { statusFor } from "./decay.js"
import { rerankCandidates } from "../models/retrieval-rerank.js"
import { vectorRecall } from "./vector-recall.js"

export { resolveMemoryRecallPlan, type MemoryRecallPlan }

type UnknownRecord = Record<string, unknown>

function record(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : {}
}

function secondaryScore(item: UnknownRecord): number {
  const activity = ({ active: 3, warm: 2, cold: 1 } as Record<string, number>)[statusFor(item)] || 0
  return Number(item.importance || 0) + Number(item.confidence || 0) + activity * 0.1
}

function matchesCurrent(row: UnknownRecord, current: Map<string, UnknownRecord>): boolean {
  const latest = current.get(String(row.id))
  return !!latest && latest.text === row.text && latest.owner_id === row.owner_id
    && latest.scope_type === row.scope_type && latest.group_id === row.group_id
}

/** 直接调用按作用域过滤，检索流程按已通过作用域和证据复核的具体记录过滤。 */
export function fuseMemoryCandidates(lexical: UnknownRecord[], semantic: UnknownRecord[], scope: MemoryScope[] | Map<string, UnknownRecord>): UnknownRecord[] {
  const allowed = Array.isArray(scope) ? new Set(scope.map(s => JSON.stringify([s.scopeType, s.ownerId, s.groupId || ""]))) : null
  const valid = (item: UnknownRecord) => (scope instanceof Map
    ? matchesCurrent(item, scope)
    : allowed?.has(JSON.stringify([item.scope_type, item.owner_id, item.group_id || ""])))
    && ["active", "warm", "cold"].includes(statusFor(item)) && item.type !== "profile" && item.type !== "short"
    && !(item.type === "episode" && item.source === "interaction")
  const fused = new Map<string, UnknownRecord>()
  for (const [method, items] of [["fts", lexical], ["vector", semantic]] as const) {
    const seen = new Set<string>()
    for (const [rank, item] of items.entries()) {
      const id = String(item.id || "")
      if (!id || seen.has(id) || !valid(item)) continue
      seen.add(id)
      const current = fused.get(id) || { ...item, fusionScore: 0, retrievalMethods: [] }
      current.fusionScore = Number(current.fusionScore) + 1 / (60 + rank + 1)
      ;(current.retrievalMethods as string[]).push(method)
      fused.set(id, current)
    }
  }
  return [...fused.values()].sort((a, b) => Number(b.fusionScore) - Number(a.fusionScore) || secondaryScore(b) - secondaryScore(a) || String(a.id).localeCompare(String(b.id)))
}

function boundedRetrievalLimit(value: unknown, fallback: number = defaults.memory.retrieval.resultLimit): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(20, Math.max(1, Math.trunc(parsed)))
}

// 显式传入 limit（例如 memory_search 工具）时尊重调用方；普通对话不传 limit，
// 这时按全局默认并应用当前群的单群覆盖值。
export async function resolveMemoryRetrievalLimit(e: UnknownRecord = {}, explicitLimit?: unknown): Promise<number> {
  if (explicitLimit !== undefined && explicitLimit !== null) return boundedRetrievalLimit(explicitLimit)
  const root = record(configStore.get())
  const memory = record(root.memory)
  const retrieval = record(memory.retrieval)
  const globalLimit = boundedRetrievalLimit(retrieval.resultLimit)
  if (e.isGroup !== true || !sqliteClient.status.available) return globalLimit
  const groupId = String(e.group_id || "").trim()
  if (!groupId) return globalLimit
  try {
    const row = await sqliteClient.get("SELECT retrieval_result_limit FROM group_memory_policies WHERE group_id=?", [groupId])
    return row?.retrieval_result_limit === null || row?.retrieval_result_limit === undefined
      ? globalLimit
      : boundedRetrievalLimit(row.retrieval_result_limit, globalLimit)
  } catch {
    // 单群策略读取失败时保持全局默认，不影响正常对话。
    return globalLimit
  }
}

/** 目标成员只提供事实。群内泛问和共同决策还需满足本群证据与偏好限制。 */
function shareable(item: UnknownRecord, plan: MemoryRecallPlan): boolean {
  if (item.scope_type === "group") return true
  const topic = plan.mode === "group" || plan.mode === "participants"
  if (!topic && item.owner_id === plan.speakerId) return true
  const text = String(item.text).replace(/[。！!]+$/, "")
  if (item.type !== "fact" || containsSensitiveMemoryData(text)
    || /^(?:health|medical|privacy|contact)(?:\.|$)/i.test(String(item.fact_key))
    || /(?:病|痔|疮|诊|医|药|过敏|隐私|地址|电话|住址|联系方式|账号|\d{5}|https?:)/i.test(text)) return false
  // 没有可辨认来源或公开类别的全局自由文本可能来自私聊。
  if (!topic) return item.scope_type === "user_group" || /^(?:group-capture$|group-window:)/.test(String(item.source))
    || /^(?:preference\.|interest\.|hobby\.|identity\.(?:nickname|qq_nickname)$)/.test(String(item.fact_key))
  if (!/^(用户|我)(平时|很|比较|特别|最|也|不|不能|一般|经常|非常|更|挺)*(喜欢|爱|能|会|常|讨厌|想|擅长|偏好|吃|喝|玩)/.test(text)) return false
  if (plan.mode !== "group") return true
  const subject = plan.lexicalQuery.replace(/^(?:我们|咱们)?(?:群里|群内|本群|咱群|群友|群中|大家)?(?:以前|之前|曾经)?(?:有谁|谁|哪些人|有人|哪位|有没有人)(?:以前|之前|曾经)?(?:说过|提过)?(?:自己)?/, "")
  const focus = subject.replace(/^(?:不|没)?(?:喜欢|爱|能|会|想|擅长|偏好)?/, "").replace(/[吗呢呀啊？?！!。]+$/, "")
  return focus.length >= 2 && text.includes(focus) && /不|没|讨厌/.test(subject) === /不|没|讨厌/.test(text)
}

function diverseResults(rows: UnknownRecord[], limit: number, multi: boolean): UnknownRecord[] {
  const unique = new Map<string, UnknownRecord>()
  for (const row of rows) {
    const key = JSON.stringify([row.scope_type === "group", row.owner_id, String(row.text).trim(), row.expires_at])
    const prior = unique.get(key)
    if (!prior || (prior.scope_type === "user" && row.scope_type === "user_group")) unique.set(key, row)
  }
  if (!multi) return [...unique.values()].slice(0, limit)
  const first = new Map<unknown, UnknownRecord>()
  const rest = []
  for (const row of unique.values()) {
    if (row.scope_type !== "group" && !first.has(row.owner_id)) first.set(row.owner_id, row)
    else rest.push(row)
  }
  return [...first.values(), ...rest].slice(0, limit)
}

export async function retrieveMemory(e: UnknownRecord = {}, query: unknown, options: UnknownRecord & { plan?: MemoryRecallPlan } = {}): Promise<UnknownRecord[]> {
  const configuredScopes = Array.isArray(options.scopes) ? options.scopes as MemoryScope[] : null
  const plan = configuredScopes ? null : options.plan ?? await resolveMemoryRecallPlan(e, query)
  if (plan && (plan.speakerId !== userKey(e) || plan.groupId !== groupKey(e))) return []
  const scopes = configuredScopes || plan?.scopes || []
  const diagnostics = record(options.diagnostics)
  const root = record(configStore.get()), memory = record(root.memory), retrieval = record(memory.retrieval)
  const topic = plan && (plan.mode === "group" || plan.mode === "participants") && record(memory.groupCapture).enabled !== false
    ? { groupId: groupKey(e), participants: plan.targetUserIds } : undefined
  if (!scopes.length || memory.enabled === false) return []
  const limit = await resolveMemoryRetrievalLimit(e, options.limit)
  const explicit = options.limit !== undefined
  // 跨成员搜索沿用用户本轮话题，工具参数不能将问题改成对该成员的其他查询。
  const rewrite = explicit && (!plan || plan.mode === "speaker")
  const lexicalQuery = rewrite ? String(query || "") : plan?.lexicalQuery ?? String(query || "")
  const semanticQuery = rewrite ? lexicalQuery : plan?.semanticQuery ?? lexicalQuery
  if (!lexicalQuery.trim()) return []
  const allowVector = options.allowVector === true || (options.allowVector !== false && (plan?.allowVector || explicit))
  const vectorEnabled = allowVector && Number(retrieval.vectorCandidateLimit) !== 0 && vectorRecall.enabled()
  const started = Date.now()
  diagnostics.vectorState = vectorEnabled ? "ok" : allowVector ? "disabled" : "skipped"
  const [lexical, semantic] = await Promise.allSettled([
    memoryRepository.search(scopes, lexicalQuery, { topic, limit: options.candidateLimit || retrieval.ftsCandidateLimit || 20 }),
    vectorEnabled ? vectorRecall.queryMemoryVectors(scopes, semanticQuery, { event: e, topic, diagnostics }) : Promise.resolve([]),
  ])
  const words = lexical.status === "fulfilled" ? lexical.value : []
  const vectors = semantic.status === "fulfilled" ? semantic.value : []
  if (semantic.status === "rejected") diagnostics.vectorState = "failed"
  Object.assign(diagnostics, { lexical: words.length, semantic: vectors.length, lexicalFailed: lexical.status === "rejected", rerank: "skipped" })

  // 校验具体记录，不能用某条记录的证据放行该用户的其他事实。
  async function currentRows(rows: UnknownRecord[]) {
    const ids = [...new Set(rows.map(row => String(row.id)))]
    const activeMemory = record(configStore.get().memory)
    const current = new Map<string, UnknownRecord>()
    if (!ids.length || activeMemory.enabled === false || (topic && record(activeMemory.groupCapture).enabled === false)) return current
    for (const row of await memoryRepository.recheck(ids, scopes, topic)) {
      if (!plan || shareable(row, plan)) current.set(String(row.id), row)
    }
    return current
  }
  let current = await currentRows([...words, ...vectors])
  const candidates = fuseMemoryCandidates(words, vectors, current)
  let ranked = candidates
  if (allowVector && retrieval.rerankEnabled === true && String(retrieval.rerankModel || "").trim() && candidates.length > 1) {
    const result = await rerankCandidates(e, semanticQuery, candidates.map(item => ({ ...item, id: String(item.id), title: "记忆", content: String(item.text || ""), score: Number(item.fusionScore) })), { ...retrieval, rerankTask: "rerank" }, options.signal as AbortSignal | undefined, false, "memory")
    ranked = result.results
    diagnostics.rerank = result.state
    current = await currentRows(ranked)
  }
  const valid = ranked.filter(row => matchesCurrent(row, current)).map(row => {
    const latest = current.get(String(row.id))!
    return { ...row, ...latest, memberName: latest.member_name }
  })
  const results = diverseResults(valid, limit, Boolean(topic || plan?.mode === "comparison" || (plan?.targetUserIds.length || 0) > 1))
  Object.assign(diagnostics, { fused: candidates.length, invalidated: ranked.length - valid.length, selected: results.length, elapsedMs: Date.now() - started })
  return results
}
