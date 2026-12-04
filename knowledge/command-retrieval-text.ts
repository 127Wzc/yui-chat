type Row = Record<string, unknown>

/** 字段标签描述文档结构，不是业务命中证据；正文和索引仍保留原格式。 */
export function commandRetrievalValues(value: unknown): string {
  return String(value ?? "")
    .replace(/^[ \t]*可信状态[：:][^\n]*(?:\n|$)/gmu, "")
    .replace(/^\s*(?:游戏|框架|插件名称|插件标识|指令|用途|参数|示例|权限|别名|前置条件|可信状态|使用说明|常见问法|示例指令)[：:][ \t]*/gmu, "")
}

/** 去掉采集实现字段；原始事实始终保留在 metadata 中。兼容多行正则。 */
export function cleanCommandRetrievalText(value: unknown, metadata: Row = {}): string {
  const lines = String(value ?? "").replace(/\r\n?/gu, "\n").split("\n")
  const output: string[] = []
  let skipping = false, regexRemaining = 0
  for (const line of lines) {
    if (regexRemaining > 0) { regexRemaining--; continue }
    const field = line.match(/^\s*([^：:\n]{1,32})[：:]/u)?.[1].trim()
    if (field && ["priority", "regexp", "regexpFlags"].includes(field)) {
      skipping = true
      if (field === "regexp") regexRemaining = Math.max(0, String(metadata.regexp || "").split("\n").length - 1)
      continue
    }
    if (field) skipping = false
    if (!skipping) output.push(line)
  }
  return output.join("\n").trim()
}

/** 事件/内部监听保留在目录中，但不伪装成可以发送的指令。 */
export function isSendableCommand(command: Row): boolean {
  const event = String(command.event || "message")
  if (/^(?:notice|request|meta_event)(?:\.|$)/u.test(event)) return false
  // 具体正则只能证明入口存在，不能证明参数格式或发送示例已经核实。
  const example = typeof command.suggestedCommand === "string" ? command.suggestedCommand.trim() : ""
  return Boolean(example && !/待核实|无法确认/u.test(example))
}
