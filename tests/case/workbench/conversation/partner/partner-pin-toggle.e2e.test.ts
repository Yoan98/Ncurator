import { describe, expect, it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  createPartnerThroughWorkbenchUi,
  getWorkbenchLocator,
  navigateToWorkbench,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'partner-pin-toggle'

describe('workbench conversation e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          // 同组拖动、置顶分组边界及重启后的顺序，收发消息期间另验。
          'WB-SESSION-009-AC4',
          'WB-COMPOSER-009-AC12',
          'WB-SESSION-009-AC1',
          'WB-SESSION-009-AC2',
          'WB-SESSION-009-AC3'
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'conversation',
        groups: ['partner'],
        description: '验证伙伴置顶后排到最上方、图钉常驻，且没有「已置顶」分组文案。',
        fixtures: [],
        serviceMode: 'real',
        execution: 'exclusive',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          await navigateToWorkbench(page, { waitForSessionListText: false })
          await createPartnerThroughWorkbenchUi(page, '置顶伙伴 A')
          await createPartnerThroughWorkbenchUi(page, '置顶伙伴 B')
          const listed = await page.evaluate(() => window.api.partnerList())
          const first = listed.find((item) => item.name === '置顶伙伴 A')
          const second = listed.find((item) => item.name === '置顶伙伴 B')
          if (!first || !second) throw new Error('created partners missing')
          const partners = { first, second }

          const partnerA = getWorkbenchLocator(
            page,
            `${workbenchSelectors.partnerItemPrefix}-${partners.first.id}`
          )
          const partnerB = getWorkbenchLocator(
            page,
            `${workbenchSelectors.partnerItemPrefix}-${partners.second.id}`
          )
          await partnerA.waitFor({ state: 'visible' })
          await partnerB.waitFor({ state: 'visible' })
          const pinButton = getWorkbenchLocator(
            page,
            `${workbenchSelectors.partnerPinButtonPrefix}-${partners.first.id}`
          )

          // AC12 的无检索分支，创建及切换空会话不产生工具活动。
          for (const row of [partnerA, partnerB]) {
            await row.click()
            const name = row === partnerA ? first.name : second.name
            await page.getByText(`输入你想让${name}做的事情或者@文件`, { exact: true }).waitFor()
            expect(await page.getByText(/正在检索知识库|已检索知识库/).count()).toBe(0)
          }
          await partnerA.hover()
          const title = await partnerA.getByText(first.name, { exact: true }).boundingBox()
          if (!title) throw new Error('伙伴名称不可见')
          let right = title.x + title.width
          for (const prefix of [
            workbenchSelectors.partnerPinButtonPrefix,
            workbenchSelectors.partnerEditButtonPrefix,
            workbenchSelectors.partnerDeleteButtonPrefix
          ]) {
            const button = page.getByTestId(`${prefix}-${first.id}`)
            await button.hover()
            const rect = await button.boundingBox()
            if (!rect) throw new Error('伙伴操作入口不可见')
            expect(rect.x - right).toBeGreaterThanOrEqual(3)
            right = rect.x + rect.width
            await expect
              .poll(() => button.evaluate((el) => getComputedStyle(el).backgroundColor))
              .not.toBe('rgba(0, 0, 0, 0)')
          }
          await pinButton.click()
          await partnerA.getByRole('button', { name: '取消置顶', exact: true }).waitFor()
          await page.mouse.move(0, 0)
          await pinButton.waitFor({ state: 'visible' })

          const list = getWorkbenchLocator(page, workbenchSelectors.partnersList)
          const firstItemId = await list
            .locator(`[data-testid^="${workbenchSelectors.partnerItemPrefix}-"]`)
            .first()
            .getAttribute('data-testid')
          const pinnedHeadingVisible = await page.getByText('已置顶', { exact: true }).isVisible()
          const pinVisibleWithoutHover = await pinButton.isVisible()

          await createPartnerThroughWorkbenchUi(page, '排序伙伴 C')
          const rows = list.locator(`[data-testid^="${workbenchSelectors.partnerItemPrefix}-"]`)
          const order = async () =>
            rows.evaluateAll((items) => items.map((item) => item.getAttribute('data-testid')))
          const pinnedOrder = await order()
          expect(pinnedOrder).toHaveLength(3)
          expect(pinnedOrder[0]).toBe(firstItemId)
          const target = rows.nth(1)
          await rows.last().dragTo(target, { targetPosition: { x: 20, y: 3 } })
          const sorted = [firstItemId, pinnedOrder[2], pinnedOrder[1]]
          await expect.poll(order).toEqual(sorted)
          await rows.last().dragTo(partnerA)
          expect(await order()).toEqual(sorted)
          await expect
            .poll(async () =>
              (await page.evaluate(() => window.api.partnerList())).map(
                (p) => workbenchSelectors.partnerItemPrefix + '-' + p.id
              )
            )
            .toEqual(sorted)
          await pinButton.click()
          await page.mouse.move(0, 0)
          await pinButton.waitFor({ state: 'hidden' })
          const partnerVisibleAfterUnpin = await partnerA.isVisible()
          const pinHiddenAfterUnpin = !(await pinButton.isVisible())
          const headingAfterUnpin = await page.getByText('已置顶', { exact: true }).isVisible()
          const unpinned = (await page.evaluate(() => window.api.partnerList())).find(
            (item) => item.id === first.id
          )

          await partnerA.hover()
          await pinButton.click()
          await partnerA.getByRole('button', { name: '取消置顶', exact: true }).waitFor()
          const restarted = await runtime.restartApp()
          await navigateToWorkbench(restarted.page)
          const restored = restarted.page
            .getByTestId(workbenchSelectors.partnersList)
            .locator(`[data-testid^="${workbenchSelectors.partnerItemPrefix}-"]`)
          await expect
            .poll(() =>
              restored.evaluateAll((items) => items.map((item) => item.getAttribute('data-testid')))
            )
            .toEqual(sorted)
          await restored.first().getByRole('button', { name: '取消置顶', exact: true }).waitFor()
          return {
            firstItemId,
            expectedFirstTestId: `${workbenchSelectors.partnerItemPrefix}-${partners.first.id}`,
            pinnedHeadingVisible,
            pinVisibleWithoutHover,
            partnerVisibleAfterUnpin,
            pinHiddenAfterUnpin,
            headingAfterUnpin,
            unpinned: unpinned?.pinned === false
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.firstItemId === result.expectedFirstTestId &&
              result.pinnedHeadingVisible === false &&
              result.pinVisibleWithoutHover &&
              result.partnerVisibleAfterUnpin &&
              result.pinHiddenAfterUnpin &&
              !result.headingAfterUnpin &&
              result.unpinned,
            {
              name: 'workbench-partner-pin-toggle',
              message:
                '置顶后应排到最上方且图钉常驻，不出现「已置顶」文案；取消后伙伴仍可见且图钉不再常驻。',
              data: result
            }
          )
          await assertNoWorkbenchFakeSignals(runtime)
        }
      })
    },
    WORKBENCH_E2E_TIMEOUT_MS
  )
})
