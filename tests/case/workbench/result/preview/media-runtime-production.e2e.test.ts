import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import ffprobe from '@ffprobe-installer/ffprobe'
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
              caseId: CASE_ID,
              workspaceContents: 'empty'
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
            const { stdout } = await execute(ffprobe.path, [
              '-v',
              'error',
              '-show_entries',
              'format_tags=comment',
              '-of',
              'json',
              final
            ])
            const tag = JSON.parse(stdout).format.tags.comment
            const uuid = /^ncurator-edit\/([a-f0-9-]{36})$/u.exec(tag)?.[1]
            if (!uuid) throw Error('Missing snapshot identity')
            const root = await runtime.electronApp.evaluate(
              ({ app }) => process.env.NCURATOR_USER_DATA_PATH || app.getPath('userData')
            )
            const partners = path.join(root, 'partners')
            const matches: string[] = []
            for (const partner of await fs.readdir(partners)) {
              const candidate = path.join(
                partners,
                partner,
                'runtime',
                'assets',
                'video-snapshots',
                uuid + '.json'
              )
              if (
                await fs.stat(candidate).then(
                  (stat) => stat.isFile(),
                  () => false
                )
              )
                matches.push(candidate)
            }
            if (matches.length !== 1) throw Error('Expected exactly one matching snapshot')
            const snapshotMeta = await readJson(matches[0])
            const snapshotRecipe = snapshotMeta.project
            const noSidecar = await fs.stat(final + '.origin.json').then(
              () => false,
              (e) => e.code === 'ENOENT'
            )
            const recipe = await readJson(editPath)
            const sources =
              (await fs.stat(path.join(drawingDir, scene.entry ?? 'scene.mjs'))).size > 0 &&
              noSidecar &&
              snapshotMeta.sha256 ===
                createHash('sha256')
                  .update(await fs.readFile(final))
                  .digest('hex') &&
              (await fs.realpath(snapshotMeta.projectPath)) === (await fs.realpath(editPath)) &&
              snapshotRecipe.version === recipe.version &&
              snapshotRecipe.clips.some((clip: { text?: string }) =>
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
            await token.waitFor()
            const snapshotLabel = (await token.innerText()).includes('final.mp4')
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
              snapshotLabel,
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
            result.sources && result.snapshotLabel && result.tools.includes('terminal_run'),
            {
              name: 'production-media-tools',
              message: '普通终端交付成片，内嵌标识与当前伙伴的快照一致。',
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
