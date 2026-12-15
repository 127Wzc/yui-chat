# 架构与数据流

## 运行与模块

`index.js` 接入 Yunzai，加载构建产物 `output/runtime/`。业务源码使用 TypeScript，宿主能力统一经 `hostRuntime` 访问。命令前缀由 `core/message/command-prefixes.ts` 定义，默认 `#yui`；第一人称呼叫独立配置。

### 模块边界

```mermaid
flowchart TB
    subgraph Entry["接入层"]
        Apps["apps：命令与消息"]
        Web["web：Vue / HTTP / WebSocket"]
    end
    subgraph Domain["业务层"]
        Chat["core/chat：对话编排"]
        Context["persona / memory / knowledge / skills：上下文"]
        Models["models：任务路由与协议适配"]
        Tools["tools / extensions：授权与执行"]
        Output["media / rendering：媒体与投递"]
    end
    subgraph Infra["基础设施"]
        Config["config：配置事务与热应用"]
        Storage["core/storage：SQLite Worker / 文件仓库"]
        Network["core/network：网络访问边界"]
        Host["core/runtime：宿主能力适配"]
    end
    Apps --> Chat
    Web -->|对话测试| Chat
    Web -->|管理接口| Config
    Web -->|管理接口| Context
    Web -->|管理接口| Tools
    Chat --> Context
    Chat --> Models
    Chat --> Tools
    Chat --> Output
    Context --> Storage
    Config --> Storage
    Models --> Network
    Tools --> Network
    Output --> Host
    Apps --> Host
```

图中只列主要依赖。配置为各业务模块提供只读快照；业务代码通过 `hostRuntime` 使用宿主能力。用户 URL 读取走安全网络客户端，供应商显式配置地址走超时客户端。Skill 参与上下文组装，可执行工具统一经 Registry；两者不混用。

自然语言执行宿主指令由 `command_execute` 经 Registry 授权后进入 `hostRuntime.executeCommand()`；`core/runtime/host-command-dispatch.ts` 绑定真实入站身份、构造独立事件并调用 TRSS 原生 Loader，不修改原事件或重新广播消息。命令权限由原生 Loader 和插件判断，不另行合并匹配规则的权限；派生事件跳过 Yui 对话及消息后置采集。工具授权、实时匹配、冷却、去重和回执边界见[宿主指令执行](builtin-tools.md#宿主指令执行)。

| 模块 | 职责 |
| --- | --- |
| `apps/` | 命令解析、权限检查与回复；普通入口和主人入口分开注册 |
| `core/chat/` | 会话、上下文预算、工具循环和输出流程 |
| `core/message/`、`core/persona/`、`core/media/` | 消息引用、人格提示和媒体准备 |
| `core/rendering/` | 图片渲染、引擎选择与投递 |
| `models/` | 任务选模、供应商协议与调用观测 |
| `tools/`、`extensions/`、`filters/`、`skills/` | 工具注册执行、用户扩展、消息过滤和提示词能力 |
| `memory/`、`knowledge/` | 长期记忆、知识检索和机器人指令知识 |
| `config/`、`core/storage/` | 配置事务、SQLite 与文件持久化 |
| `web/` | 管理台、鉴权 API 和 WebSocket |

### 跨框架指令执行边界

`core/runtime/command-executor.ts` 提供执行器契约与注册表，支持 `native-dispatch`、`source-hook`。当前仅注册 TRSS-Yunzai；AstrBot、GSCore 只有知识采集支持，没有执行入口，未知框架返回 `COMMAND_EXECUTOR_UNAVAILABLE`，不回退到其他框架。diagnostics 的 `tools.commandExecution.executors` 展示注册状态，不代表业务执行成功。

模型只提交 `command`，框架及真实账号、用户、会话由受信后端绑定。注册、授权回调、派发标记及回执要求见[执行器接入契约](tool-authoring-guide.md#跨框架指令执行器)；后续接入任务见[待办](../TODOLIST.md#跨框架指令执行待接入)。

## 对话与上下文

```mermaid
sequenceDiagram
    participant Entry as 消息 / Web 测试
    participant Chat as 对话流程
    participant Context as 上下文与记忆
    participant Model as 模型适配器
    participant Tools as 工具 Registry
    participant Output as 输出投递
    Entry->>Chat: 请求与真实调用者身份
    Chat->>Chat: 访问控制、限流、会话锁、任务选模
    Chat->>Context: 读取人格、历史、群窗口及相关记忆
    Context-->>Chat: 按预算组装上下文
    Chat->>Model: 模型请求
    loop 模型请求工具且预算允许
        Model-->>Chat: 工具调用
        Chat->>Tools: 校验授权与参数后执行
        Tools-->>Chat: 工具结果
        Chat->>Model: 回传结果
    end
    Model-->>Chat: 最终回复或静默结果
    opt 存在可投递内容
        Chat->>Output: 按回复模式处理与投递
        Chat->>Context: 按规则保存问答与记忆
    end
    opt 已执行工具
        Chat->>Context: 保存配对的工具调用与真实结果（含静默轮次）
    end
    Chat-->>Entry: 完成本轮
```

模型配置分为 `apiProviders → models → modelTasks`，分别管理供应商、模型能力和任务选模。工具权限与执行流程由各协议共用。流式响应在适配器内聚合，再交给工具循环和输出流程；Web 观察请求同时接收增量文字和供应商显式返回的思考内容，不改变工具执行及最终回复的判定。

模型的协议由用途确定，不被所属渠道的对话协议覆盖：嵌入使用 `embeddings`（`POST /embeddings`，Gemini 保留原生传输），重排使用 `rerank`（`POST /rerank`），决策使用 `systemone`（`POST /systemone`）。用途与协议不匹配会校验失败；专用模型不进入对话工具循环。旧专用配置按用途迁移并保留 ID、地址与鉴权；嵌入协议变化需显式重建不兼容索引，期间保留关键词召回。模型与渠道改名不改写历史日志中的调用时名称。回复输出预算及配置操作见[模型配置](operations.md#模型配置)。

群聊请求依次包含：稳定的 System 人格与运行规则、按需 Skill/记忆/知识、按渠道/群/请求者隔离的个人历史，以及当前消息的真实身份、群窗口、引用与附件。宿主角色仅供理解，不能替代工具授权；上下文中的旧指令也不构成本轮执行授权。

群窗口按消息 ID、作者与回复关系去重，按时间排列；与个人历史重复的内容不再注入，裁剪优先保留点名或引用相关的完整回复链。窗口不写入个人历史。回复模型结合窗口、引用、语义及参与关系承接话题，明确新问题或指定对象优先；不按作者或最近一条强行绑定，不额外增加意图识别调用或话题状态。歧义影响回答时澄清。历史写入失败后，后续追加基于 SQLite 已提交状态；结束对话清除个人历史和协议状态，保留群窗口、记忆与知识库。

图片指代通过真实提及、唯一昵称或引用定位，“我”绑定请求者、“你”绑定助手，无法确定时澄清。已投递图片只用宿主真实消息 ID 登记；多 ID 回执在一秒总预算内核对群、作者和图片，核验失败不猜测。视觉需要时才按需读取原图，准备失败不以缩略图代替。群聊新回合重建本地上下文，同轮工具回传可续接 Responses ID；裁剪与压缩见 [Responses 会话模式](responses-api.md)。

所有插件输出使用 `core/message-chain/types.ts` 的 `MessageChain`，经 `delivery.ts` 统一校验、过滤与资源访问检查，再交给 `MessageAdapter`。当前宿主实现为 `yunzaiMessageAdapter`，Web 有独立出口；原生消息段和 `reply` / `sendMsg` 仅在宿主适配边界调用。业务命令使用 `send` / `sendText`，指定目标用 `MessageDestination`；不传宿主回调，不接受原生媒体包装或嵌套转发。适配器归一化分批、引用及真实回执，通用层不另建平台注册中心。媒体只用 `url/path/bytes`，自动投递仍需 Registry 的 `message_send` 授权。详见[消息与自动投递](tool-authoring-guide.md#7-自动媒体投递与自然续答)。

自动文本转图只处理过滤后的回复正文，不附加身份或诊断；模型排版用 `render_image`，图片创作用 `generate_image`。渲染与投递分开，分别归 `render-service.ts`、`render-delivery.ts`，权限和使用方式见[统一图片渲染](builtin-tools.md#统一图片渲染)。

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

`memory/recall-plan.ts` 根据真实请求和本轮群窗口确定检索对象。自动注入和搜索工具共用该范围，全文与向量候选经 `memory/eligibility.ts` 筛选后融合、按需重排。有效性、热度与保留策略独立，沉默不自动归档。事实更新、来源、冲突和提炼检查点按事务提交。详见[记忆与每日提炼](memory.md)。

### AI 记忆整理

后台模型只生成建议，管理员按关联组核对来源、选择与编辑。提交复核作用域版本并原子写入，重复请求返回原回执，撤销检查后续变更及冲突；不将预算不足或部分审阅称为全量。完整规则见 [AI 记忆整理](memory.md#ai-记忆整理)。

### 月度聊天画像

画像按需生成，与人工画像和长期事实独立；普通成员仅本人，管理员查看/重提炼需真实授权。各类型按群、用户和北京时间自然月限额，失败不计；来源失效停用依赖报告，生成及投递前复核。命令、取材与隐私边界见[月度聊天画像](memory.md#月度聊天画像)。

指令知识从已加载规则按需采集，外部整理后按永久 ID 导入；启停只影响检索推荐，不改变宿主执行。SQLite 状态库保存正文、分块和 FTS，向量库按模型指纹隔离空间；多库词法/向量召回、RRF、重排及增量索引见[指令知识与 RAG](command-knowledge.md)。评测通过独立进程在临时目录的数据库副本执行，不参与聊天或自动调度，不覆盖手工题库或旧成绩，详见[检索评测](command-retrieval-benchmark.md)。

## 工具、动作与扩展

所有工具通过 Registry 完成授权、参数校验、预算、去重及投递检查，重试遵循真实副作用策略。执行配置按全局、服务/包、工具及动作逐层覆盖，不改写声明。用法见[内置工具](builtin-tools.md)，策略与模型回合状态见[工具开发](tool-authoring-guide.md#5-执行策略)。

工具事实与最终发言独立：`<EMPTY>` 不写入历史或记忆，不产生占位；实际工具调用与结果仍配对保存，即使续答失败。后台完成按会话/轮次/任务/调用标识进入同一写入队列，保留真实回执和部分成功；写入失败有限重试后保留待写结果，读取时补写而不重跑工具。清空或过期裁剪不被迟到结果重建，临时对话不持久化，后台任务及待写结果不跨重启恢复。

检索结果直接回传模型，可正常回答或作为后续操作的资料；检索、纠正、工具发现和执行共用正常工具循环与预算，不强制发送结果或增加发送轮次。完整投递最终文字且无待办或续答要求时结束本轮，不再改写重发。历史不自动重跑工具。预算、终止、过滤和自动媒体投递规则统一见[工具回合与投递](tool-authoring-guide.md#7-自动媒体投递与自然续答)。

动作绑定现有工具或声明资源，保存时继承当前权限，之后独立控制启停及最低角色；预览不执行，运行与回传重新授权，`requiresModelContext` 不可绑定，模板默认停用。Custom 随包启停，无需加入 `tools.enabledTools`，仍受全部工具策略约束；跨插件资源必须声明 [frameworkResources](custom-framework-resources.md)。Skill 仅注入指令，不注册工具。用户扩展独立于源码。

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
