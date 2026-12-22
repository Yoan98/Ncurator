import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadImage } from '@napi-rs/canvas'
import { expect, it } from 'vitest'
import { navigateToSettingsSection } from '../../../../harness/e2e/settings'
import { settingsSelectors } from '../../../../../src/renderer/src/testing/selectors'
import { newTestEmail, withAccountFixture } from '../../../../harness/e2e/account'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  createPartnerThroughWorkbenchUi,
  dismissWorkbenchLlmConfigMissingNotification,
  getWorkbenchLocator,
  recordWorkbenchAiEvidence,
  sendWorkbenchMessage,
  waitForWorkbenchAiRunCompletion,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

// Restore this paid delivery case when the model image generation entry is restored.
it('managed-image-generation', { skip: true, timeout: 300_000 }, async () => {
  await withAccountFixture(async (setup, service) => {
    const model = service.model
    if (!model) throw new Error('Configure the isolated chat model')
    await runE2ECase({
      ...setup,
      acceptance: [], // 当前暂停的生图联调，不计入产品验收。
      caseId: 'managed-image-generation',
      domain: 'workbench',
      suite: 'conversation',
      groups: ['provider-matrix'],
      description: '使用后台配置的生图模型生成 PNG，核对文件和本次扣费。',
      fixtures: [],
      serviceMode: 'fixture',
      fixtureReason: '使用隔离账号和本地账务；默认以可控供应商结果验收，真实渠道复验由 fixture 配置。',
      execution: 'exclusive',
      windowMode: 'visible',
      runMode: 'single',
      execute: async runtime => {
        const { page } = runtime
        await createPartnerThroughWorkbenchUi(page, '生图交付回归')
        await dismissWorkbenchLlmConfigMissingNotification(page)
        const picker = getWorkbenchLocator(page, workbenchSelectors.modelSelect).getByRole('button')
        const email = newTestEmail('image-delivery')
        let web = await service.browserPage()
        await service.authorize(runtime, web, email)
        web = await service.continueInBrowser(web)
        await service.recharge(web)
        const workbenchUrl = page.url()
        await navigateToSettingsSection(page, 'general')
        await page.getByText(/生成一张图约 ¥0\.18$|About ¥0\.18 per generated image/).waitFor()
        await page.getByTestId(settingsSelectors.imageGenerationSwitch).click()
        await expect.poll(() => page.evaluate(async () => (await window.api.appSettingsGet()).imageGenerationEnabled)).toBe(true)
        await page.goto(workbenchUrl)
        await picker.click()
        await page.getByTestId(workbenchSelectors.modelSelectManagedOptionPrefix + '-' + model.id).click()
        const directory = await mkdtemp(join(tmpdir(), 'ncurator-image-delivery-'))
        runtime.registerResource({ name: 'image-output', phase: 'after-app-close',
          dispose: () => rm(directory, { recursive: true, force: true }) })
        const output = join(directory, 'banner.png')
        const started = Date.now()
        await sendWorkbenchMessage(page, '请生成一张蓝天和山的 1600x1000 横幅，保存到「' + output + '」。')
        const evidence = await waitForWorkbenchAiRunCompletion(runtime, started, model.label, 180_000)
        const decoded = await loadImage(await readFile(output))
        expect([decoded.width, decoded.height]).toEqual([1600, 1000])
        const generated = (await service.evidence(email)).calls.filter(call => call.modelType === 'image')
        expect(generated).toHaveLength(1)
        expect(generated[0]).toMatchObject({ feeDecision: 'charge', paidAmount: '18000000', inputImageCount: 0,
          outputImageCount: 1, outputWidth: 1600, outputHeight: 1000 })
        recordWorkbenchAiEvidence(runtime, evidence, 1)
        await runtime.captureScreenshot({ name: 'image-delivered', message: '桌面生图完成后显示结果' })
        return { count: generated.length, artifacts: evidence.events.filter(event => event.type === 'file_artifact').length }
      },
      assert: async (result, runtime) => runtime.assertThat(result.count === 1 && result.artifacts === 1, {
        name: 'charged-and-delivered-once', message: '一次生图调用对应一笔扣费和一份交付记录', data: result
      })
    })
  })
})
