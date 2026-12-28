import { describe, expect, it } from 'vitest'
import path from 'node:path'
import type { Locator, Page } from 'playwright'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  getWorkbenchPrefixLocator,
  recordWorkbenchAiEvidence,
  sendWorkbenchMessage,
  setupWorkbenchWithTempWorkspace,
  waitForLatestAssistantFinalAnswerText,
  waitForLatestAssistantProcess,
  waitForWorkbenchAiRunCompletion,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'
import type { AiRunEvent } from '../../../../../src/shared/types'

const CASE_ID = 'ai-process-stream-and-final-answer'
const PROMPT =
  '请只依据当前工作区里的工作目录资料，整理对外口径确认结论：风险状态、主负责人、Bob 的后续动作。回答必须包含 Alice 和 Bob。'

type ActivityPanelSnapshot = {
  summaryText: string
  itemTexts: string[]
  headerColor: string
  failedItemColors: string[]
  hasChevronAffordances: boolean
  summaryTruncates: boolean
}

type ProcessRenderSnapshot = {
  thoughtCount: number
  activityPanels: ActivityPanelSnapshot[]
  standaloneTexts: string[]
  processRootText: string
  liveSignalCount: number
}

/** One live signal per turn: a text-tail dot or the empty-process placeholder dot. */
const LIVE_SIGNAL_SELECTOR = `[data-live-tail="true"], [data-testid="${workbenchSelectors.assistantLiveDot}"]`

const countLiveSignals = async (scope: Locator): Promise<number> =>
  scope.locator(LIVE_SIGNAL_SELECTOR).count()

// Observe a quick call after it has returned, while the model is deciding what to do next.
const checkLiveActivity = async (root: Locator) => {
  const live = root
    .locator(
      'details.nc-activity > summary[data-process-item-status]:not([data-process-item-status="running"]) .nc-activity-icon[data-active]'
    )
    .last()
  await live.waitFor({ state: 'visible', timeout: 60000 })
  expect(await root.locator('details.nc-activity .nc-activity-icon[data-active]').count()).toBe(1)
  const current = root
    .locator('details.nc-activity:has(> summary .nc-activity-icon[data-active])')
    .last()
  const heading = current.locator(':scope > summary')
  expect(await heading.locator('.workbench-thinking-shimmer').count()).toBe(1)
  expect(await heading.getAttribute('title')).toMatch(/^正在/u)
  if (await heading.locator('.nc-activity-chevron').count()) {
    const id = await heading.getAttribute('data-latest-item-id')
    await heading.click()
    expect(await current.evaluate((el) => el.hasAttribute('open'))).toBe(true)
    expect(await heading.getAttribute('data-latest-item-id')).toBe(id)
    expect(await heading.locator('.nc-activity-icon[data-active]').count()).toBe(1)
    expect(await heading.locator('.workbench-thinking-shimmer').count()).toBe(1)
    expect(
      await current
        .locator('.nc-activity-rows :is(.nc-activity-icon[data-active], .workbench-thinking-shimmer)')
        .count()
    ).toBe(0)
    await heading.click()
  }
}

const collectProcessRenderSnapshot = async (page: Page): Promise<ProcessRenderSnapshot> => {
  const processRoot = await waitForLatestAssistantProcess(page)
  const processToggle = processRoot.locator(
    `[data-testid^="${workbenchSelectors.assistantProcessTogglePrefix}-"]`
  )
  if (
    (await processToggle.count()) > 0 &&
    (await processToggle.getAttribute('aria-expanded')) === 'false'
  ) {
    await processToggle.click()
  }
  const processRootText = ((await processRoot.textContent()) || '').trim()
  const liveSignalCount = await countLiveSignals(processRoot)
  const thoughtCount = await processRoot.getByTestId(workbenchSelectors.assistantThoughts).count()

  const blocks = getWorkbenchPrefixLocator(page, workbenchSelectors.assistantProcessItemPrefix)
  const blockCount = await blocks.count()
  const activityPanels: ActivityPanelSnapshot[] = []
  const standaloneTexts: string[] = []

  for (let index = 0; index < blockCount; index += 1) {
    const block = blocks.nth(index)
    const className = (await block.getAttribute('class')) || ''
    const isActivityPanel = className.includes('group/execution')
    const body = block.locator(':scope > summary + div')
    const hasExpandableBody = (await body.count()) > 0

    if (!isActivityPanel) {
      const text = ((await block.textContent()) || '').trim()
      if (text) standaloneTexts.push(text)
      continue
    }

    const heading = block.locator(':scope > summary')
    const chevron = heading.locator('.nc-activity-chevron')
    const icons = '.nc-activity-icon'
    const items = block.locator('[data-process-item-id]')
    const itemIds = await items.evaluateAll((els) =>
      els.map((el) => el.getAttribute('data-process-item-id'))
    )
    expect(new Set(itemIds).size).toBe(itemIds.length)
    expect(itemIds.at(-1)).toBe(await heading.getAttribute('data-latest-item-id'))
    const summaryText = ((await heading.locator('.nc-activity-label').textContent()) || '').trim()
    const kind = await heading.locator(icons).getAttribute('data-process-icon-kind')
    const headerColor = await heading.evaluate((el) => getComputedStyle(el).color)
    const hasArrow = await chevron.count()
    const hasChevronAffordances = hasExpandableBody ? hasArrow === 1 : hasArrow <= 1
    const summaryTruncates = (await heading.locator('.truncate').count()) > 0
    if (hasArrow) {
      const opacity = () => chevron.evaluate((el) => getComputedStyle(el).opacity)
      await processToggle.hover()
      await expect.poll(opacity).toBe('0')
      await heading.hover()
      await expect.poll(opacity).toBe('1')
      const gap = await heading.evaluate(
        (el) =>
          el.querySelector('.nc-activity-chevron')!.getBoundingClientRect().left -
          (el.querySelector('.nc-activity-state') ?? el.querySelector('.nc-activity-label'))!.getBoundingClientRect().right
      )
      expect(gap).toBeGreaterThanOrEqual(0)
      expect(gap).toBeLessThanOrEqual(5)
      await heading.click()
      await processToggle.hover()
      await expect.poll(opacity).toBe('1')
      expect(await heading.locator(icons).getAttribute('data-process-icon-kind')).toBe(kind)
      expect((await heading.locator('.nc-activity-label').textContent())?.trim()).toBe(summaryText)
      if (hasExpandableBody) {
        const line = await body.evaluate((el) => ({
          width: parseFloat(getComputedStyle(el).borderLeftWidth),

          left: el.getBoundingClientRect().left
        }))
        const icon = await heading.locator(icons).boundingBox()
        expect(line.width).toBe(0)
        expect(Math.abs(line.left - (icon!.x + 23))).toBeLessThanOrEqual(1)
      }
    }
    expect(await items.locator(icons).count()).toBe(itemIds.length)
    expect(
      await block.locator('.workbench-thinking-shimmer, .nc-activity-icon[data-active]').count()
    ).toBe(0)
    const itemTexts = (await items.allTextContents()).map((text) => text.trim()).filter(Boolean)
    if (
      itemTexts.some((text) => text.startsWith('读取文件失败 ')) &&
      itemTexts.every((text) => /^读取文件(?:失败)? /u.test(text))
    ) {
      const successful = new Set(itemTexts.filter((text) => text.startsWith('读取文件 ')))
      expect(summaryText).toBe(
        successful.size ? `已读取 ${successful.size} 个文件` : '已尝试处理文件'
      )
    }
    // A terminal tool can succeed while the command it launched exits with an error.
    const failedItemColors = await items.evaluateAll((els) =>
      els
        .filter(
          (el) =>
            el.matches('[data-process-item-status="failed"], [data-process-item-status="partial_failed"]') ||
            el.querySelector('.nc-activity-label')?.textContent?.startsWith('命令执行失败')
        )
        .map((el) => getComputedStyle(el.querySelector('.nc-activity-label') || el).color)
    )
    activityPanels.push({
      summaryText,
      itemTexts,
      headerColor,
      failedItemColors,
      hasChevronAffordances,
      summaryTruncates
    })
  }

  return {
    thoughtCount,
    activityPanels,
    standaloneTexts,
    processRootText,
    liveSignalCount
  }
}

const readDurationSeconds = (text: string): number | null => {
  const match = text.match(/(?:(\d+)小时)?(?:(\d+)分钟)?(\d+)秒/u)
  return match
    ? Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3])
    : null
}

const listVisibleToolNames = (events: AiRunEvent[]): string[] =>
  Array.from(
    new Set(
      events
        .filter(
          (
            event
          ): event is Extract<AiRunEvent, { type: 'tool_call_started' | 'tool_call_result' }> =>
            event.type === 'tool_call_started' || event.type === 'tool_call_result'
        )
        .map((event) => event.toolName)
    )
  )

const RETRY_HEADING_RE =
  /正在重试\s*\d+\s*\/\s*\d+|已重试\s*\d+\s*\/\s*\d+|重试失败\s*\d+\s*\/\s*\d+|部分重试失败\s*\d+\s*\/\s*\d+/gu

const inspectProcessRetryState = (
  processText: string,
  liveSignalCount: number
): { retryAndLiveSignalCoexist: boolean; stackedRetryRows: boolean } => ({
  retryAndLiveSignalCoexist: /正在重试/u.test(processText) && liveSignalCount > 0,
  stackedRetryRows: (processText.match(RETRY_HEADING_RE) || []).length > 1
})

const watchProcessRetryState = async (
  page: Page,
  processLocator: Awaited<ReturnType<typeof waitForLatestAssistantProcess>>,
  isDone: () => boolean
): Promise<{ retryAndLiveSignalCoexist: boolean; stackedRetryRows: boolean }> => {
  let retryAndLiveSignalCoexist = false
  let stackedRetryRows = false
  while (!isDone()) {
    const processText = ((await processLocator.textContent()) || '').trim()
    const snapshot = inspectProcessRetryState(processText, await countLiveSignals(processLocator))
    retryAndLiveSignalCoexist = retryAndLiveSignalCoexist || snapshot.retryAndLiveSignalCoexist
    stackedRetryRows = stackedRetryRows || snapshot.stackedRetryRows
    await page.waitForTimeout(150)
  }
  const processText = ((await processLocator.textContent()) || '').trim()
  const snapshot = inspectProcessRetryState(processText, await countLiveSignals(processLocator))
  return {
    retryAndLiveSignalCoexist: retryAndLiveSignalCoexist || snapshot.retryAndLiveSignalCoexist,
    stackedRetryRows: stackedRetryRows || snapshot.stackedRetryRows
  }
}

const sampleLiveSignalEarly = async (
  page: Page,
  processLocator: Awaited<ReturnType<typeof waitForLatestAssistantProcess>>,
  timeoutMs = 12_000
): Promise<{ sawLiveSignal: boolean; processTextDuringRun: string }> => {
  const deadline = Date.now() + timeoutMs
  let processTextDuringRun = ((await processLocator.textContent()) || '').trim()
  let sawLiveSignal = (await countLiveSignals(processLocator)) > 0
  while (Date.now() < deadline && !sawLiveSignal) {
    processTextDuringRun = ((await processLocator.textContent()) || '').trim()
    if ((await countLiveSignals(processLocator)) > 0) {
      sawLiveSignal = true
      break
    }
    const activityCount = await processLocator.locator('details.group\\/execution').count()
    if (activityCount > 0) break
    await page.waitForTimeout(120)
  }
  if (!sawLiveSignal) {
    processTextDuringRun = ((await processLocator.textContent()) || '').trim()
    sawLiveSignal = (await countLiveSignals(processLocator)) > 0
  }
  return { sawLiveSignal, processTextDuringRun }
}

describe('workbench run e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          'WB-COMPOSER-003-AC1',
          'WB-COMPOSER-009-AC1',
          'WB-COMPOSER-003-AC3',
          'WB-COMPOSER-003-AC5',
          'WB-COMPOSER-009-AC10',
          'WB-COMPOSER-003-AC6',
          'WB-COMPOSER-009-AC5',
          'WB-COMPOSER-009-AC6',
          'WB-COMPOSER-014-AC5',
          'WB-COMPOSER-009-AC8',
          'WB-COMPOSER-009-AC9',
          'WB-COMPOSER-009-AC7',
          'WB-COMPOSER-003-AC4',
          'WB-COMPOSER-014-AC1',
          'WB-COMPOSER-014-AC2',
          'WB-COMPOSER-016-AC1',
          'WB-COMPOSER-016-AC2'
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['process'],
        description:
          '真实 AI 总结 workspace 事实，验证 Thought/Activity 过程层渲染、工具平铺、header 规则与最终回答收口。',
        fixtures: ['tests/fixtures/workspace'],
        knowledge: 'cached',
        serviceMode: 'real',
        execution: 'exclusive',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const setup = await setupWorkbenchWithTempWorkspace(page, { caseId: CASE_ID })
          const startedAtMs = Date.now()
          const existingReadPath = path.join(setup.workspace.rootPath, '工作', '对外口径确认.txt')
          const missingReadPath = path.join(setup.workspace.rootPath, 'activity-header-missing.txt')
          await sendWorkbenchMessage(
            page,
            `${PROMPT}\n请分两次用 terminal_run 读取实际存在的文本文件：${existingReadPath}，再读取这个工作区内不存在的文本文件：${missingReadPath}。这两次读取不要用知识库搜索或终端存在性检查替代；收到缺失文件的读取失败后继续总结已有资料。`
          )
          const processLocator = await waitForLatestAssistantProcess(page)
          const durationLocator = getWorkbenchPrefixLocator(
            page,
            workbenchSelectors.assistantRunDurationPrefix
          ).last()
          await durationLocator.waitFor({ state: 'visible', timeout: 30_000 })
          const durationDuringRun = ((await durationLocator.textContent()) || '').trim()
          await page.waitForTimeout(1100)
          const durationAfterTick = ((await durationLocator.textContent()) || '').trim()
          const durationAdvanced =
            durationDuringRun.startsWith('已处理') &&
            (readDurationSeconds(durationAfterTick) ?? 0) >
              (readDurationSeconds(durationDuringRun) ?? 0)
          const durationFormatValidDuringRun = [durationDuringRun, durationAfterTick].every(
            (duration) => /^已处理\s*(?:[1-9]\d*小时)?(?:[1-9]\d*分钟)?\d+秒$/u.test(duration)
          )
          const earlySample = await sampleLiveSignalEarly(page, processLocator)
          await checkLiveActivity(processLocator)
          let runWatchDone = false
          const retryWatch = watchProcessRetryState(page, processLocator, () => runWatchDone)
          const evidence = await waitForWorkbenchAiRunCompletion(
            runtime,
            startedAtMs,
            setup.env.modelName,
            WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
            { page, blockerPolicy: 'auto_approve' }
          ).finally(() => {
            runWatchDone = true
          })
          const retryState = await retryWatch
          const retryAndLiveSignalCoexist =
            retryState.retryAndLiveSignalCoexist ||
            inspectProcessRetryState(
              earlySample.processTextDuringRun,
              earlySample.sawLiveSignal ? 1 : 0
            ).retryAndLiveSignalCoexist
          const stackedRetryRows = retryState.stackedRetryRows
          const finalAnswerText = await waitForLatestAssistantFinalAnswerText(page)
          recordWorkbenchAiEvidence(runtime, evidence, 0.85)
          await page.waitForFunction(
            (prefix) => {
              const nodes = document.querySelectorAll(`[data-testid^="${prefix}-"]`)
              const latest = nodes.item(nodes.length - 1)
              return latest?.textContent?.trim().startsWith('用时') === true
            },
            workbenchSelectors.assistantRunDurationPrefix,
            { timeout: 30_000 }
          )
          const durationTextAtCompletion = ((await durationLocator.textContent()) || '').trim()
          const completedProcessToggle = getWorkbenchPrefixLocator(
            page,
            workbenchSelectors.assistantProcessTogglePrefix
          ).last()
          await completedProcessToggle.waitFor({ state: 'visible', timeout: 30_000 })
          await page.waitForFunction(
            (prefix) => {
              const nodes = document.querySelectorAll(`[data-testid^="${prefix}-"]`)
              const latest = nodes.item(nodes.length - 1)
              return latest?.getAttribute('aria-expanded') === 'false'
            },
            workbenchSelectors.assistantProcessTogglePrefix,
            { timeout: 30_000 }
          )
          const collapsedByDefault =
            (await completedProcessToggle.getAttribute('aria-expanded')) === 'false'
          const finalAnswerVisibleWhenCollapsed = await getWorkbenchPrefixLocator(
            page,
            workbenchSelectors.assistantFinalAnswerPrefix
          )
            .last()
            .isVisible()
          await completedProcessToggle.click()
          await page.waitForFunction(
            (prefix) => {
              const nodes = document.querySelectorAll(`[data-testid^="${prefix}-"]`)
              const latest = nodes.item(nodes.length - 1)
              return latest?.getAttribute('aria-expanded') === 'true'
            },
            workbenchSelectors.assistantProcessTogglePrefix,
            { timeout: 5_000 }
          )
          const expandedAfterClick =
            (await completedProcessToggle.getAttribute('aria-expanded')) === 'true'
          const processRender = await collectProcessRenderSnapshot(page)
          await completedProcessToggle.click()
          await page.waitForFunction(
            (prefix) => {
              const nodes = document.querySelectorAll(`[data-testid^="${prefix}-"]`)
              const latest = nodes.item(nodes.length - 1)
              return latest?.getAttribute('aria-expanded') === 'false'
            },
            workbenchSelectors.assistantProcessTogglePrefix,
            { timeout: 5_000 }
          )
          const finalAnswerVisibleAfterRecollapse = await getWorkbenchPrefixLocator(
            page,
            workbenchSelectors.assistantFinalAnswerPrefix
          )
            .last()
            .isVisible()
          const visibleToolNames = listVisibleToolNames(evidence.events)
          const readStatus = (event: AiRunEvent) => {
            if (event.type !== 'tool_call_result' || event.toolName !== 'terminal_run') return
            const data = event.result?.data
            if (!event.result?.ok) return 'failed'
            return data && typeof data === 'object' && !Array.isArray(data) ? data.status : undefined
          }
          const failedTextReads = evidence.events.filter((event) => readStatus(event) === 'failed')
          const successfulReads = evidence.events.filter((event) => readStatus(event) === 'succeeded')
          return {
            durationDuringRun,
            durationAdvanced,
            durationFormatValidDuringRun,
            durationTextAtCompletion,
            collapsedByDefault,
            expandedAfterClick,
            finalAnswerVisibleWhenCollapsed,
            finalAnswerVisibleAfterRecollapse,
            sawLiveSignal: earlySample.sawLiveSignal,
            processTextDuringRun: earlySample.processTextDuringRun,
            retryAndLiveSignalCoexist,
            stackedRetryRows,
            liveSignalStuckAfterComplete: processRender.liveSignalCount > 0,
            processRender,
            failedTextReadCount: failedTextReads.length,
            successfulReadCount: successfulReads.length,
            visibleToolNames,
            finalAnswerText,
            eventTypes: evidence.events.map((event) => event.type)
          }
        },
        assert: async (result, runtime) => {
          const panels = result.processRender.activityPanels
          const allItemTexts = panels.flatMap((panel) => panel.itemTexts)
          const hasTools = result.visibleToolNames.length > 0
          const hasLoadToolset = result.visibleToolNames.includes('load_toolset')
          const headerRulesOk = panels.every(
            (panel) =>
              /^已/u.test(panel.summaryText) && !panel.summaryText.includes('activity-header-missing.txt') && !panel.summaryText.includes('失败')
          )
          const headersStayNeutral = panels.every(
            (panel) => panel.headerColor !== 'rgb(179, 38, 30)'
          )
          const failedItemColors = panels.flatMap((panel) => panel.failedItemColors)
          const failedRowsStayNeutral =
            allItemTexts.some((text) => /命令执行失败.*activity-header-missing\.txt/u.test(text)) &&
            failedItemColors.length > 0 &&
            failedItemColors.every((color) => color !== 'rgb(179, 38, 30)')
          const noFinalizingWait = !/让俺收尾|基本完成了/u.test(
            result.processRender.processRootText
          )
          const noColonItemLabels = allItemTexts.every((text) => !text.includes('：'))
          const activityStructureOk =
            !hasTools ||
            (panels.length > 0 &&
              panels.every(
                (panel) =>
                  panel.itemTexts.length > 0 &&
                  panel.hasChevronAffordances &&
                  panel.summaryTruncates
              ))
          const loadToolsetCopyOk =
            !hasLoadToolset || allItemTexts.some((text) => /加载/u.test(text))
          const liveSignalOk =
            !result.retryAndLiveSignalCoexist &&
            !result.stackedRetryRows &&
            !result.liveSignalStuckAfterComplete &&
            (result.sawLiveSignal || hasTools || result.processRender.thoughtCount > 0)

          await runtime.assertThat(
            result.durationDuringRun.startsWith('已处理') &&
              result.durationAdvanced &&
              result.durationFormatValidDuringRun &&
              /^用时\s*(?:[1-9]\d*小时)?(?:[1-9]\d*分钟)?\d+秒$/u.test(result.durationTextAtCompletion) &&
              result.collapsedByDefault &&
              result.expandedAfterClick &&
              result.finalAnswerVisibleWhenCollapsed &&
              result.finalAnswerVisibleAfterRecollapse &&
              result.processTextDuringRun.length > 0 &&
              liveSignalOk &&
              noFinalizingWait &&
              result.eventTypes.includes('answer_completed') &&
              result.eventTypes.includes('run_completed') &&
              /Alice|合规负责人/u.test(result.finalAnswerText) &&
              /Bob|财务接口人/u.test(result.finalAnswerText) &&
              !/chain[- ]?of[- ]?thought|思维链|<thinking|<\/thinking>/iu.test(
                result.finalAnswerText
              ) &&
              activityStructureOk &&
              headerRulesOk &&
              headersStayNeutral &&
              failedRowsStayNeutral &&
              result.failedTextReadCount > 0 &&
              result.successfulReadCount > 0 &&
              noColonItemLabels &&
              loadToolsetCopyOk,
            {
              name: 'workbench-ai-process-activity-render-real',
              message:
                '真实 AI run 应渲染 Thought/Activity 过程层（首行始终显示最新工具，历史调用不重复、展开平铺、无收尾等待层、尾部黑球不残留到完成之后），并产出围绕工作区事实的最终 markdown，对齐 WB-COMPOSER-003、WB-COMPOSER-009、WB-COMPOSER-014、WB-CORE-005、WB-CORE-006。',
              data: result
            }
          )
          await assertNoWorkbenchFakeSignals(runtime)
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
  )
})
