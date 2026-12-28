import { takeTokenPrefix } from '../../utils/tokenEstimate'
import type { AiPerformanceLog } from '../../../../logging/AiPerformanceLog'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { stat, chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { CommandProcess } from './platform/commandProcess'
import { spawnPipe } from './platform/pipeProcess'
import { windowsTtyInput } from './platform/WindowsTerminalAdapter'
import { spawnPty } from './platform/ptyProcess'
import type { TerminalResourceLog } from '../../../../logging/TerminalResourceLog'
import type { AiRuntimePlatform, AiRunContext, TerminalRuntime } from '../../../types'
import { buildTerminalEnvironment, terminalSearchPath } from './environment/TerminalEnvironment'
import { getTerminalPlatformAdapter } from './platform'
import {
  TERMINAL_DEFAULT_WATCH_SECONDS,
  TERMINAL_MAX_CONCURRENT_SESSIONS,
  TERMINAL_MAX_SESSIONS_PER_CHAT,
  TERMINAL_READ_MAX_TOKENS,
  TERMINAL_RETAINED_SCROLLBACK_CHARS
} from './terminalConstants'

import { AsyncLocalStorage } from 'node:async_hooks'

type SessionKey = { terminalId: string; chatSessionId: string; workspaceId: string }
type WatchOptions = {
  maxWaitSeconds?: number
  checkCancelled?: () => void
  hasPendingUserMessages?: () => boolean
}
type Authority = Pick<AiRunContext, 'executionPermission' | 'workspaceRoots'>
type TerminalTiming = ReturnType<AiPerformanceLog['terminal']>
type TerminalSessionStatus = 'running' | 'stopping' | 'exited'
export type TerminalCommandObserver = (input: {
  terminalId: string
  tty: boolean
  command: string
  description?: string
  startedAt: number
  terminate: () => Promise<void>
  interrupt: () => Promise<void>
}) => {
  append: (text: string) => void
  finish: (status: 'completed' | 'failed' | 'cancelled') => void
}

type SessionOptions = WatchOptions & {
  runId: string
  toolCallId?: string
  command: string
  description?: string
  observe?: TerminalCommandObserver
  onExit?: (code: number, cancelled: boolean) => void
  tty?: boolean
  timing?: TerminalTiming
  chatSessionId: string
  ownerPartnerId?: string
  workspaceId: string
  workspaceRootPath: string
  environment?: Record<string, string>
  platform: AiRuntimePlatform
  authority?: Authority
  runtime?: TerminalRuntime
}
type TerminalOutputPage = {
  output: string
  readEndPosition: number
  hasMoreOutput: boolean
  skippedChars?: number
}
export type TerminalCommandResult = TerminalOutputPage & {
  terminalId: string
  terminalStatus: TerminalSessionStatus
  currentTerminalPath: string
  exitCode: number | null
  returnReason: 'command_completed' | 'command_still_running' | 'command_stopped'
}
type Session = SessionKey & {
  runId: string
  ownerPartnerId: string
  tty: boolean
  command: string
  startedAt: number
  status: TerminalSessionStatus
  cwd: string
  launchDirectory: string
  authority?: Authority
  runtime?: TerminalRuntime
  process?: CommandProcess
  observer?: ReturnType<TerminalCommandObserver>
  output: string
  outputBaseCursor: number
  outputCursor: number
  deliveredCursor: number
  pendingDeliveries: number
  recentInput: string
  version: number
  previousWasCr?: boolean
  waiters: Set<() => void>
  completion: Promise<void>
  exitCode: number | null
  cancelled: boolean
  close?: Promise<void>
  lastUsedAt: number
  expiry?: NodeJS.Timeout
}

type InteractionTarget = SessionKey & { readEndPosition?: number }
type Interaction = InteractionTarget &
  WatchOptions & {
    chars?: string
    action?: 'interrupt' | 'close'
    context?: AiRunContext
    toolCallId?: string
  }

export type TerminalEvidence = {
  terminalId: string
  launchCommand: string
  launchDirectory: string
  recentInput: string
  recentOutput: string
  permission: Authority['executionPermission']
}
type InputSnapshot = { terminalId: string; chars: string; input: string; version: number }
type PendingPage = { toolCallId: string; cursor: number; final: boolean }
const defaultReadPosition = (session: Session, pending?: PendingPage[]) =>
  pending?.at(-1)?.cursor ?? session.deliveredCursor

type Reservation = {
  ownerPartnerId: string
  chatSessionId: string
  runId: string
  ready: Promise<Session>
}
export type TerminalSessionManagerOptions = {
  resultTtlMs?: number
  yieldMs?: number
  stopGraceMs?: number
  retainedScrollbackChars?: number
  readMaxTokens?: number
  maxConcurrentSessions?: number
  maxSessionsPerChat?: number
  environment?: Record<string, string>
}

const ANSI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g

export const stripTerminalControlText = (value: string): string =>
  value
    // Strip the ConPTY window title before processing cursor codes.
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(ANSI_PATTERN, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      const parts = line.split('\r')
      for (let index = parts.length - 1; index >= 0; index -= 1) {
        if (parts[index]!.length > 0) return parts[index]!
      }
      return ''
    })
    .join('\n')

const createDeferred = () => {
  let resolve: () => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<void>((nextResolve, nextReject) => {
    reject = nextReject
    resolve = nextResolve
  })
  return { promise, resolve, reject }
}

// 与超时竞争，先到者生效；无论谁先到都清掉计时器，避免长等待时长在进程里留挂起的定时器。
const raceWithTimeout = async <T>(input: {
  promise: Promise<T>
  timeoutMs: number
  onTimeout: () => T
}): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      input.promise,
      new Promise<T>((resolve, reject) => {
        timeoutId = setTimeout(() => {
          try {
            resolve(input.onTimeout())
          } catch (error) {
            reject(error)
          }
        }, input.timeoutMs)
      })
    ])
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}

// Polls on a long-lived shell must detach their listeners after each timeout.
async function watchCommand(session: Session, timeoutMs: number, options: WatchOptions) {
  if (session.status === 'exited' || timeoutMs <= 0) return
  let timer: ReturnType<typeof setInterval> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  const waiter = createDeferred()
  const check = () => {
    try {
      options.checkCancelled?.()
      if (options.hasPendingUserMessages?.()) waiter.resolve()
    } catch (error) {
      waiter.reject(error)
    }
  }
  session.waiters.add(waiter.resolve)
  try {
    timeout = setTimeout(waiter.resolve, timeoutMs)
    if (options.hasPendingUserMessages || options.checkCancelled) {
      timer = setInterval(check, 250)
      check()
    }
    await waiter.promise
  } finally {
    session.waiters.delete(waiter.resolve)
    clearTimeout(timeout)
    clearInterval(timer)
  }
}

const MIN_WATCH_MS = 50

const resolveWatchMs = (maxWaitSeconds: number | undefined, fallbackMs: number): number => {
  if (typeof maxWaitSeconds !== 'number' || !Number.isFinite(maxWaitSeconds)) return fallbackMs
  return Math.max(MIN_WATCH_MS, Math.trunc(maxWaitSeconds) * 1000)
}

export class TerminalSessionLimitError extends Error {
  constructor(
    readonly scope: 'run' | 'partner',
    readonly limit: number
  ) {
    super('terminal_session_limit_reached')
  }
}

export class TerminalSessionManager {
  resourceLog?: TerminalResourceLog
  private readonly sessions = new Map<string, Session>()
  private readonly starting = new Map<string, Reservation>()
  private readonly closing = new Set<Promise<void>>()
  private readonly queues = new Map<string, Promise<void>>()
  private readonly interactions = new AsyncLocalStorage<{
    keys: Set<string>
    writes: Map<string, InputSnapshot>
    pages?: Map<Session, PendingPage[]>
  }>()
  private readonly resultTtlMs: number
  private readonly yieldMs: number
  private readonly stopGraceMs: number
  private readonly retainedScrollbackChars: number
  private readonly readMaxTokens: number
  private readonly maxConcurrentSessions: number
  private readonly maxSessionsPerChat: number
  private readonly environment?: Record<string, string>

  public constructor(options: TerminalSessionManagerOptions = {}) {
    this.yieldMs = Math.max(
      MIN_WATCH_MS,
      Number(options.yieldMs || TERMINAL_DEFAULT_WATCH_SECONDS * 1000)
    )
    this.stopGraceMs = Math.max(50, Number(options.stopGraceMs || 2000))
    this.retainedScrollbackChars = Math.max(
      1024,
      Number(options.retainedScrollbackChars || TERMINAL_RETAINED_SCROLLBACK_CHARS)
    )
    this.readMaxTokens = Math.min(
      TERMINAL_READ_MAX_TOKENS,
      Math.max(1, Math.floor(options.readMaxTokens || TERMINAL_READ_MAX_TOKENS))
    )
    this.maxConcurrentSessions = Math.max(
      1,
      Number(options.maxConcurrentSessions || TERMINAL_MAX_CONCURRENT_SESSIONS)
    )
    this.maxSessionsPerChat = Math.max(
      1,
      Number(options.maxSessionsPerChat || TERMINAL_MAX_SESSIONS_PER_CHAT)
    )
    this.environment = options.environment
    this.resultTtlMs = options.resultTtlMs ?? 600_000
  }

  list(input: {
    chatSessionId: string
    workspaceId?: string
    ownerPartnerId?: string
    activeRunId?: string
  }) {
    return [...this.sessions.values()]
      .filter(
        (s) =>
          s.chatSessionId === input.chatSessionId &&
          (input.activeRunId === undefined ||
            (s.runId === input.activeRunId && s.status !== 'exited')) &&
          (!input.workspaceId || input.workspaceId === s.workspaceId)
      )
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((s) => ({
        terminalId: s.terminalId,
        status: s.status,
        currentCommand: s.command,
        startedAt: s.startedAt,
        tty: s.tty
      }))
  }

  // Reserve all target terminals synchronously in call order. UI termination never
  // waits behind a model poll or an approval dialog.
  async withInteractions<T>(
    ids: string[],
    work: () => Promise<T>,
    options?: { deferDelivery: boolean }
  ): Promise<T> {
    const keys = new Set(ids.filter(Boolean))
    const pages = options?.deferDelivery ? new Map<Session, PendingPage[]>() : undefined
    if (!keys.size && !pages) return work()
    const previous = [...keys].map((id) => this.queues.get(id))
    const gate = createDeferred()
    const writes = new Map<string, InputSnapshot>()
    for (const id of keys) this.queues.set(id, gate.promise)
    try {
      await Promise.all(previous)
      return await this.interactions.run({ keys, writes, pages }, work)
    } finally {
      if (pages) {
        for (const session of pages.keys()) session.pendingDeliveries--
        pages.clear()
      }
      writes.clear()
      for (const id of keys) if (this.queues.get(id) === gate.promise) this.queues.delete(id)
      gate.resolve()
    }
  }

  // A hand round writes all tool receipts together. Never advance past a failed receipt.
  confirmDelivery(delivered: ReadonlySet<string>) {
    const pages = this.interactions.getStore()?.pages
    if (!pages) return
    for (const [session, pending] of pages) {
      for (const page of pending) {
        if (!delivered.has(page.toolCallId)) break
        session.deliveredCursor = Math.max(session.deliveredCursor, page.cursor)
        if (page.final) this.retire(session)
      }
    }
  }

  private requireSession(key: InteractionTarget) {
    const s = this.sessions.get(key.terminalId)
    if (!s || key.chatSessionId !== s.chatSessionId || key.workspaceId !== s.workspaceId)
      throw Error('terminal_not_found')
    if (key.readEndPosition !== undefined && key.readEndPosition > s.outputCursor) {
      const position = defaultReadPosition(s, this.interactions.getStore()?.pages?.get(s))
      throw Error(
        `readEndPosition 超出当前输出范围，当前末尾位置为 ${s.outputCursor}。\n` +
          `省略 readEndPosition 可从上次交付位置 ${position} 继续读取。`
      )
    }
    return s
  }

  private validateWrite(s: Session, chars: string, ctx?: Authority) {
    if (!s.tty) throw Error('普通管道不支持输入。需要交互时请使用 tty=true 启动新命令。')
    if (!s.process?.write || s.status !== 'running') throw Error('terminal_closed')
    if (
      s.authority &&
      (!ctx ||
        s.authority.executionPermission !== ctx.executionPermission ||
        JSON.stringify(s.authority.workspaceRoots) !== JSON.stringify(ctx.workspaceRoots))
    )
      throw Error('终端的权限或工作区已变化，请重新启动命令。')
    if (chars.includes('\0')) throw Error('终端输入不允许包含 NUL。')
    return s.previousWasCr === undefined ? chars : windowsTtyInput(chars, s.previousWasCr)
  }

  prepareInput(
    key: InteractionTarget,
    callId: string,
    chars: string,
    ctx: Authority
  ): { input: string; evidence: TerminalEvidence } {
    const s = this.requireSession(key)
    const input = this.validateWrite(s, chars, ctx)
    const lock = this.interactions.getStore()
    if (!lock?.keys.has(s.terminalId)) throw Error('terminal_not_reserved')
    lock.writes.set(callId, { terminalId: s.terminalId, chars, input, version: s.version })
    return {
      input,
      evidence: {
        terminalId: s.terminalId,
        launchCommand: s.command,
        launchDirectory: s.launchDirectory,
        recentInput: s.recentInput,
        recentOutput: s.output.slice(-2000),
        permission: ctx.executionPermission
      }
    }
  }

  async run(input: SessionOptions): Promise<TerminalCommandResult> {
    input.checkCancelled?.()
    const owner = input.ownerPartnerId ?? input.chatSessionId
    const starting = [...this.starting.values()]
    const all = [...this.sessions.values()]
    // Completed commands in the same hand round await one joint log write.
    // They must not block the next batch of launches in that round.
    const pages = this.interactions.getStore()?.pages
    const owned = all.filter((s) => s.ownerPartnerId === owner && !pages?.get(s)?.at(-1)?.final)
    if (
      all.filter((s) => s.runId === input.runId && s.status !== 'exited').length +
        starting.filter((s) => s.runId === input.runId).length >=
      this.maxConcurrentSessions
    )
      throw new TerminalSessionLimitError('run', this.maxConcurrentSessions)
    if (
      owned.length + starting.filter((s) => s.ownerPartnerId === owner).length >=
      this.maxSessionsPerChat
    ) {
      const oldest = owned
        .filter(
          (s) => s.status === 'exited' && !s.pendingDeliveries && !this.queues.has(s.terminalId)
        )
        .sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0]
      if (!oldest) throw new TerminalSessionLimitError('partner', this.maxSessionsPerChat)
      this.retire(oldest)
    }
    const terminalId = randomUUID()
    const ready = this.spawnSession(input, terminalId, owner).finally(() =>
      this.starting.delete(terminalId)
    )
    this.starting.set(terminalId, {
      ownerPartnerId: owner,
      chatSessionId: input.chatSessionId,
      runId: input.runId,
      ready
    })
    const s = await ready
    try {
      await watchCommand(s, resolveWatchMs(input.maxWaitSeconds, this.yieldMs), input)
    } catch (error) {
      await this.closeSession(s)
      throw error
    }
    return this.collect(s, input.toolCallId)
  }

  async read(input: Interaction): Promise<TerminalCommandResult> {
    const lock = this.interactions.getStore()
    if (!input.terminalId) throw Error('terminal_not_found')
    if (input.action && input.chars) throw Error('action 与非空 chars 不能同时提供')
    if (!input.action && !lock?.keys.has(input.terminalId))
      return this.withInteractions([input.terminalId], () => this.read(input))
    input.checkCancelled?.()
    const s = this.requireSession(input)
    s.lastUsedAt = Date.now()
    const chars = input.chars ?? ''
    if (input.action === 'close') {
      await this.closeSession(s)
    } else if (input.action === 'interrupt') {
      await this.interrupt(s)
    } else if (chars) {
      const data = this.validateWrite(s, chars, input.context)
      if (s.authority?.executionPermission === 'review') {
        const grant = lock?.writes.get(input.toolCallId ?? '')
        if (
          !grant ||
          grant.terminalId !== s.terminalId ||
          grant.chars !== chars ||
          grant.input !== data ||
          grant.version !== s.version
        )
          throw Error('终端输入或输出已变化，本次未发送。请重新读取并审核。')
        lock?.writes.delete(input.toolCallId!)
      }
      if (input.context) s.runtime?.bind?.(input.context, input.toolCallId)
      if (data) s.process!.write!(data)
      if (s.previousWasCr !== undefined) s.previousWasCr = chars.endsWith('\r')
      s.version++
      s.recentInput = (s.recentInput + data).slice(-2000)
    }
    if (s.process && input.maxWaitSeconds) await watchCommand(s, input.maxWaitSeconds * 1000, input)
    return this.collect(s, input.toolCallId, input.readEndPosition)
  }

  private collect(s: Session, toolCallId?: string, cursor?: number): TerminalCommandResult {
    const pages = this.interactions.getStore()?.pages
    const pending = pages?.get(s)
    const start = defaultReadPosition(s, pending)
    const page = this.readOutput(s, cursor ?? start)
    if (s.cancelled && s.status === 'exited') page.hasMoreOutput = false
    const final = s.status === 'exited' && !page.hasMoreOutput
    const next = Math.max(start, page.readEndPosition)
    if (pages && toolCallId) {
      const receipt = { toolCallId, cursor: next, final }
      if (pending) pending.push(receipt)
      else {
        s.pendingDeliveries++
        pages.set(s, [receipt])
      }
    } else {
      // Direct callers consume the page on return, without a transcript.
      s.deliveredCursor = next
      if (final) this.retire(s)
    }
    return {
      ...page,
      terminalId: s.terminalId,
      currentTerminalPath: s.cwd,
      terminalStatus: s.status,
      exitCode: s.exitCode,
      returnReason:
        s.status !== 'exited'
          ? 'command_still_running'
          : s.cancelled
            ? 'command_stopped'
            : 'command_completed'
    }
  }

  private async interrupt(s: Session) {
    if (s.status !== 'running') return
    s.version++
    for (const wake of s.waiters) wake()
    if (s.tty) {
      if (s.previousWasCr !== undefined) s.previousWasCr = false
      await s.process?.interrupt()
    } else await this.closeSession(s)
  }

  private async closeMatching(
    matches: (s: Pick<Session, 'chatSessionId' | 'ownerPartnerId' | 'runId'>) => boolean
  ) {
    await Promise.allSettled([...this.starting.values()].filter(matches).map((x) => x.ready))
    await Promise.all([...this.sessions.values()].filter(matches).map((s) => this.closeSession(s)))
  }
  async closeByChatSession(id: string) {
    await this.closeMatching((s) => s.chatSessionId === id || s.ownerPartnerId === id)
  }
  async stopByRun(id: string) {
    await this.closeMatching((s) => s.runId === id)
  }
  async dispose() {
    await this.closeMatching(() => true)
    await Promise.all(this.closing)
    this.resourceLog?.dispose()
  }
  private retire(s: Session) {
    clearTimeout(s.expiry)
    this.sessions.delete(s.terminalId)
  }
  private async closeSession(s: Session) {
    if (!s.close)
      s.close = (async () => {
        if (s.process) {
          s.status = 'stopping'
          s.cancelled = true
          s.version++
          await s.process.forceTerminate()
          await raceWithTimeout({
            promise: s.completion,
            timeoutMs: this.stopGraceMs,
            onTimeout: () => undefined
          })
          if (s.process) {
            this.resourceLog?.failure('timeout')
            throw Error('terminal_stop_timeout')
          }
        }
        this.retire(s)
      })().catch((error) => {
        s.close = undefined
        if (s.process) {
          s.status = 'running'
          s.cancelled = false
        }
        throw error
      })
    return s.close
  }

  private async spawnSession(
    input: SessionOptions,
    terminalId: string,
    owner: string
  ): Promise<Session> {
    const rootPath = path.resolve(input.workspaceRootPath)
    if (!(await stat(rootPath).catch(() => undefined))?.isDirectory())
      throw Error('workdir 无效，无法访问该目录：' + rootPath)
    const adapter = getTerminalPlatformAdapter(input.platform)
    const env = buildTerminalEnvironment({
      platform: input.platform,
      tty: input.tty,
      managerEnvironment: { PATH: await terminalSearchPath(), ...this.environment },
      sessionEnvironment: input.environment
    })
    const cwd =
      (await adapter.resolveCommandCwd({ command: input.command, currentPath: rootPath })) ??
      rootPath
    const directory = await mkdtemp(path.join(os.tmpdir(), 'ncurator-terminal-runtime-'))
    const commandFile = path.join(directory, 'input.command')
    const deferred = createDeferred()
    const s: Session = {
      terminalId,
      chatSessionId: input.chatSessionId,
      workspaceId: input.workspaceId,
      ownerPartnerId: owner,
      runId: input.runId,
      previousWasCr: input.platform === 'windows' && input.tty ? false : undefined,
      command: input.command,
      tty: !!input.tty,
      startedAt: Date.now(),
      status: 'running',
      cwd,
      launchDirectory: rootPath,
      authority: input.authority && {
        executionPermission: input.authority.executionPermission,
        workspaceRoots: [...input.authority.workspaceRoots]
      },
      output: '',
      outputBaseCursor: 0,
      outputCursor: 0,
      deliveredCursor: 0,
      pendingDeliveries: 0,
      recentInput: '',
      version: 0,
      runtime: input.runtime,
      waiters: new Set(),
      completion: deferred.promise,
      exitCode: null,
      cancelled: false,
      lastUsedAt: Date.now()
    }
    const cleanup = () => {
      const closing = rm(directory, { force: true, recursive: true, maxRetries: 3 })
        .catch(() => this.resourceLog?.failure('cleanup'))
        .finally(() => {
          this.closing.delete(closing)
          input.timing?.released(s.exitCode)
        })
      this.closing.add(closing)
    }
    try {
      await chmod(directory, 0o700)
      await writeFile(commandFile, input.command, { encoding: 'utf8', mode: 0o600 })
      input.checkCancelled?.()
      s.observer = input.observe?.({
        terminalId,
        tty: s.tty,
        description: input.description,
        command: s.command,
        startedAt: s.startedAt,
        terminate: () => this.closeSession(s),
        interrupt: () => this.interrupt(s)
      })
      const launch = s.tty ? spawnPty : spawnPipe
      s.process = launch({
        cwd: rootPath,
        adapter,
        env,
        command: input.command,
        commandFile,
        timing: input.timing,
        output: (text) => {
          s.version++
          input.timing?.output(text.length)
          this.appendOutput(s, text)
        },
        directory: (finalPath) => {
          if (path.isAbsolute(finalPath)) s.cwd = path.resolve(finalPath)
        },
        exited: (code) => {
          if (!s.process) return
          s.process = undefined
          s.status = 'exited'
          s.version++
          s.exitCode = s.cancelled ? 130 : code
          s.lastUsedAt = Date.now()
          s.expiry = setTimeout(() => this.retire(s), this.resultTtlMs)
          s.expiry.unref()
          this.resourceLog?.closed()
          input.timing?.completed()
          deferred.resolve()
          for (const wake of s.waiters) wake()
          cleanup()
          s.runtime?.close()
          s.runtime = undefined
          s.observer?.finish(s.cancelled ? 'cancelled' : code === 0 ? 'completed' : 'failed')
          s.observer = undefined
          input.onExit?.(s.exitCode, s.cancelled)
        }
      })
      this.resourceLog?.opened()
      this.sessions.set(terminalId, s)
      return s
    } catch (error) {
      s.observer?.finish('failed')
      cleanup()
      input.checkCancelled?.()
      this.resourceLog?.failure('spawn')
      throw error
    }
  }
  private appendOutput(session: Session, raw: string): void {
    const value = stripTerminalControlText(raw)
    if (!value) return
    session.observer?.append(value)
    session.output += value
    session.outputCursor += value.length
    if (session.output.length > this.retainedScrollbackChars) {
      let trimCount = session.output.length - this.retainedScrollbackChars
      if (session.output.codePointAt(trimCount - 1)! > 0xffff) trimCount++
      session.output = session.output.slice(trimCount)
      session.outputBaseCursor += trimCount
    }
  }

  // 从请求游标读到当前末尾，但单次最多返回 readMaxTokens 个估算 token；
  // readEndPosition 是本次返回内容之后的下一个位置，模型原样传回即可续读；
  // hasMoreOutput 表示缓冲里是否还有更新的输出未读完。
  private readOutput(session: Session, requestedCursor: number): TerminalOutputPage {
    const watermark = session.outputCursor
    const skippedChars = session.outputBaseCursor - requestedCursor
    const start = Math.max(session.outputBaseCursor, requestedCursor)
    const offset = start - session.outputBaseCursor
    const output = takeTokenPrefix(session.output.slice(offset), this.readMaxTokens)
    const end = start + output.length
    return {
      ...(skippedChars > 0 ? { skippedChars } : {}),
      output,
      readEndPosition: end,
      hasMoreOutput: end < watermark
    }
  }
}

export const terminalSessionManager = new TerminalSessionManager()
