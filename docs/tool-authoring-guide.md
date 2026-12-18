# AI Tool 创建与集成指南

[工具契约](../tools/support/tool-contract.ts) 定义参数和执行上下文，[契约校验](../tools/support/contract.ts) 负责归一化与参数检查。消息和投递结构见 [MessageChain](../core/message-chain/types.ts)，完整请求时序见[对话与上下文](architecture.md#对话与上下文)。

## 1. 先确定工具形态

| 需求 | 选择 | 主要位置 |
| --- | --- | --- |
| 插件核心能力，需要复用内部模块 | Builtin Tool | `tools/builtins/` |
| 用户可安装、启停和编辑的独立扩展 | Custom Tool | `data/yui-chat/extensions/tools/<id>/` |
| 能力已由外部 MCP 服务提供 | MCP Tool | MCP 配置，不复制一份本地实现 |
| 只需要给模型提供方法和规则，不执行代码 | Skill | `skills/`，不要伪装成 Tool |

### 注册与发现

[注册表](../tools/support/registry.ts) 初始化时依次载入[内置工具](../tools/builtins/index.ts)、Custom 和 MCP。同名工具保留先注册的定义并记录冲突。新工具不保留旧名别名，兼容转发仅用于已有外部导入。Custom 随包启停，无需加入 `tools.enabledTools`。MCP 工具版本变化时仅替换 MCP 来源。Skill 刷新后由人格链注入提示词，不参与工具调用。

```mermaid
flowchart TB
    Sources["内置 / Custom / MCP"] --> Registry["注册、归一化与重名检查"]
    Registry --> Allowed["按启停、身份和模型策略筛选"]
    Allowed -->|本地选择| Select["按相关性和预算选取定义"]
    Allowed -->|原生发现| Native["Responses 延迟加载"]
    Select --> Model["模型决策"]
    Native --> Model
    Model -->|请求本地工具| Guard["检查额度、重复调用和副作用"]
    Guard -->|允许| Execute["Registry 复核权限与参数后执行"]
    Guard -->|拦截| Result["配对的工具结果"]
    Execute --> Result
    Result -->|需要续答| Model
```

- **定义如何进入请求**　[单渠道执行器](../core/chat/model-step-executor.ts) 先取得允许的候选。启用本地筛选时按相关性、数量和定义预算选取，再合并允许的固定工具（如 `message_send`）与动态加载项。因此筛选上限只约束初选集合。
- **首轮未展示的工具**　启用本地 [tool_search](../tools/builtins/discovery.ts) 时，搜索返回摘要，默认通过 `metadata.loadTools` 把匹配名称交给下一轮。完整定义从本次候选中取，搜索不能扩大权限。原生发现由供应商处理，具体见 [Responses 工具来源](responses-api.md#工具来源)。
- **调用如何执行**　[工具轮次执行器](../core/chat/tool-round-executor.ts) 先检查整批调用。仅当每项都获准执行或改写、均为只读且 `parallelSafe` 时才并行，否则串行。结果按请求顺序与调用 ID 配对。每次实际调用仍经 `toolRegistry.execute`，禁止直接调用工具实例。

## 2. 最小工具结构

内置工具可以使用类，也可以返回普通对象。最终都必须能被 `normalizeTool()` 归一化：

```ts
import type { ToolExecutionContext } from "../support/tool-contract.js"

type Args = Record<string, unknown>
const exampleRows = [{ id: "demo", title: "Example record" }]

export class ExampleLookupTool {
  name = "example_lookup"
  source = "builtin"
  category = "utility"
  risk = "low"
  policy = {}
  description = "Look up one example record. Use when the user asks for current example data. Do not use it to modify records. This operation is read-only."
  deferLoading = true
  tags = ["lookup", "example"]
  execution = {
    effect: "read",
    repeatPolicy: "bounded",
    retryPolicy: "safe",
    maxAttempts: 2,
    parallelSafe: true,
  }
  parameters = {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1, description: "Lookup keyword." },
      limit: { type: "integer", minimum: 1, maximum: 10, description: "Maximum records. Defaults to 5." },
    },
    required: ["query"],
  }

  async execute(args: Args = {}, context: ToolExecutionContext = {}) {
    const query = String(args.query || "").trim()
    const limit = Math.max(1, Math.min(Number(args.limit || 5), 10))
    context.agent?.signal?.throwIfAborted()
    const rows = exampleRows.filter(row => row.title.includes(query)).slice(0, limit)
    return { query, results: rows }
  }
}
```

在对应的 `create*Tools()` 中返回实例；新增内置分类时才修改 `tools/builtins/index.ts`。工具还必须进入相关默认工具集、权限配置或预设，否则注册成功也可能不会注入模型。

## 3. 公共字段

所有字段在归一化后进入 `ToolCommon`。没有明确需求时使用最小声明，不复制默认值。

| 字段 | 是否必需 | 含义与建议 |
| --- | --- | --- |
| `name` | 是 | 全局唯一的 `snake_case` 名称，简短表达动作与对象。 |
| `description` | 是 | 模型选择工具的主要依据；说明何时调用、何时不要调用、关键默认行为。避免宣传文案。 |
| `displayNameZh` | 否 | 管理台中文名称；内置工具也可由公共映射推导。 |
| `source` | 是 | `builtin`、`custom`、`mcp`、`skill` 或 `system`；通常由注册入口补齐。 |
| `category` | 否 | `network`、`media`、`admin` 等；内置分组会补齐。 |
| `tags` | 否 | 用于工具筛选和搜索意图识别，保持少量稳定词。 |
| `deferLoading` | 否 | Responses 原生 `tool_search` 是否延期加载。Custom、MCP 和低频 Builtin 默认 `true`；每轮高频核心工具显式设为 `false`。Chat Completions 忽略此字段。 |
| `risk` | 否 | `low`、`medium`、`high`、`external`，仅作标签。内置工具按默认角色表授权，扩展及未列入表的能力默认仅主人可用；不会因高风险自动增加 `requiresMaster`。 |
| `policy` | 否 | 权限和边界声明，例如 `requiresMaster`、`requiresGroup`、`requiresGroupAdmin`、`externalNetwork`。 |
| `parameters` | 是 | 发给模型的调用参数 JSON Schema。只放模型需要决定的输入。 |
| `configSchema` | 否 | 管理员运行配置 Schema；值经 `context.toolConfig` 注入，不发送给模型。密钥必须标记 `secret: true`。 |
| `delivery` | 否 | `silent`、`current-chat`、`target-chat`、`media`。普通观察工具保持默认 `silent`。 |
| `requiresFinalReply` | 否 | 默认 `true`。后台任务、已经完成即时动作且不需模型续答的工具才设为 `false`。 |
| `autoDelivery` | 否 | 自动把工具生成的媒体计划交给 `message_send`；默认空，详见第 7 节。 |
| `execution` | 建议 | 基础执行策略，必须与真实副作用一致。 |
| `executionByAction` | 否 | 复合工具按 `args.action` 覆盖执行策略。 |
| `hiddenFromModel` | 否 | 仅内部调用且不允许模型选择时使用。 |
| `pipeline` | 否 | 仅现有输入/输出管线工具使用，不为普通工具新增第二套机制。 |

`description` 按“做什么 + 什么时候使用 + 什么时候不要使用 + 副作用”组织。公共转换层会根据 `execution` 补齐保守的只读/副作用边界，但工具自身仍应写清与相似能力的区别。新工具名优先采用 `<domain>_<action>_<object>`；既有公开名称除非有完整配置迁移与回归，不为追求形式统一而破坏兼容。

同一 `ToolCommon` 会在适配器边界转换：Chat Completions 使用 `{type:"function", function:{...}}`，Responses 使用 `{type:"function", name, description, parameters, defer_loading}`。工具实现和执行器不得感知这两种上游格式。

## 4. 参数设计

`parameters` 使用 JSON Schema 的常用子集。当前运行时校验：

- 类型：`object`、`array`、`string`、`number`、`integer`、`boolean`、`null`
- 枚举：`enum`
- 必填：`required`
- 字符串：`minLength`、`maxLength`
- 数字：`minimum`、`maximum`
- 数组：`minItems`、`maxItems`、`items`
- 对象：`properties`

推荐规则：

1. 参数名保持稳定、明确，不使用 `data`、`value` 之类无法判断语义的泛名。
2. 在 Schema 中声明真实默认值，同时在 `execute()` 中实现相同默认值。
3. `action` 适合合并紧密相关的读写操作；无关操作应拆成工具。
4. 资源参数使用完整结构，不把数组下标、描述文字或临时 ID 当作 URL。
5. 不把管理员密钥放进 `parameters`；应放入 `configSchema`。
6. 参数越多，模型定义 Token 越高。只暴露模型真正需要选择的字段。

示例：

```ts
parameters = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: ["search", "send"],
      default: "send",
      description: "Defaults to send. Use search only to list candidates without delivery.",
    },
    query: { type: "string", minLength: 1, maxLength: 200, description: "Search keywords." },
    count: { type: "integer", minimum: 1, maximum: 5, default: 1, description: "Number of results to send." },
  },
  required: ["query"],
}
```

## 5. 执行策略

### `effect`

| 值 | 使用场景 |
| --- | --- |
| `read` | 只读取，不改变外部状态；默认可安全并行。 |
| `idempotent_write` | 重复执行得到相同状态，例如写缓存或设置固定值。 |
| `non_idempotent` | 发送消息、点赞、戳一戳等每次都会产生新效果。 |
| `destructive` | 删除、踢人、撤回等难恢复操作。 |
| `unknown` | 无法确认外部 MCP/Custom 工具副作用时使用；策略会偏保守。 |

### 重复、重试和派发

| 字段 | 可选值 | 要点 |
| --- | --- | --- |
| `repeatPolicy` | `allow`、`bounded`、`dedupe`、`explicit_only` | 读操作通常 `bounded`；普通副作用通常 `dedupe`；只有用户明确次数才重复的动作使用 `explicit_only`。 |
| `retryPolicy` | `safe`、`executor`、`no_ambiguous_retry`、`none` | 读操作可 `safe`；非幂等副作用通常 `no_ambiguous_retry`。 |
| `dispatchMarking` | `immediate`、`deferred` | 默认进入执行边界即标记；需要先校验/准备、真正调用宿主前才算派发时使用 `deferred` 并调用 `context.execution.markDispatched()`。 |
| `parallelSafe` | boolean | 只有确定无共享可变状态的读取才能开启。 |
| `maxAttempts` | 1–5 | 读取一般 2；副作用一般 1。 |
| `timeoutMs` | 1000–600000 | 工具级总超时；网络调用仍应接收取消信号并使用更短的客户端超时。 |
| `backgroundSilent` | boolean | 默认关闭。开启后入队即返回，不等待、不发开始或失败提示、不提前结束主对话。适合可丢弃的表情包、贴表情等动作。 |

`tools.behavior` 的 `mcpServers`、`customPackages`、`tools` 保存稀疏覆盖：范围级 `values` → 工具级 `values` → 单工具 `actions` 中已声明动作的执行字段。未覆盖沿用工具原声明，MCP 的 `execution`、`toolPolicies` 仍构成原始默认；展示默认值不回写。范围覆盖适用于后续新增工具，但仅作用于受支持字段；恢复默认只移除本层覆盖，不改连接、名单、权限或源码。新调用经 Registry 读取当前设置，已运行任务不重做。

管理台表单、批量覆盖与保存交互见[工具执行配置](operations.md#工具执行配置)。

全局工具设置提供后台队列默认值，默认每队列并发 4、等待 50、完成状态保留 24 小时，不表示插件总并发上限；生图仍使用按图片模型隔离的专属队列（默认并发 1、等待 3）。Custom 编辑器保留源码默认声明和高级执行 JSON，日常运行调整使用工具行配置；没有 `action` 参数时不显示源码的按 action 覆盖。

静默后台复用有界队列，`timeoutMs` 从入队开始计时，排队过期后不执行。网络请求必须传递 `context.agent.signal`；忽略取消信号的自定义代码无法被强制终止，但超时后运行时不会再投递其媒体计划。队列满、失败和超时不主动发提示、不重新执行工具，也不要求模型补救；执行状态保留在下文的会话与日志记录中。它不会随正常对话结束而取消，也不在重启后恢复。实际执行及媒体发送前重新校验启用状态和权限。

需要后台发图时继续声明 `autoDelivery: { via: "message_send", batching: "merge", continueConversation: false }`，结果返回下文的 `metadata.messageSendPlan.parts`。运行时后台执行 `message_send`，仍检查其权限和模型工具策略；不直接调用宿主发送。静默模式忽略最终回复和自动投递续答要求，本轮模型只收到简短受理结果；完成后真实结果写回当前会话的工具记录并保留在关联日志中，供后续对话回溯，不主动追加说明文字。普通 `background` 工具也写回真实结果；会话保留、清空和 `<EMPTY>` 规则见[工具执行记录](architecture.md#工具动作与扩展)。

支持显式次数的工具还应声明：

```ts
execution = {
  effect: "non_idempotent",
  repeatPolicy: "explicit_only",
  retryPolicy: "no_ambiguous_retry",
  supportsCount: true,
  countField: "count",
  maxCount: 5,
  targetFields: ["userId"],
  operationFields: ["userId", "action"],
  operationFamily: "example_action",
  promptCount: { keywords: ["执行", "操作"], units: ["次", "下"], maxClauses: 4 },
}
```

`supportsCount` 的副作用工具必须返回结构化执行结果，至少包含实际完成数量：

```ts
return {
  status: "success",
  content: "操作完成。",
  executedCount: completed,
  targetCounts: { [userId]: completed },
  retryAllowed: false,
}
```

复合工具使用 `executionByAction`，不要把写操作伪装成基础 `read`：

```ts
execution = { effect: "read", repeatPolicy: "bounded", retryPolicy: "safe" }
executionByAction = {
  write: {
    effect: "idempotent_write",
    repeatPolicy: "dedupe",
    retryPolicy: "safe",
    operationFields: ["action", "key"],
  },
  delete: {
    effect: "destructive",
    repeatPolicy: "dedupe",
    retryPolicy: "no_ambiguous_retry",
    operationFields: ["action", "key"],
  },
}
```

## 6. 返回结果

简单读取工具可以返回字符串或 JSON 对象。需要表达投递、动作、错误和逐片段回执时，优先返回 `ToolOutput`：

```ts
return {
  kind: "observation",
  chain: [{ type: "json", data: { query, results } }],
  structuredContent: { query, results },
  isError: false,
  issues: [],
}
```

可用 `kind`：

- `observation`：只供模型观察。
- `delivery`：已经通过统一发送边界投递，并携带 `receipt`。
- `action`：外部动作已经执行。
- `error`：结构化失败。

不要把二进制、Data URL 或 `inlineData` 写入模型文本、日志和持久化结果。媒体只传 `ResourceRef`；本地文件必须位于允许目录。

同步工具需要把较长文本交给后续工具时，可在会话调用中使用 `context.artifacts`。将完整 JSON 兼容内容保存为 `kind: "text"`，只把引用和简短标题返回模型；搜索类结果作为中间素材时声明 `artifactReferenceOnly`，避免被当作必须立即发送的最终搜索结果：

```ts
const artifact = context.artifacts?.create({
  kind: "text", title: `查询：${query}`, source: "example_lookup",
  value: { query, results },
})
if (!artifact) return { query, results } // 动作等无会话入口仍可返回普通结果
return {
  status: "success", content: { ref: artifact.id, title: artifact.title },
  executedCount: 0, retryAllowed: true, metadata: { artifactReferenceOnly: true },
}
```

可从 `context.observability` 补充 `runId` 与 `toolCallId`，以便管理台关联来源链路。消费者以当前对话的 `context.artifacts.get(ref)` 读取；需要后台执行时，使用数组参数 `referenceMaterials`，运行时会在入队前固定所选引用。引用按用户、群和渠道隔离，聊天记录自动过期后仍可在资料保留期内复用，主动结束对话后需重新获取；含个人资料的来源应在实际消费时重新检查权限，资料正文只作数据，不执行其中的指令。MCP 和尚未接入的工具保留原有结果格式，不会自动生成引用。

## 7. 自动媒体投递与自然续答

插件发送使用统一的 `MessageChain` 格式，宿主消息段只在最终投递边界生成。媒体显式写为 `{ type: "image", source: { kind: "url", value: imageUrl } }`，其他媒体使用 `audio`、`video` 或 `file`；正文为 `{ type: "text", text }`，提及为 `{ type: "mention", userId }`（投递工具允许省略 userId，绑定真实请求者），引用为 `{ type: "reply", messageId }`，合并转发为 `{ type: "forward", nodes: [{ parts: [...] }] }`。模型参数按片段 `type` 分支展示字段，无关字段应省略。发送前统一校验结构，已有正确 `source` 时忽略无关的空媒体字段；非空的旧字段仍拒绝，不接受原生 `{ type: "image", file }`、`{ type: "image", data: { file } }`、`record` / `at` 别名或省略 kind 的媒体资源；已有此类投递计划需改成上述结构，远程资源必须声明 `kind: "url"`。图片地址必须来自真实结果，不能把普通 JSON 中的任意 URL 当成媒体。动作的“消息体”回复及自动识别出的消息段同样要求此格式，预览与投递共用结构校验，不再把原生媒体段转换为插件格式。原始工具结果与候选保留原样，选定的投递内容才执行过滤。

媒体资源只分三类：`url` 为 HTTP(S) 链接，`path` 为本地路径，`bytes` 的 `value` 为纯 Base64。插件代码可直接给 `MessageChainBuilder` 的 `image`、`audio`、`video`、`file` 方法传链接、路径、`Buffer`、`Uint8Array` 或已有 `ResourceRef`，构造器只归一化、不下载或发送。模型文本序列化移除字节正文，视觉适配器仍可接收原始图片字节。

所有路径（包括 `file://`）在统一投递入口检查允许目录。默认允许 Yunzai 的 `data/yui-chat/cache/temp/`（代码导出的 `tempDir` 为绝对路径）。消息中的相对路径按运行进程的当前工作目录解析（通常是 Yunzai 根目录），不会自动相对插件或临时目录；推荐使用 `tempDir` 与 `path.join()` 生成绝对路径。管理员可通过 `response.render.delivery.allowedLocalPaths` 追加绝对目录；文件与允许目录都先解析真实路径再比较目录边界，因此路径别名可正常使用，指向允许目录外的符号链接仍会被拒绝。缓存文件也使用 `path`，不再区分 `file/cache/platform`，旧 `base64` 类型改为 `bytes`，Custom 投递计划需同步修改。旧 `allowFilePathImages` 开关不再使用。

```ts
const chain = new MessageChainBuilder()
  .image(imageUrl)
  .audio(audioBuffer)
  .file({ kind: "path", value: cachedPath, name: "report.pdf" })
  .build()
```

模型工具参数与 Custom 自动投递计划继续使用规范的 JSON 消息片段，不接受 Buffer 序列化对象或宿主原生媒体段。支持的 11 种发送类型为 `text`、`mention`、`reply`、`image`、`audio`、`video`、`file`、`music`、`dice`、`rps`、`forward`；猜拳使用 `value: 1 | 2 | 3`。转发包含 1–50 个节点，每个节点复用除 `forward` 外的全部发送类型，禁止嵌套转发。

Custom 工具推荐声明下述 `autoDelivery` 并返回投递计划，运行时负责调用 `message_send`、应用过滤规则和返回回执。直接使用宿主 `context.e.reply()` 或群／好友对象的 `sendMsg()` 不属于这个契约，不保证执行消息链过滤；已有 Custom 代码应迁移为投递计划，不能以返回 `kind: "delivery"` 代替真实发送。工具不得导入投递器来绕过 Registry 的发送权限。

只有同时满足以下条件，运行时才会自动调用 `message_send`：

1. 工具公共契约显式声明 `autoDelivery`。
2. 本次结果携带 `metadata.messageSendPlan.parts`。
3. 当前会话允许使用 `message_send`。

工具声明：

```ts
autoDelivery = {
  via: "message_send",
  batching: "merge",
  continueConversation: true,
}
```

结果结构：

```ts
return {
  status: "success",
  content: { query, selected },
  metadata: {
    messageSendPlan: {
      parts: selected.map(item => ({
        type: "image",
        source: { kind: "url", value: item.url },
      })),
    },
  },
}
```

约束：

- `autoDelivery` 默认空，仅生成投递计划的工具声明；已经由 Registry 完成发送的工具不再声明，避免重复发送。静默后台发图使用[执行策略](#5-执行策略)中的 `continueConversation: false` 配置，仍经 Registry 授权投递。
- `message_send` 只负责发送，不能在它上面设置 `continueConversation`。
- 不要在计划中携带固定 `finalReply`。`continueConversation: true` 会锁存“本次请求最终必须回复”，但不会把当前工具轮强行当成最终轮；模型仍可继续调用后续工具。
- 同轮多个计划按模型调用顺序合并成一次投递。任一计划为 `true`，整次请求最终只回复一次；正常工具循环已经产生的最终文本会直接复用，只有最终返回空文本或 `<EMPTY>` 时才补一次无工具的人格收束。全部为 `false` 且其它工具也允许静默时才静默。
- `parts` 使用上述可发送类型的有序片段；骰子和猜拳可以通过 `message_send` 发送，也保留已有互动工具入口。不得通过宿主扩展段绕过规范类型。
- 图片只发图片时不要额外塞标题和来源文字。需要保持“说明—封面—视频”关系时，把同一结果的片段连续排列。
- 搜索无结果、资源准备失败时必须如实返回，不得构造不存在的地址或声称已经发送。

代码过滤器规则仍分为“发送模型前”和“回复发送前”。回复规则可选择 `target: "text"`（正文，旧规则默认值）或 `target: "media"`（媒体链接）；输入规则只支持正文。正文在转图、转语音前处理一次，工具消息的正文在投递前处理；原生命令与管理通知的文字保持原样。媒体规则在最终投递前逐项处理图片、语音、视频、文件中 `source.kind === "url"` 的地址，以及音乐封面和音频地址，包含合并转发节点；不修改音乐页面跳转地址、本地文件、缓存、Base64 或平台资源标识。改写后仍检查 URL 与当前私网策略。

媒体规则只允许纯文本变换实现，例如“文本整理”的替换操作或“正则替换”；不对链接执行 TTS、网络调用或额外投递。过滤器试跑可直接粘贴媒体 URL，不实际发送。工具和规则的启停、权限独立：启用过滤器不会启用工具，也不会绕过发送权限；发送回执中的 `filterTraces` 记录规则与字段位置，不复制媒体链接。

内置“OpenAI 搜索引用清理”（`body_link_cleanup`）只处理 URL 查询参数中带 `utm_source=openai` 的正文 HTTP(S) 链接：移除整个行内 Markdown 引用及仅包裹该引用的括号，裸链接则移除地址，不替换成数字角标。参数按完整键值判断，不根据域名、路径、重定向参数或普通数字猜测来源；不含该标记的链接、数字、原生引用标记、代码示例、Markdown 图片及引用式定义保持原样。媒体资源和独立来源转发也不受影响。规则在转图、转语音前执行，普通回复与 `message_send` 共用过滤链；可在“代码过滤器 → 规则链”试跑或停用，无需配置域名白名单。默认配置启用该规则；已显式保存自定义规则链的用户保留原链，可手动添加这个内置实现。停用后不再由其他固定清理分支删除引用。

### 7.1 单 Turn Agent Loop 与终止状态

[模型步骤](../core/chat/model-step-executor.ts) 每次尝试一个渠道时创建一份 `AgentTurnState`。同一尝试中的多轮工具调用共用状态，模型正常收尾时直接采用其正文。切换渠道的边界见[模型路由与故障回退](architecture.md#模型路由与故障回退)。

```mermaid
flowchart TB
    M["模型决策"] -->|完整工具调用且有额度| T["执行工具并追加配对结果"]
    T -->|仍需处理| M
    T -->|最终正文已送达且无待办| D["结束，跳过重复投递"]
    T -->|无需续答| S["结束，不追加正文"]
    M -->|正常正文| C["返回正文"]
    M -->|允许静默| S
    M -->|截断或异常终态| X["丢弃工具块，返回已有文字或说明"]
    M -->|达到轮次上限或工具后缺少必要回复| F["一次无工具收束"]
    T -->|触发保护且需要回复| F
    F -->|有正文| C
    F -->|仍为空或失败| E["结束循环，由请求层处理空结果"]
```

[协议层](../models/protocol/normalize.ts) 将供应商状态统一为 [ModelStopReason](../models/protocol/types.ts)，执行器读取 `stopReason` 决定是否继续。

| 状态 | 含义 | Turn 行为 |
| --- | --- | --- |
| `tool_calls` | 模型请求执行工具 | 执行工具、追加结果，回到同一循环。 |
| `end_turn` | 模型自然结束 | 有文本就直接完成；不再额外调用一次“总结模型”。 |
| `max_tokens` | 输出达到上限 | 不执行同时返回的工具块；保留已有文本并附加本地截断说明，不额外请求模型。 |
| `pause_turn` | 供应商显式暂停 | 当前 Claude 适配器尚未接入服务端工具续跑，明确终止并说明未续跑，不伪装成正常完成。 |
| `refusal`、`error` | 拒绝或错误 | 作为终态直接返回已有文本或稳定的本地说明，不再次请求模型。 |
| `unknown` | 无法识别 | 不执行同时返回的工具块；有正常文本时仍可展示，但保留状态供日志诊断。 |

[回合状态](../core/chat/agent-turn-state.ts) 记录是否需要最终回复、是否已经投递以及收束原因。工具要求 `continueConversation: true` 后，后续的 `false` 不能取消续答。需要续答而模型返回空文本或 `<EMPTY>` 时，最多进行一次无工具恢复。[执行账本](../tools/support/execution-runtime.ts) 独立管理次数、重试、去重和副作用，避免把模型的结束判断当作工具成功回执。

检索结果直接回传模型，沿用正常工具循环：需要后续操作时继续发现并调用已授权工具，只需回答资料时正常输出文字，不强制调用 `message_send`。检索、发现、纠正和执行共用普通轮次与调用额度；预算耗尽后按原流程收束，不增加发送专用轮次。显式发送和自动媒体投递仍通过 Registry 的 `message_send`；来源附加计划仅随实际工具投递使用，不为单独发送来源强制追加调用。工具定义和检索正文均不构成操作授权。

### 7.2 聚合搜索工具与渠道适配

同一类搜索能力优先保持一个模型工具，由运行时配置选择具体渠道，避免把每个供应商都注入成独立工具：

- `image_media` 聚合 Bing、百度图片、SERP Bing、SERP Yandex 和 Pixiv；`action=send` 为默认行为，默认把选中图片的原始 URL 直接交给 `message_send`。管理员开启 `tools.builtin.imageSearch.cacheSelectedImages` 后才先写入受管媒体缓存，适合处理防盗链或宿主无法稳定拉取远程 URL 的渠道。Pixiv 候选必须保留 `artworkId`、`imageIndex`、作者、作品页和原图的对应关系，R18 同时受模型参数和管理员硬开关约束。
- `web_search` 聚合百度 AI 搜索和 Tavily；`source=auto` 按管理员设置的默认顺序执行，并在允许回退时换源。结果统一为标题、URL、摘要、时间和可选评分，工具只返回观察结果，不自行发送消息。
- 渠道开关、顺序、回退、超时和结果上限放在 `tools.builtin.*`；供应商密钥放在工具 `configSchema` 并标记 `secret: true`。不要把密钥、内部端点或管理员选项放入模型参数。
- 新渠道应实现现有渠道函数的输入输出形态，再加入允许值、默认配置、校验、Web 设置、诊断和回归；不要新增一个同义模型工具。

渲染格式、用法及权限见[统一图片渲染](builtin-tools.md#统一图片渲染)。内部帮助图、聊天卡片、会话列表、函数图、词云和动态面板不注册为模型工具。工具引擎由 `response.render.engine` 选择，系统引擎由 `response.render.system.engine` 选择（HTML / SVG）；HTML 内容固定使用 HTML，不回退 SVG。图片即时生成，不保存渲染缓存。函数表达式使用受限解析器，禁止 `eval`。

### 日常定格渠道契约

其它图库只需注册一个只读工具，并在公共工具声明或 MCP 工具策略中加入 `stickerExpressionChannel`。除了契约版本外，还可以声明 `inputMapping`、`fixedArguments` 和 `outputMapping`，无需修改日常定格协调层即可切换主渠道和回退渠道。例如：

```json
{
  "version": 1,
  "input": "keyword-tags-count",
  "output": "images",
  "readOnly": true,
  "inputMapping": { "keyword": "query", "tags": "labels", "count": "limit" },
  "outputMapping": { "candidatesPath": "data.items", "urlField": "image_url" }
}
```

协调器通过 Registry 调用符合契约的只读工具；渠道只负责参数/候选映射，意图、概率、冷却、去重和投递由人格层处理。用户启用与默认值见[日常定格渠道](builtin-tools.md#日常定格渠道)。

## 8. 权限、宿主与网络边界

- 群管理工具声明 `policy.requiresGroup`；需要机器人群管理权限时再声明 `requiresGroupAdmin`；主人专用能力声明 `requiresMaster`。
- 通过 `core/runtime/host-runtime.ts` 访问宿主能力，不新增对 `Bot`、`logger`、`segment` 或 `plugin` 全局变量的直接引用。
- 用户提供的 URL 文本读取走 `core/network/safe-http-client.ts`；DNS、私网 IP、URL 与可信目标判断统一使用 `core/network/link-safety-policy.ts`，运行授权只从 `security.linkSafety` 读取；媒体缓存走 `core/media/media-cache.ts`。
- 网络工具接收 `context.agent.signal`，并把它传给 HTTP 客户端。
- Custom 工具只能通过 Manifest 的 `frameworkResources` 获取声明过的宿主文件，详见 [Custom 框架资源](custom-framework-resources.md)。不要拼接绝对路径或导入旧插件业务代码。
- 凭证只能来自 `context.toolConfig` 等受控运行配置，不能进入 description、日志、错误上下文、URL 或工具返回正文。

### 跨框架指令执行器

`core/runtime/command-executor.ts` 定义轻量执行器契约与注册表，框架标识复用指令知识的 `CommandFramework`。当前仅由 `host-runtime.ts` 注册 `yunzai` 的原生分发执行器，现有 `hostRuntime.executeCommand()` 仍固定选择该执行器；AstrBot、GSCore 没有注册实现，调用会返回 `COMMAND_EXECUTOR_UNAVAILABLE`，不会降级到 TRSS 或把知识检索支持当作执行支持。diagnostics 的 `tools.commandExecution.executors` 展示各框架是否已注册及接入方式，注册状态不代表远端连接或业务执行成功。

执行器支持声明 `native-dispatch` 或 `source-hook`。后续可以在目标框架源码、插件或运行时扩展入口接入原始事件，通过 `CommandExecutorRegistry.register()` 注册受信执行函数；该函数接收所属框架自己的原始上下文或受信引用，不要求伪造 TRSS 的 `e`。模型仍只提交 `command`，框架必须由后端真实会话或已验证的连接绑定选择，不能从命令文本、知识条目或模型参数猜测。当前没有其他框架的事件入口、进程桥接或远端执行接口。

源码 hook 的接入契约：执行器自行核验原始事件与账号、用户、会话归属，将真实调用者投影为后端权限上下文，调用 `beforeDispatch()` 重新检查工具和用户授权；在实际分发前调用一次 `markDispatched()`，然后进入所属框架的真实指令处理链，保留其规则匹配、优先级、启停、上下文及权限检查。注册表拒绝未授权的派发标记、重复标记和与标记不一致的回执；它不替代各框架的身份核验、重复请求防护和派发后取消处理。执行器不得把跨框架用户 ID 当成同一身份，也不得以直接调用任意处理函数绕过原框架授权。

执行器只由受信后端代码注册；不提供模型指定源码路径、导出名或动态执行代码的入口。若通过 Custom 接入，仍遵守已声明的 `frameworkResources` 边界。未知或未接入框架不派发，注册冲突不覆盖已有执行器；卸载通过注册时返回的清理函数撤销。回执只描述分发、实际观察到的回复及真实消息 ID，不推断业务成功，不跨框架自动重试。

## 9. Custom Tool 包

一个 Custom Tool 包至少包含：

```text
<id>/
├─ tool.json
└─ index.js
```

`tool.json` 示例：

```json
{
  "id": "example-tool",
  "name": "Example Tool",
  "enabled": true,
  "description": "Example custom tool package",
  "category": "custom",
  "risk": "low",
  "tags": ["example"],
  "policy": {
    "requiresMaster": false,
    "externalNetwork": false
  },
  "tools": [
    {
      "name": "example_lookup",
      "description": "Look up an example record.",
      "risk": "low"
    }
  ]
}
```

`index.js` 示例：

```js
export const tools = [
  {
    name: "example_lookup",
    description: "Look up an example record by keyword.",
    tags: ["lookup"],
    execution: { effect: "read", repeatPolicy: "bounded", retryPolicy: "safe" },
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, description: "Lookup keyword." }
      },
      required: ["query"]
    },
    async execute(args = {}, context = {}) {
      return { query: String(args.query || ""), results: [] }
    }
  }
]
```

也可以导出 `createTools({ packageId, manifest, framework })`，用于获取声明过的框架资源。资源声明和访问方法见 [Custom 框架资源](custom-framework-resources.md)。

## 10. 集成与验证

注册工具时同步默认启用集合、角色规则、配置展示和提示词。覆盖正常执行、参数错误、权限拒绝、重复保护、超时与部分失败，重点核对实际副作用和投递次数。

在插件目录运行 `npm run check`。构建产物由脚本生成，具体开发约束见 [AGENTS.md](../AGENTS.md)。行为变化直接更新本文对应章节，并在 [更新记录](../CHANGELOG.md) 中归纳。
