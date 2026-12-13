import { useSection } from "../../shared/section.js"
import { PermissionPresetPanel } from "./permission-preset-panel.js"
import { PermissionUserPanel } from "./permission-user-panel.js"
import { PermissionOverview } from "./permission-overview.js"
import { computed, inject, reactive, ref, watch, onBeforeUnmount } from "vue"
import { confirmAction, setDirtyScope, request, saveConfigPatch, store, toast } from "../../app/store/store.js"
import { isFoldedRenderTool, toolDisplayName, toolSource } from "./shared.js"
import { asRecord, asRecords, errorMessage } from "../../shared/data.js"
import {
  BOUNDARY_ROLE_OPTIONS,
  PREVIEW_ROLE_OPTIONS,
  normalizeBoundaryAccess,
  roleLabel,
  type AccessPreviewTool,
  type MatrixResult,
  type PackageItem,
  type PermissionConfigRoot,
  type PermissionDraft,
  type PreviewResult,
  type ToolItem,
  type ToolsSlice,
} from "./permission-shared.js"
import { PermissionPreviewDrawer } from "./permission-preview-drawer.js"
import { PermissionRoleDrawer } from "./permission-role-drawer.js"

// 兼容既有外部导入；实现以 permission-shared.js 为准。
export { BOUNDARY_ROLE_OPTIONS } from "./permission-shared.js"

export const BoundaryAccessPanel = {
  name: "BoundaryAccessPanel",
  components: { PermissionPresetPanel, PermissionUserPanel, PermissionOverview, PermissionPreviewDrawer, PermissionRoleDrawer },
  setup() {
    const section = useSection("permissions", ["overview", "query", "users", "presets"])
    const current = normalizeBoundaryAccess(asRecord<PermissionConfigRoot>(store.config).tools?.boundaryAccess || {})
    const draft = reactive<PermissionDraft>({
      previewRole: "user",
      previewGroupId: "20001",
      previewUserId: "10001",
      roles: JSON.parse(JSON.stringify(current.roles || {})),
      customPackages: JSON.parse(JSON.stringify(current.customPackages || {})),
      skillPackages: JSON.parse(JSON.stringify(current.skillPackages || {})),
      mcpServers: JSON.parse(JSON.stringify(current.mcpServers || {})),
    })
    function draftContent() { return JSON.stringify([draft.roles, draft.customPackages, draft.skillPackages, draft.mcpServers]) }
    const savedDraft = ref(draftContent())
    const editingBlocked = computed(() => draftContent() !== savedDraft.value)
    watch(() => store.config, () => {
      if (editingBlocked.value) return
      const next = normalizeBoundaryAccess(asRecord<PermissionConfigRoot>(store.config).tools?.boundaryAccess || {})
      Object.assign(draft, { roles: next.roles, customPackages: next.customPackages, skillPackages: next.skillPackages, mcpServers: next.mcpServers })
      savedDraft.value = draftContent()
    })
    watch(draftContent, value => setDirtyScope("tool-permissions", value !== savedDraft.value))
    onBeforeUnmount(() => setDirtyScope("tool-permissions", false))
    const previewResult = ref<PreviewResult | null>(null)
    const previewSurface = ref("")
    const matrixResult = ref<MatrixResult | null>(null)
    const showDrawer = ref(false)
    const showPreviewDrawer = ref(false)
    const editingRole = ref("user")

    const selectableTools = computed<ToolItem[]>(() => {
      const rows = asRecords<ToolItem>(asRecord<ToolsSlice>(store.tools).tools).filter(tool => !isFoldedRenderTool(tool))
      return [...rows].sort((a, b) => {
        const sourceOrder: Record<string, number> = { builtin: 0, custom: 1, skill: 2, mcp: 3 }
        const left = sourceOrder[toolSource(a)] ?? 99
        const right = sourceOrder[toolSource(b)] ?? 99
        if (left !== right) return left - right
        return String(a.name || "").localeCompare(String(b.name || ""), "zh-Hans-CN")
      })
    })
    const customPackages = computed<PackageItem[]>(() => asRecord<ToolsSlice>(store.tools).custom?.catalog || [])
    const skillPackages = computed<PackageItem[]>(() => asRecord<ToolsSlice>(store.tools).skills?.catalog || [])
    const mcpServers = computed<PackageItem[]>(() => asRecord<ToolsSlice>(store.tools).mcp?.servers || [])
    const toolFilters = reactive<Record<string, string>>(Object.fromEntries(BOUNDARY_ROLE_OPTIONS.map(item => [item.value, ""])))

    function openRole(role: string) {
      editingRole.value = role
      draft.previewRole = role
      showDrawer.value = true
    }
    async function closeRole() {
      if (editingBlocked.value) {
        if (!await confirmAction({ title: "丢弃角色权限修改？", message: "未保存的角色草稿将被丢弃，已保存权限不变。", confirmText: "丢弃并返回", cancelText: "继续编辑", tone: "warn", icon: "key" })) return
        const next = normalizeBoundaryAccess(asRecord<PermissionConfigRoot>(store.config).tools?.boundaryAccess || {})
        Object.assign(draft, { roles: next.roles, customPackages: next.customPackages, skillPackages: next.skillPackages, mcpServers: next.mcpServers })
        savedDraft.value = draftContent()
        setDirtyScope("tool-permissions", false)
      }
      showDrawer.value = false
    }
    function selectEditingRole(role: string) {
      editingRole.value = role
      draft.previewRole = role
      if (previewSurface.value === "drawer" && previewResult.value?.role !== role) previewResult.value = null
    }
    const previewAllowedRows = computed(() => (previewResult.value?.allowed || []).map(name => {
      const tool = asRecords<ToolItem>(asRecord<ToolsSlice>(store.tools).tools).find(item => item.name === name)
      return { name, label: tool ? toolDisplayName(tool) : name }
    }))
    const previewBlockedRows = computed(() => (previewResult.value?.blocked || []).map(item => {
      const tool = asRecords<ToolItem>(asRecord<ToolsSlice>(store.tools).tools).find(row => row.name === item.name)
      return { ...item, label: tool ? toolDisplayName(tool) : item.name }
    }))
    const saving = ref(false)
    const reload = inject<() => Promise<void>>("reloadCapabilityAccess", async () => {})
    async function save() {
      if (saving.value) return
      const submitted = draftContent()
      const [roles, customPackages, skillPackages, mcpServers] = JSON.parse(submitted)
      saving.value = true
      try {
        const accepted = await confirmAction({ title: "保存角色与扩展权限？", message: "新的使用范围会立即影响所有用户、管理员和主人可见的工具与 Skill。", confirmText: "确认保存权限", tone: "warn", icon: "key" })
        if (!accepted) return
        await saveConfigPatch({
          "tools.boundaryAccess": normalizeBoundaryAccess({
            roles, customPackages, skillPackages, mcpServers,
          }),
        })
        savedDraft.value = submitted
        setDirtyScope("tool-permissions", draftContent() !== submitted)
        toast("角色权限已保存")
        await reload()
      } catch (err) { toast(errorMessage(err)) }
      finally { saving.value = false }
    }
    function clearPreview() {
      previewResult.value = null
      matrixResult.value = null
      previewSurface.value = ""
    }
    function closePreviewDrawer() {
      showPreviewDrawer.value = false
      clearPreview()
    }
    async function previewAccess(role: string = draft.previewRole, surface = "card") {
      try {
        if (typeof role === "string") draft.previewRole = role
        const query = new URLSearchParams({ role: draft.previewRole, groupId: draft.previewGroupId, userId: draft.previewUserId })
        const result = asRecord<{ tools?: AccessPreviewTool[] }>(await request(`/api/tools/access-preview?${query}`))
        const tools = result.tools || []
        const allowed = tools.filter(t => t.access?.allowed)
        const blocked = tools.filter(t => !t.access?.allowed && t.enabled)
        previewResult.value = { role: draft.previewRole, allowed: allowed.map(t => t.name), blocked: blocked.map(t => ({ name: t.name, reason: t.access?.reason })) }
        previewSurface.value = surface
        matrixResult.value = null
      } catch (err) { toast(errorMessage(err)) }
    }
    async function previewMatrix() {
      try {
        const query = new URLSearchParams({ groupId: draft.previewGroupId, userId: draft.previewUserId })
        const result = asRecord<{ matrix?: MatrixResult }>(await request(`/api/tools/access-matrix?${query}`))
        matrixResult.value = result.matrix || null
        previewResult.value = null
        previewSurface.value = "preview"
        showPreviewDrawer.value = true
        toast("工具权限矩阵已生成")
      } catch (err) { toast(errorMessage(err)) }
    }
    const matrixRows = computed(() => {
      const m = matrixResult.value
      if (!m) return []
      const roles = m.roles || []
      return (m.rows || []).filter(row => row.tool?.enabled && roles.some(role => !row.decisions?.[role]?.allowed)).slice(0, 28)
    })
    return {
      store, section,
      editingBlocked,
      draft,
      previewResult,
      previewSurface,
      matrixResult,
      matrixRows,
      showDrawer,
      showPreviewDrawer,
      editingRole,
      save,
      previewAccess,
      previewMatrix,
      clearPreview,
      closePreviewDrawer,
      BOUNDARY_ROLE_OPTIONS,
      selectableTools,
      customPackages,
      skillPackages,
      mcpServers,
      toolFilters,
      roleLabel,
      openRole,
      closeRole,
      selectEditingRole,
      previewAllowedRows,
      previewBlockedRows,
    }
  },
  template: `
    <div class="section-page">
      <PageHeader>
        <TabBar class="section-nav" label="使用权限分区" v-model="section" :items="[
          { value: 'overview', label: '权限总览', icon: 'key' },
          { value: 'query', label: '权限查询', icon: 'search' },
          { value: 'users', label: '用户单独权限', icon: 'user' },
          { value: 'presets', label: '推荐方案', icon: 'list' },
        ]" />
        <template #actions>
          <UiButton variant="outline" icon="sliders" @click="openRole(draft.previewRole)">配置角色权限</UiButton>
        </template>
      </PageHeader>
      <PermissionRoleDrawer
        :open="showDrawer"
        :editing-role="editingRole"
        :draft="draft"
        :tool-filters="toolFilters"
        :selectable-tools="selectableTools"
        :custom-packages="customPackages"
        :skill-packages="skillPackages"
        :mcp-servers="mcpServers"
        :preview-result="previewResult"
        :preview-surface="previewSurface"
        :preview-allowed-rows="previewAllowedRows"
        :preview-blocked-rows="previewBlockedRows"
        :matrix-result="matrixResult"
        :matrix-rows="matrixRows"
        :developer-mode="store.developerMode"
        @close="closeRole"
        @save="save"
        @select-role="selectEditingRole"
        @preview-role="previewAccess($event, 'drawer')"
        @preview-matrix="previewMatrix"
        @clear-preview="clearPreview"
      />
      <PermissionPreviewDrawer
        :open="showPreviewDrawer"
        :role-name="previewResult ? roleLabel(previewResult.role) : ''"
        :preview-result="previewResult"
        :allowed-rows="previewAllowedRows"
        :blocked-rows="previewBlockedRows"
        :matrix-result="matrixResult"
        :matrix-rows="matrixRows"
        :developer-mode="store.developerMode"
        @close="closePreviewDrawer"
        @preview-matrix="previewMatrix"
      />
      <Panel>
        <PermissionOverview v-show="section === 'overview' || section === 'query'" :mode="section === 'query' ? 'query' : 'overview'" :editing-blocked="editingBlocked" @open-role="openRole" />
        <PermissionUserPanel v-show="section === 'users'" />
        <PermissionPresetPanel v-show="section === 'presets'" :editing-blocked="editingBlocked" />
      </Panel>
    </div>
  `,
}
