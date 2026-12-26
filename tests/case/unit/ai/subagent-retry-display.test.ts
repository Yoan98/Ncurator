import { describe, expect, it, vi } from 'vitest'
import { BackgroundTasks } from '../../../../src/main/services/ai/run/BackgroundTasks'
import {
  emitAssistantProcessThought,
  emitToolProcessStarted,
  emitToolProcessCompleted
} from '../../../../src/main/services/ai/events/processEvents'
import type { BackgroundTask } from '../../../../src/shared/workbench/backgroundTasks'
import { createSubagentDispatcher } from '../../../../src/main/services/ai/run/subagents'
import type {
  AiRunDeps,
  AiRunStartPayload,
  AiRunState
} from '../../../../src/main/services/ai/types'
import type { AiRunEvent, SubagentUpdate } from '../../../../src/shared/types'

const createDispatcher = (
  run: (payload: AiRunStartPayload, deps: AiRunDeps) => Promise<AiRunState>
) => {
  const snapshots: BackgroundTask[] = []
  const backgroundTasks = new BackgroundTasks((task) => snapshots.push(task))
  const updates: SubagentUpdate[] = []
  const controller = new AbortController()
  const payload = {
    runId: 'parent-run',
    partnerId: 'partner-1',
    input: '派发审核'
  } as AiRunStartPayload
  const deps = {
    subagentStore: {
      enqueue: () => [
        { agentId: 'agent-1', name: 'rv2', task: '审核视频', status: 'queued' as const }
      ],
      publish: () => undefined
    },
    chatMessageLogStore: {},
    sendEvent: (event: AiRunEvent) => {
      if (event.type === 'subagent_updated') updates.push(event.update)
    },
    isCancelled: () => false,
    abortSignal: controller.signal
  } as unknown as AiRunDeps
  const dispatch = createSubagentDispatcher(
    payload,
    deps,
    {
      backgroundTasks,
      ownerRunId: payload.runId,
      getLlmConfig: async () => ({}),
      checkCancelled: () => {},
      waitForToolReceipt: async () => {}
    } as Parameters<typeof createSubagentDispatcher>[2],
    run
  )
  const start = async (...args: Parameters<typeof dispatch.start>) => {
    const children = await dispatch.start(...args)
    expect(children).toHaveLength(1)
    expect(children[0].status).toBe('queued')
    expect(snapshots[0].startedAt).toBeUndefined()
    await vi.waitFor(() => expect(['completed', 'failed']).toContain(snapshots.at(-1)?.status))
    expect(snapshots.find((task) => task.status === 'running')?.startedAt).toBeTypeOf('number')
  }
  return { dispatch: start, updates, snapshots }
}

describe('ai unit subagent retry display', () => {
  it('coalesces live text, restores it on open and cancels pending updates at finish', async () => {
    vi.useFakeTimers()
    try {
      const save = vi.fn()
      const stream = vi.fn()
      const tasks = new BackgroundTasks(save, stream)
      const task: BackgroundTask = {
        id: 'child',
        partnerId: 'partner',
        runId: 'parent',
        ownerRunId: 'parent',
        kind: 'subagent',
        name: '小画家',
        status: 'running',
        createdAt: 10,
        messages: []
      }
      tasks.register(task, () => {})
      tasks.setStream(task.id, { text: '生成', role: 'thought' })
      tasks.setStream(task.id, { text: '生成草图', role: 'thought' })
      expect(tasks.withStream(task).stream?.text).toBe('生成草图')
      await vi.advanceTimersByTimeAsync(100)
      expect(stream).toHaveBeenCalledTimes(1)
      expect(stream.mock.calls[0][0].stream.text).toBe('生成草图')
      expect(save).toHaveBeenCalledTimes(1)
      tasks.setStream(task.id, { text: '成品', role: 'answer' })
      await tasks.finish(task.id, 'completed')
      await vi.advanceTimersByTimeAsync(100)
      expect(stream).toHaveBeenCalledTimes(1)
      expect(tasks.withStream(task).stream).toBeUndefined()
      expect(save.mock.calls[1][0]).not.toHaveProperty('stream')
    } finally {
      vi.useRealTimers()
    }
  })

  it('retains the public process events and final delivery after cleanup', async () => {
    const { dispatch, snapshots } = createDispatcher(async ({ runId }, { sendEvent }) => {
      sendEvent({
        type: 'assistant_brain_stream_delta',
        runId,
        roundId: 'r',
        text: 'partial',
        createdAt: 1
      })
      emitAssistantProcessThought({ runId, sendEvent, text: '开始检查', createdAt: 2 })
      const tool = { runId, sendEvent, toolName: 'terminal_run', toolCallId: 'c' }
      emitToolProcessStarted({
        ...tool,
        args: { command: 'pwd', content: 'ignored-body' },
        createdAt: 3
      })
      emitToolProcessCompleted({ ...tool, ok: true, completedAt: 4 })
      return {
        status: 'completed',
        finalDeliveryMarkdown: '审核完成',
        finalArtifacts: []
      } as AiRunState
    })
    await dispatch([{ name: 'rv2', instruction: '审核视频' }], 'delegate-3')
    const running = snapshots.find((task) => task.processEvents?.length === 2)!
    expect(running.status).toBe('running')
    const saved = snapshots.at(-1)!
    expect(saved.processEvents).toHaveLength(3)
    expect(JSON.stringify(saved)).not.toContain('ignored-body')
    expect(JSON.stringify(snapshots)).not.toContain('partial')
    expect(saved.processEvents?.map(event => event.type)).toEqual([
      'assistant_process_thought',
      'assistant_process_item_started',
      'assistant_process_item_completed'
    ])
    expect(saved.messages.at(-1)).toMatchObject({ kind: 'result', text: '审核完成' })
  })

  it('publishes retry state while the child model call is retrying and clears it afterwards', async () => {
    const { dispatch, updates } = createDispatcher(async (childPayload, childDeps) => {
      childDeps.sendEvent({
        type: 'assistant_process_group_started',
        runId: childPayload.runId,
        groupId: `${childPayload.runId}:llm-retry`,
        kind: 'retry',
        display: { kind: 'retry', attempt: 2, maxAttempts: 5, message: 'llm_call_timeout' },
        createdAt: Date.now()
      })
      childDeps.sendEvent({
        type: 'assistant_process_group_completed',
        runId: childPayload.runId,
        groupId: `${childPayload.runId}:llm-retry`,
        completedAt: Date.now()
      })
      return {
        status: 'completed',
        finalDeliveryMarkdown: '审核完成',
        finalArtifacts: []
      } as unknown as AiRunState
    })

    await dispatch([{ name: 'rv2', instruction: '审核视频' }], 'delegate-1')

    const retryUpdates = updates.filter((update) => update.retry !== undefined)
    expect(retryUpdates.map((update) => update.retry)).toEqual([
      null,
      { attempt: 2, maxAttempts: 5 },
      null
    ])
    expect(updates.at(-1)?.status).toBe('completed')
    expect(updates.at(-1)?.retry).toBeUndefined()
  })

  it('returns a failed child result after retries are exhausted', async () => {
    const { dispatch, updates } = createDispatcher(
      async () =>
        ({
          status: 'failed',
          error: '模型请求失败',
          failureRawMessage: 'llm_call_timeout'
        }) as unknown as AiRunState
    )

    await dispatch([{ name: 'rv2', instruction: '审核视频' }], 'delegate-2')

    expect(updates.at(-1)?.status).toBe('failed')
    expect(updates.at(-1)?.result).toBe('模型请求失败：llm_call_timeout')
  })
})
