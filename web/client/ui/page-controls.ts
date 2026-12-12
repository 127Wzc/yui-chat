import { defineComponent, type PropType } from "vue"
import { paginate } from "../shared/format.js"

// 标题旁放总开关等状态控件，默认插槽放操作，窄屏时整组换行。
export const PageHeader = defineComponent({
  name: "PageHeader",
  props: { title: { type: String, required: true }, description: String },
  template: `
    <header class="ui-page-header">
      <div class="ui-page-title">
        <div class="row"><h2>{{ title }}</h2><slot name="title-extra" /></div>
        <p v-if="description" class="muted small">{{ description }}</p>
      </div>
      <div v-if="$slots.default" class="row"><slot /></div>
    </header>
  `,
})

export const SectionHeading = defineComponent({
  name: "SectionHeading",
  props: { title: { type: String, required: true }, icon: String, description: String },
  template: `
    <header class="section-heading-row" :class="{ compact: !description }">
      <div class="section-heading-copy">
        <h3 class="section-title"><Icon v-if="icon" :name="icon" :size="14" />{{ title }}</h3>
        <p v-if="description" class="muted small">{{ description }}</p>
      </div>
      <div v-if="$slots.default" class="row"><slot /></div>
    </header>
  `,
})

// 保存条件和草稿归页面管理。凭证编辑等场景可以用插槽替换左侧状态。
export const SaveBar = defineComponent({
  name: "SaveBar",
  props: {
    label: { type: String, default: "保存当前分区" },
    dirty: Boolean,
    saving: Boolean,
    disabled: Boolean,
  },
  emits: ["save"],
  template: `
    <footer class="ui-save-bar">
      <slot>
        <span class="muted small" role="status">
          <span v-if="dirty" class="dot warn"></span>{{ dirty ? '有未保存的更改' : '设置已同步' }}
        </span>
      </slot>
      <UiButton variant="primary" icon="save" :disabled="disabled" :busy="saving" @click="$emit('save')">{{ saving ? '保存中…' : label }}</UiButton>
    </footer>
  `,
})

// 已知总数时按页数判断边界；游标列表只提供 hasNext，不推测末页。
// 仅发出用户意图，不缓存页码。页大小改变后的筛选、游标重置由调用方处理。
export const PaginationBar = defineComponent({
  name: "PaginationBar",
  props: {
    label: { type: String, required: true },
    page: { type: Number, required: true },
    pageSize: { type: Number, required: true },
    total: Number,
    hasNext: Boolean,
    sizes: Array as PropType<number[]>,
    unit: { type: String, default: "条" },
    loading: Boolean,
  },
  emits: ["page-change", "size-change"],
  computed: {
    pages(): number | undefined {
      return this.total === undefined ? undefined : paginate(this.total, this.page, this.pageSize).pages
    },
    canAdvance(): boolean {
      return this.pages === undefined ? this.hasNext : this.page < this.pages
    },
  },
  template: `
    <nav class="pager" :aria-label="label + '分页'">
      <span class="pager-info" role="status"><slot><template v-if="total !== undefined">共 {{ total }} {{ unit }}</template></slot></span>
      <div class="pager-controls">
        <SelectInput v-if="sizes?.length" :model-value="pageSize" :aria-label="label + '每页' + unit + '数'" :disabled="loading"
          :options="sizes.map(value => ({ value, label: value + ' ' + unit + ' / 页' }))" @update:model-value="$emit('size-change', Number($event))" />
        <slot name="controls" />
        <IconButton class="sm" icon="chevron-left" :size="15" :tip="'上一页' + label" :disabled="loading || page <= 1" @click="$emit('page-change', page - 1)" />
        <span class="pager-page" aria-current="page">{{ pages ? page + ' / ' + pages : page }}</span>
        <IconButton class="sm" icon="chevron-right" tip-dir="tip-left" :size="15" :tip="'下一页' + label" :disabled="loading || !canAdvance" @click="$emit('page-change', page + 1)" />
      </div>
    </nav>
  `,
})

// 方向键仅移动焦点，Enter 和空格由原生按钮激活，切换前的草稿确认留给页面。
function onTabKeydown(event: KeyboardEvent) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
  const root = event.currentTarget as HTMLElement
  const tabs = Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'))
  const index = tabs.indexOf(event.target as HTMLButtonElement)
  if (index < 0) return
  event.preventDefault()
  const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
    : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length
  tabs[next]?.focus()
}

export const TabBar = defineComponent({
  name: "TabBar",
  props: {
    label: { type: String, required: true },
    items: { type: Array, required: true },
    modelValue: { type: [String, Number], required: true },
    valueKey: { type: String, default: "value" },
    disabled: Boolean,
  },
  emits: ["update:modelValue"],
  methods: { onTabKeydown },
  template: `
    <nav role="tablist" :aria-label="label" @keydown="onTabKeydown">
      <button v-for="(item, index) in items" :key="item[valueKey]" type="button" role="tab"
        :id="item.tabId" :aria-controls="item.controls"
        :disabled="disabled || item.disabled" :aria-selected="modelValue === item[valueKey]"
        :tabindex="modelValue === item[valueKey] ? 0 : -1" :class="[item.tabClass, { active: modelValue === item[valueKey] }]"
        @click="$emit('update:modelValue', item[valueKey])">
        <Icon v-if="item.icon" :name="item.icon" :size="14" />
        <slot :item="item" :index="index">
          <span>{{ item.label }}</span><b v-if="item.badge != null && item.badge !== ''" :class="item.tone">{{ item.badge }}</b>
        </slot>
      </button>
      <slot name="actions" />
    </nav>
  `,
})

export const RailGroup = defineComponent({
  name: "RailGroup",
  props: {
    label: { type: String, required: true },
    icon: String,
    description: String,
    active: Boolean,
    items: Array,
    selected: String,
  },
  emits: ["select"],
  template: `
    <button type="button" class="settings-rail-group" :class="{ active }" :aria-current="active ? 'page' : undefined" @click="$emit('select')">
      <span class="settings-rail-icon"><Icon :name="icon" :size="16" /></span>
      <span class="settings-rail-copy"><strong>{{ label }}</strong><small>{{ description }}</small></span>
      <slot />
    </button>
    <nav v-if="items?.length" class="settings-rail-subnav" :aria-label="label + '分区'">
      <button v-for="child in items" :key="child.value" class="settings-rail-subitem" type="button"
        :class="{ active: active && selected === child.value }" :aria-current="active && selected === child.value ? 'page' : undefined"
        @click="$emit('select', child.value)"><Icon :name="child.icon" :size="14" /><span>{{ child.label }}</span></button>
    </nav>
  `,
})

export const ProgressBar = defineComponent({
  name: "ProgressBar",
  props: { label: { type: String, required: true }, value: { type: Number, required: true }, tone: String },
  computed: {
    percent(): number { return Number.isFinite(this.value) ? Math.min(100, Math.max(0, this.value)) : 0 },
  },
  template: `
    <div class="ui-progress" role="progressbar" :aria-label="label" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100">
      <span :class="tone" :style="{ width: percent + '%' }"></span>
    </div>
  `,
})

// 表头和行内容由页面提供。可排序的记录用 rowKey 标识，固定顺序的列表按位置渲染。
export const DataTable = defineComponent({
  name: "DataTable",
  props: {
    rows: { type: Array, required: true },
    rowKey: String,
  },
  template: `
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><slot name="head" /></tr></thead>
        <tbody><slot v-for="(item, index) in rows" :item="item" :index="index" :key="rowKey ? item[rowKey] : index" /></tbody>
      </table>
      <slot v-if="!rows.length" name="empty" />
    </div>
  `,
})

export const LoadingState = defineComponent({
  name: "LoadingState",
  props: { text: { type: String, required: true } },
  template: `<div class="drawer-loading" role="status"><span class="spinner"></span><span>{{ text }}</span></div>`,
})

export const ErrorBanner = defineComponent({
  name: "ErrorBanner",
  props: { message: { type: String, required: true } },
  template: `<div class="slice-error-banner" role="alert"><Icon name="alert" :size="17" /><p>{{ message }}</p><slot /></div>`,
})

export const pageControls = { TabBar, RailGroup, ProgressBar, DataTable, LoadingState, ErrorBanner, PageHeader, SectionHeading, SaveBar, PaginationBar }
