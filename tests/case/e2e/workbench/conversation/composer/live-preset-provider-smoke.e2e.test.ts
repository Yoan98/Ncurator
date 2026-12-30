import type { Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { listConfiguredLiveLlmTargets } from '../../../../../harness/core/liveProviders'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  WORKBENCH_MODEL_LIST_TIMEOUT_MS,
  createPartnerThroughWorkbenchUi,
  configureLiveModelThroughSettingsUi,
  getWorkbenchLocator,
  navigateToWorkbench,
  recordWorkbenchAiEvidence,
  sendWorkbenchMessage,
  waitForWorkbenchAiRunCompletion,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

const CASE_ID = 'live-preset-provider-smoke'
const PARTNER_NAME = '内置服务商冒烟'

const openModelList = async (page: Page) => {
  const modelSelect = getWorkbenchLocator(page, workbenchSelectors.modelSelect)
  await modelSelect.click()
  const menu = page.locator('.workbench-select-menu.workbench-composer-menu').last()
  await menu.waitFor({ state: 'visible' })
  const current = menu.getByTestId(workbenchSelectors.effortModelName)
  if (await current.isVisible()) await current.click()
  return { menu, modelSelect }
}

const selectPresetModelThroughUi = async (
  page: Page,
  provider: string,
  modelName: string
): Promise<string> => {
  const { menu, modelSelect } = await openModelList(page)
  await menu.getByTestId(workbenchSelectors.modelSelectCustomEntry).click()
  const group = menu
    .locator(`[data-testid^="${workbenchSelectors.modelConfigGroupPrefix}-"]`)
    .filter({ has: page.getByText(provider, { exact: true }) })
  const option = group.getByRole('option').filter({
    has: page.getByText(modelName, { exact: true })
  })
  await option.waitFor({ state: 'visible', timeout: WORKBENCH_MODEL_LIST_TIMEOUT_MS })
  await option.click()
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  return (await modelSelect.innerText()).trim()
}

describe('workbench conversation e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        // 仅在型号提供档位时核对已发送任务的模型快照，未核实上游原始报文、运行中改档或子任务。
        requirement: 'WB-COMPOSER-007',
        requiresConsent: true,
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'conversation',
        groups: ['provider-matrix'],
        description:
          '对已配置 Key 的内置服务商及目录中的免费型号，经 Composer 选模真实发送「你好」。',
        fixtures: [],
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'background',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const targets = listConfiguredLiveLlmTargets()
          if (targets.length === 0) {
            throw new Error(
              'live-preset-provider-smoke 需要至少一个 AI_LIVE_KEY_<PROVIDER>（如 AI_LIVE_KEY_DASHSCOPE）'
            )
          }

          for (const target of targets) {
            await configureLiveModelThroughSettingsUi(page, target)
          }

          await navigateToWorkbench(page, { waitForSessionListText: false })
          await createPartnerThroughWorkbenchUi(page, PARTNER_NAME)

          const results: Array<{
            providerId: string
            modelName: string
            selectedLabel: string
            checkedEffort: string | null
            finalAnswerText: string
          }> = []

          for (const target of targets) {
            const selectedLabel = await selectPresetModelThroughUi(
              page,
              target.label,
              target.modelName
            )
            let checkedEffort: string | null = null
            if (await page.getByTestId(workbenchSelectors.effortPill).isVisible()) {
              await page.getByTestId(workbenchSelectors.modelSelect).click()
              const card = page.getByTestId(workbenchSelectors.effortCard)
              const stop = card.getByRole('radio', { checked: true })
              const prefix = workbenchSelectors.effortStopPrefix + '-'
              const id = await stop.getAttribute('data-testid')
              if (!id?.startsWith(prefix)) throw new Error('无法读取当前思考强度')
              checkedEffort = id.slice(prefix.length)
              expect(checkedEffort).not.toBe('')
              await page.keyboard.press('Escape')
              await card.waitFor({ state: 'hidden' })
            }
            const startedAt = Date.now()
            await sendWorkbenchMessage(page, '你好')
            const evidence = await waitForWorkbenchAiRunCompletion(
              runtime,
              startedAt,
              target.modelName,
              WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
              { page }
            )
            if (checkedEffort) {
              const started = evidence.events.find((event) => event.type === 'run_started')
              if (!started) throw new Error('缺少本轮开始事件')
              const submittedEffort = await page.evaluate(
                async ({ partnerId, runId }) => {
                  const { runs } = await window.api.partnerRunSummaries({ partnerId })
                  return runs.find(({ run }) => run.id === runId)?.run.mainModel?.effort
                },
                { partnerId: started.partnerId, runId: started.runId }
              )
              expect(submittedEffort).toBe(checkedEffort)
            }
            results.push({
              checkedEffort,
              providerId: target.providerId,
              modelName: target.modelName,
              selectedLabel,
              finalAnswerText: evidence.finalAnswerText
            })
            await runtime.captureScreenshot({
              name: `provider-smoke-${target.providerId}`,
              message: `${target.label} (${target.modelName}) 冒烟完成；选中：${selectedLabel}`
            })
          }

          const freeModel = await page.evaluate(async () => {
            const snapshot = await window.api.freeModelsGet()
            return snapshot.models[0] ?? null
          })
          let freeResult: {
            modelName: string
            selectedLabel: string
            completed: boolean
            finalAnswerText: string
          } | null = null
          if (freeModel) {
            const { modelSelect, menu } = await openModelList(page)
            await menu
              .getByTestId(`${workbenchSelectors.modelSelectFreeOptionPrefix}-${freeModel.id}`)
              .click()
            await page.keyboard.press('Escape')
            const selectedLabel = (await modelSelect.innerText()).trim()
            const startedAt = Date.now()
            await sendWorkbenchMessage(page, '你好')
            const evidence = await waitForWorkbenchAiRunCompletion(
              runtime,
              startedAt,
              freeModel.modelName,
              WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
              { page }
            )
            recordWorkbenchAiEvidence(runtime, evidence, 1)
            freeResult = {
              modelName: freeModel.modelName,
              selectedLabel,
              completed: evidence.events.some((event) => event.type === 'run_completed'),
              finalAnswerText: evidence.finalAnswerText
            }
            await runtime.captureScreenshot({
              name: 'free-model-gateway-smoke',
              message: `免费型号 ${freeModel.modelName} 真实调用完成；选中：${selectedLabel}`
            })
          }

          return {
            expectedProviderIds: targets.map((item) => item.providerId),
            results,
            freeModelId: freeModel?.id ?? null,
            freeResult
          }
        },
        assert: async (result, runtime) => {
          const providerIds = result.results.map((item) => item.providerId)
          await runtime.assertThat(
            result.results.length === result.expectedProviderIds.length &&
              result.expectedProviderIds.every((id) => providerIds.includes(id)) &&
              result.results.every(
                (item) =>
                  item.finalAnswerText.trim().length > 0 && item.selectedLabel.trim().length > 0
              ),
            {
              name: 'live-preset-provider-smoke-ok',
              message:
                '必须在设置中创建连接并从对应服务商分组选中指定型号；每个已配置 Key 的内置服务商都应完成一次「你好」live 回答。',
              data: result
            }
          )
          await runtime.assertThat(
            result.freeModelId === null ||
              (result.freeResult?.completed === true &&
                result.freeResult.finalAnswerText.trim().length > 0 &&
                result.freeResult.selectedLabel.trim().length > 0),
            {
              name: 'live-free-model-gateway-smoke-ok',
              message:
                '免费目录非空时，必须经真实免费选项完成一次模型调用；目录为空时明确记录覆盖缺口。',
              data: { freeModelId: result.freeModelId, freeResult: result.freeResult }
            }
          )
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS * 5
  )
})
