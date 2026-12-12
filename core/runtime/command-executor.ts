import { COMMAND_FRAMEWORKS, commandFramework, frameworkLabel, type CommandFramework } from "../../knowledge/command-framework.js"

export type CommandExecutionMode = "native-dispatch" | "source-hook"
export interface CommandExecutionOptions {
  signal?: AbortSignal
  /** 执行器核验原始事件后，提交真实调用者的权限上下文；不能直接使用模型参数。 */
  beforeDispatch(authorizationContext: Record<string, unknown>): Promise<void>
  markDispatched?(): unknown
  /** 宿主边界提供有界、脱敏的实际执行快照，仅用于观测。 */
  observe?(snapshot: Record<string, unknown>): void
}
export interface CommandExecutionResult {
  status: "dispatched" | "skipped"
  dispatched: boolean
  message: string
  messageIds: string[]
  replied: boolean
}
export interface CommandExecutor {
  readonly framework: CommandFramework
  readonly mode: CommandExecutionMode
  /** nativeContext 是所属运行时的原始事件或受信引用，不要求其他框架伪造 TRSS e。 */
  execute(nativeContext: unknown, command: string, options: CommandExecutionOptions): Promise<CommandExecutionResult>
}
export interface CommandExecutorStatus {
  framework: CommandFramework
  label: string
  registered: boolean
  mode: CommandExecutionMode | null
}

export class UnsupportedCommandExecutorError extends Error {
  readonly code = "COMMAND_EXECUTOR_UNAVAILABLE"
  readonly dispatched = false
  readonly retryAllowed = false
  constructor(readonly framework: CommandFramework) {
    super(`${frameworkLabel(framework) || framework} 指令执行器尚未接入，本次未派发。`)
    this.name = "UnsupportedCommandExecutorError"
  }
}

/** 框架由受信后端入口选择；采集来源、知识文档和模型参数均不能注册或切换执行器。 */
export class CommandExecutorRegistry {
  private readonly executors = new Map<CommandFramework, CommandExecutor>()

  register(executor: CommandExecutor): () => void {
    const framework = commandFramework(executor.framework)
    if (!framework || !["native-dispatch", "source-hook"].includes(executor.mode) || typeof executor.execute !== "function") throw new Error("无效的指令执行器声明。")
    if (this.executors.has(framework)) throw new Error(`${frameworkLabel(framework)} 指令执行器已注册。`)
    const registered = Object.freeze({ framework, mode: executor.mode, execute: executor.execute.bind(executor) })
    this.executors.set(framework, registered)
    return () => { if (this.executors.get(framework) === registered) this.executors.delete(framework) }
  }

  list(): CommandExecutorStatus[] {
    return COMMAND_FRAMEWORKS.map(framework => {
      const executor = this.executors.get(framework)
      return { framework, label: frameworkLabel(framework), registered: Boolean(executor), mode: executor?.mode ?? null }
    })
  }

  async execute(framework: CommandFramework, nativeContext: unknown, command: string, options: CommandExecutionOptions): Promise<CommandExecutionResult> {
    options.signal?.throwIfAborted()
    const executor = this.executors.get(framework)
    if (!executor) throw new UnsupportedCommandExecutorError(framework)
    let authorized = false
    let dispatched = false
    const result = await executor.execute(nativeContext, command, {
      signal: options.signal,
      observe: options.observe,
      async beforeDispatch(caller) {
        authorized = false
        options.signal?.throwIfAborted()
        await options.beforeDispatch(caller)
        options.signal?.throwIfAborted()
        authorized = true
      },
      markDispatched() {
        options.signal?.throwIfAborted()
        if (!authorized) throw new Error("指令执行器尚未完成真实调用者授权，不能派发。")
        if (dispatched) throw new Error("同一次指令调用不能重复标记派发。")
        options.markDispatched?.()
        dispatched = true
      },
    })
    if (result.dispatched !== dispatched || result.status !== (dispatched ? "dispatched" : "skipped")) throw new Error("指令执行器回执与实际派发标记不一致，结果不确定，禁止重试。")
    return result
  }
}

export const commandExecutors = new CommandExecutorRegistry()
