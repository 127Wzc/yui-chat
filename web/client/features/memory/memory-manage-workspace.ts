import { useSection } from "../../shared/section.js"
import { MemoryGroupPicker } from "./memory-group-picker.js"
import { MemoryPortraitWorkspace } from "./memory-portrait.js"
import { MemoryMaintenanceDialog } from "./memory-maintenance.js"

// 记忆管理工作区：群公共记忆、群成员与成员记忆列表。
export const MemoryManageWorkspace = {
  name: "MemoryManageWorkspace",
  components: { MemoryPortraitWorkspace, MemoryGroupPicker, MemoryMaintenanceDialog },
  props: {
    view: { type: Object, required: true },
  },
  setup() {
    return { publicList: useSection("memory.public", ["expanded", "collapsed"]) }
  },
  template: `
    <template v-if="view.activeWorkspace === 'manage'">
      <header class="group-memory-toolbar">
        <MemoryGroupPicker :view="view" />
        <span v-if="view.selectedPolicy" class="muted small group-memory-context">{{ view.selectedPolicy.enabled ? '正在采集' : '采集已暂停' }}</span>
        <Checkbox v-model="view.includeArchivedMemories" label="显示归档记忆" :disabled="Boolean(view.selectedMember) && view.memberScope === 'portrait'" />
        <IconButton icon="refresh" :size="16" :busy="view.busy" tip="刷新群和记忆列表" @click="view.refreshWorkspace" />
      </header>

      <div v-if="view.selectedGroupId && view.groupWorkspace" class="group-memory-body">
        <section class="group-memory-section">
          <div class="memory-section-head group-memory-section-head">
            <h2>
              <button type="button" class="memory-list-toggle" :aria-expanded="publicList === 'expanded'" aria-controls="group-memory-list"
                @click="publicList = publicList === 'expanded' ? 'collapsed' : 'expanded'">
                <Icon name="chevron-down" :size="15" />群公共记忆
                <span class="muted small">{{ view.groupMemoryQuery ? '匹配 ' : '' }}{{ view.groupMemory.total }} 条</span>
              </button>
            </h2>
            <span class="muted small">仅有效记忆参与召回</span>
          </div>
          <div id="group-memory-list" v-show="publicList === 'expanded'">
            <div class="list-toolbar memory-list-tools">
              <SearchInput v-model="view.groupMemoryQuery" placeholder="搜索群公共记忆" />
              <div class="row"><MemoryMaintenanceDialog :group-id="view.selectedGroupId" name="本群公共记忆" @submitted="view.openMaintenanceTasks" /><MemoryMaintenanceDialog :group-id="view.selectedGroupId" :batch="true" name="本群已记录成员及公共记忆" @submitted="view.openMaintenanceTasks" /><UiButton variant="primary" small icon="plus" @click="view.openMemoryEditor(null, view.targetForGroup())">添加群记忆</UiButton></div>
            </div>
            <div v-if="view.groupMemory.items.length" class="memory-row-list">
              <article v-for="item in view.groupMemory.items" :key="item.id" class="memory-summary-row" tabindex="0" role="button" :title="item.text" @click="view.openMemoryEditor(item, view.targetForGroup())" @keydown.enter.self.prevent="view.openMemoryEditor(item, view.targetForGroup())" @keydown.space.self.prevent="view.openMemoryEditor(item, view.targetForGroup())">
                <span class="memory-bullet">•</span><div class="memory-row-copy"><p>{{ item.text }}</p><div class="memory-row-meta"><span>置信度 {{ view.memoryPercent(item.confidence) }}</span><span v-if="item.lifecycle">{{ item.lifecycle.halfLifeDays === null ? '不随时间衰减' : '活跃度 ' + view.memoryPercent(item.lifecycle.decay) }}</span><span v-if="item.lifecycle?.previouslyHiddenByAge">长期未提及，仍可检索</span><span v-if="item.evidenceCount">{{ item.evidenceCount }} 条来源</span></div></div><span class="memory-lifecycle" :class="view.memoryLifecycle(item).tone" :title="view.memoryLifecycle(item).title">{{ view.memoryLifecycle(item).label }}</span><span class="muted tiny">{{ view.timeLabel(item.updatedAt || item.createdAt) }}</span>
                <IconButton icon="trash" :size="14" class="sm" tip="删除记忆" @click.stop="view.deleteMemory(item, view.targetForGroup())" />
              </article>
            </div>
            <EmptyState v-else compact icon="database" class="memory-list-empty" description="这里还没有群公共记忆。" />
            <PaginationBar v-if="view.groupMemory.total > view.groupMemory.pageSize" label="群公共记忆" :page="view.groupMemory.page" :page-size="view.groupMemory.pageSize"
              :total="view.groupMemory.total" @page-change="view.changeGroupPage" />
          </div>
        </section>

        <div class="group-member-area">
          <aside class="group-member-list">
            <div class="memory-section-head"><div><h2>群成员</h2><p>显示有记忆或已采集发言的成员，默认按记忆块数排列。</p></div></div>
            <SearchInput v-model="view.memberQuery" placeholder="搜索成员 QQ 或昵称" />
            <div class="group-member-rows">
              <button v-for="member in view.members" :key="member.userId" class="group-member-row" :class="{ active: view.selectedMember?.userId === member.userId }" type="button" @click="view.selectMember(member)"><span class="memory-target-icon"><Icon name="bot" :size="15" /></span><span class="group-member-copy"><strong>{{ member.name || '用户 ' + member.userId }}</strong><small>QQ {{ member.userId }}</small><small v-if="member.matchedAlias" :title="member.matchedAlias">曾用名命中 · {{ member.matchedAlias }}</small></span><span v-if="member.memoryCount" class="badge">{{ member.memoryCount }}</span></button>
              <EmptyHint v-if="view.groupWorkspace.hasMore" text="仅显示前 100 位，请缩小搜索范围。" />
              <EmptyHint v-if="!view.members.length" text="暂无匹配成员。" />
            </div>
          </aside>

          <section v-if="view.selectedMember && view.memberWorkspace" class="member-memory-panel">
            <p v-if="view.memberOutsideFilter" class="muted">当前编辑的成员不在筛选结果中。</p>
            <header class="member-memory-head"><div><h2>{{ view.selectedMemberName }}</h2><p>{{ view.memberScope === 'portrait' ? '结合本群发言和有效记忆生成，各类型每人每群每月一次。' : (view.memberScope === 'user_group' ? '展示本群个人记忆，有效记忆仅在当前群召回' : '展示全局个人记忆，有效记忆可跨群召回') + '；归档历史可勾选查看；热度随时间降低，长期事实仍可查询，到期另行标记。' }}</p></div><div v-if="view.memberScope !== 'portrait'" class="row"><MemoryMaintenanceDialog :group-id="view.selectedGroupId" :user-id="view.selectedMember.userId" :name="view.selectedMemberName" @submitted="view.openMaintenanceTasks" /><UiButton variant="outline" small icon="bot" @click="view.openProfileEditor">编辑画像</UiButton><UiButton variant="primary" small icon="plus" @click="view.openMemoryEditor(null, view.targetForMember())">添加记忆</UiButton></div></header>
            <SegmentedControl class="member-memory-tabs" label="成员记忆范围" v-model="view.memberScope"
              :options="[{value:'user_group', label:'本群记忆', count:view.memberWorkspace.groupMemory.total}, {value:'user', label:'全局记忆', count:view.memberWorkspace.globalMemory.total}, {value:'portrait', label:'聊天画像'}]" />
            <MemoryPortraitWorkspace v-if="view.memberScope === 'portrait'" :group-id="view.selectedGroupId" :user-id="view.selectedMember.userId" :name="view.selectedMemberName" :enabled="Boolean(view.selectedPolicy?.enabled)" />
            <template v-else>
            <div class="list-toolbar memory-list-tools"><SearchInput v-model="view.memberMemoryQuery" placeholder="搜索该成员的记忆" /><span class="muted tiny">{{ view.currentMemberMemory.total }} 条</span></div>
            <div v-if="view.currentMemberMemory.items.length" class="memory-row-list">
              <article v-for="item in view.currentMemberMemory.items" :key="item.id" class="memory-summary-row" tabindex="0" role="button" :title="item.text" @click="view.openMemoryEditor(item, view.targetForMember())" @keydown.enter.self.prevent="view.openMemoryEditor(item, view.targetForMember())" @keydown.space.self.prevent="view.openMemoryEditor(item, view.targetForMember())"><span class="memory-bullet">•</span><div class="memory-row-copy"><p>{{ item.text }}</p><div class="memory-row-meta"><span>置信度 {{ view.memoryPercent(item.confidence) }}</span><span v-if="item.lifecycle">{{ item.lifecycle.halfLifeDays === null ? '不随时间衰减' : '活跃度 ' + view.memoryPercent(item.lifecycle.decay) }}</span><span v-if="item.lifecycle?.previouslyHiddenByAge">长期未提及，仍可检索</span><span v-if="item.evidenceCount">{{ item.evidenceCount }} 条来源</span></div></div><span class="memory-lifecycle" :class="view.memoryLifecycle(item).tone" :title="view.memoryLifecycle(item).title">{{ view.memoryLifecycle(item).label }}</span><span class="muted tiny">{{ view.timeLabel(item.updatedAt || item.createdAt) }}</span><IconButton icon="trash" :size="14" class="sm" tip="删除记忆" @click.stop="view.deleteMemory(item, view.targetForMember())" /></article>
            </div>
            <EmptyState v-else compact icon="database" class="memory-list-empty"><p>这里还没有{{ view.memberScope === 'user_group' ? '本群' : '全局' }}记忆。</p></EmptyState>
            <PaginationBar v-if="view.currentMemberMemory.total > view.currentMemberMemory.pageSize" label="成员记忆" :page="view.currentMemberMemory.page" :page-size="view.currentMemberMemory.pageSize"
              :total="view.currentMemberMemory.total" @page-change="view.changeMemberPage" />
            </template>
          </section>
          <EmptyState v-else-if="view.selectedMember" class="member-memory-empty"><template v-if="view.memberWorkspaceError"><p role="alert">成员记忆加载失败：{{ view.memberWorkspaceError }}</p><UiButton variant="outline" small @click="view.loadMemberWorkspace()">重试</UiButton></template><p v-else role="status">正在加载成员记忆…</p></EmptyState>
          <EmptyState v-else icon="bot" title="选择一位群成员" description="可分别维护其在本群的记忆和跨群可用的全局记忆。" class="member-memory-empty" />
        </div>
      </div>
      <EmptyState v-else-if="view.selectedGroupId" class="member-memory-empty group-memory-empty"><template v-if="view.groupWorkspaceError"><p role="alert">群记忆加载失败：{{ view.groupWorkspaceError }}</p><UiButton variant="outline" small @click="view.loadGroupWorkspace()">重试</UiButton></template><p v-else role="status">正在加载群记忆…</p></EmptyState>
      <EmptyState v-else icon="message" title="先添加一个采集群" description="添加并保存采集配置后，即可在这里维护群公共记忆和成员记忆。" class="member-memory-empty group-memory-empty"><UiButton variant="primary" small icon="plus" @click="view.openCaptureSettings()">新增采集配置</UiButton></EmptyState>
    </template>
  `,
}
