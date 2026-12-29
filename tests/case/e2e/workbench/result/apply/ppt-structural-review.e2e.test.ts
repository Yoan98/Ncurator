import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { getSlides, getSlideText, loadPresentation } from '@office-kit/pptx'
import { expect, it } from 'vitest'
import { disableHostNotifications, runLocalTerminalTask } from '../../../../../harness/e2e/localChat'
import { writeTextSlides } from '../../../../../harness/e2e/ppt'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  createTemporaryWorkbenchWorkspace,
  getWorkbenchPrefixLocator,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

it('ppt-structural-review', async () => {
  await runE2ECase({
    caseId: 'ppt-structural-review',
    domain: 'workbench',
    suite: 'result',
    groups: ['apply'],
    // Review scrolling keeps the active slide. Wheel gestures on the canvas zoom both sides.
    requirement: 'WB-PPT-002',
    description: '用旧版本保存时拒绝覆盖新内容，核对净变化计数和审核双栏的选中页。',
    fixtures: ['tests/fixtures/workspace'],
    serviceMode: 'fixture',
    fixtureReason: '本机模型只选择固定的演示文稿脚本。桌面真实执行脚本、读取文件并生成审核快照。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const { rootPath } = await createTemporaryWorkbenchWorkspace('ppt-structural-review')
      const source = path.join(rootPath, 'review.pptx')
      const original = ['BeforeOne', 'BeforeTwo', 'RemoveMe', 'KeepMe']
      await writeTextSlides(source, ...original)
      const baseline = await readFile(source)
      await writeFile(
        path.join(rootPath, 'review.mjs'),
        `
        import { Presentation } from '@ncurator/ppt'
        import assert from 'node:assert/strict'
        import { readFile } from 'node:fs/promises'
        const path = 'review.pptx'
        const stale = await Presentation.open(path)
        const deck = await Presentation.open(path)
        const title = i => deck.slides.get(i).textBoxes[0]
        title(1).text = 'AfterOne'
        title(2).text = 'AfterTwo'
        title(3).text = 'ChangedThenDeleted'
        title(3).remove()
        title(4).text = 'Transient'
        title(4).text = 'KeepMe'
        const keep = deck.slides.get(4)
        keep.moveTo(3)
        keep.moveTo(4)
        deck.slides.add().remove()
        const added = deck.slides.add()
        const item = added.addTextBox('Draft', {x:40, y:50, width:300, height:60})
        item.text = 'FinalSlide'
        await deck.save()
        const saved = await readFile(path)
        stale.slides.get(1).textBoxes[0].text = 'StaleEdit'
        await assert.rejects(stale.save(), error => error.code === 'FILE_CHANGED')
        assert.deepEqual(await readFile(path), saved)
      `
      )
      const { chat, result } = await runLocalTerminalTask(runtime, rootPath, {
        message: '修订演示文稿并检查页序',
        command: 'ncurator-ppt run review.mjs',
        maxWaitSeconds: 60
      })
      expect(result).toMatchObject({ ok: true, data: { exitCode: 0 } })
      const updated = await readFile(source)
      expect(updated.equals(baseline)).toBe(false)
      expect(getSlides(await loadPresentation(updated)).map((s) => getSlideText(s).trim())).toEqual(
        ['AfterOne', 'AfterTwo', '', 'KeepMe', 'FinalSlide']
      )
      chat.reply('修订完毕')
      await page.getByText('修订完毕', { exact: true }).first().waitFor({ timeout: 10000 })
      const entries = getWorkbenchPrefixLocator(page, workbenchSelectors.assistantTurnApplyPrefix)
      await expect.poll(() => entries.count(), { timeout: 10000 }).toBe(1)
      await entries.first().click()
      const list = page.getByTestId(workbenchSelectors.pptDiffThumbnails)
      const buttons = list.getByRole('button')
      await expect.poll(() => buttons.count(), { timeout: 15000 }).toBe(4)
      const before = page.getByTestId(workbenchSelectors.pptDiffBefore)
      const after = page.getByTestId(workbenchSelectors.pptDiffAfter)
      // Selectable review content is inline SVG. Wait for both sides to change.
      const readPair = () =>
        Promise.all(
          [before, after].map(async (side) =>
            (await side.locator('svg text').allTextContents()).join('')
          )
        )
      const checkPage = async (index: number, first: string, second: string) => {
        await buttons.nth(index).click()
        await expect.poll(() => list.locator('[aria-current="page"]').count()).toBe(1)
        expect(await buttons.nth(index).getAttribute('aria-current')).toBe('page')
        await expect
          .poll(readPair)
          .toEqual([expect.stringContaining(first), expect.stringContaining(second)])
      }
      await checkPage(1, 'BeforeTwo', 'AfterTwo')
      await after.hover()
      await page.mouse.wheel(0, -300)
      await expect.poll(() => buttons.nth(1).getAttribute('aria-current')).toBe('page')
      expect(await readPair()).toEqual([
        expect.stringContaining('BeforeTwo'),
        expect.stringContaining('AfterTwo')
      ])
      await checkPage(0, 'BeforeOne', 'AfterOne')
      await buttons.last().click()
      await expect.poll(readPair).toEqual(['', expect.stringContaining('FinalSlide')])
      await expect.poll(() => before.locator('svg').count()).toBe(0)
      return await page.locator('.nc-document-counts').innerText()
    },
    assert: async (counts) => {
      expect(counts).toContain('+3')
      expect(counts).toContain('-1')
    }
  })
}, 100000)
