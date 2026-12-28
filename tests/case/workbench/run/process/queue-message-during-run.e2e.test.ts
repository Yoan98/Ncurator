import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AiRunEvent } from '../../../../../src/shared/types'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  collectWorkbenchAiRunEvents,
  dropWorkbenchAttachment,
  getWorkbenchLocator,
  getWorkbenchPrefixLocator,
  insertWorkbenchReferenceToken,
  recordWorkbenchAiEvidence,
  sendWorkbenchMessage,
  setWorkbenchInput,
  setupWorkbenchWithTempWorkspace,
  waitForWorkbenchAiEvent,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'queue-message-during-run'
const FIRST_INPUT =
  '请用 terminal_run 阅读 handoff-a.txt、handoff-b.txt 和 handoff-c.txt，比较三个项目的负责人及各自下一步，并给我一个简短汇总。读取前先用一句话告诉我你会看哪些资料。'
const FIRST_QUEUED_INPUT = '补充：把需要其他团队配合的事项单独列出来。'
const SECOND_QUEUED_INPUT = '再补充：按项目分别写出负责人和下一步。核对资料前请先用一句话告诉我你打算怎么核对。'

const isTerminalForRun = (event: AiRunEvent, runId: string): boolean =>
  event.runId === runId &&
  (event.type === 'run_completed' || event.type === 'run_failed' || event.type === 'run_cancelled')

describe('workbench run e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          // 检查交接前后的消息状态、用时、折叠内容及重载顺序。校验并发及失败另验。
          'WB-COMPOSER-016-AC3',
          'WB-COMPOSER-017-AC3',
          'WB-COMPOSER-017-AC7',
          'WB-COMPOSER-006-AC1',
          'WB-COMPOSER-007-AC19',
          'WB-COMPOSER-017-AC8',
          // 核对按钮、排队样式、工具结果及续接顺序，不检查发给模型的完整上下文。
          'WB-COMPOSER-017-AC1',
          'WB-COMPOSER-017-AC2'
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['process'],
        description: '真实模型读取资料期间追加文字、引用和附件，验证单按钮、待处理态和 FIFO 续接。',
        fixtures: [],
        knowledge: 'none',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const setup = await setupWorkbenchWithTempWorkspace(runtime.page, {
            caseId: CASE_ID
          })
          for (const [name, content] of [
            ['handoff-a.txt', '项目 A：负责人 Alice；下一步完成接口联调；需要法务团队确认条款。'],
            ['handoff-b.txt', '项目 B：负责人 Bob；下一步补齐测试；需要数据团队提供样本。'],
            ['handoff-c.txt', '项目 C：负责人 Carol；下一步提交周报；无需其他团队配合。']
          ]) {
            await fs.writeFile(path.join(setup.workspace.rootPath, name), content, 'utf8')
          }

          const { page } = runtime
          const primary = getWorkbenchLocator(page, workbenchSelectors.sendButton)
          const input = getWorkbenchLocator(page, workbenchSelectors.input)
          const referenceName = 'handoff-a.txt'
          const attachmentName = 'handoff-b.txt'
          const attachmentPath = path.join(setup.workspace.rootPath, attachmentName)
          const card = getWorkbenchPrefixLocator(
            page,
            workbenchSelectors.attachmentCardPrefix
          ).filter({ hasText: attachmentName })
          const waitForPrimary = async (label: '发送' | '终止本次运行'): Promise<void> => {
            await primary
              .and(page.getByRole('button', { name: label, exact: true }))
              .waitFor({ state: 'visible', timeout: 10_000 })
          }

          await insertWorkbenchReferenceToken(page, referenceName)
          const idleReferenceBlocked = await primary.isDisabled()
          await setWorkbenchInput(page, '')
          await dropWorkbenchAttachment(page, attachmentPath)
          await card.waitFor({ state: 'visible' })
          const idleAttachmentBlocked = await primary.isDisabled()
          await card.hover()
          await getWorkbenchPrefixLocator(
            page,
            workbenchSelectors.attachmentRemoveButtonPrefix
          ).click()
          await card.waitFor({ state: 'hidden' })

          const startedAtMs = Date.now()
          await sendWorkbenchMessage(runtime.page, FIRST_INPUT)
          const firstRunStarted = await waitForWorkbenchAiEvent(runtime, {
            name: 'initial-run-started',
            matches: (event) => event.type === 'run_started' && event.input === FIRST_INPUT
          })
          const processToggles = runtime.page.locator(
            `[data-testid^="${workbenchSelectors.assistantProcessTogglePrefix}-"]`
          )
          // An explicit expand during execution must not override terminal folding.
          await processToggles.first().click()
          await processToggles.first().click()
          const readStarted = await waitForWorkbenchAiEvent(runtime, {
            name: 'initial-run-file-read-started',
            matches: (event) =>
              event.runId === firstRunStarted.runId &&
              ((event.type === 'tool_call_started' && event.toolName === 'terminal_run') ||
                isTerminalForRun(event, firstRunStarted.runId))
          })
          if (readStarted.type !== 'tool_call_started') {
            throw new Error('Initial run ended without reading the test files')
          }
          const firstRunDurationTestId = await runtime.page
            .waitForFunction(
              (prefix) =>
                document
                  .querySelector(`[data-testid^="${prefix}-"]`)
                  ?.getAttribute('data-testid') || null,
              workbenchSelectors.assistantRunDurationPrefix,
              { timeout: 10_000 }
            )
            .then((handle) => handle.jsonValue())
          if (!firstRunDurationTestId) throw new Error('首轮用时标记不存在')

          await setWorkbenchInput(runtime.page, FIRST_QUEUED_INPUT)
          await waitForPrimary('发送')
          const sendButtonCountWithDraft = await getWorkbenchLocator(
            runtime.page,
            workbenchSelectors.sendButton
          ).count()
          await getWorkbenchLocator(runtime.page, workbenchSelectors.sendButton).click()
          await runtime.page.waitForFunction(
            (expected) =>
              Array.from(document.querySelectorAll('[data-message-pending="true"]')).some((node) =>
                node.textContent?.includes(expected)
              ),
            FIRST_QUEUED_INPUT,
            { timeout: 10_000 }
          )
          await runtime.page.waitForFunction(
            () => {
              const id = document
                .querySelector('[data-message-pending="true"]')
                ?.getAttribute('data-message-id')
              return Boolean(id && !id.startsWith('local-user-'))
            },
            undefined,
            { timeout: 10_000 }
          )
          await waitForPrimary('终止本次运行')

          await setWorkbenchInput(runtime.page, SECOND_QUEUED_INPUT)
          await waitForPrimary('发送')
          await getWorkbenchLocator(runtime.page, workbenchSelectors.sendButton).click()
          await runtime.page.waitForFunction(
            (expected) =>
              Array.from(document.querySelectorAll('[data-message-pending="true"]')).some((node) =>
                node.textContent?.includes(expected)
              ),
            SECOND_QUEUED_INPUT,
            { timeout: 10_000 }
          )

          const pendingMessages = runtime.page.locator('[data-message-pending="true"]')
          const pendingCount = await pendingMessages.count()
          const pendingTexts = (await pendingMessages.allTextContents()).map((text) => text.trim())
          const firstPendingClass = (await pendingMessages.first().getAttribute('class')) || ''
          const firstPendingMessageId = await pendingMessages
            .first()
            .getAttribute('data-message-id')
          const pendingEditButtonCount = firstPendingMessageId
            ? await getWorkbenchLocator(
                runtime.page,
                `${workbenchSelectors.userMessageEditButtonPrefix}-${firstPendingMessageId}`
              ).count()
            : 0
          const primaryButtonLabel =
            (await getWorkbenchLocator(runtime.page, workbenchSelectors.sendButton).getAttribute(
              'aria-label'
            )) || ''
          const primaryButtonEnabled = await getWorkbenchLocator(
            runtime.page,
            workbenchSelectors.sendButton
          ).isEnabled()
          const primaryButtonCount = await getWorkbenchLocator(
            runtime.page,
            workbenchSelectors.sendButton
          ).count()

          const firstRunTerminal = await waitForWorkbenchAiEvent(runtime, {
            name: 'initial-run-finished',
            matches: (event) => isTerminalForRun(event, firstRunStarted.runId)
          })
          if (firstRunTerminal.type !== 'run_completed') {
            throw new Error(`initial run ended with ${firstRunTerminal.type}`)
          }
          const continuationStarted = await waitForWorkbenchAiEvent(runtime, {
            name: 'queued-continuation-started',
            matches: (event) => event.type === 'run_started' && event.input === SECOND_QUEUED_INPUT
          })
          const continuationTerminal = await waitForWorkbenchAiEvent(runtime, {
            name: 'queued-continuation-finished',
            matches: (event) => isTerminalForRun(event, continuationStarted.runId)
          })
          if (continuationTerminal.type !== 'run_completed') {
            throw new Error(`queued continuation ended with ${continuationTerminal.type}`)
          }

          await runtime.page.waitForFunction(
            (testId) =>
              /^用时\s*(?:(?:[1-9]\d*小时)?(?:[1-9]\d*分钟)?)?\d+秒$/u.test(
                document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() || ''
              ),
            firstRunDurationTestId,
            { timeout: 10_000 }
          )
          const firstRunDurationText =
            (await runtime.page
              .locator(`[data-testid="${firstRunDurationTestId}"]`)
              .textContent()) || ''
          const firstRunAssistantMessageId = firstRunDurationTestId.slice(
            `${workbenchSelectors.assistantRunDurationPrefix}-`.length
          )
          const firstRunUserBeforeAssistant = await runtime.page.evaluate(
            ({ assistantMessageId, userInput, userMessagePrefix }) => {
              const userMessage = Array.from(
                document.querySelectorAll(`[data-testid^="${userMessagePrefix}-"]`)
              ).find((element) => element.textContent?.includes(userInput))
              const assistantTurn = document.querySelector(
                `[data-testid="workbench-assistant-turn-${assistantMessageId}"]`
              )
              return Boolean(
                userMessage &&
                assistantTurn &&
                userMessage.compareDocumentPosition(assistantTurn) &
                  Node.DOCUMENT_POSITION_FOLLOWING
              )
            },
            {
              assistantMessageId: firstRunAssistantMessageId,
              userInput: FIRST_INPUT,
              userMessagePrefix: workbenchSelectors.userMessagePrefix
            }
          )

          const foldCount = await processToggles.count()
          const autoCollapsed = await processToggles.first().getAttribute('aria-expanded') === 'false'
          const border = await processToggles.first().evaluate(node => getComputedStyle(node).borderBottomWidth)
          const context = runtime.page.getByTestId(workbenchSelectors.assistantThoughts)
          const collapsedText = await context.allTextContents()
          await processToggles.first().scrollIntoViewIfNeeded()
          await runtime.captureScreenshot({
            name: 'follow-up-context',
            message: '整轮完成后保留补发消息和相邻文案。'
          })
          await processToggles.first().click()
          const expanded = await processToggles.first().getAttribute('aria-expanded')
          const adjacentText = await runtime.page.evaluate(({ thought, user, answer }) => {
            const nodes = Array.from(document.querySelectorAll(
              `[data-testid="${thought}"],[data-message-id][data-testid^="${user}-"],[data-testid^="${answer}-"]`
            ))
            const isFollowUp = (node?: Element) =>
              node && node !== nodes[0] && node.getAttribute('data-testid')?.startsWith(user)
            return nodes.flatMap((node, index) =>
              node.getAttribute('data-testid') === thought &&
              (isFollowUp(nodes[index - 1]) || isFollowUp(nodes[index + 1]))
                ? [node.textContent] : []
            )
          }, {
            thought: workbenchSelectors.assistantThoughts,
            user: workbenchSelectors.userMessagePrefix,
            answer: workbenchSelectors.assistantFinalAnswerPrefix
          })
          await processToggles.first().click()
          const collapsed = await processToggles.first().getAttribute('aria-expanded')
          const preserved = await runtime.page.locator(
            `[data-testid^="${workbenchSelectors.userMessagePrefix}-"]`
          ).allTextContents()

          await runtime.page.reload()
          const reloadedMessages = runtime.page.locator('[data-message-id][data-testid^="' + workbenchSelectors.userMessagePrefix + '-"]')
          await reloadedMessages.filter({ hasText: SECOND_QUEUED_INPUT }).waitFor({ timeout: 15_000 })
          const reloadedOrder = await reloadedMessages.allTextContents()
          await expect
            .poll(async () =>
              (await runtime.page.getByTestId(firstRunDurationTestId).innerText()).trim()
            )
            .toBe(firstRunDurationText.trim())
          for (const input of [FIRST_QUEUED_INPUT, SECOND_QUEUED_INPUT]) {
            const bubble = reloadedMessages.filter({ hasText: input })
            expect(await bubble.count()).toBe(1)
            expect(await bubble.getAttribute('data-message-pending')).not.toBe('true')
            expect(await bubble.evaluate((node) => getComputedStyle(node).opacity)).toBe('1')
          }
          await processToggles.first().waitFor({ state: 'visible' })
          const reloadedFoldCount = await processToggles.count()
          const reloadedText = await context.allTextContents()

          const materialRequest =
            '请逐一重新读取 handoff-a.txt、handoff-b.txt 和 handoff-c.txt 的当前内容，按项目列出责任人、依赖与待办。范围仅限这三个文件，我会用引用和附件标注其中两份，请直接在汇总中标明其文件名，无需查找其他材料。'
          await sendWorkbenchMessage(page, materialRequest)
          await waitForPrimary('终止本次运行')
          await insertWorkbenchReferenceToken(page, referenceName)
          await waitForPrimary('发送')
          await input.press('Enter')
          const pending = page.locator(
            '[data-message-pending="true"]:not([data-message-id^="local-user-"])'
          )
          const queuedReference = pending.filter({ hasText: referenceName })
          await queuedReference.waitFor({ state: 'visible', timeout: 10_000 })
          const referenceId = await queuedReference.getAttribute('data-message-id')
          await waitForPrimary('终止本次运行')

          await dropWorkbenchAttachment(page, attachmentPath)
          await card.waitFor({ state: 'visible' })
          await waitForPrimary('发送')
          await primary.click()
          const queuedAttachment = pending.filter({ hasText: attachmentName })
          await queuedAttachment.waitFor({ state: 'visible', timeout: 10_000 })
          const attachmentId = await queuedAttachment.getAttribute('data-message-id')
          await card.waitFor({ state: 'hidden' })
          await waitForPrimary('终止本次运行')
          const attachmentRun = await waitForWorkbenchAiEvent(runtime, {
            name: 'attachment-only-continuation-started',
            timeoutMs: 120_000,
            matches: (event) =>
              event.type === 'run_started' && event.runId === `queued-${attachmentId}`
          })
          const terminal = await waitForWorkbenchAiEvent(runtime, {
            name: 'attachment-only-continuation-finished',
            matches: (event) =>
              isTerminalForRun(event, attachmentRun.runId) ||
              (event.runId === attachmentRun.runId && event.type === 'human_interaction_required')
          })
          const restoredReference = page.locator(`[data-message-id="${referenceId}"]`)
          const restoredAttachment = page.locator(`[data-message-id="${attachmentId}"]`)
          const restoredToken = restoredReference.locator('[data-role="reference-inline-token"]')
          await restoredToken.waitFor({ state: 'visible' })
          await restoredAttachment
            .locator(`[title="${attachmentName}"]`)
            .waitFor({ state: 'visible' })
          await runtime.assertThat(
            idleReferenceBlocked &&
              idleAttachmentBlocked &&
              terminal.type === 'run_completed' &&
              (await pending.count()) === 0 &&
              (await restoredToken.innerText()).replace(/\r?\n/g, '').trim() === referenceName &&
              (await restoredAttachment
                .getByTestId(workbenchSelectors.userMessageReferences)
                .count()) === 0,
            {
              name: 'material-only-followups',
              message:
                '首次发送要求有效正文。运行中可用 Enter 追加引用、点击发送追加附件，接续后保留两条资料且没有空文字气泡。',
              data: {
                idleReferenceBlocked,
                idleAttachmentBlocked,
                referenceId,
                attachmentId,
                terminal: terminal.type
              }
            }
          )

          const events = await collectWorkbenchAiRunEvents(runtime)
          const scopedEvents = events.filter(
            (event) =>
              event.runId === firstRunStarted.runId || event.runId === continuationStarted.runId
          )
          const toolResults = scopedEvents.filter(
            (event): event is Extract<AiRunEvent, { type: 'tool_call_result' }> =>
              event.type === 'tool_call_result'
          )
          const finalAnswerText =
            scopedEvents
              .filter(
                (event): event is Extract<AiRunEvent, { type: 'answer_completed' }> =>
                  event.type === 'answer_completed' && event.runId === continuationStarted.runId
              )
              .at(-1)?.text || ''
          recordWorkbenchAiEvidence(
            runtime,
            {
              modelName: setup.env.modelName,
              durationMs: Date.now() - startedAtMs,
              events: scopedEvents,
              finalAnswerText
            },
            0.85
          )

          return {
            readToolName: readStarted.type === 'tool_call_started' ? readStarted.toolName : '',
            pendingCount,
            pendingTexts,
            firstPendingClass,
            pendingEditButtonCount,
            primaryButtonLabel,
            primaryButtonEnabled,
            primaryButtonCount,
            sendButtonCountWithDraft,
            firstRunId: firstRunStarted.runId,
            continuationInput:
              continuationStarted.type === 'run_started' ? continuationStarted.input : '',
            firstRunDurationText,
            firstRunUserBeforeAssistant,
            foldCount, expanded, collapsed, preserved, reloadedOrder, reloadedFoldCount,
            autoCollapsed, border, adjacentText, collapsedText, reloadedText,
            sameConversation: firstRunTerminal.continuationRunId === continuationStarted.runId &&
              continuationTerminal.conversationRunId === firstRunStarted.runId,
            firstQueuedInput: FIRST_QUEUED_INPUT,
            secondQueuedInput: SECOND_QUEUED_INPUT,
            toolResults: toolResults.map((event) => ({
              toolName: event.toolName,
              ok: event.result?.ok ?? null
            })),
            finalAnswerText
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.readToolName === 'terminal_run' &&
              result.pendingCount === 2 &&
              result.pendingTexts[0]?.includes(FIRST_QUEUED_INPUT) &&
              result.pendingTexts[1]?.includes(SECOND_QUEUED_INPUT) &&
              result.firstPendingClass.includes('opacity-60') &&
              result.pendingEditButtonCount === 0 &&
              result.primaryButtonLabel.includes('终止') &&
              result.primaryButtonEnabled &&
              result.primaryButtonCount === 1 &&
              result.sendButtonCountWithDraft === 1 &&
              result.continuationInput === SECOND_QUEUED_INPUT &&
              /^用时\s*(?:(?:[1-9]\d*小时)?(?:[1-9]\d*分钟)?)?\d+秒$/u.test(result.firstRunDurationText.trim()) &&
              result.firstRunUserBeforeAssistant &&
              result.autoCollapsed && result.border === '0px' && result.sameConversation &&
              JSON.stringify(result.collapsedText) === JSON.stringify(result.adjacentText) &&
              JSON.stringify(result.collapsedText) === JSON.stringify(result.reloadedText) &&
              result.foldCount === 1 && result.expanded === 'true' && result.collapsed === 'false' &&
              result.reloadedFoldCount === 1 &&
              result.reloadedOrder.some(text => text.includes(FIRST_QUEUED_INPUT)) &&
              result.reloadedOrder.findIndex(text => text.includes(FIRST_QUEUED_INPUT)) <
                result.reloadedOrder.findIndex(text => text.includes(SECOND_QUEUED_INPUT)) &&
              result.preserved.some(text => text.includes(FIRST_QUEUED_INPUT)) &&
              result.preserved.some(text => text.includes(SECOND_QUEUED_INPUT)) &&
              result.toolResults.some((event) => event.toolName === 'terminal_run' && event.ok),
            {
              name: 'workbench-queues-messages-during-ai-run',
              message:
                '运行中只有一个主按钮，空草稿时终止、有草稿时发送并排队；新增消息保持浅灰且无编辑入口，并在当前工具完成后按 FIFO 启动一次续接。',
              data: result
            }
          )
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
  )
})
