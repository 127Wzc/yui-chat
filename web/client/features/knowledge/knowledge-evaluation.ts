import { computed, nextTick, onUnmounted, ref, watch } from "vue"
import { confirmAction, request, setDirtyScope, toast } from "../../app/store/store.js"
import { errorMessage } from "../../shared/data.js"
import { EvaluationCase, KnowledgeEvaluationHistory } from "./knowledge-evaluation-history.js"

type Row = Record<string, any>
const base = "/api/knowledge/evaluation"
const clone = (value: any): any => JSON.parse(JSON.stringify(value))
const options = (values: Record<string, string>): Row[] => Object.entries(values).map(([value, label]) => ({ value, label }))
const kinds = { positive: "应该找到答案", negative: "没有对应功能", ambiguous: "需要先问清楚", policy: "需要说明条件" }
const kindDescriptions: Record<string, string> = {
  positive: "题库中有能满足这个问题的指令或资料，检查是否找到正确入口。",
  negative: "题库没有这个功能，应说明没有找到，不能推荐其他功能代替。",
  ambiguous: "还缺游戏、账号或具体操作等信息，应先追问，不能直接猜一个指令。",
  policy: "涉及权限、参数或其他前提，需要核对是否说明条件；找到候选不代表可以执行。",
}
const queryTypes = { exact: "直接发送的指令", paraphrase: "平常聊天的说法", typo: "带错别字的问法", boundary: "特殊情况问法" }
const actions = { recommend: "推荐指令", "no-match": "说明没有对应功能", clarify: "先问清楚缺少的信息", "explain-restriction": "说明权限或前置条件" }
const modeNames = { lexical: "仅关键词", hybrid: "混合检索", "hybrid-rerank": "混合 + 重排" }
const modes = Object.keys(modeNames)
const frameworks = { "": "不限框架", yunzai: "TRSS / Yunzai", gscore: "GSCore", astrbot: "AstrBot" }
const statusNames: Record<string, string> = { queued: "准备中", running: "评测中", completed: "已完成", failed: "出错，未测完", cancelled: "已取消", interrupted: "已中断" }
const lines = (text: string): string[] => text.split("\n").map(s => s.trim()).filter(Boolean)
function download(value: unknown, name: string): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }))
  const link = document.createElement("a"); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const KnowledgeEvaluation = {
  name: "KnowledgeEvaluation", props: { open: Boolean }, emits: ["close"], components: { EvaluationCase, KnowledgeEvaluationHistory },
  setup(props: { open: boolean }, { emit }: { emit: (event: string) => void }) {
    const overview = ref<Row | null>(null), busy = ref(false), loading = ref(false), loadError = ref("")
    const view = ref("results"), history = ref<Row | null>(null), historyActive = ref<Row | null>(null)
    const query = ref(""), kind = ref(""), selectedId = ref("")
    const questionList = ref<Row | null>(null)
    const editor = ref(false), targetEditor = ref(false), caseDraft = ref<Row>({}), targetDraft = ref<Row>({}), checksText = ref(""), conditionsText = ref("")
    const caseRevision = ref(0), targetRevision = ref(0), caseBaseline = ref(""), targetBaseline = ref("")
    const commandQuery = ref(""), commandOptions = ref<Row[]>([]), targetQuery = ref("")
    let disposed = false, overviewVersion = 0, commandVersion = 0, polling = false
    let refreshRequest: Promise<void> | null = null, activeRequest: Promise<void> | null = null
    const currentDataset = computed<Row>(() => overview.value?.dataset || { cases: [], targets: [] })
    const dataset = currentDataset
    const targets = computed<Row[]>(() => dataset.value.targets || [])
    const targetsById = computed(() => new Map(targets.value.map(t => [t.id, t])))
    const activeRun = historyActive
    const targetOptions = computed(() => currentDataset.value.targets.map((t: Row) => ({ value: t.id, label: t.example || t.meaning, description: t.meaning, meta: [frameworks[t.selector.framework as keyof typeof frameworks], t.pluginName || t.selector.pluginKey].filter(Boolean).join(" · ") })))
    const forbiddenOptions = computed(() => {
      const accepted = new Set((caseDraft.value.expected?.relevantGroups || []).flat())
      return targetOptions.value.map((o: Row) => ({ ...o, disabled: accepted.has(o.value) }))
    })
    function groupTargetOptions(index: number): Row[] {
      const expected = caseDraft.value.expected
      const excluded = new Set([...(expected?.forbiddenTargets || []), ...(expected?.relevantGroups || []).flatMap((g: string[], i: number) => i === index ? [] : g)])
      return targetOptions.value.map((o: Row) => ({ ...o, disabled: excluded.has(o.value) }))
    }
    const targetList = computed<Row[]>(() => currentDataset.value.targets.filter((t: Row) => !targetQuery.value || [t.id, t.example, t.meaning, t.pluginName].join(" ").toLowerCase().includes(targetQuery.value.toLowerCase())))
    const caseTargets = (c: Row): Row[] => (c.expected?.relevantGroups || []).flat().map((id: string) => targetsById.value.get(id)).filter(Boolean)
    const filtered = computed<Row[]>(() => dataset.value.cases.filter((c: Row) => {
      if (kind.value && c.kind !== kind.value) return false
      if (query.value && ![c.id, c.query, c.family, ...caseTargets(c).map(t => `${t.example} ${t.meaning} ${t.pluginName}`)].join(" ").toLowerCase().includes(query.value.toLowerCase())) return false
      return true
    }))
    const selected = computed<Row | undefined>(() => filtered.value.find(c => c.id === selectedId.value) || filtered.value[0])
    const caseSignature = (): string => JSON.stringify([caseDraft.value, checksText.value])
    const targetSignature = (): string => JSON.stringify([targetDraft.value, conditionsText.value])
    const caseDirty = computed(() => editor.value && caseSignature() !== caseBaseline.value)
    const targetDirty = computed(() => targetEditor.value && targetSignature() !== targetBaseline.value)
    watch(caseDirty, v => setDirtyScope("knowledge-evaluation-case", v))
    watch(targetDirty, v => setDirtyScope("knowledge-evaluation-target", v))
    function selectQuestionPage(page: number): void {
      const values = filtered.value.slice((page - 1) * 40, page * 40)
      if (!values.some(c => c.id === selectedId.value)) selectedId.value = values[0]?.id || ""
    }
    const selectedQuestionPage = (): number => Math.floor(Math.max(0, filtered.value.findIndex(c => c.id === selectedId.value)) / 40) + 1
    watch(filtered, values => {
      if (!values.some(c => c.id === selectedId.value)) selectedId.value = values[0]?.id || ""
      questionList.value?.go(selectedQuestionPage())
    }, { flush: "post" })
    watch(questionList, list => list?.go(selectedQuestionPage()))
    async function loadOverview(): Promise<void> {
      const version = ++overviewVersion
      const data = await request(`${base}/dataset`) as Row
      if (disposed || version !== overviewVersion) return
      overview.value = data
    }
    async function loadActive(): Promise<void> {
      if (activeRequest) return activeRequest
      activeRequest = request(`${base}/runs?page=1&pageSize=1`).then(response => {
        if (!disposed && view.value === "questions") historyActive.value = (response as Row).active
      }).finally(() => { activeRequest = null })
      return activeRequest
    }
    async function refresh(): Promise<void> {
      if (view.value === "results") { await history.value?.refreshView(); return }
      if (refreshRequest) return refreshRequest
      loading.value = true; loadError.value = ""
      refreshRequest = Promise.all([loadOverview(), loadActive()]).then(() => {}).catch(error => {
        if (!disposed) loadError.value = errorMessage(error)
      }).finally(() => { if (!disposed) loading.value = false; refreshRequest = null })
      return refreshRequest
    }
    watch([() => props.open, view], ([open]) => { if (open && view.value === "questions") void refresh() }, { immediate: true })
    const timer = setInterval(async () => { if (!props.open || view.value !== "questions" || !activeRun.value || polling || disposed) return; polling = true; try { await loadActive() } catch { /* 下次重试状态读取，不启动模型调用。 */ } finally { polling = false } }, 2500)
    onUnmounted(() => { disposed = true; overviewVersion++; commandVersion++; clearInterval(timer); setDirtyScope("knowledge-evaluation-case", false); setDirtyScope("knowledge-evaluation-target", false) })
    async function discard(dirty: boolean): Promise<boolean> { return !dirty || await confirmAction({ title: "放弃未保存的修改？", message: "已保存的题库和历史评测不会改变。", confirmText: "放弃修改" }) }
    async function close(): Promise<void> { if (!busy.value && await discard(caseDirty.value || targetDirty.value)) emit("close") }
    async function closeCase(): Promise<void> { if (!busy.value && await discard(caseDirty.value)) editor.value = false }
    async function closeTarget(): Promise<void> { if (!busy.value && await discard(targetDirty.value)) targetEditor.value = false }
    async function editCase(c?: Row): Promise<void> {
      if (!await discard(caseDirty.value)) return
      caseDraft.value = c ? clone(c) : { family: "manual", kind: "positive", split: "evaluation", queryType: "paraphrase", query: "", context: { role: "member", channel: "group" }, expected: { relevantGroups: [[]], forbiddenTargets: [], action: "recommend", checks: [] } }
      checksText.value = caseDraft.value.expected.checks.join("\n"); caseRevision.value = overview.value?.revision || 0; editor.value = true; caseBaseline.value = caseSignature()
    }
    async function saveCase(): Promise<void> {
      if (busy.value) return
      const c = clone(caseDraft.value)
      c.expected.checks = lines(checksText.value)
      c.expected.relevantGroups = c.expected.relevantGroups.map((group: string[]) => group.filter(Boolean)).filter((group: string[]) => group.length)
      busy.value = true
      try { const saved = await request(`${base}/cases${c.id ? "/" + encodeURIComponent(c.id) : ""}`, { method: c.id ? "PUT" : "POST", body: JSON.stringify({ case: c, expectedRevision: caseRevision.value }) }) as Row; editor.value = false; query.value = ""; kind.value = ""; selectedId.value = c.id || saved.dataset.cases.at(-1)?.id || ""; await loadOverview(); toast("题目已保存；旧评测保留原快照，新版本需重新评测") }
      catch (error) { toast(errorMessage(error)) } finally { busy.value = false }
    }
    function changeKind(): void {
      const kind = caseDraft.value.kind
      caseDraft.value.expected.action = kind === "negative" ? "no-match" : kind === "ambiguous" ? "clarify" : kind === "policy" ? "explain-restriction" : "recommend"
      if (kind === "negative") caseDraft.value.expected.relevantGroups = []
      else if (!caseDraft.value.expected.relevantGroups.length) caseDraft.value.expected.relevantGroups = [[]]
    }
    async function deleteCase(c: Row): Promise<void> {
      if (busy.value || !await confirmAction({ title: "删除这道题？", message: c.query, detail: "只从当前题库移除，历史评测里的题目和结果继续保留。", confirmText: "删除题目" })) return
      busy.value = true
      try { await request(`${base}/cases/${encodeURIComponent(c.id)}`, { method: "DELETE", body: JSON.stringify({ expectedRevision: overview.value?.revision }) }); await loadOverview(); toast("已从当前题库删除") } catch (error) { toast(errorMessage(error)) } finally { busy.value = false }
    }
    async function editTarget(t?: Row): Promise<void> {
      if (!await discard(targetDirty.value)) return
      targetDraft.value = t ? clone(t) : { example: "", meaning: "", pluginName: "", selector: { pluginKey: "", fnc: "", regexp: "", regexpFlags: "" }, declaredPermission: "unknown", evidence: [] }
      conditionsText.value = (t?.executionConditions || []).join("\n"); targetRevision.value = overview.value?.revision || 0; targetEditor.value = true; targetBaseline.value = targetSignature(); commandOptions.value = []
    }
    async function searchCommands(): Promise<void> { const version = ++commandVersion; try { const data = await request(`${base}/commands?q=${encodeURIComponent(commandQuery.value)}`) as Row; if (!disposed && version === commandVersion) commandOptions.value = data.commands } catch (error) { toast(errorMessage(error)) } }
    async function useCommand(c: Row): Promise<void> { if (!await discard(targetDirty.value)) return; targetDraft.value = { ...clone(c), ...(targetDraft.value.id ? { id: targetDraft.value.id } : {}) }; conditionsText.value = ""; targetBaseline.value = "" }
    async function saveTarget(): Promise<void> {
      if (busy.value) return
      busy.value = true
      const target = { ...clone(targetDraft.value), executionConditions: lines(conditionsText.value) }
      try { const data = await request(`${base}/targets${target.id ? "/" + encodeURIComponent(target.id) : ""}`, { method: target.id ? "PUT" : "POST", body: JSON.stringify({ target, expectedRevision: targetRevision.value }) }) as Row; targetEditor.value = false; if (editor.value) caseRevision.value = data.revision; await loadOverview(); toast("预期目标已保存") } catch (error) { toast(errorMessage(error)) } finally { busy.value = false }
    }
    async function importFile(event: Event): Promise<void> {
      const input = event.target as HTMLInputElement, file = input.files?.[0]; input.value = ""
      if (!file) return
      if (file.size > 24 * 1024 * 1024) { toast("文件最多24 MiB"); return }
      try {
        const data = JSON.parse(await file.text()), dataset = data.dataset || data
        if (!await confirmAction({ title: "用导入文件替换当前题库？", message: `文件包含 ${dataset.cases?.length || 0} 道题、${dataset.targets?.length || 0} 个目标。历史评测保留原快照。`, confirmText: "替换当前题库" })) return
        busy.value = true
        await request(`${base}/dataset`, { method: "PUT", body: JSON.stringify({ dataset, expectedRevision: overview.value?.revision }) })
        await loadOverview(); toast("题库导入完成，历史成绩保留")
      } catch (error) { toast(errorMessage(error)) } finally { busy.value = false }
    }
    async function start(): Promise<void> {
      if (busy.value) return
      busy.value = true
      try {
        const { plan } = await request(`${base}/plan`) as Row
        const accepted = await confirmAction({ title: `开始 ${plan.questions} 道题的三策略评测？`, message: `Embedding：${plan.embedding}；重排：${plan.reranker}。最多 ${plan.maxEmbeddingCalls} 次嵌入和 ${plan.maxRerankCalls} 次重排，可能产生费用。`, detail: `发送到 ${plan.destinations.join("、")}：题库问法和候选指令说明。不发送聊天、个人记忆或配置密钥（密钥仅用于服务鉴权）。使用隔离副本，固定当前题库与配置。`, confirmText: "开始真实评测", tone: "warn" })
        if (!accepted) return
        await request(`${base}/start`, { method: "POST", body: JSON.stringify({ expectedRevision: plan.revision, signature: plan.signature }) }) as Row
        view.value = "results"; await nextTick(); history.value?.showList(); await history.value?.refresh(1); toast("评测已启动，可以关闭页面，稍后查看进度")
      } catch (error) { toast(errorMessage(error)) } finally { busy.value = false }
    }
    async function cancel(): Promise<void> { if (!activeRun.value || !await confirmAction({ title: "取消当前评测？", message: "已发生的模型调用仍计入用量，已完成的分组结果会保留。", confirmText: "取消评测" })) return; try { await request(`${base}/runs/${encodeURIComponent(activeRun.value.id)}/cancel`, { method: "POST", body: "{}" }); await refresh() } catch (error) { toast(errorMessage(error)) } }
    const resultLabel = (c: Row, row: Row | null): string => {
      if (!row) return "还没测试"
      if (row.status !== "ok") return "这道题没有测完"
      if (c.expected.forbiddenTargets.some((id: string) => row.matchedIds.includes(id))) return "混入不该推荐的指令"
      if (c.kind === "negative") return row.results.length ? "不该推荐却给了指令" : "没有乱推荐"
      if (c.kind === "ambiguous" && !row.results.length && row.retrieval?.clarification) return "已经先问清楚"
      if (c.kind === "ambiguous") return row.results.length ? "直接给了指令，需要核对" : "没给指令，还需核对是否追问"
      if (c.kind === "policy") return "需要核对权限或使用条件"
      if (!row.hit) return "没找到预期指令"
      if (!c.expected.relevantGroups.every((g: string[]) => g.some(id => row.matchedIds.includes(id)))) return "只找到部分所需指令"
      return c.scope === "search" ? row.firstHit ? "首条就是预期资料" : "前几条里找到预期资料" : row.firstHit ? "首条就是预期指令" : "前几条里找到预期指令"
    }
    const resultPass = (c: Row, row: Row | null): boolean => Boolean(row?.status === "ok" && !c.expected.forbiddenTargets.some((id: string) => row.matchedIds.includes(id)) && (c.kind === "negative" ? !row.results.length : c.kind === "positive" && row.hit && c.expected.relevantGroups.every((g: string[]) => g.some(id => row.matchedIds.includes(id)))))
    const correct = (c: Row, row: Row, index: number): boolean => c.expected.relevantGroups.flat().includes(row.matchedIds[index])
    const presentation = { kinds, kindDescriptions, actions, queryTypes, frameworks, modes, modeNames, statusNames, options, resultLabel, resultPass, correct, download,
      percent: (v: unknown) => typeof v === "number" ? `${(v * 100).toFixed(1)}%` : "—", milliseconds: (v: unknown) => typeof v === "number" ? `${v.toFixed(1)} ms` : "—", date: (v: string | number) => new Date(v).toLocaleString(),
    }
    return { ...presentation, presentation, history, historyActive, questionList, selectQuestionPage, overview, busy, loading, loadError, view, query, kind, selectedId, filtered, selected, dataset, currentDataset, targetsById, activeRun, forbiddenOptions, groupTargetOptions, targetList, targetQuery, editor, targetEditor, caseDraft, targetDraft, checksText, conditionsText, commandQuery, commandOptions, caseTargets, close, refresh, editCase, closeCase, saveCase, changeKind, deleteCase, editTarget, closeTarget, saveTarget, searchCommands, useCommand, importFile, start, cancel }

  },
  template: `
  <SideDrawer :open="open" title="指令检索评测" subtitle="维护题库与预期答案，核对关键词、混合检索和重排的真实结果。" icon="search" width="1380px" @close="close">
    <div class="evaluation-workspace">
      <div class="evaluation-toolbar"><RadioGroup v-model="view" label="评测工作区" :options="[{value:'questions',label:'题库维护'},{value:'results',label:'评测记录'}]"/><div class="row"><button class="btn small outline" :disabled="loading" @click="refresh">刷新</button><button v-if="activeRun" class="btn small danger" @click="cancel">取消评测</button><button class="btn small primary" :disabled="busy || !!activeRun" @click="start">开始三策略评测</button></div></div>
      <p v-if="loadError" class="hint-banner warn">{{loadError}} <button class="btn small outline" @click="refresh">重试</button></p>
      <KnowledgeEvaluationHistory v-if="view==='results'" ref="history" :open="open" :presentation="presentation" @active="historyActive=$event"/>
      <template v-else>
        <p v-if="loading && !overview" class="muted">正在读取题库…</p>
        <template v-if="overview">
          <div v-if="activeRun" class="hint-banner">{{statusNames[activeRun.status]}} · {{activeRun.progress?.completed || 0}} / {{activeRun.progress?.total || '准备中'}} 条查询，刷新不会重复启动。</div>
          <div class="evaluation-toolbar"><p class="muted small">统一题库 · 当前版本 r{{overview.revision}} · {{currentDataset.cases.length}} 道题 · {{currentDataset.targets.length}} 个目标</p><div class="row"><button class="btn small outline" @click="editTarget()">维护预期目标</button><label class="btn small outline">导入题库<input type="file" accept="application/json,.json" hidden @change="importFile" :disabled="busy"/></label><button class="btn small outline" @click="download(currentDataset,'yui-retrieval-dataset.json')">导出题库</button><button class="btn small primary" :disabled="busy" @click="editCase()">新增题目</button></div></div>
          <div class="evaluation-console"><aside class="evaluation-sidebar"><SearchInput v-model="query" placeholder="搜索题目、预期指令或插件"/><Field label="这道题检查什么" type="select" v-model="kind" :options="[{value:'',label:'全部题目'},...options(kinds)]"/><p v-if="kind" class="muted tiny">{{kindDescriptions[kind]}}</p><p class="muted tiny">{{filtered.length}} / {{dataset.cases.length}} 道题</p><PagedList ref="questionList" @page-change="selectQuestionPage" :rows="filtered" :page-size="40" label="题" list-class="evaluation-case-list" empty="没有匹配题目，可以调整筛选条件。" v-slot="{item:c}"><button :key="c.id" :class="{active:selected?.id===c.id}" @click="selectedId=c.id"><small>{{kinds[c.kind]}} · {{queryTypes[c.queryType]}}</small><strong>{{c.query}}</strong><span>{{c.scope==='search'?'检查知识搜索':'检查指令推荐'}}</span></button></PagedList></aside><EvaluationCase :selected="selected" :targets-by-id="targetsById" :observed="() => null" :dataset="dataset" :presentation="presentation" editable :busy="busy" @edit="editCase" @delete="deleteCase"/></div>
        </template>
      </template>
    </div>
    <SideDrawer :open="editor" :title="caseDraft.id?'编辑评测题目':'新增评测题目'" subtitle="修改当前题库；已有评测保留当时的问法和预期答案。" width="780px" @close="closeCase"><template v-if="editor"><fieldset :disabled="busy" class="evaluation-form-fieldset"><Field label="用户问法" type="textarea" :rows="3" v-model="caseDraft.query"/><div class="form-grid"><Field label="这道题检查什么" type="select" :options="options(kinds)" v-model="caseDraft.kind" :hint="kindDescriptions[caseDraft.kind]" @update:model-value="changeKind"/><Field label="问法类型" type="select" :options="options(queryTypes)" v-model="caseDraft.queryType"/><Field label="检查哪种检索" type="select" :options="[{value:'recommend',label:'推荐可用的指令'},{value:'search',label:'查找知识资料'}]" :model-value="caseDraft.scope || 'recommend'" @update:model-value="caseDraft.scope=$event"/><Field label="题目标签" v-model="caseDraft.family"/><Field label="框架范围" type="select" :options="options(frameworks)" v-model="caseDraft.context.framework"/><Field label="提问角色" type="select" :options="[{value:'member',label:'普通成员'},{value:'groupAdmin',label:'群管理员'},{value:'groupOwner',label:'群主'},{value:'master',label:'主人'}]" v-model="caseDraft.context.role"/><Field label="对话场景" type="select" :options="[{value:'group',label:'群聊'},{value:'private',label:'私聊'}]" v-model="caseDraft.context.channel"/></div><Field label="已确认承接的游戏话题（可选）" type="textarea" :rows="2" v-model="caseDraft.context.gameContext" hint="仅填写本轮确已承接的话题，例如上文在查原神；没有上下文时留空。不会读取在线聊天历史。"/><Field label="希望怎样回应" type="select" :options="options(actions)" v-model="caseDraft.expected.action"/><section class="evaluation-editor-groups"><div class="evaluation-toolbar"><strong>哪些答案算找对</strong><button class="btn small outline" @click="editTarget()">新增或维护目标</button></div><p class="muted tiny">同一组内任选一个入口即可；有多组时，每组都是一项需要满足的需求。“没有对应功能”的题不选择目标。</p><div v-for="(group,i) in caseDraft.expected.relevantGroups" :key="i" class="evaluation-edit-group"><SearchMultiSelect :label="'需求 ' + (i+1) + ' · 可接受的入口'" v-model="caseDraft.expected.relevantGroups[i]" :options="groupTargetOptions(i)" :disabled="busy" empty-label="选择可接受的指令目标" placeholder="搜索指令、用途或插件" empty-text="没有匹配的指令目标"/><button class="btn small ghost" type="button" :disabled="busy" @click="caseDraft.expected.relevantGroups.splice(i,1)">删除本组</button></div><button v-if="caseDraft.kind!=='negative'" class="btn small outline" type="button" :disabled="busy" @click="caseDraft.expected.relevantGroups.push([])">再添加一项需求</button></section><Field label="判定要点 / 预期回答说明" type="textarea" :rows="4" v-model="checksText" hint="每行一项，例如应提示主人权限、不能承诺已执行。"/><SearchMultiSelect label="不应该推荐的指令" v-model="caseDraft.expected.forbiddenTargets" :options="forbiddenOptions" :disabled="busy" empty-label="选择需要排除的目标" placeholder="搜索需要排除的指令、用途或插件" empty-text="没有匹配的排除目标"/><p class="muted tiny">点击勾选多个目标，已选标签可单独移除；预期答案与排除目标不能重复。</p></fieldset></template><template #actions><button class="btn outline" :disabled="busy" @click="closeCase">取消</button><button class="btn primary" :disabled="busy" @click="saveCase">保存题目</button></template></SideDrawer>
    <SideDrawer :open="targetEditor" :title="targetDraft.id?'编辑预期目标':'预期目标管理'" subtitle="优先从真实指令库选择，也可修正用途、示例和前置条件。不会调用该指令。" width="780px" @close="closeTarget"><template v-if="targetEditor"><fieldset :disabled="busy" class="evaluation-form-fieldset"><details><summary>选择已有目标进行修正（{{currentDataset.targets.length}} 项）</summary><SearchInput v-model="targetQuery" placeholder="筛选已有目标"/><div class="evaluation-target-list"><button v-for="t in targetList" :key="t.id" class="btn small outline" @click="editTarget(t)">{{t.example || '示例待核实'}} · {{t.meaning}}</button></div></details><div class="evaluation-command-search"><SearchInput v-model="commandQuery" placeholder="从当前指令库查找，如体力、提醒" @keyup.enter="searchCommands"/><button class="btn outline" type="button" @click="searchCommands">查找指令</button></div><div class="evaluation-target-list" v-if="commandOptions.length"><button v-for="(c,i) in commandOptions" :key="i" class="btn small outline" @click="useCommand(c)">{{c.example || '示例待核实'}} · {{c.meaning}}</button></div><Field label="建议指令示例" v-model="targetDraft.example"/><Field label="实际用途" type="textarea" :rows="3" v-model="targetDraft.meaning"/><template v-if="targetDraft.selector.commandId"><div class="form-grid"><Field label="指令所属框架" :model-value="frameworks[targetDraft.selector.framework]" disabled/><Field label="永久指令 ID" v-model="targetDraft.selector.commandId"/></div><p class="muted tiny">按框架和已导入指令的永久 ID 核对答案，未导入的目标仍按缺失记录；无需将 Python 或框架命令改写成 JavaScript 正则。</p></template><template v-else><div class="form-grid"><Field label="插件标识" v-model="targetDraft.selector.pluginKey"/><Field label="处理函数" v-model="targetDraft.selector.fnc"/></div><Field label="完整注册正则" type="textarea" :rows="3" v-model="targetDraft.selector.regexp"/><Field label="正则选项" v-model="targetDraft.selector.regexpFlags"/></template><Field label="前置条件" type="textarea" :rows="4" v-model="conditionsText" hint="每行一项；声明权限不等于真实执行入口放行。"/></fieldset></template><template #actions><button class="btn outline" :disabled="busy" @click="closeTarget">关闭</button><button class="btn primary" :disabled="busy" @click="saveTarget">保存预期目标</button></template></SideDrawer>
  </SideDrawer>`,
}
