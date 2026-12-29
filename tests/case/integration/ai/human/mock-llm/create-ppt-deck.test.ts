import fs from 'node:fs/promises'
import path from 'node:path'
import { getSlides, getSlideText, loadPresentation } from '@office-kit/pptx'
import { describe, it } from 'vitest'
import { createAiServiceTestRunner } from '../../../../../harness/backend/aiServiceHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { buildCompleteTaskDecision, buildToolDecision, filterAiRunEventsByType } from '../testUtils'

describe('ai human mock-llm backend', () => {
  it('create-ppt-deck', async () => {
    await runBackendCase({
      caseId: 'create-ppt-deck',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      description: '验证 human 学习 PPT 读写技能、按元素规格创建并读回 PPT，最终只交付一次文件。',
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
        const sourcePath = path.join(runtime.workspaceRoot, 'mock-quarterly-review.pptx')
        const runner = await createAiServiceTestRunner(runtime, {
          userInput: '创建两页季度业务复盘 PPT，并确认最终页面数量。',
          llmScript: {
            'human.brain': [
              step(
                `ncurator-ppt run -e "import {Presentation} from '@ncurator/ppt';const deck=Presentation.create(),slide=deck.slides.add();slide.addTextBox('季度业务复盘',{x:85,y:68,width:790,height:60}).fontSize=36;slide.addTextBox('增长引擎与下一步行动',{x:85,y:210,width:790,height:60});await deck.saveAs('mock-quarterly-review.pptx')"`
              ),
              step(
                `ncurator-ppt run -e "import {Presentation} from '@ncurator/ppt';const deck=await Presentation.open('mock-quarterly-review.pptx');deck.slides.add().addTextBox('下一步行动',{x:70,y:50,width:820,height:55});await deck.save()"`
              ),
              step('ncurator-ppt inspect mock-quarterly-review.pptx'),
              {
                output: buildCompleteTaskDecision({
                  summary: 'PPT 已创建并检查。',
                  deliveryMarkdown: '已创建两页季度业务复盘 PPT。'
                })
              }
            ]
          }
        })

        const output = await runner.run()
        const presentation = await loadPresentation(new Uint8Array(await fs.readFile(sourcePath)))

        return {
          output,
          events: runtime.eventCollector.snapshot(),
          texts: getSlides(presentation).map((slide) => getSlideText(slide))
        }
      },
      assert: async (result, runtime) => {
        const startedTools = filterAiRunEventsByType(result.events, 'tool_call_started')
        const pptArtifacts = result.output.finalArtifacts.filter(
          (artifact) => artifact.kind === 'file' && artifact.capability === 'ppt'
        )
        const fileEvents = filterAiRunEventsByType(result.events, 'file_artifact').filter(
          (event) => event.capability === 'ppt'
        )

        runtime.assertThat(
          result.output.status === 'completed' &&
            startedTools.filter((event) => event.toolName === 'terminal_run').length === 3 &&
            pptArtifacts.length === 1 &&
            Boolean(pptArtifacts[0]!.applyId) &&
            fileEvents.length === 1 &&
            result.texts.length === 2 &&
            result.texts.some((text) => text.includes('增长引擎')) &&
            result.texts.some((text) => text.includes('下一步行动')),
          {
            name: 'human-ppt-multiple-saves-one-review',
            message:
              'human 应通过 ncurator-ppt 创建页面并回读，并在 run 结束时只交付一个 PPT 文件记录。',
            data: {
              tools: startedTools.map((event) => event.toolName),
              pptArtifacts,
              fileEvents,
              texts: result.texts
            }
          }
        )
      }
    })
  })
})
