import { assertRunFileReviews } from '../../../../harness/backend/fileReviewAssertions'
import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'vitest'
import type { ChatMessageLogRecord } from '../../../../../src/shared/types'
import { getSlides, getSlideText, loadPresentation } from '@office-kit/pptx'
import * as mammoth from 'mammoth'
import ExcelJS from 'exceljs'
import {
  DOCX_READING_FIXTURE_PATHS,
  PDF_READING_FIXTURE_PATH,
  SHARED_WORKSPACE_FIXTURE_PATH
} from '../../../../harness/backend/aiLiveTestData'
import { createAiServiceTestRunner } from '../../../../harness/backend/aiServiceHarness'
import { loadLiveLlmConfigFromEnv } from '../../../../harness/backend/llmConfig'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'
import {
  collectContinuationPrefixCacheReuse,
  continuationPrefixCacheAssertionData
} from '../../../../harness/core/continuation-prefix-cache'
import { runWithStructuredOutputRetry } from '../testUtils'
const PARTNER_ID = 'live-document-continuation'
const PPT_FIXTURE_PATH = `${SHARED_WORKSPACE_FIXTURE_PATH}/品牌策略提案.pptx` as const
const EXCEL_FIXTURE_PATH = `${SHARED_WORKSPACE_FIXTURE_PATH}/经营周报.xlsx` as const
const DOCX_NAME = '深度学习.docx'
const PDF_NAME = '深度学习.pdf'
const PPT_NAME = '品牌策略提案.pptx'
const EXCEL_NAME = '经营周报.xlsx'
const MEMO_NAME = '技能盘点备忘.docx'

const RUN1_USER_INPUT = [
  '我想先把几份资料的关键信息摸清楚，请严格按顺序处理，完成一步再做下一步：',
  `1）先打开《学习笔记/${DOCX_NAME}》，用一两句话说明里面关于过拟合/过度拟合的要点；`,
  `2）再打开《学习笔记/${PDF_NAME}》，补充一条和训练/拟合相关的要点；`,
  `3）再打开《${PPT_NAME}》，记下 KPI 页里一个关键数字（例如 85%）；`,
  `4）最后看一眼《${EXCEL_NAME}》有哪些工作表名称。`,
  '不要修改这些源文件，最后给我一份很短的口头汇总即可。'
].join('')

const RUN2_USER_INPUT = [
  `请继续：新建一份 Word 备忘《${MEMO_NAME}》，把刚才汇总的要点写进去；`,
  `另外在《${PPT_NAME}》末尾加一页极简附录页（标题写成「技能盘点附录」即可）。`,
  '再新建 Excel《技能盘点索引.xlsx》，用「资料」「用途」两列列出刚才的四份资料。',
  `源课件《学习笔记/${DOCX_NAME}》《学习笔记/${PDF_NAME}》和《${EXCEL_NAME}》不要改。`
].join('')

const RUN3_USER_INPUT = [
  `请再打开《学习笔记/${DOCX_NAME}》，核对《${MEMO_NAME}》里关于过拟合的表述是否和课件一致；`,
  '如有出入，以课件为准改备忘，并在最终答复里说明你核对过。'
].join('')

const readLatestLoadedToolsetIds = (records: ChatMessageLogRecord[]): string[] => {
  let loadedToolsetIds: string[] = []
  for (const record of records) {
    const entry = record.entry
    if (entry.kind === 'annotation' && entry.eventType === 'toolset_state_updated') {
      loadedToolsetIds = [...entry.payload.loadedToolsetIds]
    }
  }
  return loadedToolsetIds
}

describe('ai human live backend', () => {
  it('human-document-continuation-live', async () => {
    await runWithStructuredOutputRetry(async () => {
      await runBackendCase({
        caseId: 'human-document-continuation-live',
        harnessMode: 'live',
        domain: 'ai',
        suite: 'human',
        groups: ['live'],
        description: '同一伙伴三轮使用文档引擎，检查文件、工具预算和前缀缓存。',
        fixtures: [
          DOCX_READING_FIXTURE_PATHS[0],
          PDF_READING_FIXTURE_PATH,
          PPT_FIXTURE_PATH,
          EXCEL_FIXTURE_PATH
        ],
        runMode: 'single',
        runtimeModelName: loadLiveLlmConfigFromEnv().model_name,
        execute: async (runtime) => {
          await runtime.seedLlmConfig(loadLiveLlmConfigFromEnv())
          const runnerOptions = { partnerId: PARTNER_ID }

          const sources = [
            DOCX_READING_FIXTURE_PATHS[0],
            PDF_READING_FIXTURE_PATH,
            EXCEL_FIXTURE_PATH,
            PPT_FIXTURE_PATH
          ]
          const read = () =>
            Promise.all(sources.map((f) => fs.readFile(runtime.getFixtureWorkspacePath(f))))
          const initial = await read()
          const run1Output = await (
            await createAiServiceTestRunner(runtime, {
              ...runnerOptions,
              userInput: RUN1_USER_INPUT,
              runId: `${runtime.runId}-run-1`
            })
          ).run()
          await assertRunFileReviews(runtime, run1Output)
          const run1Events = runtime.eventCollector.snapshot()
          const run1LlmIo = await runtime.eventCollector.snapshotLlmIo()
          const toolsetsAfterRun1 = readLatestLoadedToolsetIds(
            await runtime.storageService.chatMessageLog.list(PARTNER_ID)
          )
          const readOnly = (await read()).every((bytes, i) => bytes.equals(initial[i]))
          const run2Output = await (
            await createAiServiceTestRunner(runtime, {
              ...runnerOptions,
              userInput: RUN2_USER_INPUT,
              runId: `${runtime.runId}-run-2`
            })
          ).run()
          await assertRunFileReviews(runtime, run2Output)
          const afterRun2Events = runtime.eventCollector.snapshot()
          const afterRun2LlmIo = await runtime.eventCollector.snapshotLlmIo()
          const run2Events = afterRun2Events.slice(run1Events.length)
          const run2LlmIo = afterRun2LlmIo.filter(
            (record) => record.runId === `${runtime.runId}-run-2`
          )
          const toolsetsAfterRun2 = readLatestLoadedToolsetIds(
            await runtime.storageService.chatMessageLog.list(PARTNER_ID)
          )
          const run2PrefixCache = collectContinuationPrefixCacheReuse({
            previousRunId: `${runtime.runId}-run-1`,
            nextRunId: `${runtime.runId}-run-2`,
            previousLlmIo: run1LlmIo,
            nextLlmIo: run2LlmIo
          })
          const run3Output = await (
            await createAiServiceTestRunner(runtime, {
              ...runnerOptions,
              userInput: RUN3_USER_INPUT,
              runId: `${runtime.runId}-run-3`
            })
          ).run()
          await assertRunFileReviews(runtime, run3Output)
          const allEvents = runtime.eventCollector.snapshot()
          const allLlmIo = await runtime.eventCollector.snapshotLlmIo()
          const run3Events = allEvents.slice(afterRun2Events.length)
          const run3LlmIo = allLlmIo.filter((record) => record.runId === `${runtime.runId}-run-3`)
          const toolsetsAfterRun3 = readLatestLoadedToolsetIds(
            await runtime.storageService.chatMessageLog.list(PARTNER_ID)
          )

          const final = await read()
          const ppt = getSlides(await loadPresentation(new Uint8Array(final[3])))
          const before = getSlides(await loadPresentation(new Uint8Array(initial[3])))
          const file = (name: string) => path.join(runtime.workspaceRoot, name)
          const memo = await mammoth.extractRawText({ path: file(MEMO_NAME) })
          const book = new ExcelJS.Workbook()
          await book.xlsx.readFile(file('技能盘点索引.xlsx'))
          const grid: string[] = []
          for (const sheet of book.worksheets)
            sheet.eachRow((row) => row.eachCell((c) => grid.push(c.text)))
          return {
            run1Output,
            run2Output,
            run3Output,
            toolsetsAfterRun1,
            toolsetsAfterRun2,
            toolsetsAfterRun3,
            run1Events,
            run2Events,
            run3Events,
            run2PrefixCache,
            run3PrefixCache: collectContinuationPrefixCacheReuse({
              previousRunId: `${runtime.runId}-run-2`,
              nextRunId: `${runtime.runId}-run-3`,
              previousLlmIo: run2LlmIo,
              nextLlmIo: run3LlmIo
            }),
            readOnly,
            originalsUnchanged: final.slice(0, 3).every((bytes, i) => bytes.equals(initial[i])),
            appendix:
              ppt.length === before.length + 1 &&
              getSlideText(ppt[ppt.length - 1]).includes('技能盘点附录'),
            memo: /过度?拟合/.test(memo.value),
            index: grid.includes('资料') && grid.includes('用途') && grid.length >= 10
          }
        },
        assert: async (result, runtime) => {
          const groups = [
            result.toolsetsAfterRun1,
            result.toolsetsAfterRun2,
            result.toolsetsAfterRun3
          ]
          runtime.assertThat(
            result.run1Output.status === 'completed' &&
              result.run2Output.status === 'completed' &&
              result.run3Output.status === 'completed' &&
              groups.every((group) => group.length === 0) &&
              result.readOnly &&
              result.originalsUnchanged &&
              result.memo &&
              result.index &&
              result.appendix &&
              ['docx', 'ppt', 'excel'].every((capability) =>
                result.run2Output.finalArtifacts.some(
                  (file) => file.capability === capability && file.applyId
                )
              ),
            {
              name: 'document-multi-run-continuation',
              message:
                '三轮引擎任务应完成阅读、三份文件交付和复核，保留其余原件且不占外部工具组预算。',
              data: {
                groups,
                readOnly: result.readOnly,
                originalsUnchanged: result.originalsUnchanged,
                memo: result.memo,
                index: result.index,
                appendix: result.appendix
              }
            }
          )
          for (const [i, cache] of [result.run2PrefixCache, result.run3PrefixCache].entries()) {
            runtime.assertThat(cache.satisfied, {
              name: 'run-' + (i + 2) + '-prefix-cache',
              message: '续做首轮应复用上一轮的消息与工具前缀。',
              data: continuationPrefixCacheAssertionData(cache)
            })
          }
        }
      })
    })
  }, 1800000)
})
