# 架构与数据流

## 运行与模块

Yunzai 通过 `index.js` 加载编译后的入口。对应源码 [runtime-entry.ts](../runtime-entry.ts) 在宿主进程内初始化一次。启动先接入消息并加载配置，再初始化知识库、权限、工具和过滤器，随后注册监听与调度。开启 Web 且宿主提供 Express 时，插件挂载 HTTP 路由并注册 WebSocket。SQLite 操作交给 [Worker](../core/storage/sqlite/worker.ts)。

### 模块边界

```mermaid
flowchart TB
    subgraph Entry["接入"]
        Host["apps 与第一人称监听"]
        Web["web/http 路由"]
    end
    Host -->|宿主对话| Chat["core/chat 对话编排"]
    Web -->|管理台对话| Chat
    Web -->|管理请求| Config["config 配置与热应用"]
    Chat --> Context["人格、记忆、知识与 Skill"]
    Chat --> Model["models 路由与协议"]
    Chat --> Tools["tools 工具执行"]
    Chat -->|会话| Store["core/storage"]
    Context -->|事实与索引| Store
    Config --> Store
    Model --> Network["core/network"]
    Tools --> Network
    Tools -->|宿主操作| Runtime["hostRuntime"]
    Host -->|普通回复| Delivery["MessageChain 与消息适配器"]
    Delivery --> Runtime
```

箭头表示主要调用关系。接入层负责识别请求者、检查访问权限和选择回复出口。管理请求可以直接进入对应业务模块。业务层读取[配置快照](#配置与存储)，通过 [hostRuntime](../core/runtime/host-runtime.ts) 使用宿主能力，按[目标来源](#页面与访问控制)选择网络客户端。

### 跨框架指令执行边界

自然语言执行宿主指令由 `command_execute` 经 Registry 授权后进入 `hostRuntime.executeCommand()`；`core/runtime/host-command-dispatch.ts` 绑定真实入站身份、构造独立事件并调用 TRSS 原生 Loader，不修改原事件或重新广播消息。命令权限由原生 Loader 和插件判断，不另行合并匹配规则的权限；派生事件跳过 Yui 对话及消息后置采集。工具授权、实时匹配、冷却、去重和回执边界见[宿主指令执行](builtin-tools.md#宿主指令执行)。

`core/runtime/command-executor.ts` 提供执行器契约与注册表，支持 `native-dispatch`、`source-hook`。当前仅注册 TRSS-Yunzai；AstrBot、GSCore 只有知识采集支持，没有执行入口，未知框架返回 `COMMAND_EXECUTOR_UNAVAILABLE`，不回退到其他框架。diagnostics 的 `tools.commandExecution.executors` 展示注册状态，不代表业务执行成功。

模型只提交 `command`，框架及真实账号、用户、会话由受信后端绑定。注册、授权回调、派发标记及回执要求见[执行器接入契约](tool-authoring-guide.md#跨框架指令执行器)；后续接入任务见[待办](../TODOLIST.md#跨框架指令执行待接入)。

## 对话与上下文

宿主的 [聊天命令](../apps/chat.ts) 和 [第一人称呼叫](../core/persona/first-person-service.ts) 先经 [preflight](../core/chat/response-pipeline.ts) 检查访问权限、屏蔽词和限流。关闭并发时，按群与用户或私聊用户加锁，入口在 `finally` 释放。[Web 对话](#web-对话) 使用管理台身份和独立出口。两者从 [chatService.send](../core/chat/chat-service.ts) 开始共用编排。

```mermaid
sequenceDiagram
    participant Entry as 对话入口
    participant Request as 会话请求
    participant Store as 会话存储
    participant Step as 单渠道执行
    participant Model as 模型适配器
    Entry->>Request: 已验证的身份、消息与来源
    Request->>Request: 输入过滤、解析媒体、确定会话键
    Request->>Store: 等待已有变更，读取历史与协议状态
    Store-->>Request: 当前会话
    Request->>Step: 路由选择候选，传入会话快照
    Step->>Step: 组装上下文，筛选工具，检查预算
    Step->>Model: 首次请求
    Model-->>Step: 归一化结果与终止原因
    loop 需要执行工具且预算允许
        Step->>Step: 授权执行，记录调用与结果
        opt 仍需模型续答
            Step->>Model: 追加配对结果，检查预算后请求
            Model-->>Step: 下一步决策
        end
    end
    Step-->>Request: 正文、工具记录与投递状态
    opt 持久会话有正文或工具记录
        Request->>Store: 排队复核版本，尝试追加本轮
    end
    Request-->>Entry: 返回结果与历史保存状态
    Entry->>Entry: 宿主按需投递，或向网页返回结果
```

### Agent 回合与会话写入

- [会话请求](../core/chat/conversation-request-executor.ts) 管理一次用户输入。它先确定会话归属，再把历史交给[模型路由](#模型路由与故障回退)。图中展开一次成功的渠道尝试。
- [单渠道执行器](../core/chat/model-step-executor.ts) 根据模型返回的 `stopReason` 决定下一步。工具已完整发送最终正文且无需续答时，[宿主输出](../core/chat/output-service.ts) 跳过重复发送。回合状态、工具额度和终止条件见 [Agent Loop](tool-authoring-guide.md#71-单-turn-agent-loop-与终止状态)。
- [会话状态](../core/chat/conversation-state.ts) 将追加与清空放进同一队列。请求读取历史前捕获版本，提交时复核，防止迟到结果恢复已清空的历史。写入失败会清除该会话的缓存并返回 `historySaved: false`，后续追加从 SQLite 已提交记录恢复。普通回复在返回入口后投递，因此历史记录本身不能证明用户已收到消息。

### 上下文组装与预算

[人格链](../core/persona/persona-chain.ts) 将稳定规则与动态资料分成两段系统消息。单渠道执行器先从[近期消息](../core/chat/recent-context.ts) 提取指代线索供记忆召回，再按下表组装请求。

| 位置 | 内容与边界 |
| --- | --- |
| 系统消息 | 人格、运行与指代规则在前，按需加入额外提示、Skill、[相关记忆](memory.md#召回与资料引用)和知识。只有可访问、开启自动召回且命中触发词的普通知识库参与自动注入，内置指令库按需查询 |
| 个人历史 | 按渠道与会话范围读取，工具调用和结果保持配对。私聊续接上游 Response ID 时省略本地旧历史，同时准备本地恢复副本 |
| 本轮用户消息 | 真实请求者、群窗口、引用与附件、时间和本轮发言。群窗口与引用仅供理解，无法授予工具权限。保存历史时单独构造用户消息，避免把整个群窗口带入后续轮次 |

[消息预算](../core/chat/token-budget.ts) 优先取模型上下文窗口，未声明时用全局输入预算，再扣除任务输出预留和 200 Token 安全余量。首轮和工具续答都按估算值检查。超限时先缩短工具入参和结果，再从最旧的消息组开始删除，保留系统消息和最后一条用户消息。仅保留项就可能超过预算，实际限制仍由上游模型决定。协议恢复见 [Responses 会话模式](responses-api.md)。

群窗口按消息 ID、作者与回复关系去重，按时间排列。与个人历史重复的内容不再注入，裁剪优先保留点名或引用相关的完整回复链。模型结合语义和参与关系承接话题，明确新问题或指定对象优先，歧义影响回答时澄清。结束对话清除个人历史和协议状态，保留群窗口、记忆与知识库。

图片指代通过真实提及、唯一昵称或引用定位，“我”绑定请求者、“你”绑定助手，无法确定时澄清。已投递图片只用宿主真实消息 ID 登记；多 ID 回执在一秒总预算内核对群、作者和图片，核验失败不猜测。视觉需要时才按需读取原图，准备失败不以缩略图代替。

### 消息投递

所有插件输出使用 `core/message-chain/types.ts` 的 `MessageChain`，经 `delivery.ts` 统一校验、过滤与资源访问检查，再交给 `MessageAdapter`。当前宿主实现为 `yunzaiMessageAdapter`，Web 有独立出口；原生消息段和 `reply` / `sendMsg` 仅在宿主适配边界调用。业务命令使用 `send` / `sendText`，指定目标用 `MessageDestination`；不传宿主回调，不接受原生媒体包装或嵌套转发。适配器归一化分批、引用及真实回执，通用层不另建平台注册中心。媒体只用 `url/path/bytes`，自动投递仍需 Registry 的 `message_send` 授权。详见[消息与自动投递](tool-authoring-guide.md#7-自动媒体投递与自然续答)。

自动文本转图只处理过滤后的回复正文，不附加身份或诊断；模型排版用 `render_image`，图片创作用 `generate_image`。渲染与投递分开，分别归 `render-service.ts`、`render-delivery.ts`，权限和使用方式见[统一图片渲染](builtin-tools.md#统一图片渲染)。

## 模型路由与故障回退

配置从 `apiProviders` 到 `models` 再到 `modelTasks`。执行时反向查找。[路由解析器](../models/routing/provider-resolver.ts) 从任务的 `modelList` 取同用途模型，合并供应商连接参数和模型覆盖项，生成可执行渠道。显式指定且命中的渠道或模型只产生一个候选。操作入口见[模型配置](operations.md#模型配置)。

```mermaid
flowchart TB
    Task["对话任务"] --> Pick{"显式指定且命中？"}
    Pick -->|是| One["单个候选"]
    Pick -->|否| Strategy{"任务选择策略"}
    Strategy -->|sequential 轮选或 random 随机| One
    Strategy -->|fallback| List["按配置顺序列出候选"]
    One --> Step["执行一个渠道的完整回合"]
    List --> Step
    Step -->|正常返回| Done["采用本次结果"]
    Step -->|抛出异常| Next{"还有回退候选？"}
    Next -->|有| Step
    Next -->|无| Fail["汇总尝试记录并报错"]
```

- **会话归属**由请求开始时解析的渠道和消息范围确定。请求先用显式渠道或 `chat.defaultChannel` 解析会话键，实际执行时再用显式渠道或任务策略选模。两次结果可能不同，查询历史用 `conversationKey`，实际应答渠道看 `channel`，尝试记录看 `steps[].attempts`。
- **协议处理**由[适配器注册表](../models/adapters/registry.ts) 调用对应实现。流式增量可供 Web 观察，工具循环使用归一化后的完整结果。模型正常返回拒绝、截断或静默时，按[终止状态](tool-authoring-guide.md#71-单-turn-agent-loop-与终止状态)处理。Responses 的[断链恢复和压缩重试](responses-api.md#服务端压缩与本地裁剪)在当前渠道内完成。
- **切换渠道**由[模型步骤执行器](../core/chat/model-routing-executor.ts)处理。仅 `fallback` 在异常时继续尝试。每个候选重新创建回合状态与工具执行账本。请求层保留已观察到的工具记录，但切换渠道无法撤销已发生的发送等操作，也不提供跨渠道去重保证。

嵌入、重排与决策使用[专用协议](../models/protocol/specialized-adapters.ts) `embeddings`、`rerank`、`systemone`，不进入对话工具循环。Gemini 嵌入保留原生传输。嵌入协议变化后需显式重建不兼容索引，期间可用关键词检索。独立任务的重试规则见各自专题，例如[每日提炼](memory.md#群采集与每日提炼)。

## 配置与存储

| 数据 | 位置 |
| --- | --- |
| 默认配置 | `config/defaults.ts` |
| 运行配置（含 Web Token）、会话、记忆、知识、任务与审计 | `data/yui-chat/storage/state.sqlite3` |
| 可重建向量索引 | `data/yui-chat/storage/vectors.sqlite3` |
| Custom Tool、Filter、Skill | `data/yui-chat/extensions/` |
| 手动配置包 | `data/yui-chat/backups/` |
| 安装任务、事件、收据、加密凭据 | `state.sqlite3` 的 `extension_*` 表 |
| 安装凭据本地主密钥 | `data/yui-chat/installation-secrets/key`（目录 0700、文件 0600） |
| 未提交 / 待恢复安装材料 | `data/yui-chat/extensions/.install-work/`（加载器跳过） |
| 运行缓存、临时媒体和渲染文件 | `data/yui-chat/cache/`，临时文件在其 `temp/` |

SQLite 状态库为启动必需项，使用 5000 毫秒忙等待与 `FULL` 同步。配置提交顺序为：连接数据库 → 读取运行配置并合并默认值 → 迁移、归一化与校验 → 事务写入 → 发布冻结快照。`get()` 只读，读改写通过 `update()` 队列；仅完整替换使用 `save()`。数据库或主配置不可用时停止加载，不静默回退默认值；已有向量库但状态库缺失或为空同样停止启动。向量不可用可保留全文检索。

Web 通过 `updateConfigAndApply()` 按提交差异热应用，只刷新受影响资源；相同配置不重复发布。限额或文案变更不立即投递任务，采集调度仅在扫描间隔或提炼日程变化时重启。热应用失败在下次提交完整重试，启动和恢复仍完整初始化。配置包仅显式创建，严格限制导出内容，详见[备份与恢复](operations.md#备份与恢复)。表结构见 [SQLite ER](sqlite-baseline-er.md)；测试通过 `YUI_CHAT_RUNTIME_ROOT` 隔离数据，smoke 创建并清理测试目录。

## 记忆与知识

会话历史供对话续接，长期事实由明确写入或群消息提炼产生。后台 AI 整理只生成建议，管理员审核后才提交。月度聊天画像独立生成。各自的作用域、来源核验和保留策略见[记忆、提炼与画像](memory.md)。

指令知识从已加载规则按需采集，外部整理后按永久 ID 导入；启停只影响检索推荐，不改变宿主执行。SQLite 状态库保存正文、分块和 FTS，向量库按模型指纹隔离空间；多库词法/向量召回、RRF、重排及增量索引见[指令知识与 RAG](command-knowledge.md)。评测通过独立进程在临时目录的数据库副本执行，不参与聊天或自动调度，不覆盖手工题库或旧成绩，详见[检索评测](command-retrieval-benchmark.md)。

## 工具、动作与扩展

内置、Custom 与 MCP 工具共用[注册、发现和执行入口](tool-authoring-guide.md#注册与发现)。Skill 只注入指令。供应商托管搜索的执行位置和开放范围见 [Responses 工具来源](responses-api.md#工具来源)。

工具事实与最终发言独立：`<EMPTY>` 不写入历史或记忆，不产生占位；实际工具调用与结果仍配对保存，即使续答失败。后台完成按会话/轮次/任务/调用标识进入同一写入队列，保留真实回执和部分成功；写入失败有限重试后保留待写结果，读取时补写而不重跑工具。清空或过期裁剪不被迟到结果重建，临时对话不持久化，后台任务及待写结果不跨重启恢复。

动作绑定现有工具或声明资源，保存时继承当前权限，之后独立控制启停及最低角色。预览不执行，运行与回传重新授权。`requiresModelContext` 工具不可绑定，模板默认停用。Custom 随包启停，跨插件资源必须声明 [frameworkResources](custom-framework-resources.md)。

扩展安装先持久化任务，再独立调度；真实主人从宿主配置核验，目标锁与恢复隔离覆盖旧入口。Skill 停用发布，MCP 停用且空开放名单导入，连接、发现和启用分别授权；通用编辑/恢复不得绕过。详见[扩展安装](extension-installation.md)。

## 管理台与安全

### Web 对话

Web 测试使用真实已登录管理员权限，与 QQ 身份和群事件分开，不写长期记忆。独立 `MessageAdapter` 共用消息校验、过滤和 Registry 投递；网页出口拒绝时不回退宿主。POST 事件流需鉴权与同源校验，观察文字不替代实际投递；只展示上游显式思考文本。停止前台等待不撤销已执行或后台受理操作。上传、媒体缓存、会话保存与观察规则见 [Web 对话](operations.md#web-对话)。

### 管理台公共组件

`web/client/ui/components.ts` 汇总组件，由 `web/client/main.ts` 全局注册。页面组合控件，保留草稿、确认、保存和请求逻辑。主题变量在 `web/client/styles/tokens.css`，共享布局在 `components.css`，表单控件在 `primitives.css`，窄屏规则在 `responsive.css`。

- 页面标题和说明只在顶栏显示。需要页面操作时，`PageHeader` 默认插槽放二级导航，`actions` 插槽放操作按钮和总开关，空间不足时自动换行。正文中的 `SectionHeading` 接收分区标题和可选说明。
- 管理台左侧为一级导航。多分区页面用 `.section-page` 排列顶部 `TabBar`（`.section-nav`）与内容。只有当前分区需要进一步切换时，才在内容区左侧用 `RailGroup` 展示三级入口。渠道、知识库、成员等数据列表保留在所属分区，状态和日期筛选留在列表附近。窄屏下二级标签横向滚动，三级入口移到正文上方。
- 页面分区、编辑步骤和标签页使用 `TabBar`，左右方向键及 Home、End 移动焦点，按 Enter 或空格切换。页面通过 `update:modelValue` 处理切换前的检查。
- `useSection` 在当前标签页的 `sessionStorage` 按挂载路径记录允许的导航选项。选项失效或存储不可用时显示首项，显式跳转指定的分区优先。
- 文件选择使用 `FilePicker`，通过 `select` 事件传出文件数组，清空原生输入以支持重复选择同一文件。文件大小、内容校验和上传由页面处理。进度使用 `ProgressBar` 并提供可读名称，确认框在 `.dialog-actions` 中直接使用 `UiButton`。
- 普通操作复用 `UiButton`，可指定 `variant`、`small`、`icon` 和 `busy`。默认按钮不提交表单，登录、补录等提交操作显式设置 `type="submit"`。富文本生成的静态 HTML 保留原生按钮。
- 带标签的文本、密码、数字、日期和下拉字段使用 `Field`。数字框支持 `min`、`max`、`step` 和 `required`。行内单选用 `SelectInput`，保留原生字符串值及变更事件。布尔勾选用 `Checkbox`，可显示部分选中状态。
- 带说明的开关复用 `Field type="switch"`，多项放入 `settings-toggle-grid`。`SaveBar` 接收页面的 `dirty`、`saving` 和 `disabled`，通过 `save` 事件请求保存。页头使用 `inline`。支持放弃草稿时传入 `discardable` 并在 `discard` 事件中确认恢复范围。默认插槽可替换左侧状态。
- `web/client/ui/primitives.ts` 提供可清空的 `SearchInput`、即时筛选用的 `SegmentedControl`、空面板用的 `EmptyState` 和分区提示 `HintBanner`。行内空提示使用 `EmptyHint`，图标操作复用 `IconButton`，通过 `tip` 提供可读名称。
- 自定义工具与过滤器编辑器按需引入 `web/client/ui/custom-builder-fields.ts` 的 `BuilderResources` 和 `BuilderFields`。组件只编辑草稿中的资源、参数和运行变量，文件浏览、校验与提交由各自的编辑器处理。
- 通用表格用 `DataTable`，通过 `head`、默认行和 `empty` 插槽渲染，传入 `row-key="id"` 跟踪重新排序的记录。需要展开行、动态列等特殊布局时，直接使用原生表格和 `.table-scroll` 或 `.table-wrap`。加载和失败提示复用 `LoadingState`、`ErrorBanner`，重试交给页面处理。
- 本地数组分页使用 `PagedList`。服务端分页使用 `PaginationBar`，传入当前页、每页数量和总数，游标列表改传 `hasNext`。页面处理 `page-change` 和 `size-change`，切换每页数量时重置页码和游标。

### 页面与访问控制

默认挂载 `/yui-chat`，敏感 API、WebSocket 和媒体缓存均自行鉴权。主人一次性登录码与长期 Token 分开；浏览器使用 HttpOnly、SameSite=Strict、受控 Path 短会话，修改请求校验同源，页面脚本使用逐请求 nonce。Token 不进入 URL、日志或浏览器存储。

用户 URL 经安全 HTTP 客户端，逐跳与连接期校验 DNS、私网、协议/凭证、超时及大小；供应商显式地址使用超时客户端。统一 `security.linkSafety` 控制私网、可信资源和截图域名，Chromium 保留全请求拦截；强隔离交给容器/系统出口，不自建模拟固定连接代理。子代理、主动问候、URL 截图各有独立开关。表单与按区保存见[页面与访问控制](operations.md#页面与访问控制)。

## MCP

手动服务的 `allowedTools` 未配置/`null` 为全开放，空数组为全关，名单仅开放指定原始工具名；名单外不注册、不参与工具搜索、不注入、不执行。连接恢复只针对实际调用的服务并重新校验定义、授权及重试策略，副作用结果不确定不自动重试。受管理安装服务必须明确审阅工具与 schema，并固定授权网络端点，不能采用手动服务的全开放模式。具体配置见[工具开放范围](operations.md#工具开放范围)，受管理边界见[扩展安装](extension-installation.md)。

### 工具开放范围

工具名单、断线保留、按需重连与探测生命周期统一见[手动 MCP 配置](operations.md#工具开放范围)。

### 鉴权与密钥注入

手动服务的 stdio `env` 与 HTTP `headers` 只作用于该连接，不修改主进程环境；缺失变量或无效 Header 拒绝连接并脱敏错误。受管理服务只接受凭据引用。示例与变量优先级见[鉴权与密钥注入](operations.md#鉴权与密钥注入)。

## 权限与人物处罚

访问控制、工具角色及用户例外分层判定，不因上下文、风险标签或快捷动作提升权限。角色内部禁止优先，个人禁止高于个人允许，个人允许可覆盖角色禁止；启停、模型策略、名单、网络和内部身份检查仍生效。人物处罚仅针对当前普通发言者，禁止动作/子代理调用；先持久化预留，未知执行结果待核实。配置格式、主人绕过选项与管理入口见[权限与人物处罚](operations.md#权限与人物处罚)。

## 用量与诊断

模型日志只记录实际进入适配器的对话、生成和 embedding 调用；普通工具或本地触发不伪造调用。上游已知用量（含零值、独立总量）原样保存，只估算缺失项；估算预算与实际计费区分。凭证脱敏，正文/媒体/过程快照有界，不保存完整原始事件流。工具成功率按已持久化最终结果计算，后台受理不重复计数；口径见[用量与诊断](operations.md#用量与诊断)，远端观测见 [Langfuse](langfuse.md)。

## 维护

开发和验证约束见 [AGENTS.md](../AGENTS.md)，历史见[更新记录](../CHANGELOG.md)，未完成工作见[待办](../TODOLIST.md)。
