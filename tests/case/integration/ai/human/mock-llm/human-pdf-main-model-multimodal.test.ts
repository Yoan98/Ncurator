import { describe, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { AIMessage, type BaseMessage } from '@langchain/core/messages'
import {
  FREE_MODEL_CATALOG_CACHE_VERSION,
  toFreeModelConfigId,
  type FreeModelCatalogEntry
} from '../../../../../../src/shared/freeModels'
import { projectMessageLogRecords } from '../../../../../../src/main/services/ai/human/memory/transcript'
import { messagesFromLogEntries } from '../../../../../../src/main/services/ai/human/memory/conversationLogMessages'
import { projectMessagesForMainModel } from '../../../../../../src/main/services/ai/human/memory/multimodal'
import { seedFreeModelToken } from '../../../../../../src/main/services/officialApi/freeModelToken'
import { getAppRuntime, serviceApiUrl } from '../../../../../../src/main/services/app/AppRuntime'
import { createHumanTestRunner } from '../../../../../harness/backend/humanHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  buildSelectedPdfFixtureReference,
  PDF_READING_FIXTURE_PATH
} from '../../../../../harness/backend/aiLiveTestData'
import { buildCompleteTaskDecision, buildToolDecision, filterAiRunEventsByType } from '../testUtils'

describe('ai human mock-llm backend', () => {
  it('human-read-image-free-model-without-vision-tag', async () => {
    await runBackendCase({
      caseId: 'human-read-image-free-model-without-vision-tag',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      description: '验证免费目录没有视觉标识时，图片仍会传给当前主模型。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const originalUserDataPath = process.env.NCURATOR_USER_DATA_PATH
        const userDataPath = path.join(runtime.workspaceRoot, 'user-data')
        const imagePath = path.join(runtime.workspaceRoot, 'source.png')
        const imageBytes = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          'base64'
        )
        const executionId = '9007199254740993'
        const entry: FreeModelCatalogEntry = {
          id: executionId,
          executionId,
          providerKind: 'openai-compatible',
          modelName: executionId,
          label: 'Test text only',
          description: '',
          capabilities: ['text'],
          iconUrl: 'https://example.test/icon.png',
          baseUrl: serviceApiUrl('/api/v2/free'),
          apiKey: ''
        }
        const token = `test.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 5400 })).toString('base64url')}.signature`
        seedFreeModelToken(token, new URL(entry.baseUrl).origin)
        await fs.mkdir(userDataPath, { recursive: true })
        await fs.writeFile(imagePath, imageBytes)
        const { locale } = getAppRuntime()
        await fs.writeFile(
          path.join(userDataPath, `${locale}-free-models-catalog.json`),
          JSON.stringify({
            schemaVersion: FREE_MODEL_CATALOG_CACHE_VERSION,
            fetchedAt: Date.now(),
            updatedAt: null,
            models: [entry]
          })
        )
        process.env.NCURATOR_USER_DATA_PATH = userDataPath
        try {
          let followupMessages: BaseMessage[] = []
          const runner = createHumanTestRunner(runtime, {
            mainModel: { configId: toFreeModelConfigId(entry.id), modelName: entry.modelName },
            chatToolsWrapper: (chatTools) => async (request) => {
              if (request.messages.some((message) => message.getType() === 'tool')) {
                followupMessages = request.messages
              }
              return chatTools(request)
            },
            structuredOutputScript: {
              'human.brain': [
                {
                  output: {
                    nextAction: {
                      action: 'hand',
                      calls: [{ toolName: 'read_image', args: { paths: [imagePath] } }]
                    }
                  }
                },
                {
                  output: buildCompleteTaskDecision({
                    summary: '已读取图片并完成。',
                    deliveryMarkdown: '已读取图片。'
                  })
                }
              ]
            }
          })
          const output = await runner.run({
            taskId: runtime.taskId,
            userInput: `读取图片 ${imagePath}。`
          })
          const records = await runner.ctx.loadMessageLog()
          const toolEntry = records.find((record) => record.entry.kind === 'tool')?.entry
          return {
            output,
            events: runtime.eventCollector.snapshot(),
            toolEntry,
            imageBlockCount: followupMessages.reduce(
              (count, message) =>
                count +
                (Array.isArray(message.content)
                  ? message.content.filter((block) => block.type === 'image_url').length
                  : 0),
              0
            ),
            hasEffectiveImages: projectMessageLogRecords(records).messages.some(
              ({ content }) => Array.isArray(content) && content.some((block) => block.type === 'image_url')
            ),
            sourceUnchanged: (await fs.readFile(imagePath)).equals(imageBytes)
          }
        } finally {
          if (originalUserDataPath === undefined) delete process.env.NCURATOR_USER_DATA_PATH
          else process.env.NCURATOR_USER_DATA_PATH = originalUserDataPath
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.output.status === 'completed' &&
            result.toolEntry?.kind === 'tool' &&
            result.toolEntry.toolName === 'read_image' &&
            result.toolEntry.ok &&
            result.toolEntry.images?.length === 1 &&
            result.imageBlockCount === 1 &&
            result.hasEffectiveImages &&
            result.sourceUnchanged &&
            !result.events.some((event) => event.type === 'run_failed'),
          {
            name: 'read-image-ignores-missing-vision-tag',
            message: '免费目录无视觉标识时，真实读图结果仍进入模型请求和有效历史。',
            data: {
              status: result.output.status,
              toolFailed: result.toolEntry?.kind === 'tool' && !result.toolEntry.ok,
              imageBlockCount: result.imageBlockCount,
              hasEffectiveImages: result.hasEffectiveImages,
              sourceUnchanged: result.sourceUnchanged
            }
          }
        )
      }
    })
  }, 30_000)

  it('human-pdf-read-image-collaboration', async () => {
    await runBackendCase({
      caseId: 'human-pdf-read-image-collaboration',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      description: '验证 PDF 页面图片路径可以通过 read_image 加入主模型上下文。',
      fixtures: [PDF_READING_FIXTURE_PATH],
      runMode: 'single',
      execute: async (runtime) => {
        const reference = buildSelectedPdfFixtureReference(runtime)
        let pageImagePath = ''
        let imageBatchMessages: BaseMessage[] = []
        const runner = createHumanTestRunner(runtime, {
          selectedReferences: [reference],
          executionPermission: 'full_access',
          chatToolsWrapper: (chatTools) => async (request) => {
            if (request.caller === 'human.brain') {
              const index = request.messages.findIndex(
                (message) =>
                  AIMessage.isInstance(message) &&
                  message.tool_calls?.length === 3 &&
                  message.tool_calls[0]?.name === 'read_image'
              )
              if (index >= 0) imageBatchMessages = request.messages.slice(index)
            }
            return chatTools(request)
          },
          structuredOutputScript: {
            'human.brain': [
              {
                output: buildToolDecision({
                  toolName: 'terminal_run',
                  summary: '读取正文并渲染第九页',
                  args: {
                    workdir: runtime.workspaceRoot,
                    maxWaitSeconds: 30,
                    command: `ncurator-pdf run -e "import {PDF} from '@ncurator/pdf';const d=await PDF.open(process.argv[2]);const image=await d.pages.get(9).render();console.log('PREVIEW='+image.path+'::',(await d.pages.get(1).text()).slice(0,80));await d.close()" -- "${reference.absolutePath}"`
                  }
                })
              },
              (call) => {
                pageImagePath = call.user.match(/PREVIEW=([^\n]+?\.png)::/)?.[1] || ''
                if (!pageImagePath) throw Error('missing page image: ' + call.user.slice(-900))
                return {
                  thought: { next: '使用上一轮返回的页面图片路径读取图片。' },
                  nextAction: {
                    action: 'hand',
                    calls: [
                      { toolName: 'read_image', args: { paths: [pageImagePath] } },
                      { toolName: 'load_toolset', args: { toolsetNames: ['skill-management'] } },
                      { toolName: 'read_image', args: { paths: [pageImagePath] } }
                    ]
                  }
                }
              },
              {
                output: buildCompleteTaskDecision({
                  summary: 'PDF 文本和页面图片都已读取。',
                  deliveryMarkdown: '训练闭环和过度拟合页面已结合读取。'
                })
              }
            ]
          }
        })
        const output = await runner.run({
          taskId: runtime.taskId,
          userInput: '结合第1页文字和第9页图形说明训练闭环与过度拟合。'
        })
        const records = await runner.ctx.loadMessageLog()
        const batchIndex = records.findIndex(
          (record) =>
            record.entry.kind === 'assistant' &&
            record.entry.toolCalls.length === 3 &&
            record.entry.toolCalls[0]?.name === 'read_image'
        )
        const batchEntries = records
          .slice(batchIndex)
          .filter((record) => record.entry.kind !== 'annotation')
          .slice(0, 4)
          .map((record) => record.entry)
        const rebuilt = await projectMessagesForMainModel(messagesFromLogEntries(batchEntries))
        return {
          output,
          events: runtime.eventCollector.snapshot(),
          pageImagePath,
          imageBatchRoles: imageBatchMessages.map((message) => message.getType()),
          cacheMatchesLog:
            JSON.stringify(imageBatchMessages.map((message) => message.toDict())) ===
            JSON.stringify(rebuilt.map((message) => message.toDict()))
        }
      },
      assert: async (result, runtime) => {
        const starts = filterAiRunEventsByType(result.events, 'tool_call_started')
        const toolResults = filterAiRunEventsByType(result.events, 'tool_call_result')

        runtime.assertThat(
          result.output.status === 'completed' &&
            result.cacheMatchesLog &&
            result.imageBatchRoles.join(',') === 'ai,tool,tool,tool,human' &&
            starts.some((event) => event.toolName === 'terminal_run') &&
            starts.some((event) => event.toolName === 'read_image') &&
            toolResults.some(
              (event) => event.toolName === 'read_image' && event.result?.ok === true
            ) &&
            starts.findIndex((event) => event.toolName === 'terminal_run') <
              starts.findIndex((event) => event.toolName === 'read_image'),
          {
            name: 'pdf-page-image-is-added-through-read-image',
            message: 'PDF 页面图片应通过 read_image 加入同一个主模型请求。',
            data: {
              toolNames: starts.map((event) => event.toolName),
              pageImagePath: result.pageImagePath
            }
          }
        )
      }
    })
  }, 30_000)
})
