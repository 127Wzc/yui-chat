import assert from 'node:assert/strict'
import { buttonsWithText } from './rendered-buttons.mjs'
import fs from 'node:fs/promises'
import { createRenderer, createSSRApp, nextTick, reactive } from 'vue'
import { renderToString } from 'vue/server-renderer'

global.location = { pathname: '/yui-chat', hash: '', search: '' }
global.localStorage = { getItem: () => null, setItem() {} }
const { KnowledgeEvaluation } = await import('../output/runtime/web/client/features/knowledge/knowledge-evaluation.js')
const { KnowledgeEvaluationHistory } = await import('../output/runtime/web/client/features/knowledge/knowledge-evaluation-history.js')
const { components } = await import('../output/runtime/web/client/ui/components.js')
const dataset = JSON.parse(await fs.readFile(new URL('../resources/benchmarks/command-retrieval-current.json', import.meta.url), 'utf8'))
const calls = [], waiting = new Map(), held = []
let active = false, failDetails = false, holdList = true, holdId = '', holdCases = false, holdHistory = false, holdDataset = false
const summary = id => ({ id, title: `评测${id}`, status: active && id === 'new' ? 'running' : 'completed', caseCount: dataset.cases.length, k: 5, createdAt: 1, metrics: { lexical: { all: { completed: 100, planned: dataset.cases.length, hitAt5: .8, top1: .7, precision: .6, meanLatencyMs: 123, falseRecommendations: 0, negative: 8 } } } })
function response(url) {
  const u = new URL(url, 'http://localhost'), match = u.pathname.match(/\/runs\/(new|old)\/(summary|cases)$/)
  if (u.pathname.endsWith('/dataset')) return { revision: 0, dataset }
  if (u.pathname.endsWith('/runs')) {
    const page = Number(u.searchParams.get('page') || 1), size = Number(u.searchParams.get('pageSize') || 10)
    return { page, pageSize: size, total: 23, items: [summary(page === 1 ? 'new' : 'old')], active: active ? { id: 'new', status: 'running', progress: {} } : null }
  }
  assert(match, `Unexpected request: ${url}`)
  if (match[2] === 'summary') return summary(match[1])
  const page = Number(u.searchParams.get('page') || 1), size = Number(u.searchParams.get('pageSize') || 20)
  const cases = dataset.cases.slice((page - 1) * size, page * size)
  return { id: match[1], page, pageSize: size, total: dataset.cases.length, dataset: { k: 5, cases, targets: dataset.targets }, modes: {} }
}
global.fetch = async url => {
  const path = String(url); calls.push(path)
  if (failDetails && /\/cases\?/.test(path)) return Response.json({ ok: false, error: '读取详情失败' }, { status: 500 })
  if (holdCases && /\/cases\?/.test(path) || holdHistory && /\/runs\?/.test(path) || holdDataset && path.endsWith('/dataset')) return new Promise(resolve => held.push({ path, release: () => resolve(Response.json({ ok: true, ...response(path) })) }))
  if (holdList && /\/runs\?/.test(path) || holdId && path.includes(`/runs/${holdId}/`)) return new Promise(resolve => waiting.set(path, () => resolve(Response.json({ ok: true, ...response(path) }))))
  return Response.json({ ok: true, ...response(path) })
}
const timers = new Set(), interval = global.setInterval, clear = global.clearInterval
global.setInterval = callback => { timers.add(callback); return callback }
global.clearInterval = callback => timers.delete(callback)
const flush = async () => { await nextTick(); await new Promise(setImmediate); await nextTick() }
const poll = () => Promise.all([...timers].map(timer => timer()))
function releaseRequests(predicate = () => true) {
  for (let i = held.length - 1; i >= 0; i--) if (predicate(held[i].path)) held.splice(i, 1)[0].release()
}
const renderer = createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null })
const props = reactive({ open: true })
let vm, history
const app = renderer.createApp({ setup() { vm = KnowledgeEvaluation.setup(props, { emit() {} }); return () => null } })
app.mount({})
const child = renderer.createApp({ setup() { history = KnowledgeEvaluationHistory.setup({ open: true, presentation: vm.presentation }, { emit: (_event, value) => { vm.historyActive.value = value } }); return () => null } })
child.mount({})
try {
  await flush()
  assert.equal(vm.view.value, 'results')
  assert.equal(calls.length, 1, 'initial history view fetches only a paginated summary')
  const pending = history.refresh(); await flush()
  assert.equal(calls.length, 1, 'duplicate summary requests are coalesced')
  holdList = false; [...waiting.values()].forEach(resolve => resolve()); waiting.clear(); await pending
  assert.equal(history.loading.value, false)
  assert.equal(history.total.value, 23)
  await history.refresh(2)
  assert.equal(history.page.value, 2)
  assert(calls.every(x => /\/runs\?/.test(x)), 'history pages never load questions or full snapshots')
  for (const mode of ['lexical', 'hybrid', 'hybrid-rerank']) {
    await history.openRun('new', mode)
    assert.equal(new URL(calls.at(-1), 'http://localhost').searchParams.get('mode'), mode)
    assert.deepEqual(history.casePresentation.value.modes, [mode], 'row detail displays only its selected strategy')
    assert.equal(history.outcomeOptions.value.some(o => o.value === 'regression'), mode === 'hybrid-rerank')
    await history.loadDetails(2)
    assert.equal(new URL(calls.at(-1), 'http://localhost').searchParams.get('mode'), mode, 'pagination retains the selected strategy')
    history.showList()
  }
  let before = calls.length
  await history.openRun('new'); await flush()
  assert.equal(calls.length - before, 2, 'opening a record fetches its summary and first question page')
  assert.equal(history.dataset.value.cases.length, 20)
  before = calls.length; await history.loadDetails(2)
  assert.equal(calls.length - before, 1, 'next question page reuses the summary')
  assert.equal(history.dataset.value.cases[0].id, dataset.cases[20].id)
  history.query.value = '抽卡'; history.kind.value = 'positive'; history.outcome.value = 'miss'
  history.applyFilters(); await flush()
  assert.equal(history.casePage.value, 1)
  const filteredUrl = new URL(calls.at(-1), 'http://localhost')
  assert.equal(filteredUrl.searchParams.get('q'), '抽卡'); assert.equal(filteredUrl.searchParams.get('outcome'), 'miss')
  assert.equal(filteredUrl.searchParams.get('kind'), 'positive')
  history.query.value = '星琼'; before = calls.length; history.queueSearch(); history.queueSearch()
  await new Promise(resolve => setTimeout(resolve, 300)); await flush()
  assert.equal(calls.length - before, 1, 'typing uses a single debounced server filter request')
  holdId = 'old'; const older = history.openRun('old'); await flush()
  await history.openRun('new')
  holdId = ''; [...waiting.values()].forEach(resolve => resolve()); waiting.clear(); await older
  assert.equal(history.detail.value.id, 'new', 'late responses cannot replace a newly selected record')
  failDetails = true; await history.loadDetails(2)
  assert.equal(history.detailError.value, '读取详情失败')
  failDetails = false; await history.loadDetails(2)
  assert.equal(history.detailError.value, '')
  active = true; await history.refresh()
  history.showList(); before = calls.length
  for (const timer of timers) await timer()
  assert(calls.slice(before).every(x => /\/runs\?/.test(x)), 'list polling only refreshes summaries')
  assert.equal(history.page.value, 2, 'returning to summaries preserves the history page')
  await history.openRun('new'); before = calls.length
  for (const timer of timers) await timer()
  assert.equal(calls.slice(before).filter(x => /\/cases\?/.test(x)).length, 1, 'active detail polling fetches only the visible question page')

  await history.loadDetails(2)
  history.selectedId.value = dataset.cases[27].id
  await history.refreshView()
  assert.equal(history.casePage.value, 2, 'the toolbar refresh preserves the visible page')
  assert.equal(history.selectedId.value, dataset.cases[27].id, 'the toolbar refresh preserves the selected question')
  await poll()
  assert.equal(history.casePage.value, 2, 'polling preserves the visible page')
  assert.equal(history.selectedId.value, dataset.cases[27].id, 'polling preserves a selected question still on the page')
  history.selectedId.value = 'removed-from-page'
  await poll()
  assert.equal(history.selectedId.value, dataset.cases[20].id, 'a question absent from the refreshed page falls back to the first available question')

  holdCases = true
  const nextPage = history.loadDetails(3); await flush(); before = calls.length
  await poll()
  assert.equal(calls.length, before, 'a background tick does not compete with a pending page request')
  holdCases = false; releaseRequests(); await nextPage
  assert.equal(history.casePage.value, 3, 'a slow next-page response is not displaced by polling the old page')

  holdHistory = true
  const historyPage = history.refresh(3); await flush(); before = calls.length
  const historyToolbar = history.refreshView(); await flush()
  await poll(); assert.equal(calls.length, before, 'history pagination also takes priority over polling')
  holdHistory = false; releaseRequests(); await Promise.all([historyPage, historyToolbar])
  assert.equal(history.page.value, 3)

  history.query.value = ''; history.kind.value = 'positive'; holdCases = true
  before = calls.length; history.applyFilters(); await flush()
  const sharedFilter = history.loadDetails(1, true)
  const toolbarRefresh = history.refreshView(); await flush()
  await poll()
  assert.equal(calls.slice(before).filter(x => /\/cases\?/.test(x)).length, 1, 'filtering, toolbar refresh and polling share the requested case page')
  holdCases = false; releaseRequests(); await Promise.all([sharedFilter, toolbarRefresh])
  assert.equal(history.casePage.value, 1, 'filter changes intentionally reset to the first filtered page')

  // A poll already waiting on the history list must yield to a newer page change.
  holdHistory = true
  const interruptedPoll = poll(); await flush()
  const userPage = history.loadDetails(2); await userPage
  before = calls.length
  holdHistory = false; releaseRequests(); await interruptedPoll
  assert.equal(calls.length, before, 'a poll that started before navigation does not issue another detail request afterward')
  assert.equal(history.casePage.value, 2)

  // Reverse the response order: a late poll response cannot replace a newer page.
  holdCases = true
  const olderPoll = poll(); await flush()
  const newerPage = history.loadDetails(3); await flush()
  releaseRequests(path => path.includes('page=3&')); await newerPage
  releaseRequests(); await olderPoll; holdCases = false
  assert.equal(history.casePage.value, 3)

  history.query.value = '原神'; history.queueSearch(); before = calls.length
  await poll(); assert.equal(calls.length, before, 'polling waits for a pending search debounce')
  await new Promise(resolve => setTimeout(resolve, 300)); await flush()
  assert.equal(calls.slice(before).filter(x => /\/cases\?/.test(x)).length, 1)

  // Finishing during a user operation must still allow one final detail refresh.
  holdHistory = true
  const finalPoll = poll(); await flush()
  holdCases = true; history.kind.value = 'negative'; history.applyFilters(); await flush()
  active = false; holdHistory = false; releaseRequests(path => /\/runs\?/.test(path)); await finalPoll
  holdCases = false; releaseRequests(); await flush()
  assert.equal(history.active.value, null)
  assert.equal(history.summary.value.status, 'running')
  before = calls.length; await poll()
  assert.equal(history.summary.value.status, 'completed', 'the final summary refresh is not lost when completion overlaps filtering')
  assert.equal(calls.slice(before).filter(x => /\/cases\?/.test(x)).length, 1)
  before = calls.length; await poll(); assert.equal(calls.length, before, 'polling stops after the final state is loaded')
  history.showList(); active = false
  holdDataset = true
  vm.view.value = 'questions'; await flush()
  const maintenanceRefresh = vm.refresh()
  vm.view.value = 'results'; await flush(); vm.view.value = 'questions'; await flush()
  assert.equal(calls.filter(x => x.endsWith('/dataset')).length, 1, 'rapid tab switches and refresh share the pending bank download')
  holdDataset = false; releaseRequests(); await maintenanceRefresh; await flush()
  assert.equal(vm.currentDataset.value.cases.length, dataset.cases.length)
  assert.equal(calls.filter(x => x.endsWith('/dataset')).length, 1, 'the bank is requested only when opening maintenance')
  assert(!calls.some(x => /\/runs\/(new|old)\?/.test(x)), 'no frontend request downloads a full run')
  assert(!calls.some(x => x.includes('binding=')), 'normal viewing uses the unchanged default snapshot mapping, without a UI scoring switch')
  assert(!calls.some(x => /\/start|\/plan/.test(x)))
  vm.selectQuestionPage(2)
  assert.equal(vm.selected.value.id, dataset.cases[40].id, 'question pagination selects a question on the visible page')
  vm.selectedId.value = dataset.cases[47].id; vm.selectQuestionPage(2)
  assert.equal(vm.selected.value.id, dataset.cases[47].id, 'a visible selection is preserved')
  const requestedPages = []
  vm.questionList.value = { go: page => requestedPages.push(page) }; await flush()
  assert.equal(requestedPages.at(-1), 2, 'returning to maintenance reveals the selected question page')
  vm.query.value = dataset.cases[47].id; await flush()
  assert.equal(requestedPages.at(-1), 1, 'filtered question lists keep selection and pagination in sync')
  vm.query.value = ''; vm.selectedId.value = dataset.cases[0].id; await flush()

  active = true; vm.historyActive.value = { id: 'new', status: 'running' }; holdHistory = true
  before = calls.length; const rootRefresh = vm.refresh(); await flush()
  const statusPoll = poll(); await flush()
  assert.equal(calls.slice(before).filter(x => /\/runs\?/.test(x)).length, 1, 'maintenance refresh and status polling share one active-state request')
  active = false; holdHistory = false; releaseRequests(); await Promise.all([rootRefresh, statusPoll])

  const c = { kind: 'positive', expected: { relevantGroups: [['a'], ['b']], forbiddenTargets: ['bad'] } }
  const row = { status: 'ok', hit: true, firstHit: true, matchedIds: ['a'], results: [{ id: 'a' }], retrieval: {} }
  assert.equal(vm.resultLabel(c, row), '只找到部分所需指令'); assert.equal(vm.resultPass(c, row), false)
  const mixed = { ...row, matchedIds: ['a', 'b', 'bad'] }
  assert.equal(vm.resultLabel(c, mixed), '混入不该推荐的指令'); assert.equal(vm.resultPass(c, mixed), false)
  assert.equal(vm.resultPass({ ...c, kind: 'negative' }, { ...row, results: [], matchedIds: [] }), true)
  assert.match(vm.resultLabel({ ...c, kind: 'ambiguous' }, { ...row, results: [], matchedIds: [] }), /还需核对是否追问/)
  assert.equal(vm.resultLabel({ ...c, kind: 'policy' }, row), '需要核对权限或使用条件')
  assert.equal(vm.resultLabel(c, null), '还没测试')
  async function render(component, state) {
    const rendered = createSSRApp({ ...component, props: [], setup: () => state })
    for (const [name, value] of Object.entries(components)) if (name !== 'SideDrawer') rendered.component(name, value)
    rendered.component('SideDrawer', { props: ['open'], template: '<section v-if="open"><slot/><slot name="actions"/></section>' })
    return renderToString(rendered)
  }
  const pager = props => render({ template: '<PaginationBar v-bind="pager" />' }, { pager: { label: '记录', page: 1, pageSize: 10, sizes: [10, 20], ...props } })
  const empty = await pager({ total: 0 })
  assert.match(empty, /aria-label="上一页记录"[^>]*disabled/)
  assert.match(empty, /aria-label="下一页记录"[^>]*disabled/)
  assert.match(await pager({ page: 3, total: 23 }), /aria-label="下一页记录"[^>]*disabled/)
  assert.doesNotMatch(await pager({ page: 2, total: 23 }), /<button[^>]*disabled/)
  assert.doesNotMatch(await pager({ page: 2, hasNext: true }), /<button[^>]*disabled/)
  assert.match(await pager({ page: 2, hasNext: false }), /aria-label="下一页记录"[^>]*disabled/)
  const busy = await pager({ page: 2, hasNext: true, loading: true })
  assert.equal((busy.match(/<(?:select|button)[^>]*disabled/g) || []).length, 3)
  const listHtml = await render(KnowledgeEvaluationHistory, { ...history, presentation: vm.presentation })
  assert(listHtml.includes('aria-label="历史记录每页条数"'))
  assert.match(listHtml, /type="file"[^>]*accept="application\/json,\.json"/)
  assert.equal(buttonsWithText(listHtml, '导入结果').length, 1)
  assert(listHtml.includes('历史评测总览') && listHtml.includes('123.0 ms'))
  assert.equal(buttonsWithText(listHtml, '查看详情').length, 3, 'each strategy row owns its detail button')
  assert(!listHtml.includes(dataset.cases[0].query), 'summary rendering does not include hidden question details')
  await history.openRun('new', 'lexical')
  const detailHtml = await render(KnowledgeEvaluationHistory, { ...history, presentation: vm.presentation })
  assert(detailHtml.includes('aria-label="题目每页题数"'))
  assert(detailHtml.includes('搜索题目'))
  assert(!detailHtml.includes('核对方式'), 'the diagnostic scoring selector is absent from normal details')
  const html = await render(KnowledgeEvaluation, { ...vm, open: true })
  assert(!/开发集|验收集|数据划分/.test(html))
  assert(html.includes('应该找到答案') && html.includes('需要先问清楚'))
  assert(html.includes(dataset.cases[0].query)); assert(!html.includes(dataset.cases[40].query))
  console.log('ok evaluation client: summary-first history, independent pagination, filters, coalesced concurrent refreshes, navigation/selection preservation, final completion refresh, retry and plain result labels')
} finally {
  child.unmount(); app.unmount()
  assert.equal(timers.size, 0)
  global.setInterval = interval; global.clearInterval = clear
}
