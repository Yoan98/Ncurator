import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import ffmpeg from 'ffmpeg-static'
import fs from 'node:fs/promises'
import path from 'node:path'
import { expect, it } from 'vitest'
import { runE2ECase, type E2ETestRuntime } from '../../../../harness/e2e/run-e2e-case'
import {
  createTemporaryWorkbenchWorkspace,
  openWorkbenchWorkspaceFile,
  prepareWorkbenchWorkspaceThroughUi,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

const verifyAudioAndPlaybackErrors = async (
  runtime: E2ETestRuntime,
  rootPath: string,
  open: (name: string) => Promise<void>
): Promise<void> => {
  const { page } = runtime
  await open('silence.wav')
  const audio = page.getByTestId('workbench-audio-preview')
  await audio.getByRole('button', { name: '播放', exact: true }).click({ timeout: 8000 })
  await audio.getByRole('button', { name: '暂停', exact: true }).waitFor({ timeout: 5000 })
  const progress = audio.getByRole('slider', { name: '播放进度' })
  await expect
    .poll(async () => Number(await progress.getAttribute('aria-valuenow')))
    .toBeGreaterThan(0)
  const owner = await runtime.electronApp.browserWindow(page)
  const observer = await owner.evaluateHandle((win) => {
    let paused = false
    const listener = () => {
      paused = true
    }
    win.webContents.on('media-paused', listener)
    return { paused: () => paused, close: () => win.webContents.off('media-paused', listener) }
  })
  try {
    await page
      .getByRole('button', { name: '关闭 silence.wav', exact: true })
      .click({ timeout: 5000 })
    await audio.waitFor({ state: 'detached' })
    await expect
      .poll(() => observer.evaluate((item) => item.paused()), { timeout: 3000 })
      .toBe(true)
  } finally {
    await observer.evaluate((item) => {
      item.close()
    })
    await observer.dispose()
  }
  for (const [extension, kind] of [
    ['wav', '音频'],
    ['mp4', '视频']
  ]) {
    await open('broken.' + extension)
    const error = page.getByText('当前' + kind + '无法播放', { exact: true })
    await error.waitFor({ timeout: 10000 })
    expect(await page.getByRole('button', { name: '系统打开', exact: true }).isEnabled()).toBe(true)
    await fs.copyFile(
      path.join(rootPath, extension === 'wav' ? 'silence.wav' : 'native-video.mp4'),
      path.join(rootPath, 'broken.' + extension)
    )
    await page.getByRole('button', { name: '重试', exact: true }).click({ timeout: 5000 })
    await error.waitFor({ state: 'hidden', timeout: 5000 })
    const recovered = extension === 'wav' ? audio : page.getByTestId('workbench-video-preview')
    await recovered
      .getByRole('button', { name: '播放', exact: true })
      .last()
      .waitFor({ timeout: 10000 })
  }
}

it('media-preview-recovery', async () => {
  await runE2ECase({
    caseId: 'media-preview-recovery',
    domain: 'workbench',
    suite: 'result',
    groups: ['preview'],
    acceptance: [
      // WAV 播放、关闭暂停和文件损坏时重试。外部播放器、转码缓存和授权释放另验。
      'WB-PANEL-006-AC6',
      'WB-PANEL-007-AC3',
      'WB-PANEL-007-AC6',
      'WB-PANEL-007-AC7'
    ],
    description: '播放本地音频后关闭预览，损坏的音视频文件被替换后可重试。',
    fixtures: [],
    serviceMode: 'real',
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const { rootPath } = await createTemporaryWorkbenchWorkspace('media-preview-recovery')
      if (!ffmpeg) throw new Error('FFmpeg is unavailable')
      const execute = promisify(execFile)
      await execute(ffmpeg, [
        '-nostdin',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=black:s=320x180:d=2',
        '-c:v',
        'libx264',
        path.join(rootPath, 'native-video.mp4')
      ])
      await execute(ffmpeg, [
        '-nostdin',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=44100:cl=mono',
        '-t',
        '12',
        path.join(rootPath, 'silence.wav')
      ])
      for (const name of ['broken.wav', 'broken.mp4'])
        await fs.writeFile(path.join(rootPath, name), 'invalid media')

      await prepareWorkbenchWorkspaceThroughUi(page, { rootPath, prepareFiles: false })
      const open = async (name: string): Promise<void> => {
        await openWorkbenchWorkspaceFile(runtime, name)
        if (await page.getByPlaceholder('筛选文件…').isVisible())
          await page.getByTestId(workbenchSelectors.workspaceExplorerToggle).click()
      }

      await verifyAudioAndPlaybackErrors(runtime, rootPath, open)
      const ready = page
        .getByTestId('workbench-video-preview')
        .locator('[data-video-state="ready"]')
      await ready.waitFor({ timeout: 10000 })
      return ready.isVisible()
    },
    assert: async (ready, runtime) =>
      runtime.assertThat(ready, {
        name: 'video-preview-recovered',
        message: '替换源文件并重试后视频恢复可播放状态。'
      })
  })
}, 90000)
