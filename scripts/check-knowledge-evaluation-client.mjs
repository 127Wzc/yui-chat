import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRenderer, createSSRApp, nextTick, reactive } from 'vue'
import { renderToString } from 'vue/server-renderer'

global.location = { pathname: '/yui-chat', hash: '', search: '' }
global.localStorage = { getItem: () => null, setItem() {} }
const { KnowledgeEvaluation } = await import('../output/runtime/web/client/features/knowledge/knowledge-evaluation.js')
const { components } = await import('../output/runtime/web/client/ui/components.js')
const dataset = JSON.parse(await fs.readFile(new URL('../resources/benchmarks/command-retrieval-current.json', import.meta.url), 'utf8'))
const calls = [], waiting = new Map()
let holdOverview = true, active = false, failRun = false
const overview = () => ({ ok: true, revision: 0, fingerprint: 'current', dataset, runs: [
  { id: 'new', title: '最新评测', status: active ? 'running' : 'completed', matchesCurrent: true },
  { id: 'old', title: '旧评测', status: 'completed', matchesCurrent: false },
] })
const payload = id => ({ ok: true, id, title: id, fingerprint: id === 'new' ? 'current' : 'old', createdAt: '2026-12-05T00:00:00Z', dataset, modes: {}, metrics: {} })
global.fetch = async url => {
  const path = String(url)
  calls.push(path)
  if (path.endsWith('/api/knowledge/evaluation')) {
    if (holdOverview) return new Promise(resolve => waiting.set('overview', () => resolve(Response.json(overview()))))
    return Response.json(overview())
  }
  const match = path.match(/\/runs\/(new|old)\?binding=/)
  assert(match, `Unexpected request: ${path}`)
  if (failRun) return Response.json({ ok: false, error: '读取结果失败' }, { status: 500 })
  return new Promise(resolve => waiting.set(match[1], () => resolve(Response.json(payload(match[1])))))
}
const timers = new Set(), interval = global.setInterval, clear = global.clearInterval
global.setInterval = callback => { timers.add(callback); return callback }
global.clearInterval = callback => timers.delete(callback)
const flush = async () => { await nextTick(); await new Promise(setImmediate); await nextTick() }
const renderer = createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null })
const props = reactive({ open: false })
let vm
const app = renderer.createApp({ setup() { vm = KnowledgeEvaluation.setup(props, { emit() {} }); return () => null } })
app.mount({})
try {
  props.open = true
  await flush()
  assert.equal(calls.length, 1)
  assert.equal(vm.loading.value, true)
  holdOverview = false; waiting.get('overview')()
  await flush()
  assert.equal(vm.loading.value, false)
  assert.equal(vm.currentDataset.value.cases.length, dataset.cases.length)
  assert.equal(calls.filter(x => x.includes('/runs/')).length, 0, 'opening question maintenance must not fetch any historical result')
  vm.view.value = 'results'
  await flush()
  assert.equal(vm.runLoading.value, true)
  assert(vm.overview.value, 'slow historical results do not hide the already loaded question bank')
  const refreshed = vm.refresh()
  await flush()
  assert.equal(calls.filter(x => x.includes('/runs/new')).length, 1, 'selection watcher and refresh share the same in-flight result request')
  waiting.get('new')(); await refreshed; await flush()
  assert.equal(vm.run.value.id, 'new')
  vm.runId.value = 'old'; await flush()
  vm.runId.value = 'new'; await flush()
  waiting.get('new')(); await flush()
  waiting.get('old')(); await flush()
  assert.equal(vm.run.value.id, 'new', 'a late historical response must not replace the selected result')
  failRun = true
  vm.runId.value = 'old'; await flush()
  assert.equal(vm.runLoading.value, false)
  assert.equal(vm.runError.value, '读取结果失败')
  failRun = false
  const retry = vm.loadRun(); await flush(); waiting.get('old')(); await retry; await flush()
  assert.equal(vm.runError.value, '')
  assert.equal(vm.run.value.id, 'old')
  active = true; vm.view.value = 'questions'; await vm.refresh(); await flush()
  const historyCount = calls.filter(x => x.includes('/runs/')).length
  await [...timers][0](); await flush()
  assert.equal(calls.filter(x => x.includes('/runs/')).length, historyCount, 'background progress polling does not download historical results while maintaining questions')

  const c = { kind: 'positive', expected: { relevantGroups: [['a'], ['b']], forbiddenTargets: ['bad'] } }
  const row = { status: 'ok', hit: true, firstHit: true, matchedIds: ['a'], results: [{ id: 'a' }], retrieval: {} }
  assert.equal(vm.resultLabel(c, row), '只找到部分所需指令')
  assert.equal(vm.resultPass(c, row), false)
  const mixed = { ...row, matchedIds: ['a', 'b', 'bad'] }
  assert.equal(vm.resultLabel(c, mixed), '混入不该推荐的指令')
  assert.equal(vm.resultPass(c, mixed), false, 'a target hit cannot green-light forbidden or partial results')
  const negative = { ...c, kind: 'negative' }
  assert.equal(vm.resultLabel(negative, { ...row, results: [], matchedIds: [] }), '没有乱推荐')
  assert.equal(vm.resultPass(negative, { ...row, results: [], matchedIds: [] }), true)
  const ambiguous = { ...c, kind: 'ambiguous' }
  assert.match(vm.resultLabel(ambiguous, { ...row, results: [], matchedIds: [] }), /还需核对是否追问/)
  assert.match(vm.resultLabel(ambiguous, { ...row, results: [], matchedIds: [], retrieval: { clarification: '请说明游戏' } }), /已经先问清楚/)
  assert.equal(vm.resultLabel({ ...c, kind: 'policy' }, row), '需要核对权限或使用条件')
  assert.equal(vm.resultLabel(c, null), '还没测试')

  active = false
  const renderApp = createSSRApp({ ...KnowledgeEvaluation, props: [], setup: () => ({ ...vm, open: true }) })
  for (const [name, component] of Object.entries(components)) if (name !== 'SideDrawer') renderApp.component(name, component)
  renderApp.component('SideDrawer', { props: ['open'], template: '<section v-if="open"><slot/><slot name="actions"/></section>' })
  const html = await renderToString(renderApp)
  assert(!/开发集|验收集|数据划分/.test(html), 'the page uses one question bank instead of split selectors')
  assert(html.includes('应该找到答案') && html.includes('需要先问清楚'))
  assert(html.includes(dataset.cases[0].query))
  assert(!html.includes(dataset.cases[40].query), 'the sidebar renders one page instead of all questions at once')
  assert.equal(calls.some(x => /\/start|\/plan/.test(x)), false)
  console.log('ok evaluation client: question-first loading, deduplicated history fetch, stale-response isolation, retry/polling, one bank, pagination and plain result labels')
} finally {
  app.unmount()
  assert.equal(timers.size, 0)
  global.setInterval = interval; global.clearInterval = clear
}
