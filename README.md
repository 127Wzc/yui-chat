# Yui Chat

面向 TRSS-Yunzai 的 AI 插件，支持多供应商模型、群聊上下文、长期记忆、媒体处理和工具扩展。

## 功能

- **对话与模型**：多渠道接入、任务选模、失败回退、流式响应和上下文压缩。
- **人格与互动**：自定义人设、文字/图片/语音回复、日常定格。
- **记忆与知识**：个人与群记忆、每日提炼、[AI 整理](docs/memory.md#ai-记忆整理)、聊天画像、知识检索和指令推荐。
- **工具与扩展**：内置工具、Custom、Markdown Skill、MCP，以及动作快捷指令；可授权[自然语言执行宿主指令](docs/builtin-tools.md#宿主指令执行)，由真实请求者身份触发原插件。
- **Web 管理台**：配置与权限、[对话和工具测试](docs/operations.md#web-对话)、日志与用量、[指令检索评测](docs/command-retrieval-benchmark.md)。

<details>
<summary>运行预览（点击展开）</summary>

### 首页

![首页](docs/screenshots/runtime-overview.jpg)

### 模型与回复

![模型与回复](docs/screenshots/runtime-models.jpg)

### 日常定格

![日常定格](docs/screenshots/runtime-daily-still.png)

### 知识库与 RAG 召回

![知识库与 RAG 召回](docs/screenshots/runtime-rag.png)

### 记忆管理

![记忆管理](docs/screenshots/runtime-memory.png)

### 动作中心

![动作中心](docs/screenshots/runtime-actions.jpg)

### AI 能力

![AI 能力](docs/screenshots/runtime-tools.jpg)

### 使用权限

![使用权限](docs/screenshots/runtime-permissions.jpg)

</details>

## 安装与更新

在 Yunzai 根目录执行：

```sh
git clone -b main --depth=1 https://github.com/127Wzc/yui-chat.git ./plugins/yui-chat
pnpm i
```

安装后重启 Yunzai。插件目录名必须为 `yui-chat`。安装脚本会自动构建运行文件；若跳过脚本或构建失败，在插件目录执行 `pnpm run build:runtime`。

更新时在插件目录执行 `git pull`，回到 Yunzai 根目录运行 `pnpm i`，然后重启。

## 开始使用

1. 主人发送 `#yui面板`，通过一次性链接登录管理台。
2. 在「模型与回复」添加渠道和模型，选择默认回复模型。
3. 在「助手人设」调整人格；在「AI 能力」启用所需工具并设置角色权限。
4. 发送 `埋埋 你好` 或 `#yuichat 你好` 开始对话。

如需固定 Web 登录令牌，在管理台「系统设置 → 运行与登录 → 登录凭证」设置；登录框支持浏览器密码管理器保存和自动填充。留空时可继续使用主人一次性链接。

默认命令前缀为 `#yui`，自然呼叫为“埋埋”，均可配置。工具启用与授权分别控制；「使用权限」可设置用户例外，群管理操作仍受实际身份和机器人权限限制。

## 常用指令

| 指令 | 用途 |
| --- | --- |
| `#yui帮助` | 查看完整指令帮助 |
| `#yuihelp 怎么查体力` | 推荐机器人指令 |
| `#yui结束对话` | 清空个人会话，保留群窗口、长期记忆和知识库 |
| `#yui我的记忆` | 查看自己的记忆及管理用法 |
| `#yui他的记忆 @成员或QQ号` | 主人查看指定成员记忆，也支持“她的记忆” |
| `#yui管理记忆 @成员或QQ号` | 主人管理指定成员记忆 |
| `#yui我的画像 [类型] [发言条数]` | 生成本人本群画像，详细类型与管理命令见[记忆文档](docs/memory.md#月度聊天画像) |
| `#yui文本模式` / `#yui图片模式` / `#yui语音模式` | 切换个人回复模式 |
| `#yui定时任务` | 查看自己的提醒 |
| `#yui诊断` | 主人查看运行状态 |

指令知识支持页面即时采集已加载指令，再通过[外部整理与导入流程](docs/command-knowledge.md)增量维护。仓库提供三框架的[采集示例数据](resources/command-examples/README.md)，可按需导入或用于离线回归。

配置通过管理台维护。运行数据统一位于 Yunzai 的 `data/yui-chat/`，其中 `cache/` 保存可清理缓存，`cache/temp/` 保存临时媒体与渲染文件；配置包不包含聊天、记忆和日志正文。

## 技术栈

| 层次 | 技术与用途 |
| --- | --- |
| 运行与构建 | Node.js ESM、TypeScript；编译到 `output/runtime/`，由 TRSS-Yunzai 加载 |
| 管理台 | Vue 3、TypeScript；Express 路由与宿主 WebSocket 提供接口 |
| 数据存储 | SQLite（better-sqlite3），Worker 执行数据库操作；sqlite-vec 支持向量检索 |
| 模型与扩展 | 多供应商协议适配、MCP SDK、Custom 工具和 Markdown Skill |
| 图片处理 | Puppeteer 渲染 HTML，Sharp 处理图片与 SVG |

## 架构概览

```mermaid
flowchart TB
    Chat["Yunzai 对话入口"] -->|访问检查| Pipeline["对话编排与工具循环"]
    Web["Vue 管理台"] --> API["鉴权 API / WebSocket"]
    API -->|对话测试| Pipeline
    API -->|配置与管理| Services["配置 / 记忆 / 知识 / 扩展"]
    Services -->|上下文与能力| Pipeline
    Pipeline --> Models["任务选模 / 协议适配"]
    Pipeline --> Tools["工具注册与执行"]
    Pipeline --> Delivery["宿主回复 / Web 结果"]
    Pipeline -->|会话历史| Storage["SQLite / 文件存储"]
    Services --> Storage
```

宿主和 Web 各自验证身份，共用对话编排。开发时从[模块边界](docs/architecture.md#模块边界)和[一次对话的时序](docs/architecture.md#对话与上下文)入手，再按需查看[记忆召回](docs/memory.md#召回与资料引用)、[工具注册与发现](docs/tool-authoring-guide.md#注册与发现)和[模型路由与故障回退](docs/architecture.md#模型路由与故障回退)。

## 文档

- [内置工具与权限](docs/builtin-tools.md) · [指令知识与 RAG](docs/command-knowledge.md)
- [记忆、提炼与画像](docs/memory.md) · [管理台与运行维护](docs/operations.md)
- [扩展安装](docs/extension-installation.md)
- [架构与数据流](docs/architecture.md) · [Responses 与上下文压缩](docs/responses-api.md)
- [工具开发](docs/tool-authoring-guide.md) · [Custom 框架资源](docs/custom-framework-resources.md)
- [SQLite 表结构](docs/sqlite-baseline-er.md)
- [Langfuse Cloud / 私有部署观测与评测入口](docs/langfuse.md)
- [更新记录](CHANGELOG.md) · [待办](TODOLIST.md) · [维护约束](AGENTS.md)

开发检查：在插件目录运行 `npm run check`。
