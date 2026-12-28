import { describe, expect, it } from 'vitest'
import { partnerMemorySelectors as memorySelectors } from '../../../../../src/renderer/src/testing/selectors'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  createPartnerThroughWorkbenchUi,
  getWorkbenchLocator,
  navigateToWorkbench,
  waitForPartnerMemory,
  waitForVisiblePartnerRow,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'partner-edit'
const ORIGINAL_NAME = '编辑前伙伴'
const UPDATED_NAME = '编辑后伙伴'

describe('workbench conversation e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        // 输入区关联只验证伙伴名称。
        acceptance: [
          'WB-COMPOSER-001-AC4',
          'WB-MEMORY-001-AC1',
          'WB-MEMORY-002-AC1',
          // 核对名称、形象、伙伴身份及记忆隔离，未覆盖已有消息、历史同名数据及删除后的记忆。
          'WB-SESSION-001-AC6',
          'WB-SESSION-001-AC7',
          'WB-SCOPE-001-AC1',
          // 只核对无伙伴时不展示附件入口和发送按钮。
          'WB-COMPOSER-010-AC1',
          'WB-COMPOSER-001-AC2',
          'WB-SESSION-012-AC1',
          'WB-SESSION-012-AC2',
          'WB-SESSION-012-AC3',
          'WB-MEMORY-001-AC2'
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'conversation',
        groups: ['partner'],
        description: '验证侧栏编辑入口复用创建抽屉，保存后更新名称与形象且不新建伙伴。',
        fixtures: [],
        serviceMode: 'real',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          await navigateToWorkbench(page, { waitForSessionListText: false })
          const empty = page.getByTestId(workbenchSelectors.emptyState)
          await empty.waitFor()
          const centered = await empty.locator('p').evaluate((hint) => {
            const box = hint.parentElement!.getBoundingClientRect()
            const text = hint.getBoundingClientRect()
            return (
              Math.abs(text.left + text.width / 2 - box.left - box.width / 2) <= 1 &&
              Math.abs(text.top + text.height / 2 - box.top - box.height / 2) <= 1 &&
              text.width <= 760 &&
              text.height > 0
            )
          })
          expect(centered).toBe(true)
          for (const control of [
            workbenchSelectors.composerShell,
            workbenchSelectors.workspaceSelect,
            workbenchSelectors.attachmentAddButton,
            workbenchSelectors.sendButton
          ]) {
            expect(await page.getByTestId(control).isVisible()).toBe(false)
          }
          await createPartnerThroughWorkbenchUi(page, ORIGINAL_NAME)
          await empty.waitFor({ state: 'hidden' })
          await page.getByTestId(workbenchSelectors.composerShell).waitFor()
          const created = (await page.evaluate(() => window.api.partnerList())).find(
            (item) => item.name === ORIGINAL_NAME
          )
          if (!created) throw new Error('created partner missing')
          await waitForVisiblePartnerRow(page, ORIGINAL_NAME)
          const originalPlaceholder = page.getByText(
            `输入你想让${ORIGINAL_NAME}做的事情或者@文件`,
            { exact: true }
          )
          await originalPlaceholder.waitFor({ state: 'visible' })
          const placeholderBeforeRename = await originalPlaceholder.textContent()

          const partnerItem = getWorkbenchLocator(
            page,
            `${workbenchSelectors.partnerItemPrefix}-${created.id}`
          )
          const editButton = getWorkbenchLocator(
            page,
            `${workbenchSelectors.partnerEditButtonPrefix}-${created.id}`
          )
          await partnerItem.hover()
          await editButton.click({ force: true })

          const nameInput = getWorkbenchLocator(page, workbenchSelectors.createPartnerNameInput)
          await nameInput.waitFor({ state: 'visible' })
          const modal = page.getByRole('dialog').filter({ has: nameInput })
          const modalTitle = ((await modal.locator('.ant-drawer-title').textContent()) || '').trim()
          const prefilledName = await nameInput.inputValue()
          const nameLabelVisible = await modal
            .locator('.nc-configuration-field-label')
            .filter({ hasText: '名称' })
            .isVisible()
          const memoryToggle = modal.getByTestId(memorySelectors.configToggle)
          const memoryDefault = await memoryToggle.getAttribute('aria-checked')
          const memoryConfigLayout = await modal
            .getByTestId(memorySelectors.config)
            .evaluate((section) => {
              const label = section
                .querySelector('.nc-configuration-field-label')!
                .getBoundingClientRect()
              const help = section
                .querySelector('button[aria-label="查看说明"]')!
                .getBoundingClientRect()
              const toggle = section.querySelector('[role="switch"]')!.getBoundingClientRect()
              return {
                switches: section.querySelectorAll('[role="switch"]').length,
                helps: section.querySelectorAll('button[aria-label="查看说明"]').length,
                checkboxes: section.querySelectorAll('input[type="checkbox"]').length,
                centers: [label, help, toggle].map((rect) => rect.top + rect.height / 2),
                ordered: label.right <= help.left && help.right < toggle.left
              }
            })
          await modal
            .getByTestId(memorySelectors.config)
            .getByRole('button', { name: '查看说明', exact: true })
            .hover()
          await page
            .getByRole('tooltip')
            .filter({ hasText: '伙伴会读取全局记忆' })
            .waitFor({ state: 'visible' })
          await memoryToggle.click()
          await nameInput.fill(UPDATED_NAME)
          await modal.getByRole('button', { name: 'pill' }).click()
          await modal.locator('.nc-config-footer .ant-btn-primary').click()
          await waitForVisiblePartnerRow(page, UPDATED_NAME)
          const updatedPlaceholder = page.getByText(`输入你想让${UPDATED_NAME}做的事情或者@文件`, {
            exact: true
          })
          await updatedPlaceholder.waitFor({ state: 'visible' })
          const placeholderAfterRename = await updatedPlaceholder.textContent()
          const memoryDisabledSnapshot = await page.evaluate(
            (id) => window.api.partnerMemoryGet(id),
            created.id
          )
          await partnerItem.hover()
          await editButton.click({ force: true })
          await memoryToggle.waitFor({ state: 'visible' })
          await page.waitForFunction(
            (id) =>
              document.querySelector(`[data-testid="${id}"]`)?.getAttribute('aria-checked') ===
              'false',
            memorySelectors.configToggle
          )
          const memoryReopened = await memoryToggle.getAttribute('aria-checked')
          await memoryToggle.click()
          await runtime.captureScreenshot({
            name: 'partner-memory-single-switch',
            message: '长期记忆文案旁一个问号，右侧一个总开关。'
          })
          await modal.locator('.nc-config-footer .ant-btn-primary').click()
          await waitForPartnerMemory(page, created.id, (snapshot) => snapshot.enabled)

          const updated = await page.evaluate(async (partnerId) => {
            const partners = await window.api.partnerList()
            return {
              count: partners.length,
              partner:
                partners
                  .filter((item) => item.id === partnerId)
                  .map(({ id, name, avatar_shape }) => ({ id, name, avatar_shape }))[0] || null
            }
          }, created.id)
          const listText = (
            (await getWorkbenchLocator(page, workbenchSelectors.partnersList).textContent()) || ''
          ).trim()

          const trigger = page.getByTestId(memorySelectors.trigger)
          await trigger.click()
          const partnerPane = page.getByTestId(`${memorySelectors.panePrefix}-partner`)
          const partnerInput = partnerPane.locator('.monaco-editor textarea').last()
          const emptyPlaceholder = partnerPane.locator('.editor.modified .editorPlaceholder')
          await emptyPlaceholder.waitFor({ state: 'visible' })
          const placeholderText = await emptyPlaceholder.innerText()
          const emptyHeight = await partnerPane
            .locator('.nc-memory-input')
            .evaluate((element) => element.getBoundingClientRect().height)
          const emptyRailHidden = !(await partnerPane.locator('.nc-memory-rail').isVisible())
          await runtime.captureScreenshot({
            name: 'partner-memory-empty',
            message: '紧凑的记忆空态、两个范围的占位提示，未溢出时隐藏滚动条。'
          })
          await partnerInput.focus()
          const longMemory = Array.from(
            { length: 30 },
            (_, i) => `长期偏好${i + 1}：先给结论，再说明依据。`
          ).join('\n')
          await page.keyboard.insertText(longMemory)
          await waitForPartnerMemory(
            page,
            created.id,
            (snapshot) => snapshot.partner.confirmed === longMemory
          )
          await page.waitForFunction((id) => {
            const input = document.querySelector<HTMLElement>(
              `[data-testid="${id}"] .nc-memory-input`
            )
            return (
              input &&
              input.getBoundingClientRect().height > 300 &&
              input.getBoundingClientRect().height <= 361
            )
          }, `${memorySelectors.panePrefix}-partner`)
          const cappedHeight = await partnerPane
            .locator('.nc-memory-input')
            .evaluate((element) => element.getBoundingClientRect().height)
          const longRailVisible = await partnerPane.locator('.nc-memory-rail').isVisible()
          const normalRailStyle = await partnerPane
            .locator('.nc-memory-rail')
            .evaluate((element) => {
              const thumb = element.querySelector<HTMLElement>('.nc-memory-viewport')!
              return {
                width: element.getBoundingClientRect().width,
                radius: getComputedStyle(thumb).borderRadius,
                border: getComputedStyle(thumb).borderTopWidth
              }
            })

          await page.keyboard.press('ControlOrMeta+a')
          const mediumMemory = '第一行\n第二行\n第三行\n第四行'
          await page.keyboard.insertText(mediumMemory)
          await waitForPartnerMemory(
            page,
            created.id,
            (snapshot) => snapshot.partner.confirmed === mediumMemory
          )
          await page.waitForFunction((id) => {
            const input = document.querySelector<HTMLElement>(
              `[data-testid="${id}"] .nc-memory-input`
            )
            return (
              input &&
              input.getBoundingClientRect().height > 100 &&
              input.getBoundingClientRect().height < 200
            )
          }, `${memorySelectors.panePrefix}-partner`)
          const mediumHeight = await partnerPane
            .locator('.nc-memory-input')
            .evaluate((element) => element.getBoundingClientRect().height)
          await page.keyboard.press('ControlOrMeta+a')
          const memoryText = '简明表达，先给结论。'
          await page.keyboard.insertText(memoryText)
          await waitForPartnerMemory(
            page,
            created.id,
            (snapshot) => snapshot.partner.confirmed === memoryText
          )
          await page.keyboard.insertText('优先使用中文。')
          await waitForPartnerMemory(
            page,
            created.id,
            (snapshot) => snapshot.partner.confirmed === memoryText + '优先使用中文。'
          )
          await page.keyboard.press('ControlOrMeta+z')
          await waitForPartnerMemory(
            page,
            created.id,
            (snapshot) => snapshot.partner.confirmed !== memoryText + '优先使用中文。'
          )
          await page.keyboard.press('ControlOrMeta+Shift+z')
          await waitForPartnerMemory(
            page,
            created.id,
            (snapshot) => snapshot.partner.confirmed === memoryText + '优先使用中文。'
          )
          await page.keyboard.press('ControlOrMeta+a')
          await page.keyboard.insertText(memoryText)
          await waitForPartnerMemory(
            page,
            created.id,
            (snapshot) => snapshot.partner.confirmed === memoryText
          )
          await page.getByTestId(`${memorySelectors.tabPrefix}-global`).click()
          const globalPane = page.getByTestId(`${memorySelectors.panePrefix}-global`)
          await globalPane.getByText('仅你可编辑', { exact: false }).waitFor({ state: 'visible' })
          const globalPlaceholder = await globalPane
            .locator('.editor.modified .editorPlaceholder')
            .innerText()
          await globalPane.locator('.monaco-editor textarea').last().focus()
          await page.keyboard.insertText('默认使用简体中文')
          await waitForPartnerMemory(
            page,
            created.id,
            (snapshot) => snapshot.global.confirmed === '默认使用简体中文'
          )
          await trigger.click()
          await trigger.click()
          await partnerPane.waitFor({ state: 'visible' })
          await page.waitForFunction(
            (paneId) =>
              document
                .querySelector(`[data-testid="${paneId}"] .editor.modified .view-lines`)
                ?.textContent?.includes('简明表达'),
            `${memorySelectors.panePrefix}-partner`
          )
          const reopenedText = await partnerPane.locator('.editor.modified .view-lines').innerText()
          const plainEditor = await partnerPane
            .locator('.nc-memory-editor')
            .evaluate((element) => ({
              striped: [...element.querySelectorAll('.diagonal-fill')].some(
                (node) => getComputedStyle(node).backgroundImage !== 'none'
              )
            }))
          const memorySnapshot = await page.evaluate(
            (id) => window.api.partnerMemoryGet(id),
            created.id
          )
          const bottomLine = await partnerPane.locator('.nc-memory-input').evaluate((element) => {
            const style = getComputedStyle(element)
            return {
              bottom: parseFloat(style.borderBottomWidth),
              left: parseFloat(style.borderLeftWidth),
              style: style.borderBottomStyle,
              dpr: window.devicePixelRatio
            }
          })
          await runtime.captureScreenshot({
            name: 'partner-memory-editing',
            message: '记忆气泡、两个 tab 与底边线输入。'
          })
          await trigger.click()
          const secondName = '第二位伙伴'
          await getWorkbenchLocator(page, workbenchSelectors.newPartnerButton).click()
          await nameInput.fill('   ')
          const blankBlocked = await modal
            .locator('.nc-config-footer .ant-btn-primary')
            .isDisabled()
          const duplicate = page.getByText('伙伴名称已存在，请换一个名称', { exact: true })
          await nameInput.fill('  ' + UPDATED_NAME + '  ')
          await nameInput.press('Enter')
          await duplicate.waitFor({ state: 'visible' })
          const rejectedCreation =
            (await nameInput.isVisible()) &&
            (await page.evaluate(() => window.api.partnerList())).length === 1
          await nameInput.fill(secondName)
          await nameInput.press('Enter')
          await waitForVisiblePartnerRow(page, secondName)
          await trigger.click()
          await partnerPane.locator('.nc-memory-note').filter({ hasText: secondName }).waitFor()
          await emptyPlaceholder.waitFor({ state: 'visible' })
          await page.getByTestId(`${memorySelectors.tabPrefix}-global`).click()
          await globalPane.locator('.view-lines').filter({ hasText: '默认使用简体中文' }).waitFor()
          await runtime.captureScreenshot({
            name: 'global-memory-shared',
            message: '新伙伴专属记忆为空，全局记忆沿用用户已保存的内容。'
          })
          await trigger.click()
          await duplicate.waitFor({ state: 'hidden' })
          await partnerItem.hover()
          await editButton.click()
          await nameInput.fill(secondName)
          await nameInput.press('Enter')
          await duplicate.waitFor({ state: 'visible' })
          const rejectedRename =
            (await nameInput.isVisible()) &&
            (await page.evaluate(() => window.api.partnerList())).some(
              (item) => item.id === created.id && item.name === UPDATED_NAME
            )
          return {
            blankBlocked,
            rejectedCreation,
            rejectedRename,
            plainEditor,
            normalRailStyle,
            emptyHeight,
            emptyRailHidden,
            cappedHeight,
            longRailVisible,
            mediumHeight,
            placeholderText,
            globalPlaceholder,
            memoryDefault,
            memoryConfigLayout,
            memoryDisabledSnapshot: { enabled: memoryDisabledSnapshot.enabled },
            memoryReopened,
            memorySnapshot: {
              enabled: memorySnapshot.enabled,
              partner: { confirmed: memorySnapshot.partner.confirmed },
              global: { confirmed: memorySnapshot.global.confirmed }
            },
            reopenedText,
            bottomLine,
            modalTitle,
            prefilledName,
            nameLabelVisible,
            placeholderBeforeRename,
            placeholderAfterRename,
            updated,
            listText
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.blankBlocked && result.rejectedCreation && result.rejectedRename,
            {
              name: 'partner-name-uniqueness',
              message: '空名称不能提交，创建和改名拒绝重名并保留表单与原记录。',
              data: result
            }
          )
          await runtime.assertThat(
            !result.plainEditor.striped &&
              Math.abs(result.normalRailStyle.width - 8) <= 0.05 &&
              result.normalRailStyle.radius === '4px' &&
              result.normalRailStyle.border === '0px' &&
              result.emptyHeight <= 90 &&
              result.emptyRailHidden &&
              result.cappedHeight <= 361 &&
              result.longRailVisible &&
              result.mediumHeight > result.emptyHeight &&
              result.mediumHeight < result.cappedHeight &&
              result.placeholderText.includes('这个伙伴') &&
              result.globalPlaceholder.includes('所有伙伴') &&
              result.memoryDefault === 'true' &&
              result.memoryReopened === 'false' &&
              result.memoryConfigLayout.switches === 1 &&
              result.memoryConfigLayout.helps === 1 &&
              result.memoryConfigLayout.checkboxes === 0 &&
              result.memoryConfigLayout.ordered &&
              Math.max(...result.memoryConfigLayout.centers) -
                Math.min(...result.memoryConfigLayout.centers) <
                1 &&
              !result.memoryDisabledSnapshot.enabled &&
              result.memorySnapshot.partner.confirmed === '简明表达，先给结论。' &&
              result.memorySnapshot.global.confirmed === '默认使用简体中文' &&
              result.memorySnapshot.enabled &&
              result.reopenedText.includes('简明表达') &&
              Math.abs(
                result.bottomLine.bottom -
                  Math.max(1, Math.floor(result.bottomLine.dpr)) / result.bottomLine.dpr
              ) <= 0.05 &&
              result.bottomLine.left === 0 &&
              result.bottomLine.style === 'solid' &&
              result.modalTitle === '编辑伙伴' &&
              result.prefilledName === ORIGINAL_NAME &&
              result.nameLabelVisible &&
              result.placeholderBeforeRename?.includes(ORIGINAL_NAME) === true &&
              result.placeholderAfterRename?.includes(UPDATED_NAME) === true &&
              result.updated.count === 1 &&
              result.updated.partner?.name === UPDATED_NAME &&
              result.updated.partner.avatar_shape === 'pill' &&
              result.listText.includes(UPDATED_NAME) &&
              !result.listText.includes(ORIGINAL_NAME),
            {
              name: 'workbench-partner-edit',
              message: '编辑抽屉应预填原值，保存后仍是同一伙伴且侧栏显示新名称。',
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
