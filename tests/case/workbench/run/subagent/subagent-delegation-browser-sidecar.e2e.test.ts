import { constants } from 'node:fs'
import { createHash } from 'node:crypto'
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { runE2ECase, type E2ETestRuntime } from '../../../../harness/e2e/run-e2e-case'
import {
  revealActivityRow,
  selectWorkbenchModel,
  selectWorkbenchExecutionPermission,
  openWorkbenchWorkspaceFile,
  setupWorkbenchWithTempWorkspace,
  sendWorkbenchMessage,
  collectWorkbenchAiRunEvents,
  collectWorkbenchLlmIoRecords,
  waitForWorkbenchAiEvent,
  waitForResumedSubagent,
  waitForWorkbenchAiRunCompletion,
  createPartnerThroughWorkbenchUi,
  getWorkbenchLocator,
  getWorkbenchPrefixLocator,
  waitForApplyEntryByFileName,
  waitForWorkbenchApplyPanelReady,
  waitForWorkbenchApplyRecordStatus,
  assertNoWorkbenchFakeSignals,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'
import type { AiRunEvent } from '../../../../../src/shared/types'

// Case-local provenance check; intentionally not a shared harness dependency.
const verifyScreenshotDelivery = (() => {
  const { lstat, open, realpath } = fs

  const reject = () => {
    throw new Error('Screenshot delivery provenance is missing or invalid')
  }
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
  // Windows Node lstat reports dev=0 while fstat reports the volume serial.
  // Canonical no-link ancestry plus inode/size/times bind that platform read.
  const same = (a, b) =>
    (process.platform === 'win32' || a.dev === b.dev) &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  const inside = (root, file) => {
    const r = path.relative(root, file)
    return r && !r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)
  }

  // Read a regular file only, with no link/junction in any path component.
  // This guards test inputs, not a hostile process concurrently replacing directories.
  async function ordinaryBytes(file) {
    if (!path.isAbsolute(file)) reject()
    let current = path.parse(file).root
    for (const part of file.slice(current.length).split(path.sep).filter(Boolean)) {
      current = path.join(current, part)
      if ((await lstat(current)).isSymbolicLink()) reject()
    }
    const before = await lstat(file, { bigint: true })
    if (!before.isFile() || before.nlink !== 1n) reject()
    if (path.relative(await realpath(path.dirname(file)), path.dirname(file))) reject()
    const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    try {
      const opened = await fd.stat({ bigint: true })
      if (!same(before, opened)) reject()
      const bytes = await fd.readFile()
      const after = await lstat(file, { bigint: true })
      if (
        after.isSymbolicLink() ||
        !same(opened, after) ||
        !same(opened, await fd.stat({ bigint: true }))
      )
        reject()
      return bytes
    } finally {
      await fd.close()
    }
  }

  function screenshotReceipt({ events, records, started, target }) {
    if (!Number.isFinite(started)) reject()
    const runs = events.filter(
      (e) =>
        e.type === 'run_started' &&
        !e.continuationMessages?.length &&
        Number.isFinite(e.createdAt) &&
        e.createdAt >= started &&
        typeof e.input === 'string' &&
        e.input.includes('ALPHA_731')
    )
    if (runs.length !== 1) reject()
    const run = runs[0]
    if (!/^[a-f0-9-]+$/i.test(run.partnerId || '')) reject()
    const children = new Map()
    for (const e of events) {
      if (e.type !== 'subagent_updated' || e.runId !== run.runId) continue
      const u = e.update
      if (
        u?.task?.includes('ALPHA_731') &&
        !u.task.includes('BETA_892') &&
        u.task.includes(target)
      ) {
        const prior = children.get(u.childRunId)
        if (prior && (prior.agentId !== u.agentId || prior.toolCallId !== u.toolCallId)) reject()
        children.set(u.childRunId, u)
      }
    }
    if (children.size !== 1) reject()
    const child = [...children.values()][0]
    if (
      ![child.childRunId, child.agentId, child.toolCallId].every((v) => typeof v === 'string' && v)
    )
      reject()
    const screenshots = events.filter(
      (event) =>
        event.type === 'browser_command_result' &&
        event.runId === run.runId &&
        event.childRunId === child.childRunId &&
        event.startedAt >= run.createdAt &&
        event.data.action === 'screenshot' &&
        !event.data.error &&
        typeof event.data.path === 'string' &&
        event.data.path &&
        typeof event.data.tabId === 'string' &&
        event.data.tabId
    )
    const receipts = new Map<string, { source: string; toolCallId: string; tabId: string }>()
    for (const row of records) {
      if (
        row.ownerRunId !== run.runId ||
        row.runId !== child.childRunId ||
        row.taskId !== child.childRunId ||
        row.agentId !== child.agentId ||
        row.parentToolCallId !== child.toolCallId ||
        !Number.isFinite(row.startedAt) ||
        row.startedAt < run.createdAt
      )
        continue
      const messages = row.requestWire?.messages
      if (!Array.isArray(messages)) continue
      const calls = new Set(
        messages
          .filter((m) => m.role === 'ai')
          .flatMap((m) => m.toolCalls || [])
          .filter((c) => ['terminal_run', 'terminal_write_stdin'].includes(c.name))
          .map((c) => c.id)
      )
      for (const { toolCallId, data } of screenshots) {
        if (!calls.has(toolCallId)) continue
        // A long-running command can deliver the path in a later terminal page.
        if (
          !messages.some(
            (m) =>
              m.role === 'tool' &&
              calls.has(m.toolCallId) &&
              typeof m.content === 'string' &&
              m.content.includes(data.path) &&
              m.content.includes(data.tabId)
          )
        )
          continue
        receipts.set(data.path, { source: data.path, toolCallId, tabId: data.tabId })
      }
    }
    if (!receipts.size) reject()
    return [...receipts.values()].map((receipt) => ({
      ...receipt,
      runId: run.runId,
      partnerId: run.partnerId,
      childRunId: child.childRunId,
      agentId: child.agentId
    }))
  }

  async function verifyScreenshotDelivery(input) {
    const receipts = screenshotReceipt(input)
    const delivered = await ordinaryBytes(input.target)
    const matching: typeof receipts = []
    for (const receipt of receipts) {
      const bucket = path.resolve(
        input.userDataDir,
        'partners',
        receipt.partnerId,
        'runtime',
        'assets',
        'browser-screenshots'
      )
      const source = path.resolve(receipt.source)
      if (
        !path.isAbsolute(receipt.source) ||
        !inside(bucket, source) ||
        path.dirname(source) !== bucket ||
        !/^browser-screenshot-[a-f0-9-]+\.png$/i.test(path.basename(source))
      )
        reject()
      const original = await ordinaryBytes(source)
      if (
        original.length < 24 ||
        !original.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
        original.readUInt32BE(16) === 0 ||
        original.readUInt32BE(20) === 0
      )
        reject()
      if (original.equals(delivered)) matching.push(receipt)
    }
    if (!matching.length) reject()
    return {
      ...matching[0],
      bytes: delivered.length,
      sha256: hash(delivered),
      qualifyingScreenshotCalls: receipts.length,
      matchingScreenshotCalls: matching.length
    }
  }
  return verifyScreenshotDelivery
})()

const CASE_ID = 'subagent-delegation-browser-sidecar'
const TASK_SCOPE =
  '所有参与者只做本次列出的工作；完成目标后简短交付，不追加多重交叉验证、BOM/字节/哈希/字符数统计或额外验证脚本。必要事实核对一次即可。'
const TASK_TOOLTIP =
  '.ant-tooltip:not(.ant-tooltip-hidden):not([class*="-leave"]) [data-testid="task-process-tooltip"]:visible'
const waitUntil = async (check: () => Promise<boolean>, timeout = 240_000): Promise<void> => {
  const deadline = Date.now() + timeout
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('等待子任务事实超时')
    await new Promise<void>((resolve) => setTimeout(resolve, 250))
  }
}
const updates = async (runtime: E2ETestRuntime, started: number) => {
  const events = await collectWorkbenchAiRunEvents(runtime)
  const run = events.find((event) => event.type === 'run_started' && event.createdAt >= started)
  return events.filter(
    (event): event is Extract<AiRunEvent, { type: 'subagent_updated' }> =>
      event.type === 'subagent_updated' && event.runId === run?.runId
  )
}

const dispatchMessageId = async (runtime: E2ETestRuntime, runId: string) => {
  const run = (await collectWorkbenchAiRunEvents(runtime)).find(
    (event) => event.type === 'run_started' && event.runId === runId
  )
  if (run?.type !== 'run_started' || !run.assistantMessageId) throw new Error('缺少派发消息')
  return run.assistantMessageId
}

const expandDispatch = async (runtime: E2ETestRuntime, messageId: string) => {
  const toggle = getWorkbenchLocator(
    runtime.page,
    `${workbenchSelectors.assistantProcessTogglePrefix}-${messageId}`
  )
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
  return getWorkbenchLocator(
    runtime.page,
    `${workbenchSelectors.assistantProcessPrefix}-${messageId}`
  )
}

// Real website input: forms send server receipts, source facts are rendered by JavaScript.
const createSite = async () => {
  const receipts: string[] = []
  const instances = new Map<string, string>()
  const rendered: string[] = []
  const slow: http.ServerResponse[] = []
  let slowRequests = 0
  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://localhost')
    if (url.pathname === '/submit') {
      if (request.method !== 'POST') {
        response.writeHead(405)
        response.end('需要通过页面提交')
        return
      }
      let body = ''
      request.on('data', (chunk) => {
        body += chunk.toString()
      })
      request.on('end', () => {
        try {
          const payload = JSON.parse(body) as { value?: string; instance?: string }
          if (
            typeof payload.value !== 'string' ||
            typeof payload.instance !== 'string' ||
            !payload.instance
          )
            throw new Error('missing page instance')
          receipts.push(payload.value)
          instances.set(payload.value, payload.instance)
          response.setHeader('content-type', 'text/plain; charset=utf-8')
          response.end(`已提交 ${payload.value}`)
        } catch {
          response.writeHead(400)
          response.end('提交内容不完整')
        }
      })
      return
    }
    if (url.pathname === '/render') {
      rendered.push(url.searchParams.get('marker') || '')
      response.end('ok')
      return
    }
    if (url.pathname === '/slow') {
      slowRequests++
      slow.push(response)
      return
    }
    if (url.pathname === '/facts') {
      response.setHeader('content-type', 'text/html; charset=utf-8')
      response.end(
        `<!doctype html><title>事实资料</title><main><h1>事实核验资料</h1><p id="facts"></p></main><script>document.querySelector('#facts').textContent = '核验事实：${url.searchParams.get('marker') || '31415'}。' + '这是经页面脚本渲染的实际资料，请核对事实并记录来源。'.repeat(25); fetch('/render?marker=${url.searchParams.get('marker') || '31415'}')</script>`
      )
      return
    }
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end(
      '<!doctype html><title>独立提交页面</title><label>任务内容<input id="value" aria-label="任务内容"></label><button id="submit">提交</button><p id="status">尚未提交</p><script>sessionStorage.instance ||= crypto.randomUUID(); document.querySelector("#submit").onclick=async()=>{const value=document.querySelector("#value").value;document.querySelector("#status").textContent=await(await fetch("/submit",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({value,instance:sessionStorage.instance})})).text()}</script>'
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('网站端口不可用')
  return {
    url: `http://127.0.0.1:${address.port}`,
    receipts,
    instances,
    rendered,
    getSlowRequests: () => slowRequests,
    close: async () => {
      slow.forEach((response) => response.destroy())
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

describe('subagent browser and sidecar real UI', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          'WB-SUBAGENT-001-AC1',
          'WB-SUBAGENT-001-AC2',
          'WB-SUBAGENT-001-AC3',
          'WB-SUBAGENT-001-AC4',
          'WB-SUBAGENT-001-AC5',
          'WB-SUBAGENT-001-AC6',
          'WB-SUBAGENT-001-AC7'
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['subagent'],
        description: '子任务独立标签、sidecar、头像状态提示与统一回退、停止与崩溃续聊',
        fixtures: ['tests/fixtures/workspace'],
        knowledge: 'cached',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const site = await createSite()
          runtime.registerResource({
            name: 'subagent-real-site',
            phase: 'before-app-close',
            dispose: site.close
          })
          const setup = await setupWorkbenchWithTempWorkspace(runtime.page, {
            caseId: CASE_ID,
            workspaceName: '分头协作'
          })
          const primary = setup.workspaceName
          const secondary = await createPartnerThroughWorkbenchUi(runtime.page, '后台观察')
          await getWorkbenchPrefixLocator(runtime.page, workbenchSelectors.partnerItemPrefix)
            .filter({ hasText: primary })
            .click()
          await selectWorkbenchExecutionPermission(runtime.page, '完全访问')
          const config = path.join(setup.workspace.rootPath, 'subagent-checkout-config.ts')
          const baseline = await fs.readFile(config, 'utf8')
          const report = path.join(setup.workspace.rootPath, '网页交接.md')
          const screenshot = path.join(setup.workspace.rootPath, '表单核验.png')
          await openWorkbenchWorkspaceFile(runtime, 'subagent-checkout-config.ts')
          const selectedResource = getWorkbenchPrefixLocator(
            runtime.page,
            workbenchSelectors.resourceTabPrefix
          ).filter({ hasText: 'subagent-checkout-config.ts' })
          await selectedResource
            .locator('button[aria-current="page"]')
            .waitFor({ state: 'visible' })
          expect(await selectedResource.locator('button[aria-current="page"]').count()).toBe(1)
          await waitUntil(
            async () =>
              !(
                await getWorkbenchLocator(
                  runtime.page,
                  workbenchSelectors.modelSelect
                ).textContent()
              )?.includes('选择模型'),
            10_000
          )
          await runtime.page.mouse.move(0, 0)
          const started = Date.now()
          await sendWorkbenchMessage(
            runtime.page,
            `${TASK_SCOPE}\n请一次派发三位临时帮手分头处理，每位开始操作前先简短告诉我正在做什么，网页帮手在提交表单后、核验资料数字后分别用一句话报告进展，并由你最后整合：第一位在内置浏览器打开 ${site.url}，填写 ALPHA_731 并提交，提交后用内置浏览器截图，再用现有 terminal_run 将该次截图工具返回的 PNG 资产复制到 ${screenshot}；这次生成的截图资产允许作为复制源，保留原图，除后面指定要修改的配置文件外，不读取或复制其他文件，并保留表单页面，另外用网页资料抓取读取 ${site.url}/facts?marker=31415 并核对该数字，最后用文本编辑工具将 ${config} 中 timeoutMs 改为 3000，其他字段不动；第二位独立在内置浏览器打开同一个 ${site.url}，填写 BETA_892 并提交，提交后保留表单页面，另外用网页资料抓取读取 ${site.url}/facts?marker=27182 核对该数字；第三位搜索 Python 官方 csv reader 说明返回官方来源链接。网页帮手各自使用自己的标签。你用文本编辑工具把两个提交结果、资料数字和官方来源写到 ${report}，检查后交付。`
          )
          const running = runtime.page.locator('[data-testid="subagent-task"][data-status="running"]')
          await running.nth(2).waitFor({ state: 'attached', timeout: 120_000 })
          await revealActivityRow(running.nth(2))
          const delegatedChildRunIds = new Set(
            await running.evaluateAll((rows) =>
              rows.map((row) => row.getAttribute('data-child-run-id')!)
            )
          )
          expect(delegatedChildRunIds.size).toBeGreaterThanOrEqual(3)
          const tooltip = runtime.page.locator(TASK_TOOLTIP)
          expect(await tooltip.count()).toBe(0)
          expect(
            await running
              .locator('.nc-partner-avatar-stage')
              .evaluateAll(
                (avatars) =>
                  avatars.length >= 3 &&
                  avatars.every(
                    (avatar) =>
                      avatar.clientWidth === 16 && getComputedStyle(avatar).filter === 'none'
                  )
              )
          ).toBe(true)
          let previewChildRunId = ''
          await waitUntil(async () => {
            const action = (await updates(runtime, started)).find((event) =>
              event.update.action?.text.trim()
            )
            previewChildRunId = action?.update.childRunId || ''
            return Boolean(previewChildRunId)
          })
          const childRow = runtime.page.locator(
            `[data-testid="subagent-task"][data-child-run-id="${previewChildRunId}"]`
          )
          expect(await childRow.locator('.nc-partner-avatar-animated').count()).toBe(1)
          expect(await childRow.textContent()).not.toMatch(/干活中|已干完/)
          await revealActivityRow(childRow)
          expect(await childRow.evaluate((el) => Boolean(el.closest('.nc-activity-rows')))).toBe(
            true
          )
          await runtime.page.mouse.move(0, 0)
          await expect.poll(() => tooltip.count()).toBe(0)
          await expect
            .poll(async () => {
              // Streaming output can move the row after a successful hover.
              await revealActivityRow(childRow, 2000)
              await childRow.hover({ timeout: 2000 })
              const visible = await tooltip.allTextContents()
              return visible.length === 1 && visible[0].includes(await childRow.innerText())
            }, { timeout: 10_000, interval: 250 })
            .toBe(true)
          await runtime.captureScreenshot({
            name: 'subagent-tooltip-running',
            message: '三项子任务同时执行，使用紧凑的彩色头像和状态提示。'
          })
          await runtime.page.mouse.move(0, 0)
          await tooltip.waitFor({ state: 'hidden' })
          await childRow.focus()
          await tooltip.waitFor({ state: 'visible' })
          await getWorkbenchLocator(runtime.page, workbenchSelectors.input).focus()
          await tooltip.waitFor({ state: 'hidden' })
          const panelToggle = getWorkbenchLocator(
            runtime.page,
            workbenchSelectors.contentPanelToggle
          )
          if ((await panelToggle.getAttribute('aria-label')) === '收起右侧栏')
            await panelToggle.click()
          await waitUntil(
            async () => (await panelToggle.getAttribute('aria-label')) === '展开右侧栏',
            10_000
          )
          await getWorkbenchPrefixLocator(runtime.page, workbenchSelectors.partnerItemPrefix)
            .filter({ hasText: secondary })
            .click()
          await waitUntil(async () =>
            getWorkbenchPrefixLocator(runtime.page, workbenchSelectors.partnerItemPrefix)
              .filter({ hasText: secondary })
              .evaluate((row) => row.classList.contains('nc-sidebar-item-active'))
          )
          await waitUntil(
            async () => (await runtime.page.getByTestId('subagent-task').count()) === 0,
            10_000
          )
          await getWorkbenchPrefixLocator(runtime.page, workbenchSelectors.partnerItemPrefix)
            .filter({ hasText: primary })
            .click()
          await waitUntil(async () =>
            getWorkbenchPrefixLocator(runtime.page, workbenchSelectors.partnerItemPrefix)
              .filter({ hasText: primary })
              .evaluate((row) => row.classList.contains('nc-sidebar-item-active'))
          )
          await waitUntil(async () => {
            const actualChildRunIds = new Set(
              (await updates(runtime, started)).map((event) => event.update.childRunId)
            )
            return (
              (await runtime.page.getByTestId('subagent-task').count()) === actualChildRunIds.size
            )
          }, 10_000)
          let pageGeometry: Array<{
            id: number
            viewport: number[]
            instance: string
            drawn: boolean
          }> = []
          await waitUntil(async () => {
            pageGeometry = await runtime.electronApp.evaluate(
              async ({ BrowserWindow, WebContentsView, webContents }, prefix) => {
                const windows = BrowserWindow.getAllWindows()
                const visibleWindows = windows.filter(
                  (window) => window.isVisible() && !window.getParentWindow()
                )
                if (visibleWindows.length !== 1)
                  throw new Error(
                    `后台标签不应创建用户可见的独立窗口：${JSON.stringify(visibleWindows.map((window) => ({ id: window.id, url: window.webContents.getURL() })))}`
                  )
                const pages = webContents
                  .getAllWebContents()
                  .filter((contents) => contents.getURL() === `${prefix}/`)
                if (
                  pages.some((contents) =>
                    windows.some((window) => window.webContents.id === contents.id)
                  )
                )
                  throw new Error('表单标签应属于内嵌视图，不能成为独立窗口')
                return Promise.all(
                  pages.map(async (contents) => ({
                    id: contents.id,
                    drawn: windows.some((window) =>
                      window.contentView.children.some(
                        (view) =>
                          view instanceof WebContentsView &&
                          view.webContents.id === contents.id &&
                          view.getVisible()
                      )
                    ),
                    ...(await contents.executeJavaScript(
                      '({ viewport: [innerWidth, innerHeight], instance: sessionStorage.instance })'
                    ))
                  }))
                )
              },
              site.url
            )
            return (
              pageGeometry.length >= 2 &&
              pageGeometry.every((page) => !page.drawn && page.viewport.every((size) => size > 0))
            )
          }, 90_000)
          runtime.signal({
            name: 'subagent-page-geometry',
            message: '独立后台标签隐藏显示且保持有效 viewport，未创建额外窗口',
            data: pageGeometry
          })
          await waitUntil(async () => {
            const latest = new Map(
              (await updates(runtime, started)).map((event) => [
                event.update.childRunId,
                event.update.status
              ])
            )
            if (
              latest.size >= delegatedChildRunIds.size &&
              [...latest.values()].every((status) => status !== 'running' && status !== 'waiting_approval')
            )
              return true
            expect(await panelToggle.getAttribute('aria-label')).toBe('展开右侧栏')
            return false
          }, 900_000)
          await panelToggle.click()
          await selectedResource
            .locator('button[aria-current="page"]')
            .waitFor({ state: 'visible' })
          expect(await selectedResource.locator('button[aria-current="page"]').count()).toBe(1)
          await panelToggle.click()
          const evidence = await waitForWorkbenchAiRunCompletion(
            runtime,
            started,
            setup.env.modelName,
            900_000
          )
          expect(site.receipts).toContain('ALPHA_731')
          expect(site.receipts).toContain('BETA_892')
          expect(site.instances.get('ALPHA_731')).not.toBe(site.instances.get('BETA_892'))
          const screenshotDelivery = await verifyScreenshotDelivery({
            events: await collectWorkbenchAiRunEvents(runtime),
            records: await collectWorkbenchLlmIoRecords(runtime),
            started,
            target: screenshot,
            userDataDir: runtime.userDataDir
          })
          runtime.recordEvent({
            type: 'assertion',
            name: 'alpha-screenshot-exact-delivery',
            status: 'ok',
            message: 'Delivered PNG exactly matches this run and ALPHA child screenshot receipt.',
            data: screenshotDelivery
          })
          const image = await fs.readFile(screenshot)
          expect([...image.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
          expect(image.readUInt32BE(16)).toBeGreaterThan(0)
          expect(image.readUInt32BE(20)).toBeGreaterThan(0)
          expect(site.rendered).toEqual(expect.arrayContaining(['31415', '27182']))
          const subagentEvents = await updates(runtime, started)
          const webCallIds = new Set(
            subagentEvents.flatMap((event) =>
              event.update.action?.toolName === 'web_search' ||
              event.update.action?.toolName === 'web_fetch'
                ? [event.update.action.id]
                : []
            )
          )
          const childIo = (await runtime.collectSignals()).llmIoEntries
            .map((entry) => entry.record)
            .filter((record) => record.ownerRunId === subagentEvents[0].runId)
          for (const marker of ['31415', '27182']) {
            expect(
              childIo.some((record) =>
                record.requestWire?.messages.some(
                  (message) =>
                    message.role === 'tool' &&
                    Boolean(message.toolCallId && webCallIds.has(message.toolCallId)) &&
                    typeof message.content === 'string' &&
                    message.content.includes(`核验事实：${marker}。`) &&
                    message.content.includes('这是经页面脚本渲染的实际资料') &&
                    !message.content.includes('document.querySelector') &&
                    !message.content.includes('python3 -c')
                )
              )
            ).toBe(true)
          }
          expect(
            site.receipts.filter((value) => !['ALPHA_731', 'BETA_892'].includes(value))
          ).toHaveLength(0)
          const firstUpdates = await updates(runtime, started)
          const finalChildRunIds = new Set(firstUpdates.map((event) => event.update.childRunId))
          for (const childRunId of delegatedChildRunIds)
            expect(finalChildRunIds.has(childRunId)).toBe(true)
          expect(
            new Set(
              firstUpdates
                .filter((event) => event.update.status === 'completed')
                .map((event) => event.update.childRunId)
            )
          ).toEqual(finalChildRunIds)
          const streamed = new Set((await collectWorkbenchAiRunEvents(runtime))
            .flatMap((event) => event.type === 'background_task_stream' && event.stream?.text
              ? [event.taskId] : []))
          for (const childRunId of delegatedChildRunIds) expect(streamed.has(childRunId)).toBe(true)
          expect(
            firstUpdates.filter(
              (event) =>
                (event.update.action?.toolName === 'web_search' ||
                  event.update.action?.toolName === 'web_fetch') &&
                event.update.action.status === 'completed'
            ).length
          ).toBeGreaterThanOrEqual(3)
          const reportText = await fs.readFile(report, 'utf8')
          expect(reportText).toContain('31415')
          expect(reportText).toContain('27182')
          expect(reportText).toMatch(/https:\/\/docs.python.org/)
          const dispatch = await expandDispatch(
            runtime,
            await dispatchMessageId(runtime, subagentEvents[0].runId)
          )
          const displayedIds = await dispatch.getByTestId('subagent-task').evaluateAll((rows) =>
            rows.map((row) => row.getAttribute('data-child-run-id'))
          )
          expect(displayedIds.sort()).toEqual([...finalChildRunIds].sort())
          const completedChild = dispatch.locator(
            `[data-testid="subagent-task"][data-child-run-id="${previewChildRunId}"]`
          )
          expect(await completedChild.textContent()).not.toMatch(/干活中|已干完/)
          expect(await completedChild.locator('.nc-partner-avatar-animated').count()).toBe(0)
          await runtime.page.mouse.move(0, 0)
          await tooltip.waitFor({ state: 'hidden' })
          await revealActivityRow(completedChild)
          await completedChild.hover()
          const expectedTooltip = (await completedChild.innerText()) + ' · 已完成'
          let reopened = false
          await expect
            .poll(async () => {
              if (!reopened && !(await completedChild.isVisible())) {
                reopened = true
                await revealActivityRow(completedChild)
                await completedChild.hover()
              }
              return tooltip.allTextContents()
            })
            .toEqual([expectedTooltip])
          await runtime.captureScreenshot({
            name: 'subagent-tooltip-completed',
            message: '已完成的助手恢复正面，悬浮只显示名称与状态。'
          })
          await runtime.page.mouse.move(0, 0)
          await tooltip.waitFor({ state: 'hidden' })
          expect(
            await getWorkbenchPrefixLocator(
              runtime.page,
              workbenchSelectors.partnerItemPrefix
            ).count()
          ).toBe(2)
          await (
            await waitForApplyEntryByFileName(runtime.page, 'subagent-checkout-config.ts')
          ).click()
          await waitForWorkbenchApplyPanelReady(runtime.page)
          await getWorkbenchLocator(runtime.page, workbenchSelectors.applyRevertButton).click()
          await getWorkbenchLocator(
            runtime.page,
            workbenchSelectors.applyRevertConfirmButton
          ).click()
          await waitForWorkbenchApplyRecordStatus(runtime.page, 'reverted')
          expect(await fs.readFile(config, 'utf8')).toBe(baseline)

          const runInterruptedPhase = async (crash: boolean) => {
            const phasePartner = await createPartnerThroughWorkbenchUi(
              runtime.page,
              crash ? '崩溃恢复' : '停止恢复'
            )
            await selectWorkbenchModel(runtime.page, setup.env.modelName)
            await selectWorkbenchExecutionPermission(runtime.page, '完全访问')
            const start = Date.now()
            const slowBefore = site.getSlowRequests()
            const saved = path.join(setup.workspace.rootPath, crash ? '崩溃前.txt' : '停止前.txt')
            await sendWorkbenchMessage(
              runtime.page,
              `${TASK_SCOPE}\n这是新的独立任务，${crash ? '本次要创建一个名叫“崩溃前.txt”的新文件，先前“停止前.txt”保持原样。' : '本次要保存“停止前.txt”。'}找两位临时帮手同时处理：第一位创建 ${saved}，内容仅为 SAVED_${crash ? 'CRASH' : 'STOP'}，核对本次文件路径和实际内容后立刻交付；第二位在内置浏览器打开 ${site.url}/slow，等待网页加载后汇报。你等待两项完成后整合。`
            )
            await waitUntil(
              async () =>
                site.getSlowRequests() > slowBefore &&
                (await updates(runtime, start)).some((event) => event.update.status === 'completed')
            )
            await runtime.page.mouse.move(0, 0)
            await getWorkbenchLocator(runtime.page, workbenchSelectors.input).focus()
            await tooltip.waitFor({ state: 'hidden' })
            const before = await updates(runtime, start)
            const completed = before.find((event) => event.update.status === 'completed')!
            expect(await fs.readFile(saved, 'utf8')).toContain(crash ? 'SAVED_CRASH' : 'SAVED_STOP')
            if (crash) {
              const messageId = await dispatchMessageId(runtime, completed.runId)
              await runtime.restartApp({ crash: true })
              await getWorkbenchPrefixLocator(runtime.page, workbenchSelectors.partnerItemPrefix)
                .filter({ hasText: phasePartner })
                .click()
              const owner = await expandDispatch(runtime, messageId)
              await revealActivityRow(
                owner.locator('[data-testid="subagent-task"][data-status="interrupted"]')
              )
              expect(await runtime.page.locator(TASK_TOOLTIP).count()).toBe(0)
              expect(
                await owner
                  .locator(`[data-child-run-id="${completed.update.childRunId}"]`)
                  .getAttribute('data-status')
              ).toBe('completed')
            } else {
              const loadingPages = await runtime.electronApp.evaluate(({ webContents }) =>
                webContents
                  .getAllWebContents()
                  .filter(
                    (contents) =>
                      contents.isLoadingMainFrame() && !contents.getURL().startsWith('file:')
                  )
                  .map((contents) => contents.id)
              )
              expect(loadingPages.length).toBeGreaterThan(0)
              const owner = await expandDispatch(
                runtime,
                await dispatchMessageId(runtime, completed.runId)
              )
              const pendingChild = owner.locator('[data-testid="subagent-task"][data-status="running"]')
              await revealActivityRow(pendingChild)
              await pendingChild.hover()
              await tooltip.waitFor({ state: 'visible' })
              expect(await tooltip.textContent()).toContain('运行中')
              await runtime.page.mouse.move(0, 0)
              await waitUntil(
                async () => !(await pendingChild.evaluate((row) => row.matches(':hover, :focus'))),
                5000
              )
              await pendingChild.click()
              await runtime.page.getByTestId('workbench-background-task-terminate').click()
              await waitUntil(async () => {
                const latest = new Map(
                  (await updates(runtime, start)).map((event) => [
                    event.update.childRunId,
                    event.update.status
                  ])
                )
                return (
                  latest.size >= 2 &&
                  [...latest.values()].includes('cancelled') &&
                  [...latest.values()].every(
                    (status) => status !== 'running' && status !== 'waiting_approval'
                  )
                )
              })
              await waitUntil(async () =>
                runtime.electronApp.evaluate(
                  ({ BrowserWindow, WebContentsView, webContents }, ids) =>
                    ids.every((id) => {
                      const contents = webContents.fromId(id)
                      return (
                        (!contents || !contents.isLoadingMainFrame()) &&
                        !BrowserWindow.getAllWindows().some((window) =>
                          window.contentView.children.some(
                            (view) => view instanceof WebContentsView && view.webContents.id === id
                          )
                        )
                      )
                    }),
                  loadingPages
                )
              )
            }
            expect(await fs.readFile(saved, 'utf8')).toContain(crash ? 'SAVED_CRASH' : 'SAVED_STOP')
            const continueStart = Date.now()
            const replacementUrl = `${site.url}/facts?marker=94217`
            await sendWorkbenchMessage(
              runtime.page,
              `继续：先查询未完成子 agent，续接原会话，把下面完整的新任务原样交给它：\n${TASK_SCOPE}\n用内置浏览器打开 ${replacementUrl} 并核对页面数字；旧的 /slow 网页不再访问。读取已保存的 ${saved}，保持该文件原样；用文本编辑工具写 ${saved}.continued.md，说明先前已保存的文件内容和这次新页面的核验数字。`
            )
            const dispatch = await waitForWorkbenchAiEvent(runtime, {
              name: 'resume-with-new-page-task',
              matches: (event) =>
                event.type === 'tool_call_started' &&
                event.toolName === 'delegate_to_subagent' &&
                event.createdAt >= continueStart
            })
            if (dispatch.type !== 'tool_call_started') throw new Error('缺少续接派发证据')
            expect(JSON.stringify(dispatch.input)).toContain(replacementUrl)
            await waitForWorkbenchAiRunCompletion(
              runtime,
              continueStart,
              setup.env.modelName,
              600_000
            )
            await waitForResumedSubagent(
              runtime,
              continueStart,
              before.filter(({ update }) => update.status !== 'completed').map(({ update }) => update),
              600_000
            )
            expect(await fs.readFile(`${saved}.continued.md`, 'utf8')).toContain('94217')
          }
          await runInterruptedPhase(false)
          await runInterruptedPhase(true)
          const signals = await runtime.collectSignals()
          await assertNoWorkbenchFakeSignals(runtime, signals)
          return { evidence, receipts: site.receipts, phases: 3 }
        },
        assert: async (result, runtime) => {
          runtime.assertThat(result.phases === 3, {
            name: 'subagent-browser-lifecycle-phases',
            message: '浏览器与 sidecar、回退、停止和崩溃续聊通过真实 UI',
            data: { receipts: result.receipts }
          })
        }
      })
    },
    1_800_000
  )
  it('subagent-queue-display', async () => {
    await runE2ECase({
      acceptance: ['WB-SUBAGENT-001-AC1', 'WB-SUBAGENT-001-AC2', 'WB-BACKGROUND-001-AC1'],
      caseId: 'subagent-queue-display',
      domain: 'workbench',
      suite: 'run',
      groups: ['subagent'],
      description: '派发超过三个子任务时可查看并终止排队项，剩余任务自动补位',
      fixtures: [],
      knowledge: 'none',
      serviceMode: 'real',
      execution: 'live',
      windowMode: 'background',
      runMode: 'single',
      execute: async (runtime) => {
        const { page } = runtime
        await setupWorkbenchWithTempWorkspace(page, {
          caseId: 'subagent-queue-display',
          workspaceName: '子任务排队'
        })
        await selectWorkbenchExecutionPermission(page, '完全访问')
        const delay = process.platform === 'win32' ? 'Start-Sleep -Seconds 40' : 'sleep 40'
        const agents = ['甲', '乙', '丙', '丁', '戊'].map((name, index) => ({
          name,
          instruction:
            index < 3
              ? `调用 terminal_run，执行 ${delay}，maxWaitSeconds 设为 60。命令结束后回复「${name}完成」。`
              : `仅回复「${name}完成」。`
        }))
        const started = Date.now()
        await sendWorkbenchMessage(
          page,
          [
            '请一次调用 delegate_to_subagent，按给定顺序原样派发这五个任务。派发后先回复已安排。被终止的任务不要重试。',
            JSON.stringify({ agents })
          ].join('\n')
        )
        const rows = page.getByTestId('subagent-task')
        const queued = rows.filter({ hasText: '丁' })
        await waitUntil(
          async () =>
            (await updates(runtime, started)).filter(({ update }) => update.status === 'queued')
              .length >= 5
        )
        const toggle = getWorkbenchPrefixLocator(
          page,
          workbenchSelectors.assistantProcessTogglePrefix
        ).first()
        if ((await toggle.count()) && (await toggle.getAttribute('aria-expanded')) === 'false')
          await toggle.click()
        await revealActivityRow(queued)
        expect(
          await page.locator('[data-testid="subagent-task"][data-status="running"]').count()
        ).toBe(3)
        expect(await queued.getAttribute('data-status')).toBe('queued')
        expect(await queued.locator('.nc-partner-avatar-animated').count()).toBe(0)
        await queued.focus()
        await page.locator(TASK_TOOLTIP).filter({ hasText: '排队中' }).waitFor({ state: 'visible' })
        await page.getByTestId('workbench-background-subagent').click()
        await page.getByRole('menuitem', { name: '丁 · 排队中' }).click()
        const status = page.getByTestId('workbench-background-task-status')
        await status.filter({ hasText: '排队中' }).waitFor({ state: 'visible' })
        const panel = page.locator('.nc-task-panel[data-kind="subagent"]:visible')
        expect(await panel.innerText()).toContain('丁完成')
        expect(await panel.locator('.nc-task-controls').innerText()).not.toMatch(/\d+:\d+/)
        await runtime.captureScreenshot({
          name: 'queue',
          message: '排队任务可查看委托，尚未开始计时'
        })
        await page.getByTestId('workbench-background-task-terminate').click()
        await status.filter({ hasText: '已终止' }).waitFor({ state: 'visible' })
        await waitUntil(async () =>
          (await updates(runtime, started)).some(
            ({ update }) => update.name === '戊' && update.status === 'completed'
          )
        )
        const events = await updates(runtime, started)
        expect(
          events.some(({ update }) => update.name === '丁' && update.status === 'running')
        ).toBe(false)
        await assertNoWorkbenchFakeSignals(runtime, await runtime.collectSignals())
        return events
          .filter(({ update }) => update.status === 'cancelled')
          .map(({ update }) => update.name)
      },
      assert: async (cancelled) => {
        expect(cancelled).toEqual(['丁'])
      }
    })
  }, 360_000)

  it('subagent-delegation-display', async () => {
    await runE2ECase({
      acceptance: ['WB-SUBAGENT-001-AC2'],
      caseId: 'subagent-delegation-display',
      domain: 'workbench',
      suite: 'run',
      groups: ['subagent'],
      description: '派发只显示助手，失败提示保留真实错误并支持刷新恢复',
      fixtures: [],
      knowledge: 'none',
      serviceMode: 'real',
      execution: 'live',
      windowMode: 'visible',
      runMode: 'single',
      execute: async (runtime) => {
        const setup = await setupWorkbenchWithTempWorkspace(runtime.page, {
          caseId: 'subagent-delegation-display',
          workspaceName: '派发展示'
        })
        await createPartnerThroughWorkbenchUi(runtime.page, '派发失败')
        await selectWorkbenchModel(runtime.page, setup.env.modelName)
        await selectWorkbenchExecutionPermission(runtime.page, '完全访问')
        const missingAgentId = 'missing-subagent-tooltip-e2e'
        const failureStart = Date.now()
        await sendWorkbenchMessage(
          runtime.page,
          [
            '请只调用一次 delegate_to_subagent，原样传递下面参数。会话 ID 是指定输入，不能替换。工具报错后简短说明并结束，不查询、不重试、不创建新助手。',
            JSON.stringify({ agents: [{ agentId: missingAgentId, instruction: '仅回复收到' }] })
          ].join('\n')
        )
        const failure = await waitForWorkbenchAiEvent(runtime, {
          name: 'subagent-dispatch-failed',
          timeoutMs: 30_000,
          matches: (event) =>
            event.type === 'assistant_process_item_failed' && event.failedAt >= failureStart
        })
        if (failure.type !== 'assistant_process_item_failed') throw new Error('缺少派发失败事实')
        await waitForWorkbenchAiRunCompletion(runtime, failureStart, setup.env.modelName, 120_000)
        const showFailureTooltip = async (): Promise<void> => {
          const toggle = getWorkbenchPrefixLocator(
            runtime.page,
            workbenchSelectors.assistantProcessTogglePrefix
          ).last()
          await toggle.waitFor({ state: 'visible' })
          if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
          const row = runtime.page.locator(
            `[data-testid="subagent-task"][data-agent-id="${missingAgentId}"]`
          )
          await revealActivityRow(row)
          expect(await row.count()).toBe(1)
          expect(await row.getAttribute('data-child-run-id')).toBeNull()
          expect(await row.locator('.nc-activity-label').innerText()).toBe('临时帮手')
          await row.hover()
          const tooltip = runtime.page.locator(TASK_TOOLTIP)
          await tooltip.waitFor({ state: 'visible' })
          expect(await tooltip.innerText()).toContain('启动失败：' + failure.error)
          expect(
            await getWorkbenchPrefixLocator(runtime.page, workbenchSelectors.assistantProcessPrefix)
              .locator('details > summary')
              .filter({ hasText: '分头处理' })
              .count()
          ).toBe(0)
        }
        await showFailureTooltip()
        await runtime.captureScreenshot({
          name: 'subagent-tooltip-dispatch-failed',
          message: '派发启动前失败在悬浮提示中显示实际原因，无 Activity'
        })
        await runtime.page.reload()
        await showFailureTooltip()

        await runtime.page.mouse.move(0, 0)
        const successStart = Date.now()
        await sendWorkbenchMessage(
          runtime.page,
          '创建一位名为“数字帮手”的子助手，让它独立核对 17 加 25 的结果并返回数字。请使用 delegate_to_subagent 分配，由你最后汇总。'
        )
        const dispatch = await waitForWorkbenchAiEvent(runtime, {
          name: 'subagent-new-argument-contract',
          matches: (event) =>
            event.type === 'tool_call_started' &&
            event.toolName === 'delegate_to_subagent' &&
            event.createdAt >= successStart
        })
        if (dispatch.type !== 'tool_call_started') throw new Error('缺少真实派发')
        expect(dispatch.input).toMatchObject({
          agents: [{ name: '数字帮手', instruction: expect.any(String) }]
        })
        expect('tasks' in dispatch.input).toBe(false)
        await waitForWorkbenchAiRunCompletion(runtime, successStart, setup.env.modelName, 120_000)
        await waitUntil(async () =>
          (await updates(runtime, successStart)).some(
            (event) => event.update.status === 'completed' && event.update.result?.includes('42')
          ), 60_000
        )
        const toggle = getWorkbenchPrefixLocator(
          runtime.page,
          workbenchSelectors.assistantProcessTogglePrefix
        ).nth(1)
        if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
        expect(
          await runtime.page
            .locator('[data-testid="subagent-task"]')
            .filter({ hasText: '数字帮手' })
            .count()
        ).toBe(1)
        expect(
          await getWorkbenchPrefixLocator(runtime.page, workbenchSelectors.assistantProcessPrefix)
            .locator('details > summary')
            .filter({ hasText: '分头处理' })
            .count()
        ).toBe(0)
        await assertNoWorkbenchFakeSignals(runtime, await runtime.collectSignals())
        return { completed: true }
      },
      assert: async (result) => {
        expect(result.completed).toBe(true)
      }
    })
  }, 300_000)
})
