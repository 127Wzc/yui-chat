/** Known framework IDs share the existing source namespace. */
const names = { yunzai: "TRSS / Yunzai", gscore: "GSCore", astrbot: "AstrBot" } as const
export type CommandFramework = keyof typeof names
export const COMMAND_FRAMEWORKS: readonly CommandFramework[] = Object.freeze(Object.keys(names) as CommandFramework[])
export function commandFramework(value: unknown): CommandFramework | undefined {
  return typeof value === "string" && Object.hasOwn(names,value) ? value as CommandFramework : undefined
}
export function frameworkLabel(value: unknown): string {
  const key=commandFramework(value)
  return key ? names[key] : ""
}
/** 框架名称是固定身份；英文名称不能作为另一个标识的一部分命中。 */
export function mentionedCommandFrameworks(query: string): CommandFramework[] {
  return (Object.keys(names) as CommandFramework[]).filter(key =>
    names[key].split(/\s*\/\s*/u).some(name => new RegExp(`(?<![a-z0-9_-])${name}(?![a-z0-9_-])`, "iu").test(query)),
  )
}
/** 显式范围优先；自然问句只提及一个已知框架时在候选限额前限定该框架。 */
export function resolveCommandQueryFramework(query: unknown, explicit?: unknown): CommandFramework | undefined {
  const selected = commandFramework(explicit)
  if (selected) return selected
  const mentioned = mentionedCommandFrameworks(String(query ?? ""))
  return mentioned.length === 1 ? mentioned[0] : undefined
}
export function frameworkText(text: string, framework: unknown): string {
  const label=frameworkLabel(framework)
  return label ? ["框架："+label,...text.split("\n").filter(line=>!/^\s*框架[：:]/u.test(line))].join("\n") : text
}
