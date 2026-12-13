import { useSection } from "../../shared/section.js"
import { reactive, computed, ref, shallowRef, watch } from "vue"
import { accessListDraft, accessListValue } from "./access-list-editor.js"
import { confirmAction, store, request, toast, saveConfigPatch, setDirtyScope } from "../../app/store/store.js"
import { splitNames, parseJsonText, toJson, shortTime } from "../../shared/format.js"
import { asRecord, errorMessage, sameJsonValue, type UnknownRecord } from "../../shared/data.js"

interface ConfigNode extends UnknownRecord {
  enabled?: boolean
  groups?: string[]
  prompt?: string
  fallbackMessages?: unknown[]
  probabilityPercent?: number
  cooldownMs?: number
  groupCooldownMs?: number
  model?: string
  voice?: string
  format?: string
  alsoSendText?: boolean
  defaultMode?: string
  autoUsePicture?: boolean
  autoUsePictureThreshold?: number
  characterPrompt?: string
  runtimePrompt?: string
  aliases?: string[]
  assistantLabel?: string
  firstPerson?: string
  respondToFirstPersonCall?: boolean
  respondToAt?: boolean
  scheduledEnabled?: boolean
  intervalHours?: number
  maxChars?: number
  minMessageChars?: number
  groupOnly?: boolean
  enhanceKeywords?: string[]
  enhancePrompt?: string
  enhanceRecallMs?: number
  disabledGroupIds?: string[]
  responseMode?: string
  trigger?: ConfigNode
  ambient?: ConfigNode
  poke?: ConfigNode
  initiativeGreeting?: ConfigNode
  output?: ConfigNode
  segmentation?: ConfigNode
  tts?: ConfigNode
  render?: ConfigNode
  access?: ConfigNode
  remoteFetch?: ConfigNode
  mediaThumbnail?: ConfigNode
  privateChatEnabled?: boolean
  masterBypass?: boolean
  whitelist?: string[] | string
  blacklist?: string[] | string
  recentMessageCount?: number
  mediaThumbnails?: boolean
  mediaThumbnailMaxCount?: number
  intervalMethod?: string
  intervalMinSeconds?: number
  intervalMaxSeconds?: number
  thresholdChars?: number
  mode?: string
  regex?: string
  contentFilterRegex?: string
  lastPreview?: InitiativePreview[]
  [key: string]: unknown
}

interface PersonaConfig extends UnknownRecord {
  persona?: ConfigNode
  response?: ConfigNode
  chat?: ConfigNode
  context?: ConfigNode
  mediaRecognition?: ConfigNode
  knowledge?: ConfigNode
}

interface InitiativePreview extends UnknownRecord {
  groupId?: string
  target?: string
  text?: string
  time?: string
}

interface InitiativeGreeting extends UnknownRecord {
  scheduler?: ConfigNode
}

interface OutputSlice extends UnknownRecord {
  initiativeGreeting?: InitiativeGreeting
  persona?: { prompt?: { runtimePrompt?: string; defaultRuntimePrompt?: string; currentTime?: string } }
}

interface PreviewResult extends UnknownRecord {
  status?: unknown
  result?: {
    preview?: InitiativePreview[]
    text?: string
    groupId?: string
    planned?: number
  }
}

const POKE_RESPONSE_MODE_OPTIONS = [
  { value: "ai-with-fallback", label: "AI 优先，失败回退" },
  { value: "ai", label: "仅 AI 回复" },
  { value: "fallback", label: "仅固定短句" },
]
const RESPONSE_MODE_OPTIONS = [
  { value: "text", label: "文本回复", icon: "message" },
  { value: "voice", label: "语音回复", icon: "activity" },
  { value: "picture", label: "图片回复", icon: "eye" },
]
const SEGMENTATION_INTERVAL_OPTIONS = [
  { value: "random", label: "随机" },
  { value: "log", label: "对数" },
]
const SEGMENTATION_MODE_OPTIONS = [
  { value: "regex", label: "正则表达式" },
  { value: "natural", label: "自然标点" },
]

function initDraft(cfg: PersonaConfig = {}) {
  const persona = cfg.persona || {}
  const trigger = persona.trigger || {}
  const segmentation = cfg.response?.segmentation || {}
  const tts = cfg.response?.tts || {}
  const intervalMin = Number(segmentation.intervalMinSeconds ?? 1.5)
  const intervalMax = Number(segmentation.intervalMaxSeconds ?? 3.5)
  return {
    personaEnabled: Boolean(persona.enabled),
    personaFirstPerson: persona.firstPerson || "",
    personaAliases: (persona.aliases || []).join(", "),
    personaLabel: persona.assistantLabel || "",
    firstPersonEnabled: Boolean(persona.respondToFirstPersonCall),
    respondToAt: persona.respondToAt !== false,
    personaAmbientEnabled: trigger.ambient?.enabled === true,
    personaAmbientGroupOnly: trigger.ambient?.groupOnly !== false,
    personaAmbientMinChars: trigger.ambient?.minMessageChars ?? 2,
    personaAmbientProbability: trigger.ambient?.probabilityPercent ?? 10,
    personaPokeEnabled: trigger.poke?.enabled === true,
    personaPokeBotOnly: trigger.poke?.respondToBotPoke !== false,
    personaPokeResponseMode: trigger.poke?.responseMode || "ai-with-fallback",
    personaPokeProbability: trigger.poke?.probabilityPercent ?? 100,
    personaPokeCooldown: trigger.poke?.cooldownMs ?? 30000,
    personaPokeGroupCooldown: trigger.poke?.groupCooldownMs ?? 30000,
    personaPokePrompt: trigger.poke?.prompt || "",
    personaPokeFallbackMessages: toJson(trigger.poke?.fallbackMessages || []),
    initiativeGreetingEnabled: persona.initiativeGreeting?.enabled !== false,
    initiativeGreetingScheduled: persona.initiativeGreeting?.scheduledEnabled === true,
    initiativeGreetingGroups: (persona.initiativeGreeting?.groups || []).join(", "),
    initiativeGreetingInterval: persona.initiativeGreeting?.intervalHours ?? 3,
    initiativeGreetingProbability: persona.initiativeGreeting?.probabilityPercent ?? 50,
    initiativeGreetingMaxChars: persona.initiativeGreeting?.maxChars ?? 60,
    initiativeGreetingPrompt: persona.initiativeGreeting?.prompt || "",
    initiativeGreetingFallbackMessages: toJson(persona.initiativeGreeting?.fallbackMessages || []),
    personaTriggerProbability: trigger.probabilityPercent ?? 100,
    personaTriggerCooldown: trigger.cooldownMs || 0,
    personaGroupCooldown: trigger.groupCooldownMs || 0,
    personaDisabledGroups: (trigger.disabledGroupIds || []).join(", "),
    personaEnhanceKeywords: (trigger.enhanceKeywords || []).join(", "),
    personaEnhancePrompt: trigger.enhancePrompt || "",
    personaEnhanceRecallMs: trigger.enhanceRecallMs || 0,
    personaOmitChannelPrefix: persona.output?.omitChannelPrefixInFirstPerson !== false,
    segmentationEnabled: segmentation.enabled === true,
    segmentationIntervalMethod: segmentation.intervalMethod || "random",
    segmentationIntervalRange: `${intervalMin},${intervalMax}`,
    segmentationThresholdChars: segmentation.thresholdChars ?? 150,
    segmentationMode: segmentation.mode || "regex",
    segmentationRegex: segmentation.regex || ".*?[。？！!?；;~…]+|.+$",
    segmentationContentFilterRegex: segmentation.contentFilterRegex || "",
    responseMode: cfg.response?.defaultMode || "text",
    pictureAutoEnabled: cfg.response?.autoUsePicture !== false,
    pictureThreshold: cfg.response?.autoUsePictureThreshold ?? 1200,
    ttsEnabled: tts.enabled === true,
    ttsAlsoSendText: tts.alsoSendText !== false,
    ttsModel: tts.model || "tts-1",
    ttsVoice: tts.voice || "alloy",
    ttsFormat: tts.format || "mp3",
    ttsMaxChars: tts.maxChars ?? 300,
    privateChatEnabled: cfg.chat?.access?.privateChatEnabled !== false,
    accessMasterBypass: cfg.chat?.access?.masterBypass !== false,
    accessWhitelist: accessListDraft(cfg.chat?.access?.whitelist),
    accessBlacklist: accessListDraft(cfg.chat?.access?.blacklist),
    contextRecentMessageCount: cfg.context?.recentMessageCount ?? 20,
    mediaEnabled: cfg.mediaRecognition?.enabled !== false,
    mediaRemoteFetch: cfg.mediaRecognition?.remoteFetch?.enabled !== false,
    mediaMaxBytes: cfg.mediaRecognition?.remoteFetch?.maxBytes || 4194304,
    renderMediaThumbnails: cfg.response?.render?.mediaThumbnails !== false,
    renderMediaThumbnailEnabled: cfg.response?.render?.mediaThumbnail?.enabled !== false,
    renderMediaThumbnailCount: cfg.response?.render?.mediaThumbnailMaxCount ?? 3,
    commandPrefixes: Array.isArray(cfg.knowledge?.commandPrefixes) ? cfg.knowledge.commandPrefixes.join(" ") : (cfg.knowledge?.commandPrefixes || "# / *"),
    chatTriggerPrefix: cfg.chat?.triggerPrefix || "#yuichat",
    chatHelpPrefix: cfg.chat?.helpPrefix || "#yuihelp",
    personaCharacterPrompt: persona.characterPrompt || "",
    personaRuntimePrompt: persona.runtimePrompt || "",
  }
}

function parseIntervalRange(value: unknown = "") {
  const numbers = String(value || "")
    .split(/[，,\s]+/)
    .map(item => Number(item))
    .filter(item => Number.isFinite(item) && item >= 0)
  const min = numbers[0] ?? 1.5
  const max = Math.max(min, numbers[1] ?? min)
  return { min, max }
}

export const PersonaTab = {
  name: "PersonaTab",
  setup() {
    const saved = shallowRef(initDraft(asRecord<PersonaConfig>(store.config)))
    const draft = reactive(structuredClone(saved.value))
    const activeSection = useSection("persona", ["basic", "advanced", "poke"])
    const interactionMenu = useSection("persona.interaction", ["trigger", "reply"])
    const greeting = computed<InitiativeGreeting>(() => asRecord<OutputSlice>(store.output).initiativeGreeting
      ? asRecord<InitiativeGreeting>(asRecord<OutputSlice>(store.output).initiativeGreeting)
      : {})
    const savingScope = ref("")
    const dirtyScopes = computed(() => {
      const scopes = new Set<string>()
      for (const [key, value] of Object.entries(draft)) {
        if (!sameJsonValue(value, (saved.value as UnknownRecord)[key])) scopes.add(draftScope(key))
      }
      return scopes
    })
    const isDirty = computed(() => dirtyScopes.value.size > 0)
    const currentDirty = computed(() => dirtyScopes.value.has(currentScope()))
    const savingCurrent = computed(() => savingScope.value === currentScope())
    const sectionItems = computed(() => [
      {
        value: "basic",
        label: "基础人格",
        dirty: dirtyScopes.value.has("basic"),
        icon: "bot",
        badge: draft.personaEnabled ? "开启" : "关闭",
        tone: draft.personaEnabled ? "on" : "",
      },
      {
        value: "advanced",
        label: "互动与输出",
        dirty: [...dirtyScopes.value].some(scope => scope.includes(":")),
        icon: "sliders",
      },
      {
        value: "poke",
        label: "戳一戳",
        dirty: dirtyScopes.value.has("poke"),
        icon: "zap",
        badge: draft.personaPokeEnabled ? "开启" : "关闭",
        tone: draft.personaPokeEnabled ? "on" : "",
      },
    ])
    const triggers = [
      { value: "active", label: "主动", icon: "activity" },
      { value: "passive", label: "被动", icon: "bot" },
      { value: "at", label: "艾特", icon: "message" },
      { value: "command", label: "指令", icon: "book" },
    ]
    const replies = [
      { value: "overview", label: "默认方式", icon: "sliders" },
      { value: "text", label: "文本", icon: "message" },
      { value: "picture", label: "图片", icon: "eye" },
      { value: "voice", label: "语音", icon: "activity" },
      { value: "context", label: "上下文", icon: "database" },
    ]

    const triggerMenu = useSection("persona.trigger", triggers.map(item => item.value))
    const replyMenu = useSection("persona.reply", replies.map(item => item.value))

    const triggerItems = computed(() => triggers.map(item => ({ ...item, dirty: dirtyScopes.value.has("trigger:" + item.value) })))
    const replyItems = computed(() => replies.map(item => ({ ...item, dirty: dirtyScopes.value.has("reply:" + item.value) })))

    watch(isDirty, dirty => setDirtyScope("tab:persona", dirty), { immediate: true, flush: "sync" })
    const greetingPreviewResult = computed<InitiativePreview | null>(() => {
      const previews = greeting.value.scheduler?.lastPreview
      return Array.isArray(previews) && previews[0]?.text ? previews[0] : null
    })
    const responseModeLabel = computed(() => RESPONSE_MODE_OPTIONS.find(item => item.value === draft.responseMode)?.label || "文本回复")
    const personaPromptDigest = computed(() => asRecord(asRecord<OutputSlice>(store.output).persona?.prompt))
    const defaultPersonaRuntimePrompt = computed(() => String(personaPromptDigest.value.defaultRuntimePrompt || ""))
    const personaPromptPreview = computed(() => {
      const firstPerson = String(draft.personaFirstPerson || draft.personaLabel || "助手")
      const character = String(draft.personaCharacterPrompt || "").replaceAll("[first_person]", firstPerson).trim()
      const runtime = String(draft.personaRuntimePrompt || "").replaceAll("[first_person]", firstPerson).trim()
      const currentTime = String(personaPromptDigest.value.currentTime || "").trim()
      return [
        character ? `【角色设定】\n${character}` : "",
        runtime ? `【系统运行规则】\n${runtime}` : "",
        currentTime ? `【当前时间】\n${currentTime}` : "",
      ].filter(Boolean).join("\n\n")
    })

    function resetRuntimePrompt() {
      if (!defaultPersonaRuntimePrompt.value) {
        toast("默认系统运行规则尚未载入，请稍后重试")
        return
      }
      draft.personaRuntimePrompt = defaultPersonaRuntimePrompt.value
      toast("已恢复默认系统运行规则，保存后生效")
    }

    function selectInteractionMenu(menu: string, item = "") {
      interactionMenu.value = menu
      if (!item) return
      if (menu === "trigger") triggerMenu.value = item
      if (menu === "reply") replyMenu.value = item
    }

    const currentScope = () => activeSection.value !== "advanced" ? activeSection.value
      : `${interactionMenu.value}:${interactionMenu.value === "trigger" ? triggerMenu.value : replyMenu.value}`
    function draftScope(key: string): string {
      if (key.startsWith("personaPoke")) return "poke"
      if (key.startsWith("personaAmbient") || key.startsWith("initiativeGreeting")) return "trigger:active"
      if (key === "respondToAt") return "trigger:at"
      if (key === "firstPersonEnabled" || key.startsWith("personaTrigger") || key === "personaGroupCooldown"
        || key === "personaDisabledGroups" || key.startsWith("personaEnhance") || key === "privateChatEnabled" || key.startsWith("access")) return "trigger:passive"
      if (key.startsWith("segmentation") || key === "personaOmitChannelPrefix") return "reply:text"
      if (key === "responseMode") return "reply:overview"
      if (key.startsWith("picture")) return "reply:picture"
      if (key.startsWith("tts")) return "reply:voice"
      if (key.startsWith("context") || key.startsWith("media") || key.startsWith("render")) return "reply:context"
      return "basic"
    }
    // 只转换当前分区，其他分区尚未写完的 JSON 和名单不参与校验。
    function sectionPatch(scope: string): UnknownRecord {
      if (scope === "basic") return {
        "persona.enabled": draft.personaEnabled,
        "persona.firstPerson": draft.personaFirstPerson,
        "persona.aliases": splitNames(draft.personaAliases),
        "persona.assistantLabel": draft.personaLabel,
        "persona.characterPrompt": draft.personaCharacterPrompt,
        "persona.runtimePrompt": draft.personaRuntimePrompt,
      }
      if (scope === "poke") return {
        "persona.trigger.poke.enabled": draft.personaPokeEnabled,
        "persona.trigger.poke.respondToBotPoke": draft.personaPokeBotOnly,
        "persona.trigger.poke.responseMode": draft.personaPokeResponseMode,
        "persona.trigger.poke.probabilityPercent": Number(draft.personaPokeProbability ?? 100),
        "persona.trigger.poke.cooldownMs": Number(draft.personaPokeCooldown || 0),
        "persona.trigger.poke.groupCooldownMs": Number(draft.personaPokeGroupCooldown || 0),
        "persona.trigger.poke.prompt": draft.personaPokePrompt,
        "persona.trigger.poke.fallbackMessages": parseJsonText(draft.personaPokeFallbackMessages, "戳一戳 fallback", []),
      }
      if (scope === "trigger:active") return {
        "persona.trigger.ambient.enabled": draft.personaAmbientEnabled,
        "persona.trigger.ambient.groupOnly": draft.personaAmbientGroupOnly,
        "persona.trigger.ambient.minMessageChars": Number(draft.personaAmbientMinChars ?? 2),
        "persona.trigger.ambient.probabilityPercent": Number(draft.personaAmbientProbability ?? 10),
        "persona.initiativeGreeting.enabled": draft.initiativeGreetingEnabled,
        "persona.initiativeGreeting.scheduledEnabled": draft.initiativeGreetingScheduled,
        "persona.initiativeGreeting.groups": splitNames(draft.initiativeGreetingGroups),
        "persona.initiativeGreeting.intervalHours": Number(draft.initiativeGreetingInterval || 3),
        "persona.initiativeGreeting.probabilityPercent": Number(draft.initiativeGreetingProbability ?? 50),
        "persona.initiativeGreeting.maxChars": Number(draft.initiativeGreetingMaxChars || 60),
        "persona.initiativeGreeting.prompt": draft.initiativeGreetingPrompt,
        "persona.initiativeGreeting.fallbackMessages": parseJsonText(draft.initiativeGreetingFallbackMessages, "主动问候 fallback", []),
      }
      if (scope === "trigger:passive") return {
        "persona.respondToFirstPersonCall": draft.firstPersonEnabled,
        "persona.trigger.probabilityPercent": Number(draft.personaTriggerProbability ?? 100),
        "persona.trigger.cooldownMs": Number(draft.personaTriggerCooldown || 0),
        "persona.trigger.groupCooldownMs": Number(draft.personaGroupCooldown || 0),
        "persona.trigger.disabledGroupIds": splitNames(draft.personaDisabledGroups),
        "persona.trigger.enhanceKeywords": splitNames(draft.personaEnhanceKeywords),
        "persona.trigger.enhancePrompt": draft.personaEnhancePrompt,
        "persona.trigger.enhanceRecallMs": Number(draft.personaEnhanceRecallMs || 0),
        "chat.access.privateChatEnabled": draft.privateChatEnabled,
        "chat.access.masterBypass": draft.accessMasterBypass,
        "chat.access.whitelist": accessListValue(draft.accessWhitelist, "对话白名单"),
        "chat.access.blacklist": accessListValue(draft.accessBlacklist, "对话黑名单"),
      }
      if (scope === "trigger:at") return {
        "persona.respondToAt": draft.respondToAt,
      }
      if (scope === "reply:overview") return {
        "response.defaultMode": draft.responseMode,
      }
      if (scope === "reply:text") {
        const interval = parseIntervalRange(draft.segmentationIntervalRange)
        return {
          "persona.output.omitChannelPrefixInFirstPerson": draft.personaOmitChannelPrefix,
          "response.segmentation.enabled": draft.segmentationEnabled === true,
          "response.segmentation.intervalMethod": draft.segmentationIntervalMethod,
          "response.segmentation.intervalMinSeconds": interval.min,
          "response.segmentation.intervalMaxSeconds": interval.max,
          "response.segmentation.thresholdChars": Number(draft.segmentationThresholdChars || 150),
          "response.segmentation.mode": draft.segmentationMode,
          "response.segmentation.regex": draft.segmentationRegex,
          "response.segmentation.contentFilterRegex": draft.segmentationContentFilterRegex,
        }
      }
      if (scope === "reply:picture") return {
        "response.autoUsePicture": draft.pictureAutoEnabled,
        "response.autoUsePictureThreshold": Number(draft.pictureThreshold || 1200),
      }
      if (scope === "reply:voice") return {
        "response.tts.enabled": draft.ttsEnabled,
        "response.tts.alsoSendText": draft.ttsAlsoSendText,
        "response.tts.model": draft.ttsModel,
        "response.tts.voice": draft.ttsVoice,
        "response.tts.format": draft.ttsFormat,
        "response.tts.maxChars": Number(draft.ttsMaxChars || 300),
      }
      if (scope === "reply:context") return {
        "context.recentMessageCount": Number(draft.contextRecentMessageCount ?? 20),
        "mediaRecognition.enabled": draft.mediaEnabled,
        "mediaRecognition.remoteFetch.enabled": draft.mediaRemoteFetch,
        "mediaRecognition.remoteFetch.maxBytes": Number(draft.mediaMaxBytes || 4194304),
        "response.render.mediaThumbnails": draft.renderMediaThumbnails,
        "response.render.mediaThumbnail.enabled": draft.renderMediaThumbnailEnabled,
        "response.render.mediaThumbnailMaxCount": Number(draft.renderMediaThumbnailCount || 3),
      }
      return {}
    }

    // 保存返回时只替换提交后没再编辑的字段，即使用户恰好改回保存前的值。
    function syncDraft(scope = "", submitted: UnknownRecord = {}) {
      const next = initDraft(asRecord<PersonaConfig>(store.config))
      for (const [key, value] of Object.entries(next)) {
        const before = draftScope(key) === scope ? submitted : saved.value as UnknownRecord
        if (sameJsonValue((draft as UnknownRecord)[key], before[key])) Object.assign(draft, { [key]: value })
      }
      saved.value = structuredClone(next)
    }
    watch(() => store.config, () => {
      if (!savingScope.value) syncDraft()
    })

    async function save() {
      if (savingScope.value || !currentDirty.value) return false
      const scope = currentScope()
      savingScope.value = scope
      try {
        const submitted = JSON.parse(JSON.stringify(draft)) as UnknownRecord
        await saveConfigPatch(sectionPatch(scope))
        syncDraft(scope, submitted)
        return true
      } catch (err) {
        toast(errorMessage(err))
        return false
      } finally {
        savingScope.value = ""
      }
    }
    async function resetDraft() {
      if (!currentDirty.value || savingScope.value) return
      const scope = currentScope()
      const accepted = await confirmAction({
        title: "放弃当前分区的修改？",
        message: "当前分区将恢复到已保存的配置，其他分区的草稿会保留。",
        confirmText: "确认放弃修改",
        tone: "warn",
        icon: "restore",
      })
      if (!accepted) return
      for (const [key, value] of Object.entries(structuredClone(saved.value))) {
        if (draftScope(key) === scope) Object.assign(draft, { [key]: value })
      }
      toast("已放弃当前分区的修改")
    }

    async function previewGreeting(all: boolean) {
      try {
        const result = asRecord<PreviewResult>(await request("/api/persona/initiative-greeting/preview", {
          method: "POST",
          body: JSON.stringify({ all, groupId: splitNames(draft.initiativeGreetingGroups)[0] || "" }),
        }))
        const output = asRecord<OutputSlice>(store.output)
        const initiativeGreeting = asRecord<InitiativeGreeting>(output.initiativeGreeting)
        const scheduler = { ...asRecord<ConfigNode>(initiativeGreeting.scheduler), status: result.status }
        if (result.result?.preview) {
          scheduler.lastPreview = result.result.preview
        } else if (result.result?.text) {
          scheduler.lastPreview = [{
            groupId: result.result.groupId,
            text: result.result.text,
            time: new Date().toISOString(),
          }]
        }
        store.output = { ...output, initiativeGreeting: { ...initiativeGreeting, scheduler } }
        toast(all ? `已预演 ${result.result?.planned || 0} 个目标群` : "主动问候预演已生成")
      } catch (err) {
        toast(errorMessage(err))
      }
    }

    return {
      draft, activeSection, interactionMenu, triggerMenu, replyMenu,
      sectionItems, triggerItems, replyItems,
      isDirty, currentDirty, savingScope, savingCurrent, greetingPreviewResult, responseModeLabel, defaultPersonaRuntimePrompt, personaPromptPreview,
      POKE_RESPONSE_MODE_OPTIONS, RESPONSE_MODE_OPTIONS,
      SEGMENTATION_INTERVAL_OPTIONS, SEGMENTATION_MODE_OPTIONS, shortTime,
      selectInteractionMenu, save, resetDraft, resetRuntimePrompt, previewGreeting,
    }
  },
  template: `
    <div class="persona-page">
      <div class="section-page persona-page-stage">
        <PageHeader :class="{ 'sticky-save-bar': isDirty }">
          <TabBar class="section-nav" v-model="activeSection" :items="sectionItems" label="助手人设分区" />
          <template #actions>
            <SaveBar inline discardable :dirty="currentDirty" :saving="savingCurrent" :disabled="!!savingScope" @discard="resetDraft" @save="save" />
          </template>
        </PageHeader>

        <Panel flush>
          <div v-if="activeSection === 'basic'" class="persona-section-body">
            <SectionHeading title="基础人格" icon="bot" description="分别设置角色表达和模型运行规则；程序侧权限与安全策略不受提示词修改影响。">
              <div class="heading-switch"><span>{{ draft.personaEnabled ? '已开启' : '已关闭' }}</span><Switch tip="基础人格" :model-value="draft.personaEnabled" @update:model-value="draft.personaEnabled = $event" /></div>
            </SectionHeading>
            <div class="form-grid">
              <Field label="助手自称" v-model="draft.personaFirstPerson" tip="如「玉玉」。" />
              <Field label="别名" hint="逗号分隔" v-model="draft.personaAliases" />
              <Field label="助手名称" v-model="draft.personaLabel" />
            </div>
            <Field label="角色设定" type="textarea" :rows="8" v-model="draft.personaCharacterPrompt" tip="只描述角色是谁、如何说话以及与用户的关系；可以使用 [first_person] 代入助手自称。" />
            <div class="list">
              <Collapse title="系统运行规则" hint="可自定义 · 保存后生效">
                <Field label="规则内容" type="textarea" :rows="14" v-model="draft.personaRuntimePrompt" tip="约束模型如何使用工具、处理媒体、群聊上下文和静默回复；可以使用 [first_person] 代入助手自称。程序侧权限与安全检查仍独立生效。" />
                <div class="action-bar">
                  <UiButton variant="outline" icon="restore" :disabled="!defaultPersonaRuntimePrompt" @click="resetRuntimePrompt">重置为默认值</UiButton>
                </div>
              </Collapse>
              <Collapse title="最终提示词预览" hint="运行规则 + 当前角色设定">
                <pre class="persona-prompt-readonly composed">{{ personaPromptPreview }}</pre>
              </Collapse>
            </div>
          </div>

          <div v-else-if="activeSection === 'advanced'" class="persona-section-body settings-stack persona-interaction-body">
            <div class="persona-interaction-workspace">
              <aside class="settings-rail" aria-label="互动与输出设置导航">
                <RailGroup label="触发设置" :items="triggerItems" :selected="interactionMenu === 'trigger' ? triggerMenu : undefined"
                  @select="selectInteractionMenu('trigger', $event)" />
                <RailGroup label="回复设置" :items="replyItems" :selected="interactionMenu === 'reply' ? replyMenu : undefined"
                  @select="selectInteractionMenu('reply', $event)" />
              </aside>

              <div class="persona-interaction-content">
                <div v-if="interactionMenu === 'trigger'" class="persona-settings-pane">
                  <SectionHeading class="persona-content-head" title="触发设置" icon="zap" description="决定助手在什么情况下进入回复流程。">
                    <span class="badge on">{{ triggerItems.find(item => item.value === triggerMenu)?.label || '主动' }}</span>
                  </SectionHeading>
                  <div class="persona-content-stack">
                    <div v-if="triggerMenu === 'active'" class="persona-active-stack">
                      <section class="form-section persona-direct-section">
                        <SectionHeading title="伪人参与" icon="activity" description="未触发名称、@ 或指令时，按概率从普通群聊消息中主动接话。">
                          <span class="badge" :class="draft.personaAmbientEnabled ? 'on' : ''">{{ draft.personaAmbientEnabled ? draft.personaAmbientProbability + '%' : '已关闭' }}</span>
                        </SectionHeading>
                        <div class="settings-toggle-grid">
                          <Field type="switch" label="启用伪人" description="默认关闭，避免机器人未经允许频繁插话。" v-model="draft.personaAmbientEnabled" />
                          <Field type="switch" label="仅限群聊" description="关闭后普通私聊消息也可能触发。" v-model="draft.personaAmbientGroupOnly" />
                        </div>
                        <div class="form-grid dense">
                          <Field label="触发概率 %" type="number" v-model="draft.personaAmbientProbability" tip="0-100；每条满足条件的普通消息独立判断。" />
                          <Field label="消息最少字符" type="number" v-model="draft.personaAmbientMinChars" />
                        </div>
                      </section>

                      <section class="form-section persona-direct-section">
                        <SectionHeading title="主动问候" icon="message" description="按目标群、时间间隔和概率主动发起一条新话题。" />
                        <div class="settings-toggle-grid">
                          <Field type="switch" label="启用主动问候" description="允许手动测试和主动问候流程。" v-model="draft.initiativeGreetingEnabled" />
                          <Field type="switch" label="定时发送" description="按配置的间隔和概率自动执行。" v-model="draft.initiativeGreetingScheduled" />
                        </div>
                        <div class="form-grid dense">
                          <Field label="目标群号" hint="逗号分隔" v-model="draft.initiativeGreetingGroups" />
                          <Field label="间隔小时" type="number" v-model="draft.initiativeGreetingInterval" />
                          <Field label="触发概率 %" type="number" v-model="draft.initiativeGreetingProbability" tip="0-100。" />
                          <Field label="最大字数" type="number" v-model="draft.initiativeGreetingMaxChars" />
                        </div>
                        <div class="form-grid dense">
                          <Field label="提示词" type="textarea" v-model="draft.initiativeGreetingPrompt" />
                          <Field label="兜底短句 JSON" type="textarea" v-model="draft.initiativeGreetingFallbackMessages" />
                        </div>
                        <div class="action-bar">
                          <UiButton variant="outline" icon="eye" @click="previewGreeting(false)">测试问候</UiButton>
                          <UiButton variant="outline" icon="eye" @click="previewGreeting(true)">测试全部群</UiButton>
                        </div>
                        <div v-if="greetingPreviewResult" class="preview-result-card">
                          <div class="item-head"><div class="item-title"><Icon name="check" :size="14" />测试结果</div></div>
                          <p>{{ greetingPreviewResult.text }}</p>
                          <span class="muted tiny">{{ greetingPreviewResult.target || (greetingPreviewResult.groupId ? '群 ' + greetingPreviewResult.groupId : '问候预览') }} · {{ shortTime(greetingPreviewResult.time) }}</span>
                        </div>
                      </section>
                    </div>

                    <div v-else-if="triggerMenu === 'passive'" class="persona-active-stack">
                      <section class="form-section persona-direct-section">
                        <SectionHeading title="被动称呼触发" icon="bot" description="消息中出现助手自称或别名时，按概率和冷却策略决定是否回复。" />
                        <div class="settings-toggle-grid">
                          <Field type="switch" label="回应名称或别名" description="命中助手自称或别名时进入回复流程。" v-model="draft.firstPersonEnabled" />
                        </div>
                        <div class="form-grid dense">
                          <Field label="触发概率 %" type="number" v-model="draft.personaTriggerProbability" tip="0-100，用于非必回场景。" />
                          <Field label="用户冷却 ms" type="number" v-model="draft.personaTriggerCooldown" tip="同一用户再次触发前的等待时间。" />
                          <Field label="群冷却 ms" type="number" v-model="draft.personaGroupCooldown" tip="同一群再次触发前的等待时间。" />
                          <Field label="禁用群号" hint="逗号分隔" v-model="draft.personaDisabledGroups" />
                          <Field label="增强关键词" hint="逗号分隔" v-model="draft.personaEnhanceKeywords" />
                          <Field label="关键词提示" type="textarea" v-model="draft.personaEnhancePrompt" />
                          <Field label="增强窗口 ms" type="number" v-model="draft.personaEnhanceRecallMs" tip="关键词命中后的有效时间。" />
                        </div>
                      </section>

                      <section class="form-section persona-direct-section">
                        <SectionHeading title="访问控制" icon="key" description="控制哪些会话可以进入触发与回复流程。" />
                        <div class="settings-toggle-grid">
                          <Field type="switch" label="允许私聊" description="允许用户在私聊中发起对话。" v-model="draft.privateChatEnabled" />
                          <Field type="switch" label="主人绕过限制" description="主人不受名单限制。" v-model="draft.accessMasterBypass" />
                        </div>
                        <p class="muted small">点击保存后，后续对话立即生效，无需重启。已有纯数字条目按群号显示；若原意是屏蔽用户，请移到用户 QQ 号栏。</p>
                        <p v-if="draft.accessMasterBypass" class="muted small">当前已开启主人绕过限制，以上名单不会拦截主人账号。</p>
                        <div class="form-grid dense">
                          <div>
                            <h4>对话白名单</h4>
                            <p class="muted small">任意一项匹配即可进入对话；以下三栏全部留空表示不限制。</p>
                            <Field label="允许的群号" hint="逗号或换行分隔" type="textarea" :rows="2" v-model="draft.accessWhitelist.groups" placeholder="填写群号，允许群内所有成员" />
                            <Field label="允许的用户 QQ 号" hint="只填 QQ 号" type="textarea" :rows="2" v-model="draft.accessWhitelist.users" placeholder="填写 QQ 号，无需添加符号" tip="适用于所有群和私聊；私聊仍须开启“允许私聊”。" />
                            <Collapse title="仅允许指定群成员" hint="按群限制用户">
                              <Field label="群号与 QQ 号" hint="逗号或换行分隔" type="textarea" :rows="2" v-model="draft.accessWhitelist.groupUsers" placeholder="群号^QQ号，例如 123456^654321" />
                            </Collapse>
                          </div>
                          <div>
                            <h4>对话黑名单</h4>
                            <p class="muted small">任意一项匹配即静默忽略，黑名单优先于白名单。</p>
                            <Field label="屏蔽的群号" hint="逗号或换行分隔" type="textarea" :rows="2" v-model="draft.accessBlacklist.groups" placeholder="填写群号，屏蔽整个群" />
                            <Field label="屏蔽的用户 QQ 号" hint="只填 QQ 号" type="textarea" :rows="2" v-model="draft.accessBlacklist.users" placeholder="填写 QQ 号，无需添加符号" tip="适用于所有群和私聊。" />
                            <Collapse title="仅屏蔽指定群成员" hint="不影响其他群或私聊">
                              <Field label="群号与 QQ 号" hint="逗号或换行分隔" type="textarea" :rows="2" v-model="draft.accessBlacklist.groupUsers" placeholder="群号^QQ号，例如 123456^654321" />
                            </Collapse>
                          </div>
                        </div>
                      </section>
                    </div>

                    <section v-else-if="triggerMenu === 'at'" class="form-section persona-direct-section">
                      <SectionHeading title="艾特触发" icon="message" description="被直接 @ 机器人时进入正常回复流程。" />
                      <div class="settings-toggle-grid">
                        <Field type="switch" label="回应 @ 机器人" description="关闭后，被 @ 只会被忽略，不影响名称或指令触发。" v-model="draft.respondToAt" />
                      </div>
                    </section>

                    <section v-else class="form-section persona-direct-section">
                      <SectionHeading title="指令触发" icon="book" description="命令系统先处理明确指令；伪人参与不会抢答指令消息。" />
                      <div class="persona-command-summary">
                        <div><span>指令前缀</span><code>{{ draft.commandPrefixes || '未配置' }}</code></div>
                        <div><span>聊天触发前缀</span><code>{{ draft.chatTriggerPrefix }}</code></div>
                        <div><span>帮助前缀</span><code>{{ draft.chatHelpPrefix }}</code></div>
                      </div>
                      <div class="persona-command-note"><Icon name="info" :size="14" /><span>完整的指令知识与前缀维护位于“知识库”页面；这里仅展示当前运行摘要。</span></div>
                    </section>
                  </div>
                </div>

                <div v-else class="persona-settings-pane">
                  <SectionHeading class="persona-content-head" title="回复设置" icon="message" description="选择默认交付方式，再按内容类型调整细节。">
                    <span class="badge on">默认：{{ responseModeLabel }}</span>
                  </SectionHeading>
                  <div v-if="replyMenu === 'overview'" class="persona-default-mode">
                    <div class="persona-default-mode-head"><div><strong>默认交付方式</strong><p>决定普通对话默认使用文本、图片还是语音回复。</p></div><span class="badge on">{{ responseModeLabel }}</span></div>
                    <div class="response-mode-picker compact" role="radiogroup" aria-label="默认交付方式">
                      <button v-for="item in RESPONSE_MODE_OPTIONS" :key="item.value" class="response-mode-option" :class="{ active: draft.responseMode === item.value }" type="button" role="radio" :aria-checked="draft.responseMode === item.value" @click="draft.responseMode = item.value"><span><Icon :name="item.icon" :size="15" /></span><strong>{{ item.label }}</strong><Icon v-if="draft.responseMode === item.value" name="check" :size="14" /></button>
                    </div>
                  </div>

                  <section v-else-if="replyMenu === 'text'" class="form-section persona-direct-section">
                    <SectionHeading title="文本输出" icon="message" description="文本专用的显示方式与分段策略。">
                      <span v-if="draft.responseMode === 'text'" class="badge on">默认</span>
                    </SectionHeading>
                    <div class="settings-toggle-grid">
                      <Field type="switch" label="省略渠道前缀" description="文本直接输出正文。" v-model="draft.personaOmitChannelPrefix" />
                      <Field type="switch" label="启用文本分段" description="仅拆分 AI 生成的文本；工具返回、思考过程和兜底短句保持整段发送。" v-model="draft.segmentationEnabled" />
                    </div>
                    <Collapse title="高级分段规则" hint="间隔、阈值和正则表达式">
                      <div class="segmentation-settings">
                        <Field label="间隔方法" description="随机更像真人停顿；对数根据每段字数平滑计算等待时间。" type="select" :options="SEGMENTATION_INTERVAL_OPTIONS" v-model="draft.segmentationIntervalMethod" />
                        <Field v-if="draft.segmentationIntervalMethod === 'random'" label="随机间隔时间" description="格式：最小值,最大值，单位为秒，例如 1.5,3.5。" v-model="draft.segmentationIntervalRange" placeholder="1.5,3.5" />
                        <div v-else class="segmentation-note"><Icon name="info" :size="14" /><span>对数间隔使用 log10(当前分段字数) 秒，并受已保存的最小/最大间隔限制。</span></div>
                        <Field label="分段回复字数阈值" description="只有字数小于此值的消息会被分段，超过或等于此值的长消息直接发送，默认为 150。" type="number" v-model="draft.segmentationThresholdChars" />
                        <Field label="分段模式" description="正则表达式可以精确控制每段的结束位置。" type="select" :options="SEGMENTATION_MODE_OPTIONS" v-model="draft.segmentationMode" />
                        <Field v-if="draft.segmentationMode === 'regex'" label="分段正则表达式" description="用于按规则识别分段点，建议保留句末标点匹配。" v-model="draft.segmentationRegex" placeholder=".*?[。？！!?；;~…]+|.+$" />
                        <Field label="内容过滤正则表达式" description="移除分段后内容中的指定字符，例如填写 [。？！] 会移除句号、问号和感叹号。" v-model="draft.segmentationContentFilterRegex" placeholder="可留空" />
                      </div>
                    </Collapse>
                  </section>

                  <section v-else-if="replyMenu === 'picture'" class="form-section persona-direct-section">
                    <SectionHeading title="图片输出" icon="eye" description="图片模式和自动转图只展示 AI 回复，支持 Markdown 排版。">
                      <span v-if="draft.responseMode === 'picture'" class="badge on">默认</span>
                    </SectionHeading>
                    <div class="settings-toggle-grid">
                      <Field type="switch" label="长文本自动转图" description="文本超过阈值时改用图片交付。" v-model="draft.pictureAutoEnabled" />
                    </div>
                    <div class="form-grid dense">
                      <Field label="长文本转图阈值" type="number" v-model="draft.pictureThreshold" />
                    </div>
                  </section>

                  <section v-else-if="replyMenu === 'voice'" class="form-section persona-direct-section">
                    <SectionHeading title="语音输出" icon="activity" description="语音合成参数；分段策略不会作用于语音输出。">
                      <span v-if="draft.responseMode === 'voice'" class="badge on">默认</span>
                    </SectionHeading>
                    <div class="settings-toggle-grid">
                      <Field type="switch" label="启用语音合成" description="语音模式需要可用的 TTS 服务。" v-model="draft.ttsEnabled" />
                      <Field type="switch" label="同时发送文本" description="语音发送成功后附带完整文本。" v-model="draft.ttsAlsoSendText" />
                    </div>
                    <div class="form-grid dense">
                      <Field label="TTS 模型" v-model="draft.ttsModel" />
                      <Field label="音色" v-model="draft.ttsVoice" />
                      <Field label="音频格式" v-model="draft.ttsFormat" />
                      <Field label="最大合成字符数" type="number" v-model="draft.ttsMaxChars" />
                    </div>
                  </section>

                  <section v-else class="form-section persona-direct-section">
                    <SectionHeading title="上下文与媒体" icon="database" description="控制最近消息和媒体内容是否随回复提供给模型。" />
                    <div class="settings-toggle-grid">
                      <Field type="switch" label="启用媒体上下文" description="识别消息中的图片等媒体。" v-model="draft.mediaEnabled" />
                      <Field type="switch" label="下载远程图片" description="下载图片供模型识别，使用受限网络客户端。" v-model="draft.mediaRemoteFetch" />
                      <Field type="switch" label="卡片显示缩略图" description="在回复卡片中展示媒体预览。" v-model="draft.renderMediaThumbnails" />
                      <Field type="switch" label="压缩缩略图" description="生成适合聊天窗口的预览尺寸。" v-model="draft.renderMediaThumbnailEnabled" />
                    </div>
                    <div class="form-grid dense">
                      <Field label="最近消息条数" type="number" v-model="draft.contextRecentMessageCount" tip="群聊每轮默认提供最近窗口，受预算限制，优先保留点名、引用和最近消息；0 表示关闭最近上下文。" />
                      <Field label="单张图片最大 bytes" type="number" v-model="draft.mediaMaxBytes" />
                      <Field label="缩略图最多张数" type="number" v-model="draft.renderMediaThumbnailCount" />
                    </div>
                  </section>
                </div>
              </div>
            </div>
          </div>

          <div v-else class="persona-section-body">
            <SectionHeading title="戳一戳" icon="zap" description="设置被戳时的触发条件、回复方式和兜底文案。">
              <div class="heading-switch"><span>{{ draft.personaPokeEnabled ? '已开启' : '已关闭' }}</span><Switch tip="戳一戳" :model-value="draft.personaPokeEnabled" @update:model-value="draft.personaPokeEnabled = $event" /></div>
            </SectionHeading>
            <div class="settings-toggle-grid">
              <Field type="switch" label="只回应戳机器人" description="忽略群内其他成员之间的戳一戳。" v-model="draft.personaPokeBotOnly" />
            </div>
            <div class="form-grid">
              <Field label="回应模式" type="select" :options="POKE_RESPONSE_MODE_OPTIONS" v-model="draft.personaPokeResponseMode" />
              <Field label="触发概率 %" type="number" v-model="draft.personaPokeProbability" tip="0-100，100 表示每次回应。" />
              <Field label="个人冷却 ms" type="number" v-model="draft.personaPokeCooldown" tip="同一用户再次触发前的等待时间。" />
              <Field label="群冷却 ms" type="number" v-model="draft.personaPokeGroupCooldown" tip="同一群再次触发前的等待时间。" />
              <Field label="回复提示词" type="textarea" v-model="draft.personaPokePrompt" />
              <Field label="固定短句 JSON" type="textarea" v-model="draft.personaPokeFallbackMessages" />
            </div>
          </div>
        </Panel>
      </div>
    </div>
  `,
}
