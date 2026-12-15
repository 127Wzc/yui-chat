import { stripMessageCodes } from "../core/message/message-context.js"
import { memoryRepository } from "./repository.js"
import { groupKey, hasMemoryRecallIntent, hasSpeakerComparisonIntent, mentionedUserIds, recallScopesFor, scopesFor, userKey } from "./scopes.js"
import type { MemoryScope } from "./scopes.js"
import type { UnknownRecord } from "../core/message/types.js"

export interface RecallMessage {
  id: string
  author: string
  text: string
  replyTo?: string
  mentions?: string[]
  aliases?: string[]
}

export interface RecallContext {
  messages?: RecallMessage[]
  quote?: RecallMessage
  historyTopic?: string
  plan?: MemoryRecallPlan
  diagnostics?: UnknownRecord
}

export interface MemoryRecallPlan {
  speakerId: string
  groupId: string
  prompt: string
  scopes: MemoryScope[]
  targetUserIds: string[]
  mode: "speaker" | "target" | "comparison" | "unresolved" | "group" | "participants"
  targetSource: "self" | "mention" | "name" | "reply" | "context" | "ambiguous" | "topic"
  lexicalQuery: string
  semanticQuery: string
  allowVector: boolean
}

const followUp = /^(?:(?:那|那么|还有|换成|至于|所以|这个|这事|刚才)?(?:他|她|他们|她们|我|你)?(?:的呢|呢|怎么样|行吗|可以吗|咋办|觉得呢|怎么看|觉得怎么样|觉得如何|觉得可以吗)?)?[啊呀嘛吗?？!！。～~\s]*$/
const personalQuestion = /(?:能不能|可不可以|能.{1,5}多.|会不会|有没有|有.{1,10}吗|行不行|要不要|能否|想不想|(?:能|会|想|要|可以|爱|玩|点|喝|吃|去|有).{0,12}(?:吗|呢|什么|啥|不[？?]?$|[?？])|几[岁点]|的.{1,6}(?:口味|习惯|忌口|情况)|给.{1,12}(?:点|挑|选|买|带|送))/
const collective = /(?:大家|我们|咱们|一起|大伙|各位|聚餐|组队)/
const discovery = /(?:群里|群内|本群|咱群|群友|群中|大家).{0,12}(?:谁|哪些人|有人|哪位)|^(?:有谁|谁(?:能|会|爱|喜欢|想|说过|提过|玩)|有没有人)/
const onlySelf = /(?:^|[，。,\s]|觉得|看|问|帮|给|替|说|那)我(?:的|能|会|有|想|要|喜欢|应该|适合|可|该|呢|推荐|[点挑买选]|最近|之前)/
const bystander = /^(?:过来|快来?|一起|来)?看(?:看)?(?:这个|一下|下|这里)?[吧啊呀！!。]*$|^(?:你好|在吗|早安|晚安|围观|来了)[呀啊！!？?。]*$/
const joined = /(?:算(?:上)?我(?:一个|一份)?|给我也?来一份|我也?(?:去|参加|报名|加入|来|要一份)|带我一个|我[+＋]1)/
const declined = /(?:我不(?:去|来|参加|要)|不算我|别算我|我退出|不去了)/
const thirdPerson = /[他她](?:们|的|呢|能|想|会|可|有|要|适合|吃|点|怎|还|说|平时|喜欢|以前|最近|行|该|$)/

function question(value: string): boolean {
  return personalQuestion.test(value) || hasMemoryRecallIntent(value.replace(/怎么样/g, ""))
}

/** 先匹配本群全部命中的称呼，再检查歧义。历史曾用名只供管理页查找。 */
async function namesIn(group: string, text: string, messages: RecallMessage[] = []): Promise<{ ids: string[]; ambiguous: boolean }> {
  const aliases = new Map<string, Set<string>>()
  const names = await memoryRepository.listGroupIdentityNames(group, 500, text)
  for (const row of messages) {
    for (const alias of row.aliases || []) names.push({ alias, ownerId: row.author })
  }
  for (const row of names) {
    const alias = String(row.alias).trim().toLowerCase()
    if ([...alias].length < 2 || /^\d+$/.test(alias)) continue
    const owners = aliases.get(alias) || new Set<string>()
    owners.add(String(row.ownerId))
    aliases.set(alias, owners)
  }
  const ids = new Set<string>()
  let remaining = text.toLowerCase()
  for (const alias of [...aliases.keys()].sort((a, b) => b.length - a.length)) {
    if (!remaining.includes(alias)) continue
    const owners = aliases.get(alias)!
    if (owners.size !== 1) return { ids: [], ambiguous: true }
    ids.add([...owners][0])
    remaining = remaining.replaceAll(alias, " ")
  }
  return { ids: [...ids], ambiguous: false }
}

/** 仅从本轮已保留的群窗口借用主题。引用优先，其次只接受唯一待答问题。 */
function precedingQuestion(context: RecallContext, speaker: string, text: string): RecallMessage | undefined {
  const rows = context.messages || []
  const quote = context.quote
  if (quote && question(quote.text) && !followUp.test(quote.text)) return quote
  const parent = quote?.replyTo && rows.find(row => row.id === quote.replyTo)
  if (parent) return parent
  const questions = rows.filter(row => personalQuestion.test(row.text) && !followUp.test(row.text) && !joined.test(row.text))
  if (questions.length === 1) return questions[0]
  if (questions.length || quote || !thirdPerson.test(text)) return undefined
  // 没有引用时，只有唯一明确表达自己选择的人能承接“你觉得他行吗”。
  const choices = rows.filter(row => row.author !== speaker && !row.mentions?.length
    && /^我(?:也?要|想|选|准备|打算|喜欢|能|会)/.test(row.text))
  return choices.length === 1 ? choices[0] : undefined
}

export async function resolveMemoryRecallPlan(event: UnknownRecord = {}, query: unknown = "", context: RecallContext = {}): Promise<MemoryRecallPlan> {
  const prompt = String(query || "").trim()
  const text = stripMessageCodes(prompt)
  const group = groupKey(event)
  const speaker = userKey(event)
  // 普通文本也可能包含 CQ 示例，只有宿主提供的真实消息段可指定成员。
  const at = group ? mentionedUserIds({ ...event, msg: "", raw_message: "" }) : []
  const short = /[\p{L}\p{N}]/u.test(text) && (followUp.test(text) || /^(?:那|你觉得|你看|你说)?[他她](?:怎么样|吃什么|点啥|点什么|能行吗|行吗|怎么办)[?？]?$/.test(text))
  const anchor = short ? precedingQuestion(context, speaker, text) : undefined
  const topic = anchor?.text || (short ? context.quote?.text || (!context.messages?.length ? context.historyTopic : "") : "")
  const baseQuery = topic && short ? topic : text
  // “能吃多辣”保留原词，同时让双字分词匹配“吃辣”。不丢弃原有语义。
  const degree = baseQuery.match(/(?:能|可以)([\u4e00-\u9fff])多(?!少)([\u4e00-\u9fff])(?=[？?。吗呢]|$)/)
  const choice = short && topic?.match(/^我(?:也?要|想要|选)(?:超|很|特|特别|微|比较)([\u4e00-\u9fff])的[。！!]?$/)
  const lexicalQuery = [baseQuery, degree && degree[1] + degree[2], choice && choice[1]].filter(Boolean).join(" ")
  const semanticQuery = (topic && short ? [topic, text].filter(Boolean).join(" ") : text).replace(/(?:[Qq]{2}|@)\s*\d{5,}/g, "")
  const plan = (mode: MemoryRecallPlan["mode"], targetSource: MemoryRecallPlan["targetSource"], ids: string[] = []): MemoryRecallPlan => {
    const scopes = mode === "speaker" ? scopesFor(event)
      : mode === "target" || mode === "comparison" ? recallScopesFor(event, ids, { targetOnly: mode === "target" })
      : mode === "unresolved" ? [] : scopesFor(event).filter(scope => scope.scopeType === "group")
    return { speakerId: speaker, groupId: group, prompt, mode, scopes, targetSource, targetUserIds: ids, lexicalQuery, semanticQuery,
      allowVector: mode !== "unresolved" && (mode !== "speaker" || hasMemoryRecallIntent(semanticQuery) || question(semanticQuery) && /我|咱|平时|以前|今晚|今天|选|点|吃|喝|买/.test(semanticQuery)) }
  }
  if (!group || !text || bystander.test(text)) return plan("speaker", "self")
  const compare = hasSpeakerComparisonIntent(text)
  if (!compare && onlySelf.test(text) && !collective.test(text)) return plan("speaker", "self")
  const bot = (event.bot || {}) as UnknownRecord
  const bots = new Set([event.self_id, ...[bot.uin].flat(), "all", ""].map(String))
  const unresolved = () => plan("unresolved", "ambiguous")
  const target = (ids: string[], source: MemoryRecallPlan["targetSource"]) => {
    const others = [...new Set(ids)].filter(id => id !== speaker && !bots.has(id))
    if (!others.length) return ids.includes(speaker) ? plan("speaker", "self") : unresolved()
    if (others.length > 3 || (others.length > 1 && !/(?:谁|和|与|跟|都|们|比较|分别|各自)/.test(semanticQuery))) return unresolved()
    return plan(compare ? "comparison" : "target", source, others)
  }
  if (short && !topic && !context.quote && !at.length) return unresolved()
  if (!compare && discovery.test(baseQuery)) return plan("group", "topic")
  const activity = collective.test(baseQuery)
  const personal = compare || /谁|哪位|哪些人|可否/.test(text) || question(text) || short && (topic || context.quote || thirdPerson.test(text))
  if (!personal && !activity && !/怎么样[？?]?$/.test(text)) return plan("speaker", "self")
  if (at.length && personal) return target(at, "mention")
  if (short && context.quote?.author && !bots.has(context.quote.author)) {
    if (context.quote.mentions?.some(id => !bots.has(id) && id !== context.quote?.author)) return unresolved()
    return target([context.quote.author], "reply")
  }
  // 上一条消息的 @ 可能只是喊人，不能代替本轮提问者指定目标。
  if (anchor?.mentions?.some(id => !bots.has(id))) return unresolved()
  const named = await namesIn(group, anchor?.text || text, context.messages)
  if (named.ambiguous) return unresolved()
  if (named.ids.length) return target(named.ids, anchor ? "context" : "name")
  if (anchor && onlySelf.test(anchor.text) && anchor.author !== speaker) return target([anchor.author], "context")
  if (thirdPerson.test(text) || compare) {
    if (context.quote?.author) return target([context.quote.author], "reply")
    return unresolved()
  }
  if (activity) {
    const people = new Set<string>()
    for (const row of context.messages || []) {
      if (declined.test(row.text)) people.delete(row.author)
      else if (joined.test(row.text) && !bots.has(row.author)) people.add(row.author)
    }
    return people.size && people.size <= 3 ? plan("participants", "context", [...people]) : unresolved()
  }
  if (short && (!topic || anchor) && !onlySelf.test(text)) return unresolved()
  if (/^[^我你咱谁，。！？\s]{1,6}(?:能不能|能吃|会不会|喜欢|有没有|说过)/.test(text) && !/^(?:今天|晚上|现在|最近|之前|以前|你|咱|大家)/.test(text)) return unresolved()
  return plan("speaker", "self")
}
