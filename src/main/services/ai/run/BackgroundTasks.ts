import { appendFile, mkdir, open, rm } from 'node:fs/promises'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { getPartnerToolResultDir } from '../../assets/WorkspaceAssetService'
import {
  isBackgroundTaskActive,
  type BackgroundOutputPage,
  type BackgroundTask
} from '../../../../shared/workbench/backgroundTasks'

type ActiveTask = {
  snapshot: BackgroundTask
  abort: () => Promise<void> | void
  complete: () => void
  settled: Promise<void>
  output?: Promise<void>
  stream?: BackgroundTask['stream']
  streamTimer?: ReturnType<typeof setTimeout>
}

const outputDirectory = (partnerId: string) =>
  path.join(getPartnerToolResultDir(partnerId), 'terminal')
const outputPath = (task: BackgroundTask) =>
  path.join(outputDirectory(task.partnerId), `${task.id}.log`)

export class BackgroundTasks {
  private readonly active = new Map<string, ActiveTask>()
  private readonly subagentSlots = new Map<string, { running: number; queued: Array<() => void> }>()

  constructor(
    private readonly onUpdate: (task: BackgroundTask) => void = () => {},
    private readonly onStream?: (task: BackgroundTask) => void
  ) {}

  // Keep the in-flight text available to a newly opened panel without writing every token to SQLite.
  setStream(id: string, stream?: BackgroundTask['stream']): void {
    const task = this.active.get(id)
    if (!task || task.snapshot.status === 'terminating') return
    task.stream = stream
    if (!this.onStream || task.streamTimer) return
    task.streamTimer = setTimeout(() => {
      task.streamTimer = undefined
      if (this.active.get(id) === task && task.snapshot.status === 'running')
        this.onStream?.({ ...task.snapshot, stream: task.stream })
    }, 80)
  }

  withStream(snapshot: BackgroundTask): BackgroundTask {
    const stream = this.active.get(snapshot.id)?.stream
    return stream && snapshot.status === 'running' ? { ...snapshot, stream } : snapshot
  }

  register(snapshot: BackgroundTask, abort: ActiveTask['abort']): void {
    let complete = () => {}
    const settled = new Promise<void>((resolve) => {
      complete = resolve
    })
    this.active.set(snapshot.id, { snapshot, abort, complete, settled })
    this.onUpdate(snapshot)
  }

  runSubagent<T>(
    partnerId: string,
    limit: number,
    signal: AbortSignal,
    work: () => Promise<T>
  ): Promise<T> {
    const slots = this.subagentSlots.get(partnerId) ?? { running: 0, queued: [] }
    this.subagentSlots.set(partnerId, slots)
    return new Promise<T>((resolve, reject) => {
      const run = () => {
        signal.removeEventListener('abort', cancel)
        slots.running += 1
        void work()
          .then(resolve, reject)
          .finally(() => {
            slots.running -= 1
            slots.queued.shift()?.()
            if (!slots.running && !slots.queued.length) this.subagentSlots.delete(partnerId)
          })
      }
      const cancel = () => {
        const index = slots.queued.indexOf(run)
        if (index < 0) return
        slots.queued.splice(index, 1)
        void work().then(resolve, reject)
      }
      if (slots.running < limit || signal.aborted) run()
      else {
        slots.queued.push(run)
        signal.addEventListener('abort', cancel, { once: true })
      }
    })
  }

  update(
    id: string,
    patch: Partial<
      Pick<
        BackgroundTask,
        'status' | 'startedAt' | 'messages' | 'processEvents' | 'artifacts' | 'outputUnavailable'
      >
    >
  ): void {
    const task = this.active.get(id)
    if (!task) return
    if (
      task.snapshot.status === 'terminating' &&
      patch.status &&
      isBackgroundTaskActive(patch.status)
    )
      return
    task.snapshot = { ...task.snapshot, ...patch }
    this.onUpdate(task.snapshot)
  }

  get(id: string): BackgroundTask | undefined {
    return this.active.get(id)?.snapshot
  }

  hasWorkFromRun(runId: string): boolean {
    return [...this.active.values()].some(({ snapshot }) => snapshot.runId === runId)
  }

  hasWork(partnerId: string, ownerRunId?: string, includeTerminals = true): boolean {
    return [...this.active.values()].some(
      ({ snapshot }) =>
        snapshot.partnerId === partnerId &&
        (!ownerRunId || snapshot.ownerRunId === ownerRunId) &&
        (includeTerminals || snapshot.kind !== 'terminal')
    )
  }

  appendOutput(id: string, text: string): void {
    const task = this.active.get(id)
    if (!task || task.snapshot.outputUnavailable || !text) return
    task.output = (
      task.output || mkdir(outputDirectory(task.snapshot.partnerId), { recursive: true })
    )
      .then(() =>
        task.snapshot.outputUnavailable
          ? undefined
          : appendFile(outputPath(task.snapshot), text, { mode: 0o600 })
      )
      .catch(() => this.update(id, { outputUnavailable: true }))
  }

  async readOutput(task: BackgroundTask, offset: number): Promise<BackgroundOutputPage> {
    const active = this.active.get(task.id)
    await active?.output
    try {
      const file = await open(outputPath(task), 'r')
      try {
        const size = (await file.stat()).size
        const start = Number.isSafeInteger(offset) ? Math.max(0, Math.min(size, offset)) : 0
        const { buffer, bytesRead } = await file.read(
          Buffer.alloc(Math.min(32_768, size - start)),
          0,
          undefined,
          start
        )
        const data = buffer.subarray(0, bytesRead)
        const output = new StringDecoder('utf8').write(data)
        const nextOffset = start + Buffer.byteLength(output)
        return { output, nextOffset, hasMore: nextOffset < size }
      } finally {
        await file.close()
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return { output: '', nextOffset: 0, hasMore: false }
    }
  }

  async finish(
    id: string,
    status: 'completed' | 'failed' | 'cancelled',
    changes?: Pick<BackgroundTask, 'messages' | 'artifacts'>
  ): Promise<BackgroundTask | undefined> {
    const task = this.active.get(id)
    if (!task) return
    try {
      await task.output
      if (!this.active.delete(id)) return
      clearTimeout(task.streamTimer)
      const history = changes?.messages ?? task.snapshot.messages
      const result = history.findLast((message) => message.kind === 'result')?.text.trim()
      const messages = result
        ? history.filter((message) => message.kind !== 'progress' || message.text.trim() !== result)
        : history
      const snapshot = { ...task.snapshot, ...changes, messages, status, finishedAt: Date.now() }
      task.snapshot = snapshot
      this.onUpdate(snapshot)
      return snapshot
    } finally {
      task.complete()
    }
  }

  async terminate(partnerId: string, id: string): Promise<BackgroundTask | undefined> {
    const task = this.active.get(id)
    if (!task || task.snapshot.partnerId !== partnerId || task.snapshot.status === 'terminating')
      return
    const previousStatus = task.snapshot.status
    this.update(id, { status: 'terminating' })
    try {
      await task.abort()
      await task.settled
      return task.snapshot
    } catch (error) {
      if (this.active.get(id) === task) {
        task.snapshot = { ...task.snapshot, status: previousStatus }
        this.onUpdate(task.snapshot)
      }
      throw error
    }
  }

  async terminateScope(partnerId?: string, ownerRunId?: string): Promise<void> {
    const tasks = [...this.active.values()].filter(
      ({ snapshot }) =>
        (!partnerId || snapshot.partnerId === partnerId) &&
        (!ownerRunId || snapshot.ownerRunId === ownerRunId)
    )
    await Promise.all(
      tasks.map(({ snapshot, settled }) =>
        snapshot.status === 'terminating'
          ? settled
          : this.terminate(snapshot.partnerId, snapshot.id)
      )
    )
  }

  clearOutput(partnerId: string): Promise<void> {
    return rm(outputDirectory(partnerId), { recursive: true, force: true })
  }
}
