import { requestActionText } from "./command-request.js"
import { commandGameText } from "./command-game.js"

/** 仅用于指令检索的词法投影，不改写发送文本、采集事实或动作授权。 */
export function commandLexicalText(value: unknown): string {
  return commandGameText(value)
    .replace(/会话|聊天/gu, "对话")
    .replace(/创建|全新/gu, "新建")
    .replace(/重置/gu, "清空")
    .replace(/停下/gu, "停止")
    .replace(/网页控制台|webui/gu, "管理界面")
    .replace(/活动安排/gu, "活动日历")
    .replace(/旅行札记|开拓月历|月度收入/gu, "月收入")
    .replace(/收支/gu, "收入")
    .replace(/祈愿/gu, "抽卡")
    .replace(/签到记录/gu, "签到历史")
    .replace(/指令说明|命令说明|帮助菜单/gu, "帮助")
    .replace(/查询|读取|显示/gu, "查看")
    .replace(/取消订阅|不再订阅/gu, "退订")
    .replace(/关联/gu, "绑定")
    .replace(/核心(?=配置)/gu, "")
    .replace(/(?<![a-z0-9_-])status(?![a-z0-9_-])/gu, "状态")
    .replace(/(?<![a-z0-9_-])enable(?![a-z0-9_-])/gu, "启用")
    .replace(/(?<![a-z0-9_-])disable(?![a-z0-9_-])/gu, "禁用")
}

// 提问语气不参与覆盖率；否定、强制、批量等操作约束始终保留给动作筛选。
const questionNoise = /(?:该发什么|要发什么|用什么指令|用哪个命令|用哪个入口|用哪个|哪条指令|什么指令|指令入口|的入口|入口在哪|入口|在哪看|在哪|哪里|有哪些|是什么|为什么|什么|怎么|怎样|如何|多少|请问|帮我找到|帮我|我只想|只想|我想|我要|想查|想看|看看|能看|先看|以前|以后|每天|最近|已经|当前|正在|这段|一段|这一段|这套|所用|采用|继续|还剩|支持|可用|完成|拥有|内容|信息|机器人的|机器人|指令|命令)/gu
const segmenter = new Intl.Segmenter("zh-CN", { granularity: "word" })
const functionWords = new Set(["我", "的", "里", "了", "都", "先", "把", "要", "用", "在", "有", "是", "该", "找", "只", "看", "查", "读", "瞧"])

export function commandQueryText(value: unknown): string {
  const positive = requestActionText(String(value ?? "").toLowerCase()).positive
  const projected = commandLexicalText(positive)
    .replace(/插件(?=帮助|菜单)|总(?=功能帮助|帮助|菜单)/gu, " ")
    .replace(/这个月|本月|当月|上个月|下个月/gu, "月")
    .replace(/获得|拿到|现在|这次|这回|本次/gu, " ")
    .replace(/只需要|只是|已有|哪里|哪儿|什么地方|什么位置|一下|自己的|自己|了解|能看到|能看|有没有|直接替我|专用|请指|麻烦|请|对应|操作|叫什么|叫|去|从/gu, " ")
    .replace(questionNoise, " ").replace(/只(?:查看|查询|读取|预览|查|读|看)|查看|想|哪个|基础/gu, " ").replace(/\s+/gu, " ").trim()
  // 只去掉独立虚词，不能从“用法、用量、里程”等业务词内部删字。
  return [...segmenter.segment(projected.replace(/了(?=[\s，,；;。.!！?？]|$)/gu, ""))].map(part => functionWords.has(part.segment) ? " " : part.segment).join("").trim()
}

/** 汉字按双字覆盖，避免把整段长问句作为额外的未命中项。 */
export function commandQueryTerms(value: unknown): string[] {
  const runs = commandQueryText(value).match(/[\p{Script=Han}]+|[a-z0-9_-]+/gu) || []
  return [...new Set(runs.flatMap(run => /^[\p{Script=Han}]+$/u.test(run)
    ? run.length > 1 ? Array.from({ length: run.length - 1 }, (_, index) => run.slice(index, index + 2)) : []
    : [run]))].slice(0, 120)
}

/** 对象比较以完整词语为主，不把“角色面板图片”的跨词片段当成额外对象。 */
export function commandObjectTerms(value: unknown): string[] {
  const source = commandQueryText(value)
  const words: string[] = []
  let singleCharacters = ""
  const flush = (): void => {
    if (singleCharacters.length > 1) words.push(...Array.from({ length: singleCharacters.length - 1 }, (_, index) => singleCharacters.slice(index, index + 2)))
    singleCharacters = ""
  }
  for (const part of segmenter.segment(source)) {
    if (part.isWordLike && /^\p{Script=Han}$/u.test(part.segment)) singleCharacters += part.segment
    else {
      flush()
      if (part.isWordLike && part.segment.length > 1) words.push(part.segment)
    }
  }
  flush()
  return [...new Set(words)]
}

export function commandTermWeights(terms: string[], documents: string[]): Map<string, number> {
  return new Map(terms.map(term => {
    const count = documents.filter(document => document.includes(term)).length
    // 未出现的跨词片段不是罕见业务词，不能获得最高权重。
    return [term, /^(?:astrbot|gscore|yunzai|trss)$/u.test(term) ? 0 : count ? 1 + Math.log((documents.length + 1) / (count + 1)) : 1]
  }))
}

export function commandTermCoverage(terms: string[], haystack: string, weights: Map<string, number>): number {
  const total = terms.reduce((sum, term) => sum + (weights.get(term) || 0), 0)
  const business = terms.filter(term => weights.get(term) !== 0)
  const coverage = business.filter(term => haystack.includes(term)).length / Math.max(1, business.length)
  return Math.max(coverage, total ? terms.reduce((sum, term) => sum + (haystack.includes(term) ? weights.get(term) || 0 : 0), 0) / total : 0)
}
