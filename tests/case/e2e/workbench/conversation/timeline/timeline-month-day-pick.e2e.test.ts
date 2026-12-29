import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_E2E_TIMEOUT_MS,
  dismissWorkbenchLlmConfigMissingNotification,
  getWorkbenchLocator,
  getWorkbenchPrefixLocator,
  navigateToWorkbench,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

const execFileAsync = promisify(execFile)

const CASE_ID = 'timeline-month-day-pick'
const TIMELINE_SEED_PARTNER_NAME = '时间轴 · 预览'
const LATER_DAY_TEXT = '[timeline-seed] 上月中旬'
const EARLIEST_DAY_TEXT = '[timeline-seed] 上月上旬'
const LAST_YEAR_TEXT = '[timeline-seed] 去年一月'
const RECENT_DAY_TEXT = '[timeline-seed] 三天前'
const TODAY_TEXT = '[timeline-seed] 今天刚刚说的话'

const seedTimelineIntoUserData = async (userDataDir: string): Promise<void> => {
  const dbPath = path.join(userDataDir, 'app.sqlite')
  await execFileAsync(
    process.execPath,
    [path.join(process.cwd(), 'scripts/dev/seed-partner-timeline.mjs'), '--db', dbPath, '--force'],
    { cwd: process.cwd() }
  )
}

const readTopUserMessage = async (page: Page): Promise<{ text: string; inView: boolean }> =>
  page.evaluate(() => {
    const scroller = document.querySelector('.nc-document-scroll')
    if (!(scroller instanceof HTMLElement)) return { text: '', inView: false }
    const scrollerRect = scroller.getBoundingClientRect()
    const users = [...document.querySelectorAll('[data-message-id][data-testid^="workbench-user-message-"]')]
    const atTop = users.find((element) => {
      const rect = element.getBoundingClientRect()
      return rect.top >= scrollerRect.top - 2 && rect.top <= scrollerRect.top + 80
    })
    const text = ((atTop instanceof HTMLElement ? atTop.innerText : '') || '').replace(/\s+/g, ' ')
    return { text, inView: Boolean(atTop) }
  })

// 从历史数据加载的用户消息，按条确认时间条，避免把相邻消息或回复的时间算在当前消息上。
const checkUserMessageTimes = async (page: Page): Promise<void> => {
  const users = getWorkbenchPrefixLocator(page, workbenchSelectors.userMessagePrefix).filter({
    has: getWorkbenchLocator(page, workbenchSelectors.userMessageReferences)
  })
  for (const [text, expected] of [
    [RECENT_DAY_TEXT, '23:00'],
    ['[timeline-seed] 同日短间隔', null],
    ['[timeline-seed] 正好半小时', '23:59'],
    ['[timeline-seed] 跨日短间隔', '00:03']
  ] as const) {
    const row = users.filter({ hasText: text })
    await row.waitFor({ state: 'visible' })
    const time = row.locator(`[data-testid^="${workbenchSelectors.userMessageTimePrefix}-"]`)
    if (expected === null) {
      expect(await time.count(), text).toBe(0)
    } else {
      expect(await time.isVisible(), text).toBe(true)
      expect(await time.innerText(), text).toContain(expected)
    }
  }
}

const waitForTopUserMatching = async (page: Page, expectedText: string): Promise<void> => {
  await expect.poll(async () => (await readTopUserMessage(page)).text, { timeout: 10000 })
    .toContain(expectedText)
}

const waitForActiveTimelineItem = async (
  page: Page,
  testId: string
): Promise<void> => {
  await page.waitForFunction((id) => {
    const active = document.querySelector(
      '.nc-message-timeline-row.is-active [data-testid^="workbench-timeline-item-"]'
    )
    return active instanceof HTMLElement && active.getAttribute('data-testid') === id
  }, testId)
}

const readActiveTimelineItemTestId = async (page: Page): Promise<string> =>
  page.evaluate(() => {
    const active = document.querySelector(
      '.nc-message-timeline-row.is-active [data-testid^="workbench-timeline-item-"]'
    )
    return active instanceof HTMLElement ? active.getAttribute('data-testid') || '' : ''
  })

const readTimelineSizes = async (page: Page) =>
  page.evaluate(() => {
    const active = document.querySelector(
      '.nc-message-timeline-row.is-active .nc-message-timeline-dot'
    )
    const inactive = document.querySelector(
      '.nc-message-timeline-row:not(.is-active) .nc-message-timeline-dot'
    )
    const labelSize = (dot: Element | null): number => {
      const label = dot?.closest('.nc-message-timeline-row')?.querySelector('.nc-message-timeline-label')
      return label ? Number.parseFloat(getComputedStyle(label).fontSize) : 0
    }
    return {
      activeLabel: labelSize(active),
      inactiveLabel: labelSize(inactive),
      active: active instanceof HTMLElement ? active.getBoundingClientRect().width : 0,
      inactive: inactive instanceof HTMLElement ? inactive.getBoundingClientRect().width : 0
    }
  })

describe('workbench conversation e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        requirement: 'WB-SESSION-010',
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'conversation',
        groups: ['timeline'],
        description:
          '打开伙伴或滚到底部后最新日贴顶且轴高亮该日；近端日第一次点击即贴顶不闪回；月或年节点选天可再选，关闭弹层不穿透。时间条按同日半小时边界和跨日显示。',
        fixtures: [],
        serviceMode: 'fixture',
        fixtureReason: '重启前在隔离用户目录预置跨日历史，真实窗口验证时间条和时间轴，不改变系统时钟。',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          await navigateToWorkbench(runtime.page, { waitForSessionListText: false })
          const restarted = await runtime.restartApp({
            prepareUserData: seedTimelineIntoUserData
          })
          const { page } = restarted
          await navigateToWorkbench(page)
          await page.getByRole('button', { name: '稍后再说' }).click({ timeout: 3_000 }).catch(() => undefined)
          await dismissWorkbenchLlmConfigMissingNotification(page)
          await getWorkbenchPrefixLocator(page, workbenchSelectors.partnerItemPrefix)
            .filter({ hasText: TIMELINE_SEED_PARTNER_NAME })
            .first()
            .click()

          const timeline = getWorkbenchLocator(page, workbenchSelectors.timeline)
          await timeline.waitFor({ state: 'visible' })

          const today = new Date()
          const year = today.getFullYear()
          const month = today.getMonth()
          const todayStart = new Date(year, month, today.getDate()).getTime()
          const expectedTodayActiveId = `${workbenchSelectors.timelineItemPrefix}-day-${todayStart}`
          await waitForTopUserMatching(page, TODAY_TEXT)
          await waitForActiveTimelineItem(page, expectedTodayActiveId)
          const afterOpen = await readTopUserMessage(page)
          const afterOpenActiveId = await readActiveTimelineItemTestId(page)

          const recentDayStart = new Date(year, month, today.getDate() - 3).getTime()
          const recentDayNode = getWorkbenchLocator(
            page,
            `${workbenchSelectors.timelineItemPrefix}-day-${recentDayStart}`
          )
          await recentDayNode.waitFor({ state: 'visible' })
          await recentDayNode.click()
          await waitForTopUserMatching(page, RECENT_DAY_TEXT)
          await waitForActiveTimelineItem(
            page,
            `${workbenchSelectors.timelineItemPrefix}-day-${recentDayStart}`
          )
          const afterRecentClick = await readTopUserMessage(page)
          const afterRecentActiveId = await readActiveTimelineItemTestId(page)
          await page.waitForTimeout(300)
          const afterRecentSettled = await readTopUserMessage(page)
          const afterRecentSettledActiveId = await readActiveTimelineItemTestId(page)
          await runtime.captureScreenshot({
            name: 'timeline-after-recent-day-click',
            message: '近端日节点第一次点击后目标日贴顶，高亮不闪回月节点。'
          })

          await checkUserMessageTimes(page)

          // 一月打开上月时，十二月归到去年的年节点，点击该节点应跳到去年最早的消息。
          const bucket = month === 0
            ? `year-${new Date(year - 1, 0, 1).getTime()}`
            : `month-${new Date(year, month - 1, 1).getTime()}`
          const pickedDayText = LATER_DAY_TEXT
          const earliestDayText = month === 0 ? LAST_YEAR_TEXT : EARLIEST_DAY_TEXT
          const monthSearch = getWorkbenchLocator(
            page,
            `${workbenchSelectors.timelineItemPrefix}-search-${bucket}`
          )
          await monthSearch.waitFor({ state: 'visible' })
          await monthSearch.click()

          const popup = page.locator('.nc-message-timeline-datepicker-popup').last()
          await popup.waitFor({ state: 'visible' })
          const enabledDays = popup.locator(
            '.ant-picker-cell-in-view:not(.ant-picker-cell-disabled)'
          )
          const enabledCount = await enabledDays.count()
          const disabledCount = await popup
            .locator('.ant-picker-cell-in-view.ant-picker-cell-disabled')
            .count()
          // 选择同月两条种子中的较晚日，覆盖选天与月节点跳到最早日的区别。
          const laterDayOfMonth = 18
          const pickedCell = enabledDays.filter({
            has: page.locator('.ant-picker-cell-inner', {
              hasText: new RegExp(`^${String(laterDayOfMonth)}$`)
            })
          })
          await pickedCell.waitFor({ state: 'visible' })
          await pickedCell.click()
          await popup.waitFor({ state: 'hidden' })
          await waitForTopUserMatching(page, pickedDayText)

          const afterPick = await readTopUserMessage(page)
          const sizesAfterPick = await readTimelineSizes(page)
          const axis = await page.getByTestId(workbenchSelectors.timeline).evaluate((root) => {
            const line = getComputedStyle(root, '::before')
            // 月、年节点还含选日按钮，节点间距从上一个完整节点的下沿量到下一个节点的上沿。
            const nodes = [...root.querySelectorAll('.nc-message-timeline-row')]
            const rows = nodes.map((node) => node.getBoundingClientRect())
            const dot = nodes.at(-1)?.querySelector('.nc-message-timeline-dot')?.getBoundingClientRect()
            const anchor = root.parentElement?.querySelector('.nc-timeline-layout-anchor')
            if (rows.length < 3 || !dot || !anchor) throw new Error('缺少时间轴节点或输入区')
            const bottom = root.getBoundingClientRect().bottom - Number.parseFloat(line.bottom)
            const latest = dot.top + dot.height / 2
            return {
              top: Number.parseFloat(line.top),
              endError: Math.abs(bottom - latest),
              composerGap: anchor.getBoundingClientRect().top - latest,
              gaps: rows.slice(1).map((row, i) => row.top - rows[i].bottom)
            }
          })
          expect(axis.top).toBeGreaterThan(0)
          expect(axis.endError).toBeLessThanOrEqual(1)
          expect(axis.composerGap).toBeGreaterThan(0)
          expect(axis.composerGap).toBeLessThan(axis.gaps[0])
          expect(Math.max(...axis.gaps) - Math.min(...axis.gaps)).toBeLessThanOrEqual(1)
          const monthNodeStillPresent = await getWorkbenchLocator(
            page,
            `${workbenchSelectors.timelineItemPrefix}-${bucket}`
          ).isVisible()
          await runtime.captureScreenshot({
            name: 'timeline-after-month-day-pick',
            message: '从月或年节点选择较晚一天后，消息贴顶且原节点保留。'
          })

          await page.evaluate(() => {
            const scroller = document.querySelector('.nc-document-scroll')
            if (scroller instanceof HTMLElement) scroller.scrollTop = scroller.scrollHeight
          })
          await waitForTopUserMatching(page, TODAY_TEXT)
          await waitForActiveTimelineItem(page, expectedTodayActiveId)
          const afterScrollBottom = await readTopUserMessage(page)
          const afterScrollBottomActiveId = await readActiveTimelineItemTestId(page)
          await runtime.captureScreenshot({
            name: 'timeline-after-scroll-bottom',
            message: '滚到底部后今天贴顶，轴高亮今天。'
          })

          await monthSearch.click()
          const popupAgain = page.locator('.nc-message-timeline-datepicker-popup').last()
          await popupAgain.waitFor({ state: 'visible' })
          const sameDayCell = popupAgain
            .locator('.ant-picker-cell-in-view:not(.ant-picker-cell-disabled)')
            .filter({
              has: page.locator('.ant-picker-cell-inner', {
                hasText: new RegExp(`^${String(laterDayOfMonth)}$`)
              })
            })
          await sameDayCell.click()
          await popupAgain.waitFor({ state: 'hidden' })
          await waitForTopUserMatching(page, pickedDayText)
          const afterRepick = await readTopUserMessage(page)

          await getWorkbenchLocator(
            page,
            `${workbenchSelectors.timelineItemPrefix}-${bucket}`
          ).evaluate((element) => {
            if (element instanceof HTMLElement) element.click()
          })
          await waitForTopUserMatching(page, earliestDayText)
          const afterMonthClick = await readTopUserMessage(page)
          await page.waitForTimeout(250)
          const afterMonthClickSettled = await readTopUserMessage(page)
          await runtime.captureScreenshot({
            name: 'timeline-after-month-node-click',
            message: '点击月或年节点后稳定停在该范围最早有消息日。'
          })

          return {
            pickedDayText,
            earliestDayText,
            enabledCount,
            disabledCount,
            laterDayOfMonth,
            monthNodeStillPresent,
            expectedTodayActiveId,
            afterOpenText: afterOpen.text,
            afterOpenInView: afterOpen.inView,
            afterOpenActiveId,
            expectedRecentActiveId: `${workbenchSelectors.timelineItemPrefix}-day-${recentDayStart}`,
            afterRecentClickText: afterRecentClick.text,
            afterRecentClickInView: afterRecentClick.inView,
            afterRecentActiveId,
            afterRecentSettledText: afterRecentSettled.text,
            afterRecentSettledActiveId,
            afterPickText: afterPick.text,
            afterPickInView: afterPick.inView,
            afterScrollBottomText: afterScrollBottom.text,
            afterScrollBottomInView: afterScrollBottom.inView,
            afterScrollBottomActiveId,
            afterRepickText: afterRepick.text,
            afterMonthClickText: afterMonthClick.text,
            afterMonthClickSettledText: afterMonthClickSettled.text,
            activeLabelSize: sizesAfterPick.activeLabel,
            inactiveLabelSize: sizesAfterPick.inactiveLabel,
            activeDotWidth: sizesAfterPick.active,
            inactiveDotWidth: sizesAfterPick.inactive
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.enabledCount >= 2 &&
              result.disabledCount > 0 &&
              result.monthNodeStillPresent &&
              result.afterOpenInView &&
              result.afterOpenText.includes(TODAY_TEXT) &&
              result.afterOpenActiveId === result.expectedTodayActiveId &&
              result.afterRecentClickInView &&
              result.afterRecentClickText.includes(RECENT_DAY_TEXT) &&
              result.afterRecentSettledText === result.afterRecentClickText &&
              result.afterRecentActiveId === result.expectedRecentActiveId &&
              result.afterRecentSettledActiveId === result.expectedRecentActiveId &&
              result.afterPickInView &&
              result.afterPickText.includes(result.pickedDayText) &&
              result.afterScrollBottomInView &&
              result.afterScrollBottomText.includes(TODAY_TEXT) &&
              result.afterScrollBottomActiveId === result.expectedTodayActiveId &&
              result.afterRepickText.includes(result.pickedDayText) &&
              result.afterMonthClickText.includes(result.earliestDayText) &&
              !result.afterMonthClickText.includes(result.pickedDayText) &&
              result.afterMonthClickSettledText === result.afterMonthClickText &&
              result.inactiveLabelSize > 0 &&
              result.activeLabelSize > result.inactiveLabelSize &&
              result.activeDotWidth > result.inactiveDotWidth,
            {
              name: 'workbench-timeline-month-day-pick',
              message:
                '打开或滚到底部后今天应贴顶且轴高亮今天；近端日第一次点击应贴顶且不闪回月；月节点搜索应能选有消息的天并瞬时贴顶，同一天可再选，关闭弹层不得跳到该月最早日，高亮节点应更大。',
              data: result
            }
          )
        }
      })
    },
    WORKBENCH_E2E_TIMEOUT_MS
  )
})
