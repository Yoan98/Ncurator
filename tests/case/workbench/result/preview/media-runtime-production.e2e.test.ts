import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { describe, it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import { resolveRunArtifactsDir } from '../../../../harness/core/write-run-log'
import {
  setupWorkbenchWithTempWorkspace,
  workbenchSelectors,
  waitForWorkbenchAiRunCompletion,
  recordWorkbenchAiEvidence,
  getWorkbenchPrefixLocator,
  waitForApplyEntryByFileName,
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'media-runtime-production',
  execute = promisify(execFile)
describe('production media runtime', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          'WB-IMAGE-001-AC1',
          'WB-IMAGE-001-AC2',
          'WB-IMAGE-001-AC4',
          'WB-VIDEO-001-AC1',
          'WB-VIDEO-001-AC3',
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'result',
        groups: ['preview'],
        description: '实际应用与正式包中的绘画、剪辑、来源及资源释放。',
        fixtures: [],
        knowledge: 'none',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        extraEnv: process.platform === 'darwin' ? { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } : {},
        execute: async (runtime) => {
          const { page } = runtime,
            setup = await setupWorkbenchWithTempWorkspace(page, {
              caseId: CASE_ID
            })
          const motion = path.join(setup.workspace.rootPath, 'motion.mp4'),
            final = path.join(setup.workspace.rootPath, 'final.mp4')
          const drawingDir = path.join(setup.workspace.rootPath, 'animation'),
            editPath = path.join(setup.workspace.rootPath, '剪辑工程.json')
          const windowsBefore = await runtime.electronApp.evaluate(
            ({ BrowserWindow }) => BrowserWindow.getAllWindows().length
          )
          const applicationPid = await runtime.electronApp.evaluate(() => process.pid)
          let peakTreeRssBytes = 0,
            sampling = false
          const sample = async () => {
            if (sampling || process.platform === 'win32') return
            sampling = true
            try {
              const { stdout } = await execute('ps', ['-axo', 'pid=,ppid=,rss='], { timeout: 3000 })
              const rows = stdout
                  .trim()
                  .split('\n')
                  .map((line) => line.trim().split(/\s+/u).map(Number)),
                pids = new Set([applicationPid])
              for (let changed = true; changed; ) {
                changed = false
                for (const [pid, parent] of rows)
                  if (pids.has(parent) && !pids.has(pid)) {
                    pids.add(pid)
                    changed = true
                  }
              }
              peakTreeRssBytes = Math.max(
                peakTreeRssBytes,
                rows.reduce((sum, [pid, , rss]) => sum + (pids.has(pid) ? rss * 1024 : 0), 0)
              )
            } finally {
              sampling = false
            }
          }
          await sample()
          const timer = setInterval(() => void sample().catch(() => {}), 1000)
          const started = Date.now()
          try {
            const composer = page.getByTestId(workbenchSelectors.input)
            await composer.fill(
              `做两份视频：先做1秒、320×180、10帧每秒的小动画，卡通纸飞机沿弧线从左下飞到右上，留下逐渐消失的点状尾迹，白底、固定黑色标题“出发”，保存为 ${motion}；然后以这份动画为素材，只保留前0.8秒，加上底部中文字幕“完成”，正式成片保存为 ${final}。动画源码放在 ${drawingDir}，场景入口配置命名为 motion.json，剪辑工程保存为 ${editPath}。这些就是全部要求，直接制作即可。`
            )
            await composer.press('Enter')
            const evidence = await waitForWorkbenchAiRunCompletion(
              runtime,
              started,
              setup.env.modelName,
              WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
              { page, blockerPolicy: 'auto_approve' }
            )
            recordWorkbenchAiEvidence(runtime, evidence, 1)
            const tools = evidence.events
              .filter((event) => event.type === 'tool_call_started')
              .map((event) => event.toolName)
            const readJson = async (file: string) => JSON.parse(await fs.readFile(file, 'utf8'))
            const scene = await readJson(path.join(drawingDir, 'motion.json'))
            const root = await runtime.electronApp.evaluate(
              ({ app }) => process.env.NCURATOR_USER_DATA_PATH || app.getPath('userData')
            )
            const partners = path.join(root, 'partners')
            const files = await fs.readdir(partners, { recursive: true })
            const exports = files.filter(
              (file) =>
                file.includes(path.join('assets', 'video-exports') + path.sep) &&
                file.endsWith('.json')
            )
            const origins = await Promise.all(
              exports.map((file) => readJson(path.join(partners, file)))
            )
            const noCopies = !files.some(
              (file) =>
                /video-snapshots|video-reference-/.test(file) ||
                (file.includes('file-changes') && /\.(mp4|webm)$/i.test(file))
            )
            const recipe = await readJson(editPath)
            const sources =
              (await fs.stat(path.join(drawingDir, scene.entry ?? 'scene.mjs'))).size > 0 &&
              noCopies &&
              origins.some(
                (item) => item.projectPath === editPath && item.start === 0 && !item.project
              ) &&
              recipe.clips.some((clip: { text?: string }) =>
                JSON.stringify(clip.text ?? '').includes('完成')
              ) &&
              recipe.clips.some(
                (clip: { path?: string }) =>
                  clip.path && path.resolve(path.dirname(editPath), clip.path) === motion
              )
            const output = resolveRunArtifactsDir({
              scope: 'workbench/result/preview',
              caseId: CASE_ID,
              runId: runtime.runId
            })
            await fs.mkdir(path.join(output, 'media'), { recursive: true })
            await fs.copyFile(motion, path.join(output, 'media/motion.mp4'))
            await fs.copyFile(final, path.join(output, 'media/final.mp4'))
            await fs.cp(drawingDir, path.join(output, 'media/animation'), { recursive: true })
            await fs.copyFile(editPath, path.join(output, 'media/film.json'))
            const more = getWorkbenchPrefixLocator(
              page,
              workbenchSelectors.assistantTurnApplyCollapsePrefix
            ).last()
            if (await more.isVisible()) await more.click()
            await (await waitForApplyEntryByFileName(page, 'final.mp4')).click()
            await page
              .getByTestId('workbench-video-preview')
              .locator('[data-video-state="ready"]')
              .waitFor({ timeout: 30000 })
            await page
              .getByTestId(workbenchSelectors.documentToolbar)
              .getByRole('button', { name: '编辑', exact: true })
              .click()
            const editor = page.getByTestId('video-workbench')
            await editor.getByRole('button', { name: '文字意见', exact: true }).click()
            await editor
              .getByRole('textbox', { name: '画面文字意见', exact: true })
              .fill('检查这一帧。')
            await editor
              .locator('.nc-video-text-opinion')
              .getByRole('button', { name: '保存', exact: true })
              .click()
            const token = page
              .getByTestId(workbenchSelectors.referenceField)
              .locator('[data-role="video-feedback-group"]')
            const heading = token.getByRole('button', { name: /^final\.mp4 · /u })
            await heading.waitFor()
            // ReferenceName renders the stem and extension in separate flex items.
            const outputLabel =
              (await heading.innerText()).replace(/\r?\n/g, '').startsWith('final.mp4') &&
              (await heading.getAttribute('title')) === final
            const snapshot = await page.evaluate(async (file) => {
              const preview = await window.api.previewVideoOpen({ source: file })
              await window.api.previewResourceRelease(preview.id)
              return {
                width: preview.width ?? null,
                height: preview.height ?? null,
                duration: preview.duration ?? null
              }
            }, final)
            const windowsAfter = await runtime.electronApp.evaluate(({ BrowserWindow, app }) => ({
              windows: BrowserWindow.getAllWindows().length,
              packaged: app.isPackaged
            }))
            const report = {
              tools,
              sources,
              outputLabel,
              applicationPid,
              snapshot,
              windowsBefore,
              windowsAfter,
              peakTreeRssBytes,
              samplingIntervalMs: 1000,
              durationMs: Date.now() - started
            }
            await fs.writeFile(
              path.join(output, 'media/runtime.json'),
              JSON.stringify(report, null, 2)
            )
            await runtime.captureArtifact({
              kind: 'other',
              relativePath: 'media/runtime.json',
              message: '真实应用进程树内存采样、来源与释放报告。'
            })
            await runtime.captureScreenshot({
              name: 'media-runtime-final',
              message: '实际安装运行时制作并打开成片。'
            })
            return report
          } finally {
            clearInterval(timer)
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.sources && result.outputLabel && result.tools.includes('terminal_run'),
            {
              name: 'production-media-tools',
              message: '终端交付成片，意见引用实际文件，伙伴只保留轻量导出来源。',
              data: result
            }
          )
          await runtime.assertThat(
            result.snapshot.width === 320 &&
              result.snapshot.height === 180 &&
              Math.abs((result.snapshot.duration || 0) - 0.8) < 0.15 &&
              result.windowsAfter.windows === result.windowsBefore,
            {
              name: 'production-media-lifecycle',
              message: '成片可解码、时长正确，绘图窗口已释放。',
              data: result
            }
          )
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS + 180000
  )
})
