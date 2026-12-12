import { setTimeout as delay } from "node:timers/promises"
import { PLUGIN_COMMAND_PREFIX_PATTERN } from "../message/command-prefixes.js"
import { redactErrorText } from "../shared/error-details.js"
import type { CommandExecutionOptions, CommandExecutionResult } from "./command-executor.js"

type Row = Record<string, unknown>
export interface NativeCommandLoader {
  priority: Array<{ key: string; plugin: Row; class?: unknown }>
  deal(event: Row): Promise<unknown>
  dealText(text: string): string
  filtEvent(event: Row, rule: Row): boolean
  groupCD: Record<string, unknown>
  singleCD: Record<string, unknown>
  msgThrottle: Record<string, unknown>
  srReg?: RegExp
  zzzReg?: RegExp
}
export interface InboundMessage {
  userId: string; botId: string; groupId: string; messageId: string; text: string
}
interface InboundSource { identity: InboundMessage; fields: Row; receivedAt: number; botMention: boolean }
export type CommandDispatchOptions = CommandExecutionOptions
export type CommandDispatchResult = CommandExecutionResult
interface HostCommandDependencies {
  load(): Promise<NativeCommandLoader>
  groupConfig(event: Row): Promise<Row>
  isMaster(botId: string, userId: string): Promise<boolean>
  prepareReply(event: Row, observe: (receipt: unknown) => void): void
  messageIds(receipt: unknown): string[]
  messageFailed(receipt: unknown): boolean
}
const maxSourceAgeMs = 10 * 60 * 1000
const maxClaims = 10000
const maxCooldownWaitMs = 3000
const ingressFields = ["post_type", "message_type", "sub_type", "user_id", "self_id", "group_id", "message_id", "time", "seq", "rand", "pktnum", "font", "platform", "adapter_id", "adapter_name", "group_name", "bot", "group", "friend", "member", "reply"]

function row(value: unknown): Row { return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {} }
function diagnosticFields(value: Row, keys: string[]): Row {
  return Object.fromEntries(keys.flatMap<[string, unknown]>(key => {
    const item = value[key]
    if (typeof item === "string") return [[key, redactErrorText(item, 800, true)]]
    if (typeof item === "boolean" || typeof item === "number" && Number.isFinite(item)) return [[key, item]]
    return []
  }))
}
function waitForNativeDispatch(task: Promise<unknown>, signal?: AbortSignal): Promise<unknown> {
  if (!signal) return task
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", abort)
    const abort = () => { cleanup(); reject(new Error("宿主指令已派发，取消或超时不代表原插件已停止；结果不确定，禁止重试。")) }
    task.then(value => { cleanup(); resolve(value) }, error => { cleanup(); reject(error) })
    if (signal.aborted) abort()
    else signal.addEventListener("abort", abort, { once: true })
  })
}
export function nativeCommandText(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 512 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029<>]|\[CQ:/i.test(value)) throw new Error("指令必须是 1–512 字的单行纯文本，不支持消息段或参数占位符。")
  const command = value.trim()
  if (PLUGIN_COMMAND_PREFIX_PATTERN.test(command)) throw new Error("不能通过宿主指令执行工具再次调用 Yui Chat。")
  return command
}

/** 真实入站凭据与派生事件仅在进程内流转，不接受模型提交的身份或事件 JSON。 */
export class HostCommandBridge {
  private sources = new WeakMap<object, InboundSource>()
  private derived = new WeakSet<object>()
  private claims = new Map<string, { expiresAt: number; pending: boolean }>()
  constructor(private readonly host: HostCommandDependencies) {}

  capture(event: Row): void {
    if (this.derived.has(event) || this.sources.has(event) || !event.user_id || !event.self_id || !event.message_id) return
    const text = Array.isArray(event.message) ? event.message.filter(part => row(part).type === "text").map(part => String(row(part).text || "")).join("") : String(event.raw_message || event.msg || "")
    const identity = Object.freeze({ userId: String(event.user_id), botId: String(event.self_id), groupId: String(event.group_id || ""), messageId: String(event.message_id), text })
    const fields: Row = {}
    for (const key of ingressFields) if (event[key] !== undefined) fields[key] = event[key]
    fields.sender = { ...row(event.sender), user_id: event.user_id }
    const botMention = Array.isArray(event.message) && event.message.some(part => row(part).type === "at" && String(row(part).qq) === identity.botId)
    this.sources.set(event, { identity, fields, receivedAt: Date.now(), botMention })
  }

  original(event: Row): InboundMessage | undefined {
    const source = this.sources.get(event)
    const id = source?.identity
    return id && String(event.user_id) === id.userId && String(event.self_id) === id.botId && String(event.message_id) === id.messageId && String(event.group_id || "") === id.groupId ? id : undefined
  }
  isDerived(event: Row): boolean { return this.derived.has(event) }

  async dispatch(sourceEvent: Row, value: unknown, options: CommandDispatchOptions): Promise<CommandDispatchResult> {
    const command = nativeCommandText(value)
    const identity = this.original(sourceEvent)
    const source = this.sources.get(sourceEvent)
    if (!identity || !source || this.isDerived(sourceEvent) || source.fields.post_type !== "message" || !["group", "private"].includes(String(source.fields.message_type))) throw new Error("宿主指令只能由当前真实聊天消息触发，Web、动作和派生事件不能代替用户执行。")
    if (Date.now() - source.receivedAt >= maxSourceAgeMs) throw new Error("原消息已过期，请重新发送请求。")
    options.signal?.throwIfAborted()
    const loader = await this.host.load()
    const message = [...(source.botMention ? [{ type: "at", qq: source.fields.self_id }] : []), { type: "text", text: command }]
    const event: Row = { ...source.fields, sender: { ...row(source.fields.sender) }, message, raw_message: command, isGroup: source.fields.message_type === "group", isPrivate: source.fields.message_type === "private", isMaster: await this.host.isMaster(identity.botId, identity.userId) }
    // 不复用 msg/original_msg、runtime/user 或旧媒体/UID；Loader 会从新消息初始化。
    this.derived.add(event)
    let normalizedCommand = ""
    let dispatched = false
    const observe = (stage: string): void => {
      if (!options.observe) return
      const sender = row(event.sender), member = row(event.member)
      const snapshot = {
        framework: "yunzai", stage, dispatched, normalizedCommand: redactErrorText(normalizedCommand, 512, true),
        original: { self_id: identity.botId, user_id: identity.userId, group_id: identity.groupId, message_id: identity.messageId, text: redactErrorText(identity.text, 800, true), atBot: source.botMention },
        event: {
          ...diagnosticFields(event, ["post_type", "message_type", "sub_type", "self_id", "user_id", "group_id", "message_id", "time", "seq", "rand", "raw_message", "msg", "isGroup", "isPrivate", "isMaster", "game", "uid"]),
          ...diagnosticFields({ sender_role: sender.role, sender_nickname: sender.nickname, member_is_owner: member.is_owner, member_is_admin: member.is_admin }, ["sender_role", "sender_nickname", "member_is_owner", "member_is_admin"]),
        },
        message: (Array.isArray(event.message) ? event.message : []).slice(0, 3).map(part => diagnosticFields(row(part), ["type", "text", "qq"])),
      }
      try { options.observe(snapshot) } catch { /* 观测失败不能改变实际派发或诱发重试。 */ }
    }
    observe("constructed")
    try { normalizedCommand = this.assertLiveCommand(loader, event, command, await this.host.groupConfig(event)) }
    catch (error) { observe("rejected"); throw error }
    observe("prepared")
    const now = Date.now()
    for (const [key, claim] of this.claims) if (!claim.pending && claim.expiresAt <= now) this.claims.delete(key)
    const key = JSON.stringify([identity.botId, identity.groupId, identity.userId, identity.messageId, normalizedCommand])
    if (this.claims.has(key)) { observe("skipped"); return { status: "skipped", dispatched: false, message: "同一消息的相同指令已受理，未重复派发；此前结果不因此变为成功。", replied: false, messageIds: [] } }
    if (this.claims.size >= maxClaims) throw new Error("宿主指令执行记录已达上限，请稍后再试。")
    const claim = { expiresAt: source.receivedAt + maxSourceAgeMs, pending: true }
    this.claims.set(key, claim)
    try {
      options.signal?.throwIfAborted()
      const deadline = Date.now() + maxCooldownWaitMs
      while (await this.coolingDown(loader, event, command)) {
        if (Date.now() >= deadline) throw new Error("宿主仍在冷却中，本次未派发，请稍后重新发送请求。")
        await delay(50, undefined, { signal: options.signal })
      }
      options.signal?.throwIfAborted()
      if (!this.original(sourceEvent) || Date.now() - source.receivedAt >= maxSourceAgeMs) throw new Error("原消息身份或有效期已变化，本次未派发。")
      event.isMaster = await this.host.isMaster(identity.botId, identity.userId)
      if (event.isGroup) row(event.sender).role = row(event.member).is_owner ? "owner" : row(event.member).is_admin ? "admin" : "member"
      const currentGroupConfig = await this.host.groupConfig(event)
      await options.beforeDispatch(event)
      if (this.assertLiveCommand(loader, event, command, currentGroupConfig) !== normalizedCommand) throw new Error("宿主指令规范化规则已变化，本次未派发，请重新发送请求。")
      options.signal?.throwIfAborted()
      const messageIds = new Set<string>()
      let replied = false
      this.host.prepareReply(event, receipt => {
        if (this.host.messageFailed(receipt)) return
        replied = true
        for (const id of this.host.messageIds(receipt)) messageIds.add(id)
      })
      options.markDispatched?.()
      dispatched = true
      observe("dispatched")
      // 调用原生 Loader，不重新广播 message，不绕过权限、上下文、accept 或群开关。
      const nativeTask = (async () => loader.deal(event))()
      // 等待方可以取消，但原插件未必可中断；实际分发结束前不释放 pending 去重记录。
      nativeTask.then(() => { claim.pending = false }, () => { claim.pending = false })
      await waitForNativeDispatch(nativeTask, options.signal)
      observe("completed")
      return { status: "dispatched", dispatched: true, replied, messageIds: [...messageIds], message: replied ? "已进入 TRSS 原生分发，并观察到原插件回复；回复不一定代表业务成功。" : "已进入 TRSS 原生分发，未观察到回复；可能被冷却、权限、上下文或插件开关拦截，不能声称执行成功。" }
    } catch (error) {
      observe("failed")
      throw error
    } finally {
      if (!dispatched) { claim.pending = false; this.claims.delete(key) }
    }
  }

  private async coolingDown(loader: NativeCommandLoader, event: Row, command: string): Promise<boolean> {
    if (event.isPrivate) return false
    const config = await this.host.groupConfig(event)
    return Boolean((config.groupCD && loader.groupCD[String(event.group_id)]) || (config.singleCD && loader.singleCD[`${event.group_id}.${event.user_id}`]) || loader.msgThrottle[`${event.self_id}:${event.user_id}:${command}`])
  }

  private assertLiveCommand(loader: NativeCommandLoader, event: Row, command: string, config: Row): string {
    if (!Array.isArray(loader.priority) || typeof loader.deal !== "function" || typeof loader.dealText !== "function" || typeof loader.filtEvent !== "function" || !loader.groupCD || !loader.singleCD || !loader.msgThrottle) throw new Error("当前宿主不支持安全的原生指令分发。")
    if (loader.priority.some(entry => /(?:^|[/\\])chatgpt-plugin(?:[/\\]|$)/.test(entry.key))) throw new Error("当前宿主仍加载旧插件，不能安全分发此指令。")
    let text = loader.dealText(command)
    // 与 Loader 的群别名处理顺序一致；原消息真实 @机器人时不会剥离别名。
    const mentionsBot = Array.isArray(event.message) && event.message.some(part => row(part).type === "at" && String(row(part).qq) === String(event.self_id))
    if (event.isGroup && !mentionsBot) {
      const aliases = Array.isArray(config.botAlias) ? config.botAlias : [config.botAlias]
      const alias = aliases.find(value => typeof value === "string" && text.startsWith(value))
      if (typeof alias === "string") text = text.replace(alias, "")
    }
    if (loader.srReg && new RegExp(loader.srReg.source, loader.srReg.flags).test(text)) text = text.replace(loader.srReg, "#星铁")
    else if (loader.zzzReg && new RegExp(loader.zzzReg.source, loader.zzzReg.flags).test(text)) text = text.replace(loader.zzzReg, "#绝区零")
    nativeCommandText(text)
    const matched: Row[] = []
    for (const entry of loader.priority) {
      if (entry.key.split("/")[0] === "yui-chat" || !loader.filtEvent(event, entry.plugin)) continue
      for (const rule of Array.isArray(entry.plugin.rule) ? entry.plugin.rule : []) {
        const item = row(rule)
        if (item.event && !loader.filtEvent(event, item)) continue
        if (!(item.reg instanceof RegExp) || typeof item.fnc !== "string") continue
        if (new RegExp(item.reg.source, item.reg.flags).test(text)) matched.push(item)
      }
    }
    if (!matched.length) throw new Error("当前没有已加载的外部指令规则匹配该指令，本次未派发。")
    // 命令权限交由原生 Loader 和插件按实际调度检查，不合并所有匹配规则的权限。
    return text
  }
}
