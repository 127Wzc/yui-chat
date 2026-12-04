import { resolveKnowledgeResultLimit, searchKnowledgeDetailed as searchDocuments, type KnowledgeResult, type KnowledgeSearchOptions, type KnowledgeSearchResponse } from "./document-retrieval.js"
import { commandImports } from "./command-import.js"
import { buildPluginHelpRecommendations } from "./command-query-service.js"
import { resolveCommandGame, hasGameCatalogue } from "./command-game.js"

export { buildKnowledgePrompt, knowledgeQueryTerms } from "./document-retrieval.js"
export type { KnowledgeResult, KnowledgeSearchOptions, KnowledgePromptResult, RetrievalDiagnostics } from "./document-retrieval.js"

type Row = Record<string, any>

/** 公共知识查询：授权范围内并发召回，统一融合、可选重排及指令冲突处理。 */
export async function searchKnowledgeDetailed(event: Row, query: unknown, options: KnowledgeSearchOptions = {}): Promise<KnowledgeSearchResponse> {
  const response = await searchDocuments(event, query, { ...options, limit: resolveKnowledgeResultLimit(options.limit) })
  const matches = response.results.filter(item => item.knowledgeBaseId === "builtin-commands")
  if (!matches.length) return response
  options.signal?.throwIfAborted()
  const commands = (await commandImports.list()).map(row => ({ ...row.metadata, id: row.id, sourceId: row.sourceId, retrievalText: row.retrievalText, enabled: row.enabled }))
  const scope = resolveCommandGame(query, options.gameContext, commands)
  response.retrieval.gameScope = scope
  if (scope.needsClarification && hasGameCatalogue(commands)) {
    return { ...response, results: response.results.filter(item => item.knowledgeBaseId !== "builtin-commands"), retrieval: { ...response.retrieval, gameScope: scope, relevancePolicy: "game-clarification", clarification: scope.clarification } }
  }
  const help = buildPluginHelpRecommendations(commands, matches.map(item => ({ ...item.metadata.command, id: item.commandId, sourceId: item.metadata.importSourceId })), query)
  response.results = response.results.map(item => {
    if (item.knowledgeBaseId !== "builtin-commands") return item
    const command = item.metadata.command || {}
    const related = help.find(help => help.sourceId === item.metadata.importSourceId && (command.pluginKey ? help.pluginKey === command.pluginKey : help.pluginName === command.pluginName))
    if (!related) return item
    return { ...item, content: `插件帮助（导航入口，不代表本次功能命中或已执行）：${related.suggestedCommand}；权限：${related.permission || "未知"}\n${related.description || ""}\n原指令资料：\n${item.content}`, metadata: { ...item.metadata, pluginHelp: related } }
  })
  return response
}

export async function searchKnowledge(event: Row, query: unknown, options: KnowledgeSearchOptions = {}): Promise<KnowledgeResult[]> {
  return (await searchKnowledgeDetailed(event, query, options)).results
}
