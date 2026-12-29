import { createServer, type ServerResponse } from 'node:http'
import { chmod, lstat, mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { QWEN_REPO as MODEL_ID } from '../../../../../src/shared/embeddingModels'
import { vectorSelectors } from '../../../../../src/renderer/src/testing/selectors'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  navigateToSettingsSection,
  waitForSettingsAppReady,
  SETTINGS_LONG_E2E_TIMEOUT_MS
} from '../../../../harness/e2e/settings'

const files = [
  'config.json',
  'special_tokens_map.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'onnx/model_int8.onnx'
]
const weights = 'onnx/model_int8.onnx'

it(
  'vector-model-download-source-switch',
  async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ncurator-vector-switch-'))
    const modelsPath = path.join(tempRoot, 'models')
    const modelDir = path.join(modelsPath, MODEL_ID)
    let defaultAvailable = false
    const freshFiles: string[] = []
    const mirrorFiles: string[] = []
    const pending: ServerResponse[] = []
    // One loopback server exposes both repository protocols. Hold the weights across an
    // application restart. A subsequent fresh install must contain a different set of bytes.
    const server = createServer((request, response) => {
      const url = new URL(request.url || '/', 'http://127.0.0.1')
      const base = '/api/v1/models/' + MODEL_ID + '/repo'
      if (url.pathname === base + '/files') {
        if (!defaultAvailable) return void response.writeHead(500).end('modelscope unavailable')
        return void response.end(
          JSON.stringify({ Data: { Files: files.map((Path) => ({ Path, Type: 'blob' })) } })
        )
      }
      if (url.pathname === base) {
        const file = url.searchParams.get('FilePath') || ''
        freshFiles.push(file)
        return void response.end('fresh:' + file)
      }
      if (url.pathname === '/api/models/' + MODEL_ID)
        return void response.end(
          JSON.stringify({ siblings: files.map((rfilename) => ({ rfilename })) })
        )
      const mirror = '/' + MODEL_ID + '/resolve/main/'
      if (url.pathname.startsWith(mirror)) {
        const file = url.pathname.slice(mirror.length)
        mirrorFiles.push(file)
        if (file === weights) {
          pending.push(response)
          return
        }
        return void response.end('mirror:' + file)
      }
      response.writeHead(404).end()
    })
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', resolve)
      })
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('未启动本机下载镜像')
      const origin = 'http://127.0.0.1:' + address.port
      await runE2ECase({
        caseId: 'vector-model-download-source-switch',
        // POSIX 非 root 的隔离只读目录。Windows 删除失败路径另验。
        requirement: 'SET-VECTOR-003',
        domain: 'settings',
        suite: 'vector',
        description:
          '默认源失败后取消并确认换源，崩溃后自动恢复。删除失败保留安装，删除成功后完整重下。',
        fixtures: [],
        knowledge: 'cold',
        // Real downloader and filesystem, loopback metadata and synthetic model bytes only.
        serviceMode: 'real',
        extraEnv: {
          NCURATOR_MODELS_PATH: modelsPath,
          // Keep WPS registration out of the host's macOS application containers on restart.
          ...(process.platform === 'darwin' && { HOME: tempRoot }),
          NCURATOR_MODELSCOPE_ENDPOINT: origin,
          NCURATOR_HF_MIRROR_ENDPOINT: origin
        },
        execution: 'exclusive',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const model = (prefix: string) => runtime.page.getByTestId(prefix + '-' + MODEL_ID)
          const downloadCalls = async () =>
            (await runtime.collectSignals()).ipcInvokeEntries
              .filter((entry) => entry.name === 'downloadModel')
              .map((entry) => entry.payload)
          const checkFiles = async (source: string) => {
            for (const file of files)
              expect(await readFile(path.join(modelDir, file), 'utf8')).toBe(source + ':' + file)
          }
          await navigateToSettingsSection(page, 'vector')
          expect(
            await page.evaluate(async () => (await window.api.appStartupGetStatus()).distribution)
          ).toBe('domestic')
          await model(vectorSelectors.downloadButtonPrefix).click()
          const error = model(vectorSelectors.errorPrefix)
          await error.waitFor({ state: 'visible', timeout: SETTINGS_LONG_E2E_TIMEOUT_MS })
          expect(await error.innerText()).toContain('下载失败')
          await expect(lstat(modelDir)).rejects.toMatchObject({ code: 'ENOENT' })
          const change = model(vectorSelectors.switchSourceButtonPrefix)
          const chooseMirror = async () => {
            await change.click()
            await page.getByTestId(vectorSelectors.sourceModal).waitFor()
            await page.getByTestId(vectorSelectors.failedSourceTagPrefix + '-modelscope').waitFor()
            await page
              .getByTestId(vectorSelectors.sourceRadioPrefix + '-huggingface-mirror')
              .click()
          }
          await chooseMirror()
          await page.getByTestId(vectorSelectors.sourceCancelButton).click()
          await page.getByTestId(vectorSelectors.sourceModal).waitFor({ state: 'hidden' })
          expect(await error.isVisible()).toBe(true)
          expect(await downloadCalls()).toEqual([{ repoId: MODEL_ID }])
          await chooseMirror()
          expect(await downloadCalls()).toEqual([{ repoId: MODEL_ID }])
          await page.getByTestId(vectorSelectors.sourceConfirmButton).click()
          await expect.poll(() => pending.length, { timeout: 15_000 }).toBe(1)
          const progress = () => model(vectorSelectors.progressPrefix).innerText()
          await expect.poll(progress).toContain(weights)
          const before = await progress()
          expect(before).toContain('4/5')
          const snapshot = {
            repoId: MODEL_ID,
            source: 'huggingface-mirror',
            currentFile: weights,
            completedFiles: 4,
            totalFiles: 5
          }
          expect(await page.evaluate(() => window.api.getActiveDownload())).toMatchObject(snapshot)
          await runtime.restartApp({ crash: true })
          await waitForSettingsAppReady(runtime.page)
          // The transfer resumes before revisiting Settings and without another UI invocation.
          await expect
            .poll(() => runtime.page.evaluate(() => window.api.getActiveDownload()))
            .toMatchObject(snapshot)
          await expect.poll(() => pending.length, { timeout: 15_000 }).toBe(2)
          expect(mirrorFiles).toEqual([...files, weights])
          await navigateToSettingsSection(runtime.page, 'vector')
          await expect.poll(progress).toBe(before)
          expect(await downloadCalls()).toStrictEqual([
            { repoId: MODEL_ID },
            { repoId: MODEL_ID, source: 'huggingface-mirror' }
          ])
          pending[1].end('mirror:' + weights)
          await model(vectorSelectors.installedBadgePrefix).waitFor()
          await checkFiles('mirror')
          const remove = async () => {
            await model(vectorSelectors.deleteButtonPrefix).click()
            await model(vectorSelectors.deleteConfirmButtonPrefix).click()
          }
          const canDenyWrite = process.platform !== 'win32' && process.getuid?.() !== 0
          if (canDenyWrite) {
            const onnx = path.join(modelDir, 'onnx')
            try {
              await chmod(onnx, 0o555)
              await chmod(modelDir, 0o555)
              await remove()
              const alert = runtime.page.getByTestId(vectorSelectors.modelError)
              await expect.poll(() => alert.innerText()).toMatch(/EACCES|permission denied|权限/i)
              expect(await model(vectorSelectors.installedBadgePrefix).isVisible()).toBe(true)
              await checkFiles('mirror')
            } finally {
              await chmod(modelDir, 0o755)
              await chmod(onnx, 0o755)
            }
          } else {
            runtime.signal({
              name: 'delete-denial-unverified',
              message:
                'Windows 或 root 无法用 POSIX 目录权限制造删除失败，未执行删除失败分支。'
            })
          }
          await remove()
          await model(vectorSelectors.downloadButtonPrefix).waitFor()
          await expect(lstat(modelDir)).rejects.toMatchObject({ code: 'ENOENT' })
          defaultAvailable = true
          await model(vectorSelectors.downloadButtonPrefix).click()
          await model(vectorSelectors.installedBadgePrefix).waitFor()
          await checkFiles('fresh')
          return { mirrorFiles, freshFiles, canDenyWrite }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.freshFiles.length === files.length &&
              files.every((name) => result.freshFiles.includes(name)),
            {
              name: 'fresh-vector-model-download',
              message: '删除后全部模型文件均由新下载产生。',
              data: result
            }
          )
        }
      })
    } finally {
      server.closeAllConnections()
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(tempRoot, { recursive: true, force: true })
    }
  },
  5 * 60 * 1000
)
