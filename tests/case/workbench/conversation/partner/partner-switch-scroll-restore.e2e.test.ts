import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import type { Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_E2E_TIMEOUT_MS,
  getWorkbenchLocator,
  navigateToWorkbench,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'partner-switch-scroll-restore'
const LONG_PARTNER_NAME = '长历史滚动伙伴'
const SHORT_PARTNER_NAME = '短历史滚动伙伴'
const TOTAL_LONG_RUNS = 70
const FIRST_PAGE_RUNS = 30
const RUN_GAP_MS = 60_000
const LONG_MESSAGE_TAG = '长历史消息'
const LONG_LAST_TEXT = `${LONG_MESSAGE_TAG} 回复 70`
const SHORT_LAST_TEXT = '短历史消息 短历史伙伴的最后一条'
const HOUR_DURATION_RUN_INDEX = 6

type MessageProbe = {
  messageId: string
  top: number
  bottom: number
  includesLong: boolean
}

type ScrollProbe = {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  distanceToBottom: number
  messages: MessageProbe[]
  scrollToLatestVisible: boolean
}

const userEntry = (text: string): string =>
  JSON.stringify({
    kind: 'user',
    content: text,
    input: text,
    context: { selectedReferences: [], attachments: [] }
  })

const assistantEntry = (content: string): string =>
  JSON.stringify({ kind: 'assistant', content, toolCalls: [] })

/**
 * 预置两位伙伴的历史消息，消息格式与正式写入的 ai_run + chat_session_message_log 一致。
 * 长历史伙伴 70 轮（首屏只取最近 30 轮），其中一轮耗时 1 小时 5 分 7 秒；
 * 短历史伙伴 3 轮，不足一屏。启动时恢复到最后查看的长历史伙伴。
 */
const seedScrollHistory = async (userDataDir: string): Promise<void> => {
  const db = new DatabaseSync(path.join(userDataDir, 'app.sqlite'))
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const now = Date.now()
    const insertPartner = db.prepare(`
      INSERT INTO partner (id, name, avatar_shape, avatar_color, pinned, pinned_at, created_at, updated_at, last_viewed_at)
      VALUES (@id, @name, 'circle', @color, 0, NULL, @createdAt, @updatedAt, @lastViewedAt)
    `)
    const longPartner = { id: randomUUID(), name: LONG_PARTNER_NAME }
    const shortPartner = { id: randomUUID(), name: SHORT_PARTNER_NAME }
    insertPartner.run({
      ...longPartner,
      color: 'teal',
      createdAt: now - 3 * 86_400_000,
      updatedAt: now - 10_000,
      lastViewedAt: now - 10_000
    })
    insertPartner.run({
      ...shortPartner,
      color: 'blue',
      createdAt: now - 2 * 86_400_000,
      updatedAt: now - 20_000,
      lastViewedAt: now - 20_000
    })
    const insertRun = db.prepare(`
      INSERT INTO ai_run (
        id, partner_id, user_message_id, assistant_message_id, status, input,
        selected_references_json, attachments_json, model_name, main_model_json,
        execution_permission, partial_answer, partial_answer_role, final_answer,
        error, failure_code, failure_raw_message, pending_approval_json, artifacts_json,
        created_at, updated_at, finished_at
      ) VALUES (
        @id, @partnerId, @userMessageId, @assistantMessageId, 'completed', @input,
        NULL, '[]', 'scroll-seed', NULL,
        'review', @partialAnswer, 'answer', @finalAnswer,
        NULL, NULL, NULL, NULL, '[]',
        @createdAt, @updatedAt, @finishedAt
      )
    `)
    const insertLog = db.prepare(`
      INSERT INTO chat_session_message_log (id, partner_id, run_id, seq, entry_json, created_at)
      VALUES (@id, @partner_id, @run_id, @seq, @entry_json, @created_at)
    `)
    const seqByPartner = new Map<string, number>()
    const nextSeq = (partnerId: string): number => {
      const next = (seqByPartner.get(partnerId) ?? 0) + 1
      seqByPartner.set(partnerId, next)
      return next
    }

    const seedOneRun = (
      partnerId: string,
      index: number,
      total: number,
      userName: string,
      assistantName: string,
      durationMs: number
    ): void => {
      const runId = randomUUID()
      const userMessageId = randomUUID()
      const assistantMessageId = randomUUID()
      const startedAt = now - (total - index) * RUN_GAP_MS - 8 * 3_600_000
      const finishedAt = startedAt + durationMs
      insertRun.run({
        id: runId,
        partnerId,
        userMessageId,
        assistantMessageId,
        input: userName,
        partialAnswer: assistantName,
        finalAnswer: assistantName,
        createdAt: startedAt,
        updatedAt: finishedAt,
        finishedAt
      })
      insertLog.run({
        id: randomUUID(),
        partner_id: partnerId,
        run_id: runId,
        seq: nextSeq(partnerId),
        entry_json: userEntry(userName),
        created_at: startedAt
      })
      insertLog.run({
        id: randomUUID(),
        partner_id: partnerId,
        run_id: runId,
        seq: nextSeq(partnerId),
        entry_json: assistantEntry(assistantName),
        created_at: finishedAt
      })
    }

    const hourRunIndex = TOTAL_LONG_RUNS - FIRST_PAGE_RUNS + HOUR_DURATION_RUN_INDEX
    for (let index = 0; index < TOTAL_LONG_RUNS; index += 1) {
      const number = String(index + 1).padStart(2, '0')
      seedOneRun(
        longPartner.id,
        index,
        TOTAL_LONG_RUNS,
        `${LONG_MESSAGE_TAG} ${number}`,
        `${LONG_MESSAGE_TAG} 回复 ${number}`,
        index === hourRunIndex ? 3_907_000 : 2_000
      )
    }
    const shortTexts = ['短历史消息 第一轮', '短历史消息 第二轮', SHORT_LAST_TEXT]
    for (let index = 0; index < shortTexts.length; index += 1) {
      seedOneRun(
        shortPartner.id,
        index,
        shortTexts.length,
        shortTexts[index]!,
        `短历史回复 ${index + 1}`,
        2_000
      )
    }
    db.prepare(
      `INSERT INTO workbench_ui_state (id, active_view_key, updated_at)
       VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET active_view_key = excluded.active_view_key, updated_at = excluded.updated_at`
    ).run(longPartner.id, now)
  } finally {
    db.close()
  }
}

/** 只读 DOM：滚动容器当前几何、视口内消息节点、是否显示「回到最新」。 */
const readScrollProbe = (page: Page): Promise<ScrollProbe> =>
  page.evaluate(
    ({ scrollToLatestTestId, messageListTestId }) => {
      const scroller = document.querySelector('.nc-document-scroll')
      if (!(scroller instanceof HTMLElement)) {
        return {
          scrollTop: 0,
          scrollHeight: 0,
          clientHeight: 0,
          distanceToBottom: Number.POSITIVE_INFINITY,
          messages: [],
          scrollToLatestVisible: false
        }
      }
      const scrollerRect = scroller.getBoundingClientRect()
      const list = document.querySelector(`[data-testid="${messageListTestId}"]`)
      const messages: Array<{
        messageId: string
        top: number
        bottom: number
        includesLong: boolean
      }> = []
      for (const element of scroller.querySelectorAll<HTMLElement>('[data-message-id]')) {
        if (list && element.parentElement !== list) continue
        const rect = element.getBoundingClientRect()
        messages.push({
          messageId: element.dataset.messageId || '',
          top: rect.top - scrollerRect.top,
          bottom: rect.bottom - scrollerRect.top,
          includesLong: (element.textContent || '').includes('长历史消息')
        })
      }
      const button = document.querySelector(`[data-testid="${scrollToLatestTestId}"]`)
      return {
        scrollTop: scroller.scrollTop,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        distanceToBottom: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
        messages,
        scrollToLatestVisible: button instanceof HTMLElement && button.offsetParent !== null
      }
    },
    {
      scrollToLatestTestId: workbenchSelectors.scrollToLatestButton,
      messageListTestId: workbenchSelectors.messageList
    }
  )

const waitForPartnerContent = async (page: Page, text: string): Promise<void> => {
  // 用户消息与助手最终回答都渲染在消息列表内；直接等列表文本，避免误用某一种消息的 testid。
  await page.waitForFunction(
    ({ testId, expected }) => {
      const list = document.querySelector(`[data-testid="${testId}"]`)
      return Boolean(list && (list.textContent || '').includes(expected))
    },
    { testId: workbenchSelectors.messageList, expected: text },
    { timeout: 30_000 }
  )
}

const clickPartner = async (page: Page, partnerId: string): Promise<void> => {
  await getWorkbenchLocator(page, `${workbenchSelectors.partnerItemPrefix}-${partnerId}`).click()
}

/** 等两帧布局稳定，让 ResizeObserver 和补齐帧落地。 */
const settleFrames = async (page: Page, extraMs = 180): Promise<void> => {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      })
  )
  await page.waitForTimeout(extraMs)
}

const scrollByWheel = async (
  page: Page,
  scrollerBox: { x: number; y: number; width: number; height: number },
  deltaY: number,
  ticks = 1
): Promise<void> => {
  await page.mouse.move(
    scrollerBox.x + scrollerBox.width / 2,
    scrollerBox.y + scrollerBox.height / 2
  )
  for (let tick = 0; tick < ticks; tick += 1) {
    await page.mouse.wheel(0, deltaY)
    await page.waitForTimeout(45)
  }
}

const waitUntil = async (check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return true
    await new Promise((resolve) => setTimeout(resolve, 80))
  }
  return check()
}

const resizeWindowHeight = async (
  electronApp: import('playwright').ElectronApplication,
  page: Page,
  height: number
): Promise<() => Promise<void>> => {
  const handle = await electronApp.browserWindow(page)
  const original = await handle.evaluate((window) => ({
    size: window.getSize(),
    minimum: window.getMinimumSize()
  }))
  await handle.evaluate((window, nextHeight) => {
    window.setMinimumSize(0, 0)
    window.setSize(window.getBounds().width, nextHeight)
  }, height)
  return async () => {
    await handle.evaluate((window, bounds) => {
      window.setSize(bounds.size[0], bounds.size[1])
      window.setMinimumSize(bounds.minimum[0], bounds.minimum[1])
    }, original)
  }
}

describe('workbench conversation e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          // 沿用此例已有的历史快照，核对悬停长度、恢复、当前条目与鼠标穿透。键盘聚焦和各长度档另验。
          'WB-SESSION-016-AC2',
          'WB-SESSION-016-AC4',
          'WB-SESSION-002-AC6',
          'WB-SESSION-002-AC7',
          'WB-COMPOSER-016-AC2',
          // 验证长短历史切换、回到底部及重新跟随，不测动画和精确阈值。
          'WB-SESSION-002-AC1',
          'WB-COMPOSER-003-AC11'
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'conversation',
        groups: ['partner'],
        description:
          '长/短历史伙伴来回切换时只靠内存恢复各自阅读位置，切回途中不闪着落底；贴底伙伴在窗口尺寸变化后仍贴底；上滚即停止跟随，滚回底部或点回到最新恢复跟随；锚点被删除退回底部；重启不恢复阅读位置；满一小时用时按小时显示。',
        fixtures: [],
        serviceMode: 'real',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          await navigateToWorkbench(runtime.page, { waitForSessionListText: false })
          const restarted = await runtime.restartApp({ prepareUserData: seedScrollHistory })
          const { page } = restarted
          await navigateToWorkbench(page)
          await page
            .getByRole('button', { name: '稍后再说' })
            .click({ timeout: 3_000 })
            .catch(() => undefined)

          const partnerIds = await page.evaluate(
            async (names) => {
              const partners = await window.api.partnerList()
              return names.map((name) => partners.find((item) => item.name === name)?.id || '')
            },
            [LONG_PARTNER_NAME, SHORT_PARTNER_NAME]
          )
          const [longPartnerId, shortPartnerId] = partnerIds
          if (!longPartnerId || !shortPartnerId) throw new Error('seeded partners missing')

          // 明确点开长历史伙伴（应用启动即恢复它；同 id 再点不触发切换）。
          await clickPartner(page, longPartnerId)
          await waitForPartnerContent(page, LONG_LAST_TEXT)
          await settleFrames(page)
          const atOpen = await readScrollProbe(page)
          const openedRunSummary = await page.evaluate(async (partnerId) => {
            const response = await window.api.partnerOpen({ partnerId, limit: 30 })
            return {
              messageCount: response.messages.length,
              hasMoreBefore: response.hasMoreBefore
            }
          }, longPartnerId)
          const hourDurationTexts = await page.evaluate((durationPrefix) => {
            return Array.from(document.querySelectorAll(`[data-testid^="${durationPrefix}-"]`))
              .map((node) => (node.textContent || '').trim())
              .filter((text) => text.includes('小时'))
          }, workbenchSelectors.assistantRunDurationPrefix)

          // 0) 贴底状态下的稳定性：窗口变矮再恢复，仍贴底。
          const restoreFirstWindow = await resizeWindowHeight(restarted.electronApp, page, 640)
          await page.waitForFunction(() => window.innerHeight < 760, undefined, { timeout: 10_000 })
          await settleFrames(page)
          const afterShrink = await readScrollProbe(page)
          await restoreFirstWindow()
          await page.waitForFunction(() => window.innerHeight >= 760, undefined, {
            timeout: 10_000
          })
          await settleFrames(page)
          const afterRestoreSize = await readScrollProbe(page)

          // 1) 真实滚轮上滚：立即停止跟随，出现「回到最新」，再滚一段停在明显非底部。
          const scrollerBox = await page.locator('.nc-document-scroll').boundingBox()
          if (!scrollerBox) throw new Error('scroller box unavailable')
          await scrollByWheel(page, scrollerBox, -600, 2)
          await page.waitForTimeout(220)
          const scrolledUp = await readScrollProbe(page)
          await scrollByWheel(page, scrollerBox, -900, 2)
          await page.waitForTimeout(220)
          const parked = await readScrollProbe(page)
          const parkedMessages = parked.messages.filter((item) => item.includesLong)
          const parkedAnchor =
            parkedMessages.find((item) => item.bottom > 0.5) || parkedMessages.at(-1)
          if (!parkedAnchor) throw new Error('no parked anchor message')

          // 2) 切到短历史伙伴：本就贴底，加载后落到底部。
          await clickPartner(page, shortPartnerId)
          await waitForPartnerContent(page, SHORT_LAST_TEXT)
          await settleFrames(page, 300)
          const shortProbe = await readScrollProbe(page)

          // 3) 切回长历史伙伴：切回途中不先闪着落底，最终恢复离开时的消息与视口偏移。
          await clickPartner(page, longPartnerId)
          const switchSamples: Array<{ distance: number; longShown: boolean }> = []
          const samplingDeadline = Date.now() + 900
          while (Date.now() < samplingDeadline) {
            const probe = await readScrollProbe(page).catch(() => null)
            if (probe) {
              switchSamples.push({
                distance: probe.distanceToBottom,
                longShown: probe.messages.some((item) => item.includesLong)
              })
            }
            await new Promise((resolve) => setTimeout(resolve, 15))
          }
          await settleFrames(page, 260)
          const longReturned = await readScrollProbe(page)
          const longSamples = switchSamples.filter((sample) => sample.longShown)
          const returnedAnchor = longReturned.messages.find(
            (item) => item.messageId === parkedAnchor.messageId
          )
          const anchorOffsetDrift =
            returnedAnchor === undefined
              ? Number.POSITIVE_INFINITY
              : Math.abs(returnedAnchor.top - parkedAnchor.top)
          const longSamplesNeverBottom =
            longSamples.length > 0 && longSamples.every((sample) => sample.distance > 20)

          // 4) 用户再滚到底部：恢复跟随；随后窗口再次变矮、恢复仍贴底。
          await scrollByWheel(page, scrollerBox, 600, 16)
          await waitUntil(async () => (await readScrollProbe(page)).distanceToBottom <= 1.5, 5_000)
          const userReturnedBottom = await readScrollProbe(page)
          const restoreGrowWindow = await resizeWindowHeight(restarted.electronApp, page, 560)
          await page.waitForFunction(() => window.innerHeight < 700, undefined, { timeout: 10_000 })
          await settleFrames(page)
          const followAfterShrink = await readScrollProbe(page)
          await restoreGrowWindow()
          await page.waitForFunction(() => window.innerHeight >= 760, undefined, {
            timeout: 10_000
          })
          await settleFrames(page)
          const followAfterRestore = await readScrollProbe(page)

          await runtime.captureScreenshot({
            name: 'partner-scroll-follow-after-window-resize',
            message: '贴底伙伴经窗口变矮再恢复后仍停在底部。'
          })

          // 5) 锚点消息已不存在：在长历史伙伴离开时位于中段，切到短伙伴后删除锚点所属 run，
          //    再切回长伙伴应退回底部并恢复跟随，不卡在恢复态。
          await scrollByWheel(page, scrollerBox, -1200, 3)
          await page.waitForTimeout(220)
          const parkedForDelete = await readScrollProbe(page)
          const deleteAnchor =
            parkedForDelete.messages.find((item) => item.bottom > 0.5) ||
            parkedForDelete.messages.at(-1)
          if (!deleteAnchor) throw new Error('no anchor for delete case')
          const parkedForDeleteDistance = parkedForDelete.distanceToBottom

          await clickPartner(page, shortPartnerId)
          await waitForPartnerContent(page, SHORT_LAST_TEXT)
          await settleFrames(page, 300)

          const db = new DatabaseSync(path.join(runtime.userDataDir, 'app.sqlite'))
          try {
            db.exec('PRAGMA busy_timeout = 5000')
            const result = db
              .prepare(
                'DELETE FROM ai_run WHERE partner_id = ? AND (user_message_id = ? OR assistant_message_id = ?)'
              )
              .run(longPartnerId, deleteAnchor.messageId, deleteAnchor.messageId)
            if (Number(result.changes) !== 1) {
              throw new Error(
                `expected to delete one seeded run, deleted ${String(result.changes)}`
              )
            }
          } finally {
            db.close()
          }
          await clickPartner(page, longPartnerId)
          await waitForPartnerContent(page, LONG_LAST_TEXT)
          await settleFrames(page, 500)
          const afterMissingAnchor = await readScrollProbe(page)
          const deletedMessageAbsent = !afterMissingAnchor.messages.some(
            (item) => item.messageId === deleteAnchor.messageId
          )

          // 删除后仍在同一会话里验证「回到最新」按钮可恢复跟随：先上滚，再点按钮回底。
          await scrollByWheel(page, scrollerBox, -900, 2)
          await page.waitForTimeout(220)
          const beforeClickLatest = await readScrollProbe(page)
          const latestButton = getWorkbenchLocator(page, workbenchSelectors.scrollToLatestButton)
          await latestButton.waitFor({ state: 'visible', timeout: 5_000 })
          await latestButton.click()
          await waitUntil(async () => {
            const probe = await readScrollProbe(page)
            return probe.distanceToBottom <= 1.5
          }, 5_000)
          await page.waitForTimeout(200)
          const afterClickLatest = await readScrollProbe(page)

          // 6) 只记内存：离开长伙伴时停在中段（进程内已记住），重启后回到该伙伴底部。
          await scrollByWheel(page, scrollerBox, -1200, 3)
          await page.waitForTimeout(220)
          const beforeRestart = await readScrollProbe(page)
          const restartedAgain = await runtime.restartApp()
          const pageAfterRestart = restartedAgain.page
          await navigateToWorkbench(pageAfterRestart)
          await clickPartner(pageAfterRestart, longPartnerId)
          await waitForPartnerContent(pageAfterRestart, LONG_LAST_TEXT)
          await settleFrames(pageAfterRestart, 400)
          const afterRestartProbe = await readScrollProbe(pageAfterRestart)
          const outline = pageAfterRestart.getByTestId(workbenchSelectors.conversationOutline)
          await outline.waitFor({ timeout: 5000 })
          expect(await outline.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none')
          const tick = '.nc-conversation-outline-tick'
          const current = outline.locator('[aria-current="true"] ' + tick)
          const other = outline.locator('button:not([aria-current])').first()
          await other.waitFor({ timeout: 5000 })
          const width = () => other.locator(tick).evaluate((el) => el.getBoundingClientRect().width)
          const idle = await width()
          // Fractional display scaling can make an 8px tick measure just under 8 CSS pixels.
          expect([8, 15, 22]).toContain(Math.round(idle))
          await other.hover()
          await expect.poll(width).toBeGreaterThan(idle)
          await pageAfterRestart.mouse.move(0, 0)
          await expect.poll(width).toBe(idle)

          // 用键盘移回同一刻度，排除鼠标悬停和当前项样式的影响。
          await other.focus()
          await pageAfterRestart.keyboard.press('Tab')
          await pageAfterRestart.keyboard.press('Shift+Tab')
          expect(await other.evaluate((el) => el.matches(':focus-visible:not(:hover)'))).toBe(true)
          await expect.poll(width).toBeGreaterThan(idle)
          await pageAfterRestart.keyboard.press('Tab')
          await expect.poll(width).toBe(idle)

          await other.click()
          await pageAfterRestart.mouse.move(0, 0)
          await expect
            .poll(() =>
              current.evaluateAll((items) => items[0]?.getBoundingClientRect().width ?? 0)
            )
            .toBeGreaterThan(idle)

          return {
            openedRunSummary,
            hourDurationTexts,
            openedMessageCount: atOpen.messages.length,
            openedDistance: atOpen.distanceToBottom,
            afterShrinkDistance: afterShrink.distanceToBottom,
            afterRestoreDistance: afterRestoreSize.distanceToBottom,
            scrolledUpDistance: scrolledUp.distanceToBottom,
            scrolledUpLatestVisible: scrolledUp.scrollToLatestVisible,
            parkedDistance: parked.distanceToBottom,
            parkedAnchorTop: parkedAnchor.top,
            shortDistance: shortProbe.distanceToBottom,
            shortMessageCount: shortProbe.messages.length,
            switchSampleCount: switchSamples.length,
            longSampleCount: longSamples.length,
            longSamplesNeverBottom,
            returnedAnchorTop: returnedAnchor?.top ?? null,
            anchorOffsetDrift,
            returnedDistance: longReturned.distanceToBottom,
            userReturnedBottomDistance: userReturnedBottom.distanceToBottom,
            followAfterShrinkDistance: followAfterShrink.distanceToBottom,
            followAfterRestoreDistance: followAfterRestore.distanceToBottom,
            parkedForDeleteDistance,
            afterMissingAnchorDistance: afterMissingAnchor.distanceToBottom,
            afterMissingAnchorMessageCount: afterMissingAnchor.messages.length,
            afterMissingAnchorLatestVisible: afterMissingAnchor.scrollToLatestVisible,
            deletedMessageAbsent,
            beforeClickLatestDistance: beforeClickLatest.distanceToBottom,
            afterClickLatestDistance: afterClickLatest.distanceToBottom,
            beforeRestartDistance: beforeRestart.distanceToBottom,
            afterRestartDistance: afterRestartProbe.distanceToBottom,
            afterRestartHasLongMessages: afterRestartProbe.messages.some(
              (item) => item.includesLong
            )
          }
        },
        assert: async (result, runtime) => {
          const hourOk = result.hourDurationTexts.some((text) =>
            /^用时\s*1小时5分钟7秒$/u.test(text)
          )
          const openedRunOk =
            result.openedRunSummary.messageCount === FIRST_PAGE_RUNS * 2 &&
            result.openedRunSummary.hasMoreBefore === true &&
            result.openedMessageCount === FIRST_PAGE_RUNS * 2
          await runtime.assertThat(
            openedRunOk &&
              hourOk &&
              result.openedDistance <= 1.5 &&
              result.afterShrinkDistance <= 1.5 &&
              result.afterRestoreDistance <= 1.5 &&
              result.scrolledUpDistance > 80 &&
              result.scrolledUpLatestVisible &&
              result.parkedDistance > 80 &&
              result.parkedDistance >= result.scrolledUpDistance &&
              result.shortDistance <= 1.5 &&
              result.shortMessageCount > 0 &&
              result.longSampleCount > 0 &&
              result.longSamplesNeverBottom &&
              result.returnedAnchorTop !== null &&
              Math.abs(result.anchorOffsetDrift) <= 2 &&
              result.returnedDistance > 80 &&
              result.userReturnedBottomDistance <= 1.5 &&
              result.followAfterShrinkDistance <= 1.5 &&
              result.followAfterRestoreDistance <= 1.5 &&
              result.parkedForDeleteDistance > 80 &&
              result.afterMissingAnchorDistance <= 1.5 &&
              result.deletedMessageAbsent &&
              !result.afterMissingAnchorLatestVisible &&
              result.beforeClickLatestDistance > 80 &&
              result.afterClickLatestDistance <= 1.5 &&
              result.beforeRestartDistance > 80 &&
              result.afterRestartDistance <= 1.5 &&
              result.afterRestartHasLongMessages,
            {
              name: 'workbench-partner-switch-scroll-restore',
              message:
                '长历史伙伴打开应贴底并只取最近 30 轮，满一小时用时显示为 1小时5分钟7秒；上滚即停止跟随并出现回到最新；切走再切回应回到同一消息与偏移且中途不闪落底；贴底时窗口变矮/恢复仍贴底；锚点被删除退回底部且不卡住；点回到最新恢复贴底；重启后回到底部（阅读位置只在内存）。',
              data: result
            }
          )
        }
      })
    },
    WORKBENCH_E2E_TIMEOUT_MS * 3
  )
})
