import { computed, onUnmounted, ref, watch } from "vue"
import { request, toast } from "../../app/store/store.js"
import { errorMessage } from "../../shared/data.js"

type Row = Record<string, any>
const base = "/api/knowledge/evaluation"

export const EvaluationCase = {
  name: "EvaluationCase", props: { selected: Object, targetsById: Object, observed: Function, editable: Boolean, presentation: { type: Object, required: true }, busy: Boolean, dataset: Object }, emits: ["edit", "delete"],
  setup(props: Row) { return props.presentation },
  template: `<section v-if="selected" class="evaluation-detail"><div class="evaluation-toolbar"><div><p class="muted tiny">{{selected.id}}</p><h3>{{selected.query}}</h3></div><div class="row" v-if="editable"><button class="btn small outline" :disabled="busy" @click="$emit('edit',selected)">编辑题目</button><button class="btn small danger" :disabled="busy" @click="$emit('delete',selected)">删除</button></div></div><p class="muted small">{{frameworks[selected.context.framework || '']}} · {{selected.context.channel==='group'?'群聊':'私聊'}} · {{({member:"普通成员",groupAdmin:"群管理员",groupOwner:"群主",master:"主人"})[selected.context.role]}} · 预期动作：{{actions[selected.expected.action]}}</p><p class="hint-banner">{{kinds[selected.kind]}}：{{kindDescriptions[selected.kind]}}</p><p v-if="selected.context.gameContext" class="muted small">已确认话题：{{selected.context.gameContext}}</p><section class="evaluation-expected"><strong>预期结果</strong><div v-for="(group,i) in selected.expected.relevantGroups" :key="i"><p class="muted tiny">需求 {{i+1}} · {{group.length>1?'以下任一入口都可以':'应该找到这个入口'}}</p><article v-for="id in group" :key="id"><code>{{targetsById.get(id)?.example}}</code><p>{{targetsById.get(id)?.meaning}}</p><ul><li v-for="condition in targetsById.get(id)?.executionConditions">{{condition}}</li></ul><details><summary>注册规则与来源</summary><pre>{{JSON.stringify(targetsById.get(id)?.selector,null,2)}}</pre><p v-for="proof in targetsById.get(id)?.evidence" class="muted tiny">{{proof.file}}:{{proof.startLine}}–{{proof.endLine}} · {{proof.claim}}</p></details></article></div><p v-if="!selected.expected.relevantGroups.length" class="muted small">没有预期推荐的专用指令。</p><p class="muted tiny">判定要点</p><ul><li v-for="check in selected.expected.checks">{{check}}</li></ul><p v-if="selected.expected.forbiddenTargets.length" class="muted tiny">不应该推荐：{{selected.expected.forbiddenTargets.map(id=>targetsById.get(id)?.example || id).join('、')}}</p></section>
            <div v-if="!editable" class="evaluation-results"><article v-for="mode in modes" :key="mode"><header><strong>{{modeNames[mode]}}</strong><span class="badge" :class="{on:resultPass(selected,observed(selected,mode))}">{{resultLabel(selected,observed(selected,mode))}}</span></header><p class="muted tiny" v-if="observed(selected,mode)">首次 {{milliseconds(observed(selected,mode).latencyMs)}} · 缓存 {{milliseconds(observed(selected,mode).warmLatencyMs)}}</p><ol v-if="observed(selected,mode)?.results.length"><li v-for="(item,index) in observed(selected,mode).results.slice(0,dataset.k)" :key="index" :class="{correct:correct(selected,observed(selected,mode),index)}"><code>{{item.suggestedCommand || item.fnc}}</code><small>{{item.pluginKey}} · {{item.fnc}}</small><small v-if="typeof item.rerankScore==='number'">重排分 {{item.rerankScore.toFixed(3)}}</small></li></ol><p v-else class="muted small">{{observed(selected,mode)?'未返回候选':'这份题库尚无对应结果'}}</p></article></div><p v-if="!editable" class="muted tiny">标绿只代表已标注功能目标命中；角色、日期等参数，以及其他合理等价答案仍需人工核对。</p></section><p v-else class="evaluation-empty muted">没有匹配题目，可以调整筛选或新增题目。</p>`,
}

export const KnowledgeEvaluationHistory = {
  name: "KnowledgeEvaluationHistory", props: { open: Boolean, presentation: { type: Object, required: true } }, emits: ["active"], components: { EvaluationCase },
  setup(props: Row, { emit }: { emit: (event: string, value: unknown) => void }) {
    const records = ref<Row[]>([]), page = ref(1), pageSize = ref(10), total = ref(0), loading = ref(false), error = ref("")
    const runId = ref(""), summary = ref<Row | null>(null), detail = ref<Row | null>(null), detailLoading = ref(false), detailError = ref("")
    const casePage = ref(1), casePageSize = ref(20), query = ref(""), kind = ref(""), outcome = ref(""), selectedId = ref("")
    const detailMode = ref("hybrid-rerank")
    const casePresentation = computed(() => ({ ...props.presentation, modes: [detailMode.value] }))
    const outcomeOptions = computed(() => [
      { value: "", label: "全部结果" }, { value: "hit", label: "找到预期答案" }, { value: "miss", label: "没找到预期答案" }, { value: "unexpected", label: "出现不该推荐的指令" },
      ...(detailMode.value === "hybrid-rerank" ? [{ value: "regression", label: "重排后丢失命中" }, { value: "gain", label: "重排后新增命中" }] : []),
      { value: "empty", label: "未返回候选" }, { value: "unrun", label: "尚未测试" }, { value: "unfinished", label: "没有测完" },
    ])
    let disposed = false, listVersion = 0, detailVersion = 0, polling = false
    let listRequest: { key: string; promise: Promise<void> } | null = null
    let detailRequest: { key: string; promise: Promise<void> } | null = null
    let searchTimer: ReturnType<typeof setTimeout> | undefined
    function clearSearch(): void { if (searchTimer) clearTimeout(searchTimer); searchTimer = undefined }
    const dataset = computed<Row>(() => detail.value?.dataset || { k: summary.value?.k || 5, cases: [], targets: [] })
    const targetsById = computed(() => new Map(dataset.value.targets.map((t: Row) => [t.id, t])))
    const maps = computed(() => Object.fromEntries(Object.keys(props.presentation.modeNames).map(mode => [mode, new Map((detail.value?.modes[mode] || []).map((r: Row) => [r.caseId, r]))])))
    const observed = (c: Row, mode: string): Row | null => maps.value[mode]?.get(c.id) as Row || null
    const selected = computed(() => dataset.value.cases.find((c: Row) => c.id === selectedId.value) || dataset.value.cases[0])
    const totalCases = computed(() => Number(detail.value?.total || 0))
    const active = ref<Row | null>(null)
    async function refresh(target = page.value): Promise<void> {
      const key = `${target}:${pageSize.value}`
      if (listRequest?.key === key) return listRequest.promise
      const version = ++listVersion
      loading.value = true; error.value = ""
      const pending = (async () => {
        try {
          const response = await request(`${base}/runs?page=${target}&pageSize=${pageSize.value}`) as Row
          if (disposed || version !== listVersion) return
          records.value = response.items; total.value = response.total; page.value = response.page
          active.value = response.active; emit("active", response.active)
        } catch (failure) { if (!disposed && version === listVersion) error.value = errorMessage(failure) }
        finally { if (!disposed && version === listVersion) { loading.value = false; listRequest = null } }
      })()
      listRequest = { key, promise: pending }; return pending
    }
    async function loadDetails(target = casePage.value, reloadSummary = false): Promise<void> {
      if (!runId.value) return
      const id = runId.value
      const params = new URLSearchParams({ page: String(target), pageSize: String(casePageSize.value), q: query.value, kind: kind.value, outcome: outcome.value, mode: detailMode.value })
      const key = `${id}:${params}`
      if (detailRequest?.key === key) return detailRequest.promise
      const version = ++detailVersion
      detailLoading.value = true; detailError.value = ""
      const pending = (async () => {
        try {
          const [header, response] = await Promise.all([
            reloadSummary || !summary.value ? request(`${base}/runs/${encodeURIComponent(id)}/summary`) : Promise.resolve(summary.value),
            request(`${base}/runs/${encodeURIComponent(id)}/cases?${params}`),
          ]) as Row[]
          if (disposed || version !== detailVersion || runId.value !== id) return
          summary.value = header; detail.value = response; casePage.value = response.page
          if (!response.dataset.cases.some((c: Row) => c.id === selectedId.value)) selectedId.value = response.dataset.cases[0]?.id || ""
        } catch (failure) { if (!disposed && version === detailVersion) detailError.value = errorMessage(failure) }
        finally { if (!disposed && version === detailVersion) { detailLoading.value = false; detailRequest = null } }
      })()
      detailRequest = { key, promise: pending }; return pending
    }
    async function refreshView(): Promise<void> {
      await (listRequest?.promise || refresh())
      if (runId.value) await (detailRequest?.promise || loadDetails(casePage.value, true))
    }
    async function openRun(id: string, mode = "hybrid-rerank"): Promise<void> {
      clearSearch()
      detailMode.value = mode
      runId.value = id; summary.value = null; detail.value = null; selectedId.value = ""; query.value = ""; kind.value = ""; outcome.value = ""; casePage.value = 1
      await loadDetails(1, true)
    }
    function showList(): void {
      clearSearch()
      detailVersion++; runId.value = ""; summary.value = null; detail.value = null; detailLoading.value = false; detailError.value = ""; detailRequest = null
    }
    function applyFilters(): void {
      clearSearch()
      if (runId.value) void loadDetails(1)
    }
    function queueSearch(): void { clearSearch(); if (runId.value) searchTimer = setTimeout(applyFilters, 250) }
    async function exportRun(): Promise<void> {
      try { const response = await request(`${base}/runs/${encodeURIComponent(runId.value)}/export`) as Row; props.presentation.download(response.bundle, "yui-retrieval-evaluation.json") }
      catch (failure) { toast(errorMessage(failure)) }
    }
    async function importRun(event: Event): Promise<void> {
      const input = event.target as HTMLInputElement, file = input.files?.[0]; input.value = ""
      if (!file) return
      if (file.size > 24 * 1024 * 1024) { toast("文件最多24 MiB"); return }
      try { await request(`${base}/runs`, { method: "POST", body: JSON.stringify({ bundle: JSON.parse(await file.text()) }) }); showList(); await refresh(1); toast("评测记录已导入，原始题目和结果随记录保存") }
      catch (failure) { toast(errorMessage(failure)) }
    }
    watch(() => props.open, open => { if (open) void refresh() }, { immediate: true })
    const timer = setInterval(async () => {
      if (!props.open || disposed || polling || loading.value || detailLoading.value || searchTimer) return
      if (!active.value && !["queued", "running"].includes(summary.value?.status || "")) return
      polling = true
      const version = detailVersion
      try {
        await refresh()
        // A user's page/filter change takes precedence over this background tick.
        if (version !== detailVersion || detailLoading.value || searchTimer) return
        if (runId.value && runId.value === active.value?.id) await loadDetails(casePage.value, true)
        else if (runId.value && summary.value && ["queued", "running"].includes(summary.value.status)) await loadDetails(casePage.value, true)
      } finally { polling = false }
    }, 2500)
    onUnmounted(() => { disposed = true; listVersion++; detailVersion++; clearInterval(timer); clearSearch() })
    return { ...props.presentation, detailMode, casePresentation, outcomeOptions, records, page, pageSize, total, loading, error, active, refresh, refreshView, runId, summary, detail, detailLoading, detailError, casePage, casePageSize, totalCases, query, kind, outcome, selectedId, dataset, targetsById, selected, observed, openRun, showList, loadDetails, applyFilters, queueSearch, exportRun, importRun }
  },
  template: `
  <div class="evaluation-history">
    <p v-if="active" class="hint-banner">{{statusNames[active.status]}} · {{modeNames[active.progress?.mode] || '正在准备'}} · 已完成{{active.progress?.completed || 0}} / {{active.progress?.total || '准备中'}}条查询。</p>
    <template v-if="!runId">
      <div class="evaluation-toolbar"><div><strong>历史评测总览</strong><p class="muted tiny">每条记录按当时的题库单独统计；不同题库不合并平均。点击详情查看逐题结果。</p></div><label class="btn small outline">导入结果<input type="file" accept="application/json,.json" hidden @change="importRun" :disabled="loading"/></label></div>
      <p class="muted tiny">命中率、首条命中率和候选准确率只统计应该找到答案的题，没测完的题仍计入分母。平均耗时取已完成查询，不含最终回答生成。</p>
      <p v-if="error" class="hint-banner warn">{{error}} <button class="btn small outline" @click="refresh()">重试</button></p>
      <p v-if="loading && !records.length" class="muted">正在读取历史记录摘要…</p>
      <article v-for="record in records" :key="record.id" class="evaluation-summary evaluation-history-record">
        <div class="evaluation-toolbar"><div><strong>{{record.title}}</strong><p class="muted tiny">{{date(record.createdAt)}} · {{record.caseCount}}道题 · {{statusNames[record.status] || record.status}}</p></div></div>
        <div class="evaluation-table-wrap"><table><thead><tr><th>检索方式</th><th>完成题数</th><th>前{{record.k}}条命中率</th><th>首条命中率</th><th>候选准确率</th><th>平均检索耗时</th><th>不该推荐却给了指令</th><th class="evaluation-row-action">操作</th></tr></thead><tbody><tr v-for="mode in modes" :key="mode"><td>{{modeNames[mode]}}</td><template v-if="record.metrics[mode]"><td>{{record.metrics[mode].all.completed}} / {{record.metrics[mode].all.planned}}</td><td>{{percent(record.metrics[mode].all.hitAt5)}}</td><td>{{percent(record.metrics[mode].all.top1)}}</td><td>{{percent(record.metrics[mode].all.precision)}}</td><td>{{milliseconds(record.metrics[mode].all.meanLatencyMs)}}</td><td>{{record.metrics[mode].all.falseRecommendations}} / {{record.metrics[mode].all.negative}}</td></template><td v-else colspan="6">该方式还没有成绩</td><td class="evaluation-row-action"><button class="btn small outline" :aria-label="modeNames[mode] + '详情：' + record.title" @click="openRun(record.id,mode)">查看详情</button></td></tr></tbody></table></div>
        <p v-if="record.error" class="muted tiny">{{record.error}}</p>
      </article>
      <div class="pager"><span class="pager-info">共{{total}}条 · 第{{page}} / {{Math.max(1,Math.ceil(total/pageSize))}}页</span><div class="pager-controls"><select v-model.number="pageSize" aria-label="历史记录每页条数" :disabled="loading" @change="refresh(1)"><option :value="10">10条 / 页</option><option :value="20">20条 / 页</option><option :value="50">50条 / 页</option></select><button class="btn small outline" :disabled="loading || page<=1" @click="refresh(page-1)">上一页记录</button><button class="btn small outline" :disabled="loading || page*pageSize>=total" @click="refresh(page+1)">下一页记录</button></div></div>
    </template>
    <template v-else>
      <div class="evaluation-toolbar"><button class="btn small outline" @click="showList">返回历史总览</button><button class="btn small outline" :disabled="!summary" @click="exportRun">导出完整结果</button></div>
      <p v-if="detailError" class="hint-banner warn">{{detailError}} <button class="btn small outline" @click="loadDetails(casePage,true)">重试</button></p>
      <p v-if="detailLoading && !summary" class="muted">正在读取本次评测详情…</p>
      <template v-if="summary">
        <div class="evaluation-toolbar"><div><h3>{{summary.title}} · {{modeNames[detailMode]}}</h3><p class="muted tiny">{{summary.caseCount}}道题的独立历史记录。原题目、答案和结果保留，不套用当前题库。</p></div></div>
        <div class="evaluation-detail-filters"><div class="field"><span class="field-label">搜索题目</span><SearchInput v-model="query" placeholder="搜索本次评测的题目、指令或用途" @update:model-value="queueSearch"/></div><Field label="这道题检查什么" type="select" v-model="kind" :options="[{value:'',label:'全部题目'},...options(kinds)]" @update:model-value="applyFilters"/><Field label="按结果筛选" type="select" v-model="outcome" :options="outcomeOptions" @update:model-value="applyFilters"/></div>
        <p v-if="kind" class="muted tiny">{{kindDescriptions[kind]}}</p><p v-if="detailLoading" class="muted tiny">正在读取当前页…</p>
        <div class="pager"><span class="pager-info">筛选出{{totalCases}} / {{summary.caseCount}}题 · 第{{casePage}} / {{Math.max(1,Math.ceil(totalCases/casePageSize))}}页</span><div class="pager-controls"><select v-model.number="casePageSize" aria-label="详情每页题数" :disabled="detailLoading" @change="loadDetails(1)"><option :value="10">10题 / 页</option><option :value="20">20题 / 页</option><option :value="50">50题 / 页</option></select><button class="btn small outline" :disabled="detailLoading || casePage<=1" @click="loadDetails(casePage-1)">上一页题目</button><button class="btn small outline" :disabled="detailLoading || casePage*casePageSize>=totalCases" @click="loadDetails(casePage+1)">下一页题目</button></div></div>
        <div class="evaluation-console"><aside class="evaluation-sidebar"><p class="muted tiny">本页{{dataset.cases.length}}道题</p><div class="evaluation-case-list"><button v-for="c in dataset.cases" :key="c.id" :class="{active:selected?.id===c.id}" @click="selectedId=c.id"><small>{{kinds[c.kind]}}</small><strong>{{c.query}}</strong></button></div></aside><EvaluationCase :selected="selected" :targets-by-id="targetsById" :observed="observed" :dataset="dataset" :presentation="casePresentation"/></div>
      </template>
    </template>
  </div>`,
}
