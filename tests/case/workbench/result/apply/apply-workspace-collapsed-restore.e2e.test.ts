import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  createPartnerThroughWorkbenchUi,
  getWorkbenchLocator,
  getWorkbenchPrefixLocator,
  insertWorkbenchReferenceToken,
  recordWorkbenchAiEvidence,
  sendWorkbenchMessageWithReferences,
  setupWorkbenchWithTempWorkspace,
  waitForApplyEntry,
  waitForWorkbenchAiRunCompletion,
  waitForWorkbenchApplyPanelReady,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'apply-workspace-collapsed-restore'
const TARGET_FILE = 'workbench-preview.md'
const MARKER = '待办：检查窄屏下的表格显示。'
const PARTNER_B_NAME = '折叠恢复伙伴 B'

const waitForActivePartner = async (
  page: Parameters<typeof getWorkbenchLocator>[0],
  partnerId: string
): Promise<void> => {
  await page.waitForFunction(
    (testId) =>
      document
        .querySelector(`[data-testid="${testId}"]`)
        ?.classList.contains('nc-sidebar-item-active') ?? false,
    `${workbenchSelectors.partnerItemPrefix}-${partnerId}`,
    { timeout: 15_000 }
  )
}

describe('workbench result e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: ['WB-PANEL-001-AC5', 'WB-PANEL-001-AC1'],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'result',
        groups: ['apply'],
        description:
          '真实 AI 修改文件后，审核模式展开状态下折叠面板，切换伙伴再切回时面板必须保持折叠，异步记录刷新不得重新展开。',
        fixtures: ['tests/fixtures/workspace'],
        knowledge: 'cached',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const setup = await setupWorkbenchWithTempWorkspace(page, {
            caseId: CASE_ID
          })
          const targetPath = path.join(setup.workspace.rootPath, TARGET_FILE)
          const beforeText = await fs.readFile(targetPath, 'utf-8')

          const [partnerA] = await page.evaluate(() => window.api.partnerList())
          if (!partnerA) throw new Error('未找到当前伙伴')
          await insertWorkbenchReferenceToken(page, TARGET_FILE)
          const startedAtMs = Date.now()
          await sendWorkbenchMessageWithReferences(
            page,
            `帮我在这份文档末尾另起一行加上“${MARKER}”，其他地方别动。记得保留修改记录，方便我审核和回退。`
          )
          const evidence = await waitForWorkbenchAiRunCompletion(
            runtime,
            startedAtMs,
            setup.env.modelName,
            WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
            { page, blockerPolicy: 'auto_approve' }
          )
          recordWorkbenchAiEvidence(runtime, evidence, 0.8)
          const afterText = await fs.readFile(targetPath, 'utf-8')
          const edit = {
            beforeHasMarker: beforeText.includes(MARKER),
            afterHasMarker: afterText.includes(MARKER),
            hasTargetEdit: evidence.events.some(
              (event) =>
                event.type === 'file_artifact' &&
                event.fileName === TARGET_FILE &&
                event.operation === 'updated' &&
                Boolean(event.applyId)
            ),
            toolNames: evidence.events
              .filter((event) => event.type === 'tool_call_started')
              .map((event) => event.toolName)
          }
          await runtime.assertThat(
            !edit.beforeHasMarker && edit.afterHasMarker && edit.hasTargetEdit,
            {
              name: 'workbench-apply-markdown-edit-ready',
              message: '切换伙伴前，Markdown 原文件应新增标记行并产生文件修改记录。',
              data: edit
            }
          )
          await createPartnerThroughWorkbenchUi(page, PARTNER_B_NAME)
          const partnerB = (await page.evaluate(() => window.api.partnerList())).find(
            (partner) => partner.name === PARTNER_B_NAME
          )
          if (!partnerB) throw new Error('未找到新建伙伴')
          await getWorkbenchLocator(
            page,
            `${workbenchSelectors.partnerItemPrefix}-${partnerA.id}`
          ).click()
          await waitForActivePartner(page, partnerA.id)
          await getWorkbenchLocator(
            page,
            `${workbenchSelectors.partnerItemPrefix}-${partnerB.id}`
          ).waitFor({ state: 'visible', timeout: 15_000 })

          await waitForApplyEntry(page)
          const applyEntry = getWorkbenchPrefixLocator(
            page,
            workbenchSelectors.assistantTurnApplyPrefix
          )
            .filter({ hasText: TARGET_FILE })
            .first()
          await applyEntry.click()
          await waitForWorkbenchApplyPanelReady(page)
          const reviewModeTagCount = await getWorkbenchLocator(
            page,
            workbenchSelectors.documentModeTag
          ).count()

          const collapseToggle = page.getByRole('button', { name: '收起右侧栏' })
          await collapseToggle.click()
          await page.waitForFunction(
            (testId) => document.querySelector(`[data-testid="${testId}"]`) === null,
            workbenchSelectors.contentPanelShell,
            { timeout: 10_000 }
          )
          const shellCountAfterCollapse = await getWorkbenchLocator(
            page,
            workbenchSelectors.contentPanelShell
          ).count()

          await getWorkbenchLocator(
            page,
            `${workbenchSelectors.partnerItemPrefix}-${partnerB.id}`
          ).click()
          await waitForActivePartner(page, partnerB.id)
          const shellCountInPartnerB = await getWorkbenchLocator(
            page,
            workbenchSelectors.contentPanelShell
          ).count()

          await getWorkbenchLocator(
            page,
            `${workbenchSelectors.partnerItemPrefix}-${partnerA.id}`
          ).click()
          await waitForActivePartner(page, partnerA.id)
          await page.waitForTimeout(3000)
          const shellCountAfterRestore = await getWorkbenchLocator(
            page,
            workbenchSelectors.contentPanelShell
          ).count()
          const expandToggleVisibleAfterRestore = await page
            .getByRole('button', { name: '展开右侧栏' })
            .isVisible()
            .catch(() => false)

          await page.getByRole('button', { name: '展开右侧栏' }).click()
          await waitForWorkbenchApplyPanelReady(page)
          // The document path is in the toolbar, not the virtualized diff content.
          const filePath = getWorkbenchLocator(page, workbenchSelectors.documentToolbar).locator(
            '.nc-document-path'
          )
          await filePath.waitFor({ state: 'visible', timeout: 30_000 })
          const diffViewer = getWorkbenchLocator(page, workbenchSelectors.textDiffViewer)
          await diffViewer.waitFor({ state: 'visible', timeout: 30_000 })
          await diffViewer.getByText(MARKER, { exact: true }).waitFor({
            state: 'visible',
            timeout: 30_000
          })
          const panelShowsTargetFile = (await filePath.getAttribute('aria-label')) === targetPath
          const applyTabCount = await getWorkbenchPrefixLocator(
            page,
            workbenchSelectors.resourceTabPrefix
          )
            .filter({ hasText: TARGET_FILE })
            .count()

          return {
            reviewModeTagCount,
            shellCountAfterCollapse,
            shellCountInPartnerB,
            shellCountAfterRestore,
            expandToggleVisibleAfterRestore,
            panelShowsTargetFile,
            applyTabCount
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.reviewModeTagCount === 1 &&
              result.shellCountAfterCollapse === 0 &&
              result.shellCountInPartnerB === 0 &&
              result.shellCountAfterRestore === 0 &&
              result.expandToggleVisibleAfterRestore &&
              result.panelShowsTargetFile &&
              result.applyTabCount === 1,
            {
              name: 'workbench-apply-workspace-collapsed-restore-real',
              message:
                '审核模式展开态折叠后切换伙伴再切回，面板必须保持折叠，异步修改记录刷新不得重新展开；展开后应展示最新审核内容且文件 Tab 保留。',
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
