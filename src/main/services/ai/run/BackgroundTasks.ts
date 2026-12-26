import { appendFile, mkdir, open, rm } from 'node:fs/promises'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { getPartnerToolResultDir } from '../../assets/WorkspaceAssetService'
import {
  isBackgroundTaskActive,
  type BackgroundOutputPage,
  type BackgroundTask
} from '../../../../shared/workbench/backgroundTasks'

export type FileChangeOwner = Pick<BackgroundTask, 'partnerId' | 'ownerRunId'>

type DocumentWriter = FileChangeOwner & { settled: Promise<void> }

const MAX_SUBAGENTS_PER_PARTNER = 3
type SubagentQueue = { occupied: number; waiting: Set<() => void> }

type ActiveTask = {
  snapshot: BackgroundTask
  abort: () => Promise<void> | void
  interrupt?: () => Promise<void>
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
  private readonly subagentQueues = new Map<string, SubagentQueue>()
  private readonly writers = new Set<DocumentWriter>()
  constructor(
    private readonly onUpdate: (task: BackgroundTask) => void = () => {},
    private readonly onStream?: (task: BackgroundTask) => void,
    private readonly onWriterFinished?: (owner: FileChangeOwner) => void
  ) {}

  // Shared by every dispatch and continuation, including children whose parent has finished.
  async acquireSubagentSlot(partnerId: string, signal: AbortSignal): Promise<(() => void) | undefined> {
    if (signal.aborted) return
    let queue = this.subagentQueues.get(partnerId)
    if (!queue) {
      queue = { occupied: 0, waiting: new Set() }
      this.subagentQueues.set(partnerId, queue)
    }
    if (queue.occupied < MAX_SUBAGENTS_PER_PARTNER) {
      queue.occupied++
    } else {
      const { promise, resolve } = Promise.withResolvers<boolean>()
      const grant = () => resolve(true)
      const cancel = () => {
        if (queue.waiting.delete(grant)) resolve(false)
      }
      queue.waiting.add(grant)
      signal.addEventListener('abort', cancel, { once: true })
      const admitted = await promise
      signal.removeEventListener('abort', cancel)
      if (!admitted) return
    }
    let released = false
    return () => {
      if (released) return
      released = true
      // Transfer ownership before waking the next waiter so new arrivals cannot bypass it.
      const next = queue.waiting.values().next().value
      if (next) {
        queue.waiting.delete(next)
        next()
      } else if (--queue.occupied === 0) {
        this.subagentQueues.delete(partnerId)
      }
    }
  }

  // A shell can run several scripts or outlive them. Only the interval from the
  // SDK handshake through the last in-flight write participates in file review.
  documentScope(partnerId: string, ownerRunId: string) {
    let sealed = false
    return {
      seal: () => { sealed = true },
      start: () => {
        if (sealed) throw new Error('RUN_CLOSED')
        const { promise, resolve } = Promise.withResolvers<void>()
        const writer = { partnerId, ownerRunId, settled: promise }
        this.writers.add(writer)
        return () => {
          if (!this.writers.delete(writer)) return
          resolve()
          this.onWriterFinished?.({ partnerId, ownerRunId })
        }
      }
    }
  }

  async waitForWriters(partnerId?: string, ownerRunId?: string): Promise<void> {
    await Promise.all([...this.writers]
      .filter(writer => (!partnerId || writer.partnerId === partnerId) &&
        (!ownerRunId || writer.ownerRunId === ownerRunId))
      .map(writer => writer.settled))
  }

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

  register(
    snapshot: BackgroundTask,
    abort: ActiveTask['abort'],
    interrupt?: ActiveTask['interrupt']
  ): void {
    let complete = () => {}
    const settled = new Promise<void>((resolve) => {
      complete = resolve
    })
    this.active.set(snapshot.id, { snapshot, abort, interrupt, complete, settled })
    this.onUpdate(snapshot)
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

  fileChangeOwners(): Set<string> {
    const owners = new Set([...this.writers].map(writer => writer.ownerRunId))
    for (const { snapshot } of this.active.values()) {
      if (snapshot.kind !== 'terminal') owners.add(snapshot.ownerRunId)
    }
    return owners
  }

  activeTaskCounts(partnerId: string): { terminal: number; subagent: number } {
    const counts = { terminal: 0, subagent: 0 }
    for (const { snapshot } of this.active.values()) {
      if (snapshot.partnerId !== partnerId || !isBackgroundTaskActive(snapshot.status)) continue
      if (snapshot.kind === 'terminal') counts.terminal++
      else if (snapshot.kind === 'subagent') counts.subagent++
    }
    return counts
  }

  hasWorkFromRun(runId: string): boolean {
    return [...this.active.values()].some(({ snapshot }) => snapshot.runId === runId)
  }

  hasRunningTask(): boolean {
    for (const { snapshot } of this.active.values()) {
      if (snapshot.status === 'running') return true
    }
    return false
  }

  hasWork(partnerId: string, ownerRunId?: string, includeTerminals = true): boolean {
    for (const writer of this.writers) {
      if (writer.partnerId === partnerId && (!ownerRunId || writer.ownerRunId === ownerRunId)) return true
    }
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
    status: 'completed' | 'failed' | 'cancelled' | 'interrupted',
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

  async interrupt(partnerId: string, id: string): Promise<boolean> {
    const task = this.active.get(id)
    if (
      !task?.interrupt ||
      task.snapshot.partnerId !== partnerId ||
      task.snapshot.status !== 'running' ||
      task.snapshot.kind !== 'terminal' ||
      !task.snapshot.tty
    )
      return false
    await task.interrupt()
    return true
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
    await this.waitForWriters(partnerId, ownerRunId)
  }

  clearOutput(partnerId: string): Promise<void> {
    return rm(outputDirectory(partnerId), { recursive: true, force: true })
  }
}
