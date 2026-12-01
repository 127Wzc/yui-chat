/** Known framework IDs share the existing source namespace. */
const names = { yunzai: "TRSS / Yunzai", gscore: "GSCore", astrbot: "AstrBot" } as const
export type CommandFramework = keyof typeof names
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
export function frameworkText(text: string, framework: unknown): string {
  const label=frameworkLabel(framework)
  return label ? ["框架："+label,...text.split("\n").filter(line=>!/^\s*框架[：:]/u.test(line))].join("\n") : text
}
