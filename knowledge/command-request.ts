// 只识别明确的操作词；不从参数说明、函数名或原始正则推导动作和范围。
export const actionWords = /取消订阅|退订|订阅|导入|导出|新建|创建|生成|分析|开启|启用|关闭|停用|禁用|停止|停下|建立|绑定|綁定|关联|切换|切換|查看|查询|预览|读取|获取|拿到|删除|刪除|解除|解绑|清空|清除|清理|重置|移除|移出|刷新|更新|升级|重载|重新加载|设置|设定|选择|调整|修改|压缩|换|添加|加入|新增|查|读|看|瞧/gu
const actionAspect = new RegExp(`(${actionWords.source})(?:起来|一下|一遍)`, "gu")
export const negatedRequest = new RegExp(`不要|不想|不需要|无需|不是|而非|非强制|不强制|不允许|不能|勿|不用|[不别](?=(?:(?:替|帮|给)(?:我|我们|咱们))?(?:${actionWords.source}|强制|强行|全部|所有|批量))`, "u")
const actionKind = (word: string): string => {
  if (/^(建立|绑定|綁定|关联)$/u.test(word)) return "bind"
  if (/^(切换|切換)$/u.test(word)) return "switch"
  if (/^(查看|查询|预览|读取|获取|拿到|查|读|看|瞧)$/u.test(word)) return "read"
  if (/^(删除|刪除|解除|解绑|清空|清除|清理|移除|移出)$/u.test(word)) return "remove"
  if (word === "重置") return "remove"
  if (/^(刷新|更新|升级)$/u.test(word)) return "update"
  if (/^(重载|重新加载)$/u.test(word)) return "reload"
  if (/^(设置|设定|选择|调整|修改|换)$/u.test(word)) return "set"
  if (/^(新建|创建|生成)$/u.test(word)) return "create"
  if (/^(开启|启用)$/u.test(word)) return "enable"
  if (/^(关闭|停用|禁用)$/u.test(word)) return "disable"
  if (/^(停止|停下)$/u.test(word)) return "stop"
  if (/^(取消订阅|退订)$/u.test(word)) return "unsubscribe"
  if (/^(添加|加入|新增)$/u.test(word)) return "add"
  return word
}
export interface ActionEvidence { action: string; force: boolean; all: boolean }
interface ActionExclusion extends ActionEvidence { text: string }

/** 只解析明确的单月条件；不把“近十二个月”等跨月范围当作单月。 */
export function commandMonth(value: string, now = new Date()): { year: number; month: number } | null {
  const parts = new Intl.DateTimeFormat("en", { timeZone: "Asia/Shanghai", year: "numeric", month: "numeric" }).formatToParts(now)
  const year = Number(parts.find(p => p.type === "year")!.value), month = Number(parts.find(p => p.type === "month")!.value)
  const selectedYear = Number(value.match(/(\d{4})年/u)?.[1] || (year + (/前年/u.test(value) ? -2 : /去年/u.test(value) ? -1 : /明年/u.test(value) ? 1 : 0)))
  const explicit = value.match(/(?<!\d)(\d{1,2}|[一二两三四五六七八九十]{1,3})月/u)
  if (explicit) {
    const number = (s: string): number => /^\d+$/u.test(s) ? Number(s) : s === "十" ? 10 : s.startsWith("十") ? 10 + "一二三四五六七八九".indexOf(s.slice(1)) + 1 : "一二三四五六七八九".indexOf(s.replace("两", "二")) + 1
    const selected = number(explicit[1])
    return selected >= 1 && selected <= 12 ? { year: selectedYear, month: selected } : null
  }
  const shift = /上个?月/u.test(value) ? -1 : /下个?月/u.test(value) ? 1 : /本月|当月|这个月|月度/u.test(value) ? 0 : null
  if (shift === null) return null
  const date = new Date(Date.UTC(selectedYear, month - 1 + shift, 1))
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 }
}
/** 只解析有明确正向操作的对比句；单独的否定仍保持歧义。 */
export function requestActionText(value: string): { positive: string; excluded: ActionExclusion[] } {
  if (/^\s*[#/*!]/u.test(value)) return { positive: value, excluded: [] }
  const resolved = value
    .replace(actionAspect, "$1")
    .replace(/(?:查看|查|读|看|瞧)(?:一眼|一下|一遍)/gu, "查看")
    .replace(/不想继续(?=自动)/gu, "关闭")
    .replace(/不再订阅/gu, "退订")
    .replace(/取消\s*([^，,；;。.!！?？\n]*?)订阅/gu, "退订 $1")
    .replace(/别继续(?:跑|运行|执行)了?/gu, "停止")
    .replace(/([查读看瞧])一?\1/gu, "$1")
    .replace(/想(?:知道|了解)([^，,；;。]*)/gu, (phrase, object: string) => actionEvidence(object) ? phrase : `查看${object}`)
    .replace(/在哪看|哪里看|看看/gu, "查看")
    // “查看我导入的记录”中的导入描述已有数据，不是要求再次导入或查看导入教程。
    .replace(/((?:查看|查询|读取|预览|看)[^，,；;。\n]{0,12}?)(?:已经|已)?导入(?:过)?的(?=[^，,；;。\n]{0,20}(?:记录|数据))/gu, "$1")
  const clauses = resolved.split(/[，,；;]/u)
  const positive: string[] = [], excluded: ActionExclusion[] = []
  for (const clause of clauses) {
    const negative = clause.match(/^\s*(?:不|不要|不用|别用|别)(.+)$/u)
    const action = negative && actionEvidence(negative[1])
    if (positive.some(part => actionEvidence(part)) && action) excluded.push({ ...action, text: negative![1] })
    else positive.push(clause)
  }
  return { positive: positive.join(" "), excluded }
}
export function actionEvidence(value: string): ActionEvidence | null {
  const matches = [...value.matchAll(actionWords)].filter(match => actionKind(match[0]) === "read" ||
    (!value.slice(match.index! + match[0].length).startsWith("状态") && !/(?:是否|有无)$/u.test(value.slice(0, match.index))))
  if (!matches.length) return /状态|(?:是否|有无)(?:启用|开启|关闭|禁用|停用)/u.test(value) ? { action: "read", force: false, all: false } : null
  // “切换绑定账号”中绑定是对象描述；连接词引入的另一动作则保留歧义。
  const leading = matches[0]
  if (matches.slice(1).some(match => actionKind(match[0]) !== actionKind(leading[0]) && /和|与|及|或|、|\/|然后|同时|并且|之后|以后|再/u.test(value.slice(leading.index! + leading[0].length, match.index)))) return null
  const declaredAnalysis = value.replace(/^\s*(?:\[[^\]\n]*\]\s*)*/u, "").startsWith("分析")
  const readOnly = /只(?:想|需要)?(?:查看|预览|读取|查|看|读|瞧)/u.test(value) ? matches.find(match => actionKind(match[0]) === "read") : undefined
  const first = readOnly || (declaredAnalysis ? leading : matches.find(match => !["bind", "分析"].includes(actionKind(match[0]))) || leading)
  return { action: actionKind(first[0]), force: /强制|强行/u.test(value), all: /全部|所有|批量|批处理|全量|清空/u.test(value) }
}
