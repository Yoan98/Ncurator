import { describe, expect, it } from 'vitest'
import { buildModelToolResultDelivery } from '../../../../../src/main/services/ai/human/shared/modelToolResult'
import {
  buildKbCapabilityTools,
  KB_INDEXING_IN_PROGRESS_ERROR
} from '../../../../../src/main/services/ai/human/tools/kb/retrievalTools'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'

const queries = [
  { toolName: 'kb_search', args: { queryText: '合同' } },
  { toolName: 'kb_list_documents', args: {} }
] as const

describe('knowledge foundation', () => {
  it('kb-indexing-blocks-search', async () => {
    await runBackendCase({
      caseId: 'kb-indexing-blocks-search',
      harnessMode: 'tool-real',
      domain: 'knowledge',
      suite: 'foundation',
      description: 'prepare 索引进行中时 kb_search / kb_list_documents 失败并投递模型可读错误。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const now = Date.now()
        await runtime.storageService.workspace.saveWorkspace({
          id: 'kb-indexing-blocks-search',
          root_path: runtime.workspaceRoot,
          created_at: now,
          updated_at: now
        })
        await runtime.storageService.workspaceIndexJob.saveJob({
          id: 'kb-indexing-running-prepare',
          workspace_id: 'kb-indexing-blocks-search',
          source_kind: 'file',
          action: 'prepare',
          status: 'running',
          phase: 'index',
          step_index: 1,
          step_total: 1,
          total_count: 1,
          processed_count: 0,
          failed_count: 0,
          target_ids: [],
          started_at: now,
          updated_at: now
        })
        const ctx = runtime.createAiRunContext()

        const jobStore = runtime.storageService.workspaceIndexJob
        const baseJob = await jobStore.getJobById('kb-indexing-running-prepare')
        if (!baseJob) throw new Error('missing prepare job')
        const tools = buildKbCapabilityTools({ ctx, runId: ctx.runId })
        const invoke = ({ toolName, args }: (typeof queries)[number]) => {
          const tool = tools.find((item) => item.name === toolName)
          if (!tool) throw new Error('missing ' + toolName)
          return tool.invoke(args)
        }

        const deliveries: Array<{
          source_kind: 'file' | 'web'
          toolName: (typeof queries)[number]['toolName']
          error: string
          ok: boolean
          content: string
        }> = []
        for (const source_kind of ['file', 'web'] as const) {
          await jobStore.saveJob({ ...baseJob, source_kind })
          for (const query of queries) {
            const error = await invoke(query).then(
              () => '',
              (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))
            )
            expect(error).toBe(KB_INDEXING_IN_PROGRESS_ERROR)
            const { toolName, args } = query
            const delivery = await buildModelToolResultDelivery({
              ctx,
              toolCallId: 'call-' + source_kind + '-' + toolName,
              args,
              result: { toolName, ok: false, data: { error } }
            })
            deliveries.push({
              source_kind,
              toolName,
              error,
              ok: delivery.ok,
              content: delivery.content
            })
          }
        }
        await runtime.prepareEmbeddingModel()
        for (const source_kind of ['file', 'web'] as const) {
          for (const action of ['scan', 'prepare'] as const) {
            for (const status of ['running', 'succeeded', 'failed', 'cancelled'] as const) {
              if (action === 'prepare' && status === 'running') continue
              await jobStore.saveJob({ ...baseJob, source_kind, action, status })
              for (const query of queries) {
                expect(
                  await invoke(query),
                  [source_kind, action, status, query.toolName].join('/')
                ).toEqual({ items: [], total: 0 })
              }
            }
          }
        }
        return { deliveries }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.deliveries.length === 4 &&
            result.deliveries.every((item) => item.error === KB_INDEXING_IN_PROGRESS_ERROR),
          {
            name: 'kb-tools-fail-while-indexing',
            message: '文件和网页更新时阻止搜索和列表，检查更新和任务结束时均可用。',
            data: result
          }
        )
        runtime.assertThat(
          result.deliveries.every(
            (item) =>
              item.ok === false &&
              item.content.startsWith(item.error) &&
              item.content.includes('请勿再次调用知识库工具')
          ),
          {
            name: 'indexing-error-is-model-facing',
            message: '索引中错误应保留实际错误原因及停止继续调用 KB 的指引。',
            data: result.deliveries
          }
        )
      }
    })
  })
})
