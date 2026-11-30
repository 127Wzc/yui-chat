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
export function frameworkText(text: string, framework: unknown): string {
  const label=frameworkLabel(framework)
  return label ? ["框架："+label,...text.split("\n").filter(line=>!/^\s*框架[：:]/u.test(line))].join("\n") : text
}
