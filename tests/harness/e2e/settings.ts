import { mkdir, realpath } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { Locator, Page } from 'playwright'
import type {
  LlmProviderId,
  WorkspaceIndexJobRecord,
  WorkspaceListItem,
  WorkspaceTreeListResponse
} from '../../../src/shared/types'
import { getPresetProvider } from '../../../src/shared/llmPresets'
import {
  importSelectors,
  settingsSelectors,
  vectorSelectors
} from '../../../src/renderer/src/testing/selectors'
import { queueE2ENativeDialogSelection } from './electronApp'

export type SettingsPageTarget = 'general' | 'model' | 'workspace' | 'vector'

export const SETTINGS_E2E_TIMEOUT_MS = 60_000
export const SETTINGS_LONG_E2E_TIMEOUT_MS = 120_000
export const SETTINGS_REAL_WORKSPACE_E2E_TIMEOUT_MS = 180_000
export const SETTINGS_REAL_WORKSPACE_LONG_E2E_TIMEOUT_MS = 360_000
export const SETTINGS_WEB_E2E_TIMEOUT_MS = 120_000
type WorkspaceCreateUiResponse = {
  success: boolean
  workspace?: WorkspaceListItem
  error?: string
}

export type LocalSettingsHttpServer = {
  origin: string
  url: (pathname?: string) => string
  close: () => Promise<void>
}

type LocalSettingsHttpResponse = {
  status?: number
  body: string
  contentType?: string
  delayMs?: number
}

type LocalSettingsHttpRoute = LocalSettingsHttpResponse & {
  responses?: readonly LocalSettingsHttpResponse[]
}

const byTestId = (testId: string): string => `[data-testid="${testId}"]`

const byTestIdPrefix = (testIdPrefix: string): string => `[data-testid^="${testIdPrefix}-"]`

const SETTINGS_TARGET_HEADINGS: Record<SettingsPageTarget, string> = {
  general: '通用',
  model: '大模型',
  workspace: '工作空间',
  vector: '向量模型'
}

const SETTINGS_TARGET_HASHES: Record<SettingsPageTarget, string> = {
  general: '#/settings/general',
  model: '#/settings/model',
  workspace: '#/settings/workspace',
  vector: '#/model-download'
}

const SETTINGS_TARGET_SELECTORS: Record<SettingsPageTarget, string> = {
  general: settingsSelectors.generalPanel,
  model: settingsSelectors.modelPanel,
  workspace: settingsSelectors.workspacePanel,
  vector: vectorSelectors.page
}

const closeServer = async (server: Server): Promise<void> => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

export const startLocalSettingsHttpServer = async (
  routes: Record<string, LocalSettingsHttpRoute>
): Promise<LocalSettingsHttpServer> => {
  const requestCounts = new Map<string, number>()
  const server = createServer((request, response) => {
    const pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname
    const route = routes[pathname] || routes['/']
    if (!route) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('not found')
      return
    }
    const requestCount = requestCounts.get(pathname) || 0
    requestCounts.set(pathname, requestCount + 1)
    const routeResponse = route.responses?.length
      ? route.responses[Math.min(requestCount, route.responses.length - 1)]
      : route
    const respond = (): void => {
      response.writeHead(routeResponse.status || 200, {
        'content-type': routeResponse.contentType || 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      })
      response.end(routeResponse.body)
    }
    if (routeResponse.delayMs && routeResponse.delayMs > 0) {
      setTimeout(respond, routeResponse.delayMs)
      return
    }
    respond()
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })

  const address = server.address()
  if (!address || typeof address === 'string') {
    await closeServer(server)
    throw new Error('failed to start local settings http server')
  }

  const origin = `http://127.0.0.1:${String((address as AddressInfo).port)}`
  return {
    origin,
    url: (pathname = '/') => `${origin}${pathname.startsWith('/') ? pathname : `/${pathname}`}`,
    close: async () => {
      await closeServer(server)
    }
  }
}

export const getSettingsLocator = (page: Page, testId: string): Locator =>
  page.locator(byTestId(testId))

export const getSettingsPrefixLocator = (page: Page, testIdPrefix: string): Locator =>
  page.locator(byTestIdPrefix(testIdPrefix))

const waitForWorkspaceRootPathVisible = async (
  page: Page,
  rootPath: string,
  timeoutMs = 12_000
): Promise<boolean> =>
  await page
    .waitForFunction(
      (input: { detailTestId: string; cardPrefix: string; rootPath: string }) => {
        const normalize = (value: string): string => value.replace(/\s+/g, '')
        const expected = normalize(input.rootPath)
        const detail = document.querySelector(`[data-testid="${input.detailTestId}"]`)
        const cards = Array.from(document.querySelectorAll(`[data-testid^="${input.cardPrefix}-"]`))
        return [detail, ...cards].some(
          (node) => node instanceof HTMLElement && normalize(node.innerText).includes(expected)
        )
      },
      {
        detailTestId: importSelectors.workspaceDetail,
        cardPrefix: importSelectors.workspaceCardPrefix,
        rootPath
      },
      { timeout: timeoutMs }
    )
    .then(() => true)
    .catch(() => false)

export const waitForSettingsAppReady = async (page: Page): Promise<void> => {
  await page.waitForFunction(() => Boolean(window.api))
  await page.waitForFunction(async () => {
    const status = await window.api.appStartupGetStatus()
    return status.mode === 'normal'
  })
}

export const navigateToSettingsSection = async (
  page: Page,
  section: SettingsPageTarget
): Promise<void> => {
  await waitForSettingsAppReady(page)
  await page.evaluate((nextHash: string) => {
    window.location.hash = nextHash
  }, SETTINGS_TARGET_HASHES[section])
  await getSettingsLocator(page, SETTINGS_TARGET_SELECTORS[section]).waitFor({ state: 'visible' })
  await page
    .getByRole('heading', {
      name: new RegExp(
        `^(${SETTINGS_TARGET_HEADINGS[section]}|${{ general: 'General', model: 'Language models', workspace: 'Workspace', vector: 'Vector models' }[section]})$`
      )
    })
    .first()
    .waitFor({
      state: 'visible'
    })
}

export const selectSettingsPresetProviderOption = async (
  page: Page,
  label: string
): Promise<void> => {
  const providerSelect = getSettingsLocator(page, settingsSelectors.modelPresetProviderSelect)
  await providerSelect.waitFor({ state: 'visible' })
  await providerSelect.locator('.ant-select-selector').click()
  const dropdown = page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)').last()
  await dropdown.waitFor({ state: 'visible' })
  const option = dropdown.locator('.ant-select-item-option').filter({ hasText: label }).first()
  await option.waitFor({ state: 'visible' })
  await option.scrollIntoViewIfNeeded()
  await option.click()
  await providerSelect.locator('.ant-select-selection-item').filter({ hasText: label }).waitFor({
    state: 'visible'
  })
}

export const createModelConfigThroughSettingsUi = async (
  page: Page,
  input: { name?: string; baseUrl: string; apiKey: string }
): Promise<void> => {
  await navigateToSettingsSection(page, 'model')
  await getSettingsLocator(page, settingsSelectors.modelAddButton).click()
  await getSettingsLocator(page, settingsSelectors.modelTypeCustom).click()
  await getSettingsLocator(page, settingsSelectors.modelNameInput).fill(input.name || input.baseUrl)
  await getSettingsLocator(page, settingsSelectors.modelBaseUrlInput).waitFor({ state: 'visible' })
  // data-testid is on the real <input>; do not nest another .locator('input').
  await getSettingsLocator(page, settingsSelectors.modelBaseUrlInput).fill(input.baseUrl)
  await getSettingsLocator(page, settingsSelectors.modelApiKeyInput).fill(input.apiKey)
  await getSettingsLocator(page, settingsSelectors.modelSaveButton).click()
  await page
    .locator('tbody tr')
    .filter({ hasText: input.name || input.baseUrl })
    .waitFor({ state: 'visible' })
}

export const createPresetModelConfigThroughSettingsUi = async (
  page: Page,
  input: { providerId: LlmProviderId; apiKey: string }
): Promise<void> => {
  await navigateToSettingsSection(page, 'model')
  await getSettingsLocator(page, settingsSelectors.modelAddButton).click()
  const label = getPresetProvider(input.providerId)?.label || input.providerId
  await selectSettingsPresetProviderOption(page, label)
  await getSettingsLocator(page, settingsSelectors.modelApiKeyInput).fill(input.apiKey)
  await getSettingsLocator(page, settingsSelectors.modelSaveButton).click()
  await page.locator('tbody tr').filter({ hasText: label }).waitFor({ state: 'visible' })
}

export const addWorkspaceDirectoryThroughNativeDialog = async (
  page: Page,
  rootPath: string
): Promise<string> => {
  await navigateToSettingsSection(page, 'workspace')
  const resolvedRootPath = path.resolve(rootPath)
  await queueE2ENativeDialogSelection(page, {
    kind: 'directory',
    path: resolvedRootPath
  })
  await getSettingsLocator(page, importSelectors.createWorkspaceButton).click()
  await getSettingsLocator(page, importSelectors.workspaceTree)
    .getByText(path.basename(rootPath))
    .first()
    .waitFor({ state: 'visible' })
  const list = await page.evaluate(async () => await window.api.workspaceList())
  // macOS can report /private/var for a selected /var directory.
  const canonical = await realpath(resolvedRootPath)
  const workspace = list.items.find(
    (item) =>
      path.relative(resolvedRootPath, item.root_path) === '' ||
      path.relative(canonical, item.root_path) === ''
  )
  if (!workspace) {
    throw new Error(`added directory was not listed: ${resolvedRootPath}`)
  }
  return workspace.id
}

export const removeWorkspaceDirectoryThroughSettingsUi = async (
  page: Page,
  rootPath: string
): Promise<void> => {
  const displayName = path.basename(rootPath)
  const removeButton = page.getByRole('button', { name: `移除 ${displayName}` })
  await removeButton.hover()
  await removeButton.click()
  await getSettingsLocator(page, importSelectors.workspaceDeleteConfirmButton).click()
  await getSettingsLocator(page, importSelectors.workspaceTree)
    .getByText(displayName)
    .first()
    .waitFor({ state: 'hidden' })
}

export const selectWorkspaceIndexSpeedThroughSettingsUi = async (
  page: Page,
  speed: 'slow' | 'fast'
): Promise<void> => {
  const testId =
    speed === 'fast'
      ? importSelectors.workspaceIndexSpeedFast
      : importSelectors.workspaceIndexSpeedSlow
  const button = getSettingsLocator(page, testId)
  await button.waitFor({ state: 'visible' })
  await page.waitForFunction((speedTestId) => {
    const element = document.querySelector(`[data-testid="${speedTestId}"]`)
    return element instanceof HTMLButtonElement && !element.disabled
  }, testId)
  await button.click()
  await page.waitForFunction((speedTestId) => {
    const element = document.querySelector(`[data-testid="${speedTestId}"]`)
    return (
      element instanceof HTMLButtonElement &&
      !element.disabled &&
      element.classList.contains('ant-btn-primary')
    )
  }, testId)
}

export const createFixtureWorkspace = async (
  page: Page,
  input: { name: string; rootPath?: string }
): Promise<WorkspaceCreateUiResponse> => {
  if (!input.rootPath) {
    throw new Error('workspace rootPath is required')
  }
  const rootPath = path.resolve(input.rootPath)
  await mkdir(rootPath, { recursive: true })
  const workspaceId = await addWorkspaceDirectoryThroughNativeDialog(page, rootPath)
  await navigateToSettingsSection(page, 'workspace')
  if (!(await waitForWorkspaceRootPathVisible(page, rootPath))) {
    throw new Error(`workspace root was created but not reflected in settings ui: ${rootPath}`)
  }
  const response = await page.evaluate(async () => await window.api.workspaceList())
  const workspace = response.items.find((item) => item.id === workspaceId)
  return {
    success: Boolean(workspace),
    workspace,
    error: workspace ? undefined : 'created workspace was not found'
  }
}

export const createRealWorkspaceWithRoot = async (
  page: Page,
  input: { name: string; rootPath: string }
): Promise<WorkspaceCreateUiResponse> => {
  return await createFixtureWorkspace(page, input)
}

export const addWebSourceThroughSettingsUi = async (page: Page, url: string): Promise<void> => {
  await navigateToSettingsSection(page, 'workspace')
  await page.getByRole('tab', { name: /网页/u }).click()
  await getSettingsLocator(page, importSelectors.webSourceOpenModalButton).click()
  await getSettingsLocator(page, importSelectors.webSourceUrlInput).fill(url)
  await getSettingsLocator(page, importSelectors.webSourceConfirmButton).click()
  await getSettingsLocator(page, importSelectors.webSourceModal).waitFor({ state: 'hidden' })
  await getSettingsLocator(page, importSelectors.webSourceList).getByText(url).first().waitFor({
    state: 'visible'
  })
}

export const seedWebSources = async (
  page: Page,
  _workspaceId: string,
  urls: string[]
): Promise<void> => {
  for (const url of urls) {
    await addWebSourceThroughSettingsUi(page, url)
  }
}

const readWorkspaceTree = async (
  page: Page,
  workspaceId: string
): Promise<WorkspaceTreeListResponse> =>
  await page.evaluate(async (selectedWorkspaceId) => {
    return await window.api.workspaceTree({
      workspaceId: selectedWorkspaceId,
      includeUnsupported: true
    })
  }, workspaceId)

export const waitForFileIndexJobIdle = async (
  page: Page,
  workspaceId: string,
  timeoutMs = SETTINGS_REAL_WORKSPACE_E2E_TIMEOUT_MS
): Promise<{ lastRunningJob?: WorkspaceIndexJobRecord; tree: WorkspaceTreeListResponse }> => {
  const deadline = Date.now() + timeoutMs
  let lastRunningJob: WorkspaceIndexJobRecord | undefined

  for (;;) {
    const response = await page.evaluate(async (selectedWorkspaceId) => {
      return await window.api.workspaceIndexJobGet({
        workspaceId: selectedWorkspaceId,
        sourceKind: 'file'
      })
    }, workspaceId)
    if (!response.success) {
      throw new Error(response.error || 'failed to read file index job')
    }
    if (!response.job) {
      return {
        lastRunningJob,
        tree: await readWorkspaceTree(page, workspaceId)
      }
    }
    lastRunningJob = response.job
    if (Date.now() >= deadline) {
      throw new Error(
        `file index job did not become idle: ${response.job.processed_count}/${response.job.total_count}; ${response.job.message}; ${response.job.last_error || ''}`
      )
    }
    await page.waitForTimeout(500)
  }
}

const readIndexCounts = async (page: Page, pendingId: string, failedId: string) => {
  const pending = getSettingsLocator(page, pendingId)
  const failed = getSettingsLocator(page, failedId)
  await pending.waitFor({ state: 'visible' })
  return {
    pending: Number((await pending.innerText()).trim() || 'NaN'),
    failed: (await failed.isVisible()) ? Number((await failed.innerText()).trim() || 'NaN') : null
  }
}

export const getWorkspaceIndexCounts = (page: Page) =>
  readIndexCounts(page, importSelectors.workspacePendingIndexCount, importSelectors.workspaceFailedIndexCount)

export const getWebSourceIndexCounts = (page: Page) =>
  readIndexCounts(page, importSelectors.webSourcePendingIndexCount, importSelectors.webSourceFailedIndexCount)

export const waitForWebIndexJobIdle = async (
  page: Page,
  workspaceId: string,
  timeoutMs = SETTINGS_WEB_E2E_TIMEOUT_MS
): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const response = await page.evaluate(async (selectedWorkspaceId) => {
      return await window.api.workspaceIndexJobGet({
        workspaceId: String(selectedWorkspaceId || ''),
        sourceKind: 'web'
      })
    }, workspaceId)
    if (response.success && !response.job) return
    if (Date.now() >= deadline) {
      throw new Error('web index job did not become idle')
    }
    await page.waitForTimeout(100)
  }
}
