import { commandRetrievalValues } from "./command-retrieval-text.js"

type Row = Record<string, unknown>
const games = {
  genshin: { name: "原神", names: /原神|(?<![a-z0-9_-])genshin(?: impact)?(?![a-z0-9_-])/iu, clues: /原石|树脂|圣遗物|旅行札记/u, aliases: ["原神"] },
  starrail: { name: "星铁", names: /星穹铁道|星铁|崩铁|(?<![a-z0-9_-])(?:starrail|sr)(?![a-z0-9_-])/iu, clues: /星琼|开拓力|遗器|光锥|古老梦华|开拓月历/u, aliases: ["星铁", "sr"] },
  zzz: { name: "绝区零", names: /绝区零|(?<![a-z0-9_-])zzz(?![a-z0-9_-])/iu, clues: /菲林|邦布券|邦布|驱动盘/u, aliases: ["绝区零", "zzz"] },
  honor: { name: "王者荣耀", names: /王者(?:荣耀)?|(?<![a-z0-9_-])gloryofkings(?![a-z0-9_-])/iu, clues: /王者营地|巅峰分|排位星数|铭文出装/u, aliases: ["王者"] },
  nte: { name: "异环", names: /异环|(?<![a-z0-9_-])(?:nteuid|nte|yh)(?![a-z0-9_-])/iu, clues: /喵呜快报/u, aliases: ["异环", "nte", "yh"] },
  waves: { name: "鸣潮", names: /鸣潮|(?<![a-z0-9_-])(?:xutheringwavesuid|scoreecho|roversign|ww|wuthering waves)(?![a-z0-9_-])/iu, clues: /声骸|星声|结晶波片/u, aliases: ["鸣潮", "ww"] },
  huanta: { name: "幻塔", names: /幻塔/iu, clues: /(?!)/u, aliases: ["幻塔"] },
} as const
export type CommandGame = keyof typeof games
const ids = Object.keys(games) as CommandGame[]
// 仅专属插件可用于排除其他游戏；genshin、miao-plugin 是共用入口，不能据此归类。
const dedicated: Record<string, CommandGame> = { "starrail-plugin": "starrail", "zzz-plugin": "zzz", "gloryofkings-plugin": "honor", xutheringwavesuid: "waves", scoreecho: "waves", roversign: "waves" }
const shared: Record<string, CommandGame[]> = { genshin: ["genshin", "starrail", "zzz"], "miao-plugin": ["genshin", "starrail"], nteuid: ["nte", "huanta"] }
export interface CommandGameScope {
  games: CommandGame[]
  source: "query" | "clue" | "context" | "none"
  evidence: string[]
  needsClarification: boolean
  clarification: string
  searchQuery: string
}
const mentions = (value: string, clues = false): CommandGame[] => ids.filter(id => (clues ? games[id].clues : games[id].names).test(value.replace(/(?:nteuid|nte|yh)(?=幻塔)/giu, "")))
const gameRequest = /抽卡|祈愿|体力|角色.*面板|面板.*角色|角色列表|收入|收支|天赋材料|角色素材|皮肤|排位|巅峰|声骸|圣遗物|遗器/u

/** context 仅为本轮回复模型已确认承接的短话题；不扫描群友最近发言、不保存玩家游戏标签。 */
export function resolveCommandGame(query: unknown, context: unknown = "", catalogue: readonly Row[] = []): CommandGameScope {
  const original = String(query ?? "").trim().slice(0, 4000)
  // 明确排除的游戏不能成为当前范围；不删除真实命令中的任何文本。
  const excluded = /^[#/*!]/u.test(original) ? [] : ids.filter(id => new RegExp(`(?:不是|不要|不看|不查|别看|别查)\\s*(?:${games[id].names.source})`, "iu").test(original))
  const positive = excluded.reduce((value, id) => value.replace(new RegExp(`(?:不是|不要|不看|不查|别看|别查)\\s*(?:${games[id].names.source})`, "giu"), " "), original)
  const pluginNames = Object.entries(dedicated).filter(([plugin]) => {
    const escaped = plugin.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
    return new RegExp(`(?<![a-z0-9_-])${escaped}(?![a-z0-9_-])`, "iu").test(positive)
  })
  const named = [...new Set([...mentions(positive), ...pluginNames.map(([, game]) => game)])], clues = mentions(positive, true).filter(id => !excluded.includes(id))
  const contextText = String(context ?? "").slice(0, 1000)
  const contextNames = mentions(contextText)
  const contextual = (contextNames.length ? contextNames : mentions(contextText, true)).filter(id => !excluded.includes(id))
  const continuation = gameRequest.test(original) || /^(?:那|这个|那个|它|这些)|收入|月历|札记|快报|原图/u.test(original)
  const selected = named.length ? named : clues.length ? clues : contextual.length === 1 && continuation ? contextual : []
  const source = named.length ? "query" : clues.length ? "clue" : selected.length ? "context" : "none"
  // 其他已导入游戏的真实命令前缀也可提供明确入口，不能因本表未列出就反复追问。
  const cataloguePrefix = catalogue.some(command => (Array.isArray(command.prefixes) ? command.prefixes : []).some(value => {
    const prefix = String(value).toLowerCase()
    const input = original.toLowerCase().replace(/^[#/*!]/u, "")
    return prefix.length >= 2 && input.startsWith(prefix) && !/^[a-z0-9_-]/u.test(input.slice(prefix.length, prefix.length + 1))
  }))
  // 用户明确对比多游戏时保留多个范围，不默认选一个；不明指代才澄清。
  const multiple = selected.length > 1 && !/对比|比较|分别|各自|都|和|与|及/u.test(positive)
  const needsClarification = !/^[#/*!]/u.test(original) && gameRequest.test(original) && ((!selected.length && !cataloguePrefix) || multiple)
  const clarification = needsClarification ? "你想查询哪个游戏的相关指令？请说明游戏名称；如果是在承接前文，也可以说明所指的话题。" : ""
  const evidence = selected.map(id => (source === "context" ? contextText.match(games[id].names)?.[0] || contextText.match(games[id].clues)?.[0] : positive.match(named.length ? games[id].names : games[id].clues)?.[0]) || pluginNames.find(([, game]) => game === id)?.[0] || games[id].name)
  const prefix = source === "context" || source === "clue" ? selected.map(id => games[id].name).join(" ") : ""
  const search = named.length === 1 ? positive : original
  return { games: selected, source, evidence, needsClarification, clarification, searchQuery: prefix && !/^[#/*!]/u.test(original) ? `${prefix} ${search}` : search }
}

/** 词法同义投影保留业务词；只归一已确认的游戏名及有边界的命令前缀。 */
export function commandGameText(value: unknown): string {
  return String(value ?? "").toLowerCase()
    .replace(/星穹铁道|崩铁|(?<![a-z0-9_-])(?:starrail|sr)(?![a-z0-9_-])/gu, "星铁")
    .replace(/(?<![a-z0-9_-])zzz(?![a-z0-9_-])/gu, "绝区零")
    .replace(/王者荣耀/gu, "王者")
    .replace(/(?<![a-z0-9_-])(?:nte|yh)(?![a-z0-9_-])/gu, "异环")
    .replace(/(?<![a-z0-9_-])(?:ww|wuthering waves)(?![a-z0-9_-])/gu, "鸣潮")
    // 游戏名与后续业务词分开，避免 NTE公告 -> 异环公告产生无意义的“环公”覆盖项。
    .replace(/原神|星铁|绝区零|王者|异环|鸣潮/gu, " $& ").replace(/\s+/gu, " ").trim()
}

export function commandGameTerms(scope: CommandGameScope): string[] {
  return scope.games.flatMap(id => [...games[id].aliases])
}

/** 专属插件、标题明确限定的指令可严格区分；范围不完整的共用入口仍保留。 */
export function commandMatchesGame(command: Row, scope: CommandGameScope): boolean {
  if (!scope.games.length) return true
  const title = String(command.title || "")
  const declared = String(command.retrievalText || "").match(/^游戏[：:]([^\n]+)/mu)?.[1]
  const titleNames = mentions(declared || title)
  const titleGames = titleNames.length ? titleNames : mentions(title, true)
  const plugin = String(command.pluginKey || "").toLowerCase()
  const pluginGame = dedicated[plugin]
  const supported = titleGames.length ? titleGames : pluginGame ? [pluginGame] : shared[plugin] || []
  return !supported.length || supported.some(id => scope.games.includes(id))
}

export function hasGameCatalogue(commands: readonly Row[]): boolean {
  return commands.some(command => command.enabled !== false && (dedicated[String(command.pluginKey || "").toLowerCase()] || mentions(`${command.title || ""}\n${commandRetrievalValues(command.retrievalText || "")}`).length))
}

/** 在候选限额前排除明确属于其他游戏的专属插件；值全部来自本模块固定清单。 */
export function commandGameSql(scope: CommandGameScope): string {
  const excluded = Object.entries(dedicated).filter(([, game]) => scope.games.length && !scope.games.includes(game)).map(([plugin]) => `'${plugin}'`)
  return excluded.length ? `(b.id<>'builtin-commands' OR lower(COALESCE(json_extract(d.metadata_json,'$.command.pluginKey'),'')) NOT IN (${excluded.join(",")}))` : "1=1"
}
