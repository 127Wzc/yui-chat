import { defineComponent } from "vue"

// 共用表单与展示组件。样式见 styles/primitives.css，类名统一 ui- 前缀。

let radioSequence = 0

interface ChoiceOption {
  value: string | number | boolean
  label: string
  description?: string
  icon?: string
  disabled?: boolean
}

function normalizeOptions(options: unknown[]): ChoiceOption[] {
  return options.map(option => typeof option === "object" && option !== null
    ? option as ChoiceOption
    : { value: option as string, label: String(option) })
}

// 单根原生按钮保留表单、键盘、事件和无障碍属性，只有明确的提交操作使用 submit。
export const UiButton = defineComponent({
  name: "UiButton",
  props: {
    type: { type: String, default: "button" },
    variant: String,
    small: Boolean,
    icon: String,
    iconSize: { type: Number, default: 14 },
    disabled: Boolean,
    busy: Boolean,
  },
  template: `
    <button :type="type" class="btn" :class="[variant, { small }]" :disabled="disabled || busy" :aria-busy="busy || undefined">
      <Icon v-if="icon" :name="icon" :size="iconSize" :class="{ 'icon-spin': busy }" /><slot />
    </button>
  `,
})

// 行内和 Field 共用单选下拉框。保持原生字符串值，数字转换由调用方处理。
export const SelectInput = defineComponent({
  name: "SelectInput",
  props: {
    modelValue: { type: [String, Number, Boolean], default: "" },
    options: { type: Array, required: true },
  },
  emits: ["update:modelValue"],
  computed: {
    choices(): ChoiceOption[] { return normalizeOptions(this.options) },
  },
  template: `
    <select :value="modelValue" @change="$emit('update:modelValue', $event.target.value)">
      <option v-for="o in choices" :key="String(o.value)" :value="o.value" :disabled="o.disabled">{{ o.label }}</option>
    </select>
  `,
})

// 复选框：v-model 为布尔值；可带标题和说明。
export const Checkbox = defineComponent({
  name: "Checkbox",
  props: { modelValue: Boolean, label: String, description: String, disabled: Boolean, inputLabel: String, indeterminate: Boolean },
  emits: ["update:modelValue"],
  template: `
    <label class="ui-check" :class="{ 'is-disabled': disabled }">
      <input type="checkbox" class="ui-check-box" :aria-label="inputLabel" :indeterminate="indeterminate" :checked="modelValue" :disabled="disabled" @change="$emit('update:modelValue', $event.target.checked)" />
      <span v-if="label || description || $slots.default" class="ui-check-text">
        <span v-if="label" class="ui-check-label">{{ label }}</span>
        <span v-if="description" class="ui-check-desc">{{ description }}</span>
        <slot />
      </span>
    </label>
  `,
})

// 单选组：segmented 为紧凑分段按钮；cards 为带说明的选项卡片。
export const RadioGroup = defineComponent({
  name: "RadioGroup",
  props: {
    modelValue: { type: [String, Number, Boolean], default: "" },
    options: { type: Array, default: () => [] },
    variant: { type: String, default: "segmented" },
    disabled: Boolean,
    label: String,
  },
  emits: ["update:modelValue"],
  data() {
    radioSequence += 1
    return { groupName: `yui-radio-${radioSequence}` }
  },
  computed: {
    normOptions(): ChoiceOption[] {
      return normalizeOptions(this.options as unknown[])
    },
  },
  methods: {
    active(option: ChoiceOption): boolean {
      return String(option.value) === String(this.modelValue)
    },
  },
  template: `
    <div class="ui-radio-group" :class="'is-' + variant" role="radiogroup" :aria-label="label">
      <label v-for="o in normOptions" :key="String(o.value)" class="ui-radio" :class="{ 'is-active': active(o), 'is-disabled': disabled || o.disabled }">
        <input type="radio" class="ui-radio-input" :name="groupName" :value="o.value" :checked="active(o)" :disabled="disabled || o.disabled" @change="$emit('update:modelValue', o.value)" />
        <Icon v-if="o.icon" :name="o.icon" :size="variant === 'cards' ? 16 : 14" class="ui-radio-icon" />
        <span class="ui-radio-text">
          <span class="ui-radio-label">{{ o.label }}</span>
          <span v-if="o.description && variant === 'cards'" class="ui-radio-desc">{{ o.description }}</span>
        </span>
      </label>
    </div>
  `,
})

// 带图标和清空按钮的搜索框。
export const SearchInput = defineComponent({
  name: "SearchInput",
  props: {
    modelValue: { type: String, default: "" },
    placeholder: { type: String, default: "搜索" },
    label: String,
    disabled: Boolean,
  },
  emits: ["update:modelValue"],
  computed: {
    query: {
      get(): string { return this.modelValue },
      set(value: string) { this.$emit("update:modelValue", value) },
    },
  },
  methods: {
    focus() { (this.$refs.input as HTMLInputElement)?.focus() },
    clear() {
      this.query = ""
      this.focus()
    },
  },
  template: `
    <div class="ui-search" @click.self="focus">
      <Icon name="search" :size="14" />
      <input ref="input" type="search" v-model="query" :placeholder="placeholder" :aria-label="label || placeholder" :disabled="disabled" autocomplete="off" />
      <button v-if="modelValue" type="button" class="ui-search-clear" aria-label="清空搜索" :disabled="disabled" @click="clear" @keydown.enter.stop @keyup.enter.stop><Icon name="x" :size="12" /></button>
    </div>
  `,
})

// 用按钮表达即时筛选，保留重复点击和父组件决定是否切换的语义。
export const SegmentedControl = defineComponent({
  name: "SegmentedControl",
  props: {
    label: { type: String, required: true },
    modelValue: String,
    options: { type: Array, required: true },
    disabled: Boolean,
  },
  emits: ["update:modelValue"],
  template: `
    <div class="segmented" role="group" :aria-label="label">
      <button v-for="option in options" :key="option.value" type="button" :class="{ active: modelValue === option.value }"
        :disabled="disabled || option.disabled" :aria-pressed="modelValue === option.value" @click="$emit('update:modelValue', option.value)">
        <Icon v-if="option.icon" :name="option.icon" :size="13" />
        {{ option.label }} <span v-if="option.count !== undefined">{{ option.count }}</span>
      </button>
    </div>
  `,
})

// 先复制文件列表再清空输入，校验失败后也能重新选择同一个文件。
export const FilePicker = defineComponent({
  name: "FilePicker",
  props: { accept: String, multiple: Boolean, disabled: Boolean, label: String },
  emits: ["select"],
  methods: {
    open() {
      if (!this.disabled) (this.$refs.input as HTMLInputElement).click()
    },
    choose(event: Event) {
      const input = event.target as HTMLInputElement
      const files = Array.from(input.files || [])
      input.value = ""
      if (files.length && !this.disabled) this.$emit("select", files)
    },
  },
  template: `
    <input ref="input" type="file" hidden :multiple="multiple" :accept="accept" :disabled="disabled" @change="choose" />
    <slot :open="open"><UiButton variant="outline" small :disabled="disabled" @click="open">{{ label }}</UiButton></slot>
  `,
})

export const EmptyState = defineComponent({
  name: "EmptyState",
  props: { title: String, description: String, icon: String, compact: Boolean, outlined: Boolean },
  template: `
    <div class="ui-empty" :class="{ compact, outlined }">
      <Icon v-if="icon" :name="icon" :size="compact ? 20 : 24" />
      <strong v-if="title">{{ title }}</strong>
      <p v-if="description">{{ description }}</p>
      <slot />
    </div>
  `,
})

export const HintBanner = defineComponent({
  name: "HintBanner",
  props: { icon: String, tone: String },
  template: `
    <div class="hint-banner" :class="tone">
      <Icon v-if="icon" :name="icon" :size="14" />
      <div><slot /></div>
    </div>
  `,
})

// 徽标：default / secondary / outline / success / warning / destructive。
export const Badge = defineComponent({
  name: "Badge",
  props: { variant: { type: String, default: "secondary" }, icon: String },
  template: `<span class="ui-badge" :class="'is-' + variant"><Icon v-if="icon" :name="icon" :size="11" /><slot /></span>`,
})

const DIALOG_WIDTHS: Record<string, string> = { sm: "420px", md: "560px", lg: "760px", xl: "960px" }

// 居中对话框：复用 SideDrawer 的焦点管理与层级栈，footer 插槽固定在底部。
export const Dialog = defineComponent({
  name: "Dialog",
  props: { open: Boolean, title: String, description: String, size: { type: String, default: "md" } },
  emits: ["close"],
  computed: {
    width(): string {
      return DIALOG_WIDTHS[String(this.size)] || DIALOG_WIDTHS.md
    },
  },
  template: `
    <SideDrawer :open="open" :title="title" :subtitle="description" variant="dialog" :width="width" @close="$emit('close')">
      <slot />
      <template v-if="$slots.footer" #actions><slot name="footer" /></template>
    </SideDrawer>
  `,
})

export const primitives = { UiButton, FilePicker, SelectInput, Checkbox, RadioGroup, SearchInput, SegmentedControl, EmptyState, HintBanner, Badge, Dialog }
