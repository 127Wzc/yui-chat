import { defineComponent } from "vue"

// 仅编辑父页面的草稿，资源选择、校验及写入仍由各自的扩展编辑器负责。
export const BuilderResources = defineComponent({
  name: "BuilderResources",
  props: {
    rows: { type: Array, required: true },
    empty: { type: String, required: true },
    addLabel: { type: String, default: "添加资源" },
  },
  emits: ["browse"],
  template: `
    <div v-for="(row, index) in rows" :key="index" class="custom-builder-row">
      <Field label="别名" v-model="row.alias" placeholder="system-status" />
      <Field label="资源引用" v-model="row.reference" placeholder="yunzai:plugins/system/status.js" />
      <IconButton icon="folder" tip="浏览项目文件" :size="15" @click="$emit('browse', index)" />
      <IconButton icon="trash" tone="danger" tip="移除资源" :size="15" @click="rows.splice(index, 1)" />
    </div>
    <EmptyHint v-if="!rows.length" :text="empty" />
    <div class="row">
      <UiButton variant="outline" small icon="plus" @click="rows.push({ alias: '', reference: '' })">{{ addLabel }}</UiButton>
      <UiButton variant="outline" small icon="folder" @click="$emit('browse', -1)">浏览项目文件</UiButton>
      <span class="muted tiny"><slot /></span>
    </div>
  `,
})

export const BuilderFields = defineComponent({
  name: "BuilderFields",
  props: {
    builder: { type: Object, required: true },
    fieldTypes: { type: Array, required: true },
    boolOptions: { type: Array, required: true },
    title: { type: String, required: true },
    addLabel: { type: String, required: true },
  },
  methods: {
    newField() {
      return { name: "", type: "string", description: "", required: "false", secret: "false", defaultValue: "" }
    },
  },
  template: `
    <div class="section-title">{{ title }}</div>
    <div v-for="(row, index) in builder.parameters" :key="'arg:' + index" class="custom-builder-row custom-builder-row-wide">
      <Field label="参数名" v-model="row.name" />
      <Field label="类型" type="select" :options="fieldTypes" v-model="row.type" />
      <Field label="说明" v-model="row.description" />
      <Field label="必填" type="select" :options="boolOptions" v-model="row.required" />
      <IconButton icon="trash" tone="danger" tip="移除参数" :size="15" @click="builder.parameters.splice(index, 1)" />
    </div>
    <UiButton variant="outline" small icon="plus" @click="builder.parameters.push(newField())">{{ addLabel }}</UiButton>
    <div class="section-title">运行变量</div>
    <div v-for="(row, index) in builder.runtimeFields" :key="'config:' + index" class="custom-builder-row custom-builder-row-wide is-variable">
      <Field label="变量名" v-model="row.name" />
      <Field label="类型" type="select" :options="fieldTypes" v-model="row.type" />
      <Field label="说明" v-model="row.description" />
      <Field label="默认值" v-model="row.defaultValue" />
      <Field label="密钥" type="select" :options="boolOptions" v-model="row.secret" />
      <IconButton icon="trash" tone="danger" tip="移除变量" :size="15" @click="builder.runtimeFields.splice(index, 1)" />
    </div>
    <UiButton variant="outline" small icon="plus" @click="builder.runtimeFields.push(newField())">添加运行变量</UiButton>
  `,
})
