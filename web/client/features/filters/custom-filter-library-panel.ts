// Custom Filter 实现库：只负责展示内置/自定义实现和上浮列表动作。
export const CustomFilterLibraryPanel = {
  name: "CustomFilterLibraryPanel",
  props: {
    loading: { type: Boolean, default: false },
    apiError: { type: String, default: "" },
    builtinImplementations: { type: Array, default: () => [] },
    catalog: { type: Array, default: () => [] },
    customFilterCount: { type: Number, default: 0 },
    effectText: { type: Function, required: true },
    stageText: { type: Function, required: true },
  },
  emits: ["retry", "create-filter", "open-filter", "toggle-filter", "remove-filter"],
  template: `
    <Panel title="代码实现" icon="cpu">
      <EmptyState v-if="loading" compact description="正在读取代码过滤器…" />
      <HintBanner v-else-if="apiError" tone="warn" icon="alert"><span>{{ apiError }}。后端升级完成后可在这里创建和维护 Custom Filter。</span><UiButton variant="outline" small @click="$emit('retry')">重试</UiButton></HintBanner>
      <template v-else>
        <div v-if="builtinImplementations.length" class="form-section">
          <SectionHeading title="内置代码过滤器" icon="sliders" description="系统提供的确定性处理实现；在规则链里选择并配置。">
            <span class="filter-count">{{ builtinImplementations.length }} 个</span>
          </SectionHeading>
          <PagedList :rows="builtinImplementations" :page-size="6" label="内置实现" list-class="extension-library-list" v-slot="{ item }">
            <div class="extension-library-card enabled">
              <span class="extension-type-mark builtin"><Icon name="filter" :size="17" /></span>
              <div class="extension-library-copy"><div class="row"><strong>{{ item.displayNameZh || item.displayName || item.id }}</strong><span class="badge">内置</span><span class="badge on">已加载</span></div><p>{{ item.descriptionZh || item.description || '暂未填写说明' }}</p><small>ID：{{ item.id }} · 阶段：{{ stageText(item.stages || []) }} · {{ effectText(item.effects || []) }}</small></div>
            </div>
          </PagedList>
        </div>
        <div v-if="catalog.length" class="form-section">
          <SectionHeading title="Custom 代码过滤器" icon="cpu" description="受信任管理员维护的独立代码包。">
            <span class="filter-count">{{ customFilterCount }} 个实现</span>
          </SectionHeading>
          <PagedList :rows="catalog" :page-size="6" label="Custom Filter" list-class="extension-library-list" v-slot="{ item }">
            <div class="extension-library-card" :class="{ enabled: item.enabled }">
              <span class="extension-type-mark custom"><Icon name="filter" :size="17" /></span>
              <div class="extension-library-copy">
                <div class="row"><strong>{{ item.displayNameZh || item.name || item.id }}</strong><span class="badge">Custom Filter</span><span class="badge" :class="item.enabled ? 'on' : 'risk-medium'">{{ item.enabled ? '已启用' : '已停用' }}</span></div>
                <p>{{ item.descriptionZh || item.description || '暂未填写说明' }}</p>
                <small>ID：{{ item.id }} · 实现：{{ (item.filters || []).map(filter => filter.displayNameZh || filter.displayName || filter.id).join('、') || '暂无' }} · 资源：{{ Object.keys(item.frameworkResources || {}).length }}</small>
              </div>
              <div class="extension-library-actions">
                <UiButton variant="outline" small icon="pencil" :icon-size="13" @click="$emit('open-filter', item.id)">编辑</UiButton>
                <UiButton small :icon="item.enabled ? 'power' : 'check'" :icon-size="13" :class="item.enabled ? 'outline' : 'primary'" @click="$emit('toggle-filter', item, !item.enabled)">{{ item.enabled ? '停用' : '启用' }}</UiButton>
                <UiButton variant="outline" small class="warn" icon="trash" :icon-size="13" @click="$emit('remove-filter', item)">删除</UiButton>
              </div>
            </div>
          </PagedList>
        </div>
        <EmptyState v-if="!builtinImplementations.length && !catalog.length" icon="filter" title="还没有代码过滤器实现" description="先创建一个骨架，再按步骤补参数、资源和代码。" outlined><UiButton variant="primary" small @click="$emit('create-filter')">新建代码过滤器</UiButton></EmptyState>
      </template>
    </Panel>
  `,
}
