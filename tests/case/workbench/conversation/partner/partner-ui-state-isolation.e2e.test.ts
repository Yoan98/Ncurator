import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveRunArtifactsDir } from '../../../../harness/core/write-run-log'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_E2E_TIMEOUT_MS,
  getWorkbenchLocator,
  createPartnerThroughWorkbenchUi,
  selectWorkbenchAiPreference,
  selectWorkbenchExecutionPermission,
  openWorkbenchResourceTab,
  setWorkbenchInput,
  ensureWorkbenchContentPanelExpanded,
  navigateToWorkbench,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'partner-ui-state-isolation'

describe('workbench conversation e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          // 检查无伙伴空态及选中伙伴后不可发送的具体提示。
          'WB-COMPOSER-001-AC3',
          'WB-SESSION-008-AC1',
          'WB-SESSION-008-AC2',
          'WB-COMPOSER-007-AC9',
          // 核对切换完成后的输入和面板，不覆盖加载中间帧。
          'WB-SESSION-002-AC2'
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'conversation',
        groups: ['partner'],
        description: '验证两个伙伴的 Composer 和右侧面板状态反复切换后互不覆盖。',
        fixtures: [],
        serviceMode: 'real',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const captureComposer = async (name: string, selection: string) => {
            const trigger = getWorkbenchLocator(page, workbenchSelectors.aiPreferenceSwitch).getByRole('button')
            await expect.poll(() => trigger.getAttribute('aria-label')).toBe(selection)
            expect(await trigger.getAttribute('title')).toBe(selection)
            expect(await trigger.locator('svg').count()).toBe(1)
            const directory = resolveRunArtifactsDir({
              scope: 'workbench/conversation/partner',
              caseId: CASE_ID,
              runId: runtime.runId
            })
            const relativePath = `composer-${name}.png`
            await getWorkbenchLocator(page, workbenchSelectors.composerShell).screenshot({
              path: path.join(directory, relativePath)
            })
            await runtime.captureArtifact({ kind: 'screenshot', relativePath, message: selection })
          }
          await navigateToWorkbench(page, { waitForSessionListText: false })
          const send = page.getByTestId(workbenchSelectors.sendButton)
          expect(await send.count()).toBe(0)
          await createPartnerThroughWorkbenchUi(page, '状态伙伴 A')
          await createPartnerThroughWorkbenchUi(page, '状态伙伴 B')
          const partners = await page.evaluate(() => window.api.partnerList())
          const partnerA = partners.find((item) => item.name === '状态伙伴 A')
          const partnerB = partners.find((item) => item.name === '状态伙伴 B')
          if (!partnerA || !partnerB) throw new Error('created partners missing')
          await getWorkbenchLocator(
            page,
            `${workbenchSelectors.partnerItemPrefix}-${partnerA.id}`
          ).click()
          await page.getByText('找俺干啥？', { exact: true }).waitFor({ state: 'visible' })
          await setWorkbenchInput(page, 'A 独立草稿')
          await expect.poll(() => send.isDisabled()).toBe(true)
          await send.locator('..').hover()
          await page
            .getByRole('tooltip')
            .filter({ hasText: /请先选择主模型|请先登录馆长/ })
            .waitFor({ timeout: 5000 })
          await selectWorkbenchAiPreference(page, '宽松')
          await captureComposer('relaxed', '本地资料 · 宽松')
          await selectWorkbenchAiPreference(page, '严谨')
          await selectWorkbenchExecutionPermission(page, '完全访问')
          await captureComposer('strict', '本地资料 · 严谨')
          await openWorkbenchResourceTab(runtime, 'file')
          await page.waitForFunction(async (partnerId) => {
            const { uiState } = await window.api.partnerOpen({ partnerId })
            return (
              uiState?.composer.aiPreference === 'local_sources_strict' &&
              uiState.composer.executionPermission === 'full_access' &&
              uiState.panel.tabs.some(tab => tab.id === uiState.panel.activeTabId && tab.state.kind === 'file_launcher') &&
              !uiState.panel.collapsed
            )
          }, partnerA.id)
          await getWorkbenchLocator(
            page,
            `${workbenchSelectors.partnerItemPrefix}-${partnerB.id}`
          ).click()
          await page.getByText('找俺干啥？', { exact: true }).waitFor({ state: 'visible' })
          await setWorkbenchInput(page, 'B 独立草稿')
          await selectWorkbenchAiPreference(page, '默认')
          await selectWorkbenchExecutionPermission(page, '审核')
          await captureComposer('default', '默认')
          const toggle = getWorkbenchLocator(page, workbenchSelectors.contentPanelToggle)
          if ((await toggle.getAttribute('aria-label')) === '收起右侧栏') await toggle.click()

          const readOptionalText = async (testId: string) => {
            const locator = getWorkbenchLocator(page, testId)
            return locator.evaluateAll((nodes) => (nodes[0]?.textContent || '').trim())
          }
          const readVisibleState = async () => ({
            input: (
              (await getWorkbenchLocator(page, workbenchSelectors.input).textContent()) || ''
            ).trim(),
            preference: await readOptionalText(workbenchSelectors.aiPreferenceSwitch),
            executionPermission: await readOptionalText(
              workbenchSelectors.executionPermissionSwitch
            ),
            panelText: await readOptionalText(workbenchSelectors.contentPanelShell),
            panelVisible: await page.evaluate(
              (testId) =>
                document
                  .querySelector(`[data-testid="${testId}"]`)
                  ?.getAttribute('data-panel-visible') === 'true',
              workbenchSelectors.contentPanelShell
            )
          })
          const selectPartner = async (id: string, draft: string, panelVisible: boolean) => {
            await getWorkbenchLocator(page, `${workbenchSelectors.partnerItemPrefix}-${id}`).click()
            await page.waitForFunction(
              ({ testId, draft, panelTestId, panelVisible }) =>
                document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ===
                  draft &&
                (document
                  .querySelector(`[data-testid="${panelTestId}"]`)
                  ?.getAttribute('data-panel-visible') ===
                  'true') ===
                  panelVisible,
              {
                testId: workbenchSelectors.input,
                draft,
                panelTestId: workbenchSelectors.contentPanelShell,
                panelVisible
              }
            )
          }

          await selectPartner(partnerA.id, 'A 独立草稿', true)
          const firstA = await readVisibleState()
          await selectPartner(partnerB.id, 'B 独立草稿', false)
          const collapsedB = await readVisibleState()
          await ensureWorkbenchContentPanelExpanded(page)
          const expandedB = await readVisibleState()
          await selectPartner(partnerA.id, 'A 独立草稿', true)
          const secondA = await readVisibleState()
          await selectPartner(partnerB.id, 'B 独立草稿', true)
          const secondB = await readVisibleState()
          const persisted = await page.evaluate(
            async ({ partnerAId, partnerBId }) => {
              const [openedA, openedB] = await Promise.all([
                window.api.partnerOpen({ partnerId: partnerAId }),
                window.api.partnerOpen({ partnerId: partnerBId })
              ])
              return { stateA: openedA.uiState, stateB: openedB.uiState }
            },
            { partnerAId: partnerA.id, partnerBId: partnerB.id }
          )

          return { firstA, collapsedB, expandedB, secondA, secondB, persisted }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.firstA.input === 'A 独立草稿' &&
              result.firstA.preference.includes('本地资料') &&
              result.firstA.executionPermission.includes('完全访问') &&
              result.firstA.panelText.includes('文件') &&
              result.firstA.panelVisible &&
              result.collapsedB.input === 'B 独立草稿' &&
              result.collapsedB.executionPermission.includes('审核') &&
              !result.collapsedB.panelVisible &&
              result.expandedB.panelVisible &&
              result.secondA.input === result.firstA.input &&
              result.secondA.panelText === result.firstA.panelText &&
              result.secondA.executionPermission.includes('完全访问') &&
              result.secondB.input === result.collapsedB.input &&
              result.persisted.stateA?.composer.aiPreference === 'local_sources_strict' &&
              result.persisted.stateA?.composer.executionPermission === 'full_access' &&
              result.persisted.stateA?.panel.tabs.some(tab => tab.id === result.persisted.stateA?.panel.activeTabId && tab.state.kind === 'file_launcher') &&
              result.persisted.stateB?.composer.executionPermission === 'review' &&
              result.persisted.stateB?.panel.collapsed === false,
            {
              name: 'workbench-partner-ui-state-isolation',
              message: 'A/B 伙伴必须恢复各自的输入、执行权限和右侧面板状态。',
              data: {
                firstA: result.firstA,
                collapsedB: result.collapsedB,
                expandedB: result.expandedB,
                secondA: result.secondA,
                secondB: result.secondB,
                savedA: {
                  preference: result.persisted.stateA?.composer.aiPreference ?? null,
                  permission: result.persisted.stateA?.composer.executionPermission ?? null,
                  activeTabId: result.persisted.stateA?.panel.activeTabId ?? null,
                  collapsed: result.persisted.stateA?.panel.collapsed ?? null
                },
                savedB: {
                  permission: result.persisted.stateB?.composer.executionPermission ?? null,
                  collapsed: result.persisted.stateB?.panel.collapsed ?? null
                }
              }
            }
          )
        }
      })
    },
    WORKBENCH_E2E_TIMEOUT_MS
  )
})
