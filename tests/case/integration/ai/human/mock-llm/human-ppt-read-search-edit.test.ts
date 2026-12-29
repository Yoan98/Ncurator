import fs from 'node:fs/promises'
import path from 'node:path'
import { getSlides, getSlideText, loadPresentation } from '@office-kit/pptx'
import { describe, it } from 'vitest'
import { AIMessage, ToolMessage } from '@langchain/core/messages'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { createHumanTestRunner } from '../../../../../harness/backend/humanHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { buildCompleteTaskDecision, buildToolDecision, filterAiRunEventsByType } from '../testUtils'

describe('ai human mock-llm ppt backend', () => {
  it('human-ppt-read-search-edit', async () => {
    await runBackendCase({
      caseId: 'human-ppt-read-search-edit',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      description: '验证 human 对已有 PPT 读取、搜索、局部编辑并复读。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const step = (command: string) => ({
          output: buildToolDecision({
            toolName: 'terminal_run',
            args: { command, workdir: runtime.workspaceRoot, maxWaitSeconds: 30 },
            summary: '处理演示文稿'
          })
        })
        const sourcePath = path.join(runtime.workspaceRoot, 'existing-review.pptx')
        const seed = runtime.createAiRunContext({ runId: runtime.runId + '-seed' })
        await runDocumentScript(
          seed,
          runtime.workspaceRoot,
          `
          import { Presentation } from '@ncurator/ppt'
          const deck=Presentation.create(), slide=deck.slides.add()
          slide.addTextBox('季度复盘',{x:70,y:50,width:820,height:55})
          slide.addTextBox('负责人：TBD',{x:80,y:150,width:800,height:60})
          await deck.saveAs('existing-review.pptx')
        `
        )
        await seed.finalizeRunFileChanges()
        let readToolContent = ''
        const runner = createHumanTestRunner(runtime, {
          executionPermission: 'full_access',
          chatToolsWrapper: (realChat) => async (request) => {
            if (request.caller === 'human.brain') {
              const readIds = new Set(
                request.messages.flatMap((message) =>
                  message instanceof AIMessage
                    ? (message.tool_calls || [])
                        .filter((call) => call.name === 'terminal_run')
                        .map((call) => call.id)
                    : []
                )
              )
              readToolContent =
                request.messages
                  .filter(
                    (message) => message instanceof ToolMessage && readIds.has(message.tool_call_id)
                  )
                  .map((message) => String(message.content))
                  .join('\n') || readToolContent
            }
            return realChat(request)
          },
          structuredOutputScript: {
            'human.brain': [
              step(
                `ncurator-ppt run -e "import {Presentation} from '@ncurator/ppt';const d=await Presentation.open('existing-review.pptx');const b=d.slides.get(1).textBoxes.find(b=>b.text.includes('负责人'));console.log(b.text);b.text='负责人：Alice';await d.save()"`
              ),
              step(
                `ncurator-ppt run -e "import {Presentation} from '@ncurator/ppt';const d=await Presentation.open('existing-review.pptx');console.log(d.slides.get(1).textBoxes.map(b=>b.text))"`
              ),
              {
                output: buildCompleteTaskDecision({
                  summary: 'PPT 已更新并确认。',
                  deliveryMarkdown: '负责人已更新为 Alice。'
                })
              }
            ]
          }
        })
        const output = await runner.run({
          taskId: runtime.taskId,
          userInput: '把已有季度复盘 PPT 的负责人改成 Alice，并确认。'
        })
        const presentation = await loadPresentation(new Uint8Array(await fs.readFile(sourcePath)))
        return {
          output,
          readToolContent,
          events: runtime.eventCollector.snapshot(),
          texts: getSlides(presentation).map((slide) => getSlideText(slide))
        }
      },
      assert: async (result, runtime) => {
        const starts = filterAiRunEventsByType(result.events, 'tool_call_started')
        runtime.assertThat(
          result.output.status === 'completed' &&
            starts.filter((event) => event.toolName === 'terminal_run').length === 2 &&
            result.readToolContent.includes('负责人：TBD') &&
            result.readToolContent.includes('负责人：Alice') &&
            result.texts.some((text) => text.includes('负责人：Alice')) &&
            !result.texts.some((text) => text.includes('负责人：TBD')) &&
            result.output.artifacts.some(
              (artifact) => artifact.kind === 'file' && artifact.capability === 'ppt'
            ),
          {
            name: 'human-ppt-read-search-edit-chain',
            message: 'human 应对已有 PPT 完成读取、搜索、局部编辑、复读和交付。',
            data: result
          }
        )
      }
    })
  })
})
