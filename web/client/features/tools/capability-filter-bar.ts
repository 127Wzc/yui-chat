/** 筛选状态由页面持有；共用控件不参与业务匹配或保存。 */
export const CapabilityFilterBar = {
  name: "CapabilityFilterBar",
  props: {
    category: { type: String, default: "all" },
    categoryOptions: { type: Array, default: () => [] },
    categoryLabel: { type: String, default: "能力分类" },
    query: { type: String, default: "" },
    status: { type: String, default: "all" },
    placeholder: { type: String, default: "搜索名称、ID 或说明" },
    statusOptions: { type: Array, default: () => [["all", "全部"], ["enabled", "已启用"], ["disabled", "未启用"]] },
    count: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
  },
  emits: ["update:category", "update:query", "update:status", "reset"],
  template: `
    <div class="list-filter capability-filter-bar">
      <label v-if="categoryOptions.length" class="capability-category-select">
        <Icon name="list" :size="14" />
        <SelectInput :model-value="category" :aria-label="categoryLabel" :options="categoryOptions.map(([value, label]) => ({ value, label }))"
          @update:model-value="$emit('update:category', $event)" />
      </label>
      <slot name="leading" />
      <SearchInput :model-value="query" :placeholder="placeholder" @update:model-value="$emit('update:query', $event)" />
      <slot name="extra" />
      <SegmentedControl label="能力状态筛选" :model-value="status" :options="statusOptions.map(([value, label]) => ({ value, label }))" @update:model-value="$emit('update:status', $event)" />
      <IconButton icon="x" :size="15" tip="清空筛选" @click="$emit('reset')" />
      <slot name="summary" />
      <span class="filter-count" aria-live="polite">{{ count }}/{{ total }}</span>
    </div>
  `,
}
