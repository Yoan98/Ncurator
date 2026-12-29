import { textReadCommand } from '../../../../../harness/backend/aiToolHarness'
import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'vitest'
import { createAiServiceTestRunner } from '../../../../../harness/backend/aiServiceHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  buildCompleteTaskDecision,
  buildLoadToolsetsDecision,
  buildToolDecision,
  filterAiRunEventsByType
} from '../testUtils'

describe('ai human mock-llm text backend', () => {
  it('human-text-file-read-write', async () => {
    await runBackendCase({
      caseId: 'human-text-file-read-write',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      description: '验证 human 通过真实 graph 读取、修改并复读普通文本。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const sourcePath = path.join(runtime.workspaceRoot, 'notes.md')
        const filePath = sourcePath
        const scene = path.join(runtime.workspaceRoot, 'motion.json')
        const config = '{\n  "canvas": {"width": 320, "height": 180}\n}\n'
        await fs.writeFile(filePath, '# Status\n\nOwner: TBD\n', 'utf8')
        const runner = await createAiServiceTestRunner(runtime, {
          userInput:
            '把 notes.md 的负责人从 TBD 更新为 Alice，并确认内容。另存一份 motion.json 场景配置。',
          llmScript: {
            'human.brain': [
              {
                output: buildLoadToolsetsDecision({
                  toolsetNames: ['text-file'],
                  summary: '学习文本读写能力'
                })
              },
              {
                output: buildToolDecision({
                  toolName: 'terminal_run',
                  args: { command: textReadCommand(sourcePath) },
                  summary: '读取原文'
                })
              },
              {
                output: buildToolDecision({
                  toolName: 'file_edit',
                  args: {
                    sourcePath,

                    edits: [{ oldText: 'Owner: TBD', newText: 'Owner: Alice' }]
                  },
                  summary: '更新负责人'
                })
              },
              {
                output: buildToolDecision({
                  toolName: 'terminal_run',
                  args: { command: textReadCommand(sourcePath) },
                  summary: '复读确认'
                })
              },
              {
                output: buildToolDecision({
                  toolName: 'file_write',
                  args: { sourcePath: scene, mode: 'create', content: config },
                  summary: '创建场景配置'
                })
              },
              {
                output: buildCompleteTaskDecision({
                  summary: '文本已更新。',
                  deliveryMarkdown: '负责人已更新为 Alice。'
                })
              }
            ]
          }
        })
        const output = await runner.run()
        return {
          output,
          events: runtime.eventCollector.snapshot(),
          preservedJson: (await fs.readFile(scene, 'utf8')) === config,
          content: await fs.readFile(filePath, 'utf8')
        }
      },
      assert: async (result, runtime) => {
        const starts = filterAiRunEventsByType(result.events, 'tool_call_started')
        const fileArtifacts = filterAiRunEventsByType(result.events, 'file_artifact')
        runtime.assertThat(
          result.output.status === 'completed' &&
            starts.filter((event) => event.toolName === 'terminal_run').length === 2 &&
            starts.some((event) => event.toolName === 'file_edit') &&
            result.preservedJson &&
            result.content.includes('Owner: Alice') &&
            !result.content.includes('Owner: TBD') &&
            fileArtifacts.some((event) => event.capability === 'text_file'),
          {
            name: 'human-text-production-chain',
            message: 'human 应真实完成文本读取、修改、复读和文件交付。',
            data: { starts, content: result.content, fileArtifacts }
          }
        )
      }
    })
  })
})
