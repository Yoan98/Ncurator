import Database from 'better-sqlite3'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createServer, type ServerResponse } from 'node:http'
import { expect, it } from 'vitest'
import { importSelectors, vectorSelectors } from '../../../../src/renderer/src/testing/selectors'
import { runE2ECase } from '../../../harness/e2e/run-e2e-case'
import {
  addWebSourceThroughSettingsUi,
  createRealWorkspaceWithRoot,
  startLocalSettingsHttpServer,
  waitForWebIndexJobIdle,
  getSettingsLocator,
  navigateToSettingsSection,
  waitForFileIndexJobIdle
} from '../../../harness/e2e/settings'
import { copySettingsWorkspace } from '../workspace/files/realWorkspaceHelpers'

it('remote-vector-rebuild-recovery', async () => {
  const modelsPath = await mkdtemp(path.join(tmpdir(), 'ncurator-vector-empty-'))
  try {
    await runE2ECase({
      knowledge: 'cold',
      extraEnv: { NCURATOR_MODELS_PATH: modelsPath },
      acceptance: [
        'SET-WORKSPACE-004-AC5',
        // 空模型目录阻断两种资料；远程模型可用后均能索引。实际安装恢复另验。
        'SET-WORKSPACE-004-AC6',
        'SET-WEB-004-AC7',
        // 文件索引：取消后迟到的嵌入结果不能提交。
        'SET-WORKSPACE-004-AC16',
        // 仅验证测试连接的鉴权失败和维度，其他网络错误另验。
        'SET-VECTOR-005-AC2',
        // 编辑当前模型时核对名称、密钥、型号和输入上限，端点与在途并发另验。
        'SET-VECTOR-006-AC3',
        'SET-VECTOR-006-AC4',
        // 真实任务期间的 UI 保护，Main 侧拒绝由服务层验证。
        'SET-VECTOR-006-AC5',
        'SET-VECTOR-007-AC5',
        'SET-VECTOR-007-AC6'
      ],
      caseId: 'remote-vector-rebuild-recovery',
      domain: 'settings',
      suite: 'vector',
      description: '通过真实设置界面复验远程文件索引失败、取消、重启和重建。',
      fixtures: ['tests/fixtures/settings/remote-vector-rebuild-recovery'],
      serviceMode: 'real',
      execution: 'exclusive',
      windowMode: 'visible',
      runMode: 'single',
      execute: async (runtime) => {
        let mode: 'success' | 'unauthorized' | 'hold' = 'success'
        let held: { response: ServerResponse; embeddings: object[] } | undefined
        const calls: string[] = []
        let expectedKey = 'isolated-embedding-key'
        const service = createServer(async (request, response) => {
          try {
            if (
              request.method !== 'POST' ||
              request.url !== '/v1/embeddings' ||
              request.headers.authorization !== 'Bearer ' + expectedKey
            ) {
              response.writeHead(403).end()
              return
            }
            const parts: Buffer[] = []
            for await (const chunk of request) parts.push(chunk)
            const { model, input } = JSON.parse(Buffer.concat(parts).toString()) as {
              model: string
              input: string[]
            }
            if (
              !['remote-index-first', 'remote-index-next'].includes(model) ||
              !Array.isArray(input)
            ) {
              response.writeHead(400).end()
              return
            }
            calls.push(model)
            if (mode === 'unauthorized') {
              response
                .writeHead(401, { 'content-type': 'application/json' })
                .end(JSON.stringify({ error: { message: 'isolated remote credentials rejected' } }))
              return
            }
            const embeddings = input.map((_text, index) => ({
              index,
              object: 'embedding',
              embedding: [1, 0, 1, 0]
            }))
            if (mode === 'hold') {
              held = { response, embeddings }
              return
            }
            response
              .writeHead(200, { 'content-type': 'application/json' })
              .end(JSON.stringify({ object: 'list', data: embeddings }))
          } catch {
            response.destroy()
          }
        })
        runtime.registerResource({
          name: 'isolated-remote-vector-service',
          phase: 'after-app-close',
          dispose: async () => {
            service.closeAllConnections()
            if (service.listening)
              await new Promise<void>((resolve) => service.close(() => resolve()))
          }
        })
        await new Promise<void>((resolve, reject) => {
          service.once('error', reject)
          service.listen(0, '127.0.0.1', resolve)
        })
        const address = service.address()
        if (!address || typeof address === 'string') throw new Error('Missing remote fixture port')

        let { page } = runtime
        const rootPath = await copySettingsWorkspace('remote-vector-rebuild-recovery')
        const created = await createRealWorkspaceWithRoot(page, { name: '远程索引恢复', rootPath })
        const workspaceId = created.workspace!.id
        const readIndex = () => page.evaluate(() => window.api.embeddingModelsGet())
        const build = () => getSettingsLocator(page, importSelectors.workspaceQuickPrepareButton)
        const waitForBuildButton = () =>
          expect.poll(() => build().textContent()).toMatch(/更新索引|重新建立索引/u)
        const makeAndSelectModel = async (name: string) => {
          await navigateToSettingsSection(page, 'vector')
          await getSettingsLocator(page, vectorSelectors.remoteAddButton).click()
          await getSettingsLocator(page, vectorSelectors.remoteNameInput).fill(name)
          await getSettingsLocator(page, vectorSelectors.remoteBaseUrlInput).fill(
            'http://127.0.0.1:' + address.port + '/v1'
          )
          await getSettingsLocator(page, vectorSelectors.remoteModelNameInput).fill(name)
          await getSettingsLocator(page, vectorSelectors.remoteApiKeyInput).fill(
            'isolated-embedding-key'
          )
          await getSettingsLocator(page, vectorSelectors.remoteSaveButton).click()
          await expect
            .poll(async () => (await readIndex()).remoteModels.some((model) => model.name === name))
            .toBe(true)
          const saved = (await readIndex()).remoteModels.find((model) => model.name === name)!
          await getSettingsLocator(
            page,
            vectorSelectors.selectButtonPrefix + '-' + saved.id
          ).click()
          if ((await readIndex()).index.hasIndex)
            await page.locator('.ant-popconfirm:visible .ant-btn-primary').click()
          await expect.poll(async () => (await readIndex()).activeModelId).toBe(saved.id)
          return saved.id
        }
        const prepareWorkspace = async () => {
          await navigateToSettingsSection(page, 'workspace')
          await waitForBuildButton()
          await build().click()
        }
        const statuses = async () =>
          (await waitForFileIndexJobIdle(page, workspaceId)).tree.items
            .filter((item) => item.kind === 'file')
            .map((item) => item.index_status)
        const checkMissingModel = async () => {
          const why = page.getByRole('button', { name: '为什么不能更新索引' })
          await why.waitFor()
          expect(
            await page.getByRole('button', { name: '更新索引', exact: true }).isDisabled()
          ).toBe(true)
          await why.hover()
          await page
            .getByText('先下载本地模型，或选择已配置的远程模型。', { exact: true })
            .filter({ visible: true })
            .waitFor()
          await page.mouse.move(0, 0)
        }
        await checkMissingModel()
        const web = await startLocalSettingsHttpServer({
          '/index': {
            body: '<html><head><title>Local article</title></head><body>Local article for indexing.</body></html>'
          }
        })
        runtime.registerResource({
          name: 'local-web-source',
          phase: 'before-app-close',
          dispose: web.close
        })
        await addWebSourceThroughSettingsUi(page, web.url('/index'))
        await checkMissingModel()
        const first = await makeAndSelectModel('remote-index-first')
        await prepareWorkspace()
        await expect.poll(statuses, { timeout: 30_000 }).toEqual(['indexed'])
        expect(calls).toContain('remote-index-first')

        const vector = (id: string) => getSettingsLocator(page, id)
        const edit = (id: string) => vector(vectorSelectors.remoteEditButtonPrefix + '-' + id)
        const save = async () => {
          await vector(vectorSelectors.remoteSaveButton).click()
          await vector(vectorSelectors.remoteModal).waitFor({ state: 'hidden' })
        }
        await navigateToSettingsSection(page, 'vector')
        await edit(first).click()
        await vector(vectorSelectors.remoteNameInput).fill('重命名配置')
        expectedKey = 'isolated-rotated-key'
        await vector(vectorSelectors.remoteApiKeyInput).fill(expectedKey)
        const feedback = vector(vectorSelectors.remoteFeedback)
        mode = 'unauthorized'
        await vector(vectorSelectors.remoteTestButton).click()
        await expect
          .poll(() => feedback.textContent())
          .toMatch(/401|认证|密钥|鉴权|凭证|授权|credentials/i)
        mode = 'success'
        await vector(vectorSelectors.remoteTestButton).click()
        await expect.poll(() => feedback.textContent()).toMatch(/4 维|4 dimensions/)
        const beforeSave = await readIndex()
        expect(beforeSave.activeModelId).toBe(first)
        expect(beforeSave.remoteModels.map((model) => model.name)).toEqual(['remote-index-first'])
        expect(beforeSave.index.staleFileCount).toBe(0)
        await save()
        expect((await readIndex()).index.staleFileCount).toBe(0)
        await edit(first).click()
        await vector(vectorSelectors.remoteModelNameInput).fill('remote-index-next')
        await save()
        expect((await readIndex()).index.staleFileCount).toBe(1)
        await prepareWorkspace()
        await expect.poll(statuses, { timeout: 30000 }).toEqual(['indexed'])
        expect(calls.at(-1)).toBe('remote-index-next')
        expect((await readIndex()).index.staleFileCount).toBe(0)
        await navigateToSettingsSection(page, 'vector')
        await edit(first).click()
        await vector(vectorSelectors.remoteMaxInputTokensInput).fill('64')
        await save()
        expect((await readIndex()).index.staleFileCount).toBe(1)
        const beforeBudget = calls.length
        await prepareWorkspace()
        await expect.poll(() => calls.length).toBeGreaterThan(beforeBudget)
        await expect.poll(statuses, { timeout: 30000 }).toEqual(['indexed'])
        expect((await readIndex()).index.staleFileCount).toBe(0)
        expect(
          (await readIndex()).remoteModels.find((row) => row.id === first)?.maxInputTokens
        ).toBe(64)
        expectedKey = 'isolated-embedding-key'
        const next = await makeAndSelectModel('remote-index-first')
        expect((await readIndex()).index.staleFileCount).toBe(1)
        mode = 'unauthorized'
        const beforeFailure = calls.length
        await prepareWorkspace()
        await expect.poll(() => calls.length).toBeGreaterThan(beforeFailure)
        expect(await statuses()).toEqual(['failed'])
        expect((await readIndex()).index.staleFileCount).toBe(1)
        expect((await readIndex()).activeModelId).toBe(next)

        mode = 'hold'
        await waitForBuildButton()
        await build().click()
        await expect.poll(() => Boolean(held)).toBe(true)
        await navigateToSettingsSection(page, 'vector')
        const selectFirst = vector(vectorSelectors.selectButtonPrefix + '-' + first)
        await expect.poll(() => selectFirst.isDisabled()).toBe(true)
        expect(await edit(next).isDisabled()).toBe(true)
        expect(await vector(vectorSelectors.remoteDeleteButtonPrefix + '-' + next).count()).toBe(0)
        await navigateToSettingsSection(page, 'workspace')
        await expect.poll(() => build().textContent()).toContain('取消')
        await build().click()
        await getSettingsLocator(page, importSelectors.workspaceIndexCancelConfirmButton).click()
        const cancelled = held
        if (cancelled) {
          cancelled.response
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ object: 'list', data: cancelled.embeddings }))
        }
        held = undefined
        expect(await statuses()).toEqual(['failed'])
        expect((await readIndex()).index.staleFileCount).toBe(1)

        await waitForBuildButton()
        await build().click()
        await expect.poll(() => Boolean(held)).toBe(true)
        const interrupted = await page.evaluate(async (id) => {
          const { job } = await window.api.workspaceIndexJobGet({
            workspaceId: id,
            sourceKind: 'file'
          })
          if (job?.status !== 'running' || job.action !== 'prepare')
            throw new Error('未捕获运行中的文件索引任务')
          return job.id
        }, workspaceId)
        const readRecovery = () => {
          const db = new Database(path.join(runtime.userDataDir, 'app.sqlite'), {
            readonly: true,
            fileMustExist: true
          })
          try {
            return db
              .prepare(
                `SELECT j.status, j.last_error as jobError, f.index_status as fileStatus, f.last_error as fileError
             FROM workspace_index_job j JOIN workspace_file_index f ON j.workspace_id=f.workspace_id
             WHERE j.id=?`
              )
              .all(interrupted)
          } finally {
            db.close()
          }
        }
        expect(readRecovery()).toMatchObject([{ status: 'running', fileStatus: 'indexing' }])
        ;({ page } = await runtime.restartApp({ crash: true }))
        expect(readRecovery()).toEqual([
          {
            status: 'failed',
            fileStatus: 'failed',
            jobError: '程序关闭导致索引中断',
            fileError: '程序关闭导致索引中断'
          }
        ])
        expect(await statuses()).toEqual(['failed'])
        expect((await readIndex()).activeModelId).toBe(next)
        expect((await readIndex()).index.staleFileCount).toBe(1)
        mode = 'success'
        await prepareWorkspace()
        await expect.poll(statuses, { timeout: 30_000 }).toEqual(['indexed'])
        await navigateToSettingsSection(page, 'vector')
        await expect
          .poll(() => vector(vectorSelectors.selectButtonPrefix + '-' + first).isEnabled())
          .toBe(true)
        expect(await edit(next).isEnabled()).toBe(true)
        await navigateToSettingsSection(page, 'workspace')
        await page.getByRole('tab', { name: /网页/u }).click()
        const webBuild = page.getByRole('button', { name: '更新索引', exact: true })
        await webBuild.click()
        await expect
          .poll(
            async () =>
              (await page.evaluate(() => window.api.webSourceList({}))).items.map(
                (item) => item.index_status
              ),
            { timeout: 30000 }
          )
          .toEqual(['indexed'])
        await waitForWebIndexJobIdle(page, '')
        return (await readIndex()).index.staleFileCount
      },
      assert: async (stale, runtime) =>
        runtime.assertThat(stale === 0, {
          name: 'remote-vector-rebuild-recovery',
          message: '远程模型保持选中，中断后重建仅在完整写入时清除失效状态。'
        })
    })
  } finally {
    await rm(modelsPath, { recursive: true, force: true })
  }
}, 180_000)
