import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import os from 'node:os'
import type { ComputerUsePermissionAction } from '../../../shared/types'
import { COMPUTER_USE_DISABLED, type ComputerUseCall } from './consent'
import type { ComputerUseConnection, ComputerUsePaths } from './connection'
import { ensurePermissions } from './permissions'

type Result = Awaited<ReturnType<ComputerUseConnection['invoke']>>
export type ComputerUseScope = (call: ComputerUseCall) => Promise<Result>
type Connection = Pick<ComputerUseConnection, 'connect' | 'invoke' | 'close'>
type Session = { stop: AbortController; connection?: Connection; checked: boolean }
type Options = {
  paths: ComputerUsePaths
  enabled: () => Promise<boolean>
  create?: (paths: ComputerUsePaths, workspace: string) => Promise<Connection>
  permissions?: typeof ensurePermissions
  open: (action: ComputerUsePermissionAction, application: string) => Promise<void>
}

const createConnection: NonNullable<Options['create']> = async (paths, workspace) => {
  const { ComputerUseConnection } = await import('./connection')
  return new ComputerUseConnection(paths, workspace)
}

export class ComputerUseService {
  private readonly sessions = new Map<string, Session>()
  private readonly closing = new Set<Promise<void>>()
  private tail = Promise.resolve()
  private target?: string
  private generation = 0

  constructor(private readonly options: Options) {}

  async permissionAction(action: ComputerUsePermissionAction) {
    if (!this.target || !['accessibility', 'screenRecording', 'reveal'].includes(action))
      return false
    await this.options.open(action, this.target)
    return true
  }

  finish(runId: string) {
    const session = this.sessions.get(runId)
    if (!session) return
    this.sessions.delete(runId)
    session.stop.abort()
    if (session.connection) {
      const cleanup = session.connection
        .close()
        .catch(() => {})
        .finally(() => this.closing.delete(cleanup))
      this.closing.add(cleanup)
    }
  }

  async shutdown() {
    this.generation++
    this.target = undefined
    for (const run of this.sessions.keys()) this.finish(run)
    await Promise.allSettled([...this.closing])
  }

  // Bound once by ChatRunService. Child runs inherit their parent's connection
  // but carry their own cancellation and approval routing.
  scope(root: string): ComputerUseScope {
    return async (call) => {
      const generation = this.generation
      if (!(await this.options.enabled()) || generation !== this.generation)
        return { error: COMPUTER_USE_DISABLED }
      const session = this.sessions.get(root) ?? { stop: new AbortController(), checked: false }
      this.sessions.set(root, session)
      const signal = call.signal
        ? AbortSignal.any([session.stop.signal, call.signal])
        : session.stop.signal
      let entered = false
      const run = async (): Promise<Result> => {
        entered = true
        if (signal.aborted) return { error: '电脑操作已取消。' }
        const { paths } = this.options
        try {
          if (!(await this.options.enabled()) || generation !== this.generation)
            return { error: COMPUTER_USE_DISABLED }
          signal.throwIfAborted()
          if (!session.connection) {
            if (!this.options.create) {
              if (
                (process.platform === 'darwin' &&
                  (process.arch !== 'arm64' || parseInt(os.release()) < 23)) ||
                (process.platform !== 'darwin' &&
                  !(process.platform === 'win32' && process.arch === 'x64'))
              )
                return {
                  error: '电脑操作需要 macOS 14 及以上的 Apple Silicon Mac 或 Windows x64。'
                }
              await access(paths.helper)
            }
            const connection = await (this.options.create ?? createConnection)(
              paths,
              path.join(paths.home, 'runs', randomUUID())
            )
            if (signal.aborted) {
              await connection.close()
              signal.throwIfAborted()
            }
            session.connection = connection
            await connection.connect(signal)
          }
          if (call.program && !session.checked) {
            const permission = await (this.options.permissions ?? ensurePermissions)(
              paths.helper,
              call,
              signal,
              (target) => {
                this.target = target
              }
            )
            signal.throwIfAborted()
            if (typeof permission !== 'boolean') return permission
            if (!permission) return { error: '尚未获得操作电脑所需的系统权限。' }
            session.checked = true
          }
          signal.throwIfAborted()
          const result = await session.connection.invoke(call, signal)
          signal.throwIfAborted()
          if (
            'error' in result &&
            result.error &&
            /permission|accessibility|screen recording|系统权限/i.test(result.error)
          )
            session.checked = false
          return result
        } catch {
          const aborted = signal.aborted
          if (this.sessions.get(root) === session) this.finish(root)
          return {
            error:
              generation !== this.generation
                ? COMPUTER_USE_DISABLED
                : aborted
                  ? '电脑操作已取消。'
                  : '电脑操作组件连接失败或操作超时。请先核对当前应用状态，已执行的操作不会撤回。'
          }
        }
      }
      // Only desktop operations contend for focus. An aborted waiter returns immediately
      // without releasing the queue slot of a different task that's still running.
      const result = this.tail.then(run)
      this.tail = result.then(
        () => {},
        () => {}
      )
      let cancel: () => void
      const cancelled = new Promise<Result>((resolve) => {
        cancel = () => {
          if (!entered)
            resolve({
              error: generation !== this.generation ? COMPUTER_USE_DISABLED : '电脑操作已取消。'
            })
        }
        signal.addEventListener('abort', cancel, { once: true })
        if (signal.aborted) cancel()
      })
      try {
        return await Promise.race([result, cancelled])
      } finally {
        signal.removeEventListener('abort', cancel!)
      }
    }
  }
}
