import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import ffmpeg from 'ffmpeg-static'
import { it, expect } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import { startLocalChat, disableHostNotifications } from '../../../../harness/e2e/localChat'
import {
  createTemporaryWorkbenchWorkspace,
  sendWorkbenchMessage,
  waitForWorkbenchAiEvent
} from '../../../../harness/e2e/workbench'

it('audio-message-handoff', async () => {
  await runE2ECase({
    caseId: 'audio-message-handoff',
    domain: 'workbench',
    suite: 'result',
    groups: ['preview'],
    acceptance: ['WB-PANEL-007-AC2', 'WB-PANEL-007-AC5'],
    description: '在回复中的音频条和预览卡片间交接同一段播放。',
    fixtures: ['tests/fixtures/workspace'],
    serviceMode: 'fixture',
    fixtureReason: '本地模型只返回指向临时静音 WAV 的 Markdown，实际渲染和播放由应用完成。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const { rootPath } = await createTemporaryWorkbenchWorkspace('audio-message-handoff')
      if (!ffmpeg) throw Error('missing FFmpeg')
      const file = path.join(rootPath, 'handoff.wav')
      await promisify(execFile)(ffmpeg, [
        '-nostdin',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=44100:cl=mono',
        '-t',
        '60',
        file
      ])
      const chat = await startLocalChat(runtime, '音频伙伴', rootPath)
      chat.reply('录音片段\n\n![录音](<' + file.replaceAll('\\', '/') + '>)')
      await sendWorkbenchMessage(page, '展示录音')
      await waitForWorkbenchAiEvent(runtime, {
        name: '音频回复完成',
        timeoutMs: 10000,
        matches: (e) => e.type === 'run_completed'
      })
      const bar = page.getByTestId('workbench-audio-inline')
      await expect.poll(() => bar.getAttribute('data-audio-state'), { timeout: 9000 }).toBe('ready')
      await bar.getByRole('button', { name: '播放', exact: true }).click({ timeout: 12000 })
      await bar.getByRole('button', { name: '暂停', exact: true }).click({ timeout: 7000 })
      const pos = bar.getByRole('slider', { name: '播放进度' })
      const railBox = await pos.boundingBox()
      if (!railBox) throw Error('播放进度不可见')
      const y = railBox.y + railBox.height / 2
      await page.mouse.move(railBox.x + railBox.width * 0.35, y)
      await page.mouse.down()
      const start = Number(await pos.getAttribute('aria-valuenow'))
      await page.mouse.move(railBox.x + railBox.width * 0.65, y, { steps: 8 })
      await page.mouse.up()
      const current = () => pos.getAttribute('aria-valuenow')
      await expect.poll(async () => Number(await current())).toBeGreaterThan(start + 5)
      await bar.getByRole('button', { name: '播放速度' }).click()
      await bar.getByRole('menuitemradio', { name: '1.5×' }).click()
      await bar.getByRole('button', { name: '音量' }).click()
      const volume = bar.getByRole('slider', { name: '音量' })
      const before = Number(await volume.getAttribute('aria-valuenow'))
      await volume.press(before > 50 ? 'ArrowLeft' : 'ArrowRight')
      const changed = await volume.getAttribute('aria-valuenow')
      expect(Number(changed)).not.toBe(before)
      const second = await current()
      await bar.getByRole('button', { name: '在右侧打开' }).click()
      const panel = page.getByTestId('workbench-audio-preview')
      await panel.waitFor({ timeout: 7000 })
      await expect.poll(() => bar.getAttribute('data-audio-state')).toBe('handed')
      expect(await panel.getByRole('button', { name: '播放速度' }).innerText()).toContain('1.5')
      await expect
        .poll(() => panel.getByRole('slider', { name: '音量' }).getAttribute('aria-valuenow'))
        .toBe(changed)
      const rail = panel.getByRole('slider', { name: '播放进度' })
      await expect.poll(() => rail.getAttribute('aria-valuenow')).toBe(second)
      await rail.press('ArrowRight')
      await expect.poll(() => rail.getAttribute('aria-valuenow')).not.toBe(second)
      const finalPosition = await rail.getAttribute('aria-valuenow')
      await page
        .getByRole('button', { name: '关闭 handoff.wav', exact: true })
        .click({ timeout: 5000 })
      await panel.waitFor({ state: 'detached' })
      await expect.poll(() => bar.getAttribute('data-audio-state')).toBe('ready')
      await expect.poll(current).toBe(finalPosition)
      return {
        state: await bar.getAttribute('data-audio-state'),
        rate: await bar.getByRole('button', { name: '播放速度' }).innerText()
      }
    },
    assert: async (result) => {
      expect(result.state).toBe('ready')
      expect(result.rate).toContain('1.5')
    }
  })
}, 60000)
