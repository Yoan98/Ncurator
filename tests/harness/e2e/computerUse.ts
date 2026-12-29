import { execFile, spawn } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { expect } from 'vitest'
import type { AiRunEvent } from '../../../src/shared/types'
import type { E2ETestRuntime } from './run-e2e-case'
import { getSettingsLocator, navigateToSettingsSection } from './settings'
import { createEmptyE2EWorkspace } from './workspaceFixture'
import {
  assertNoWorkbenchFakeSignals,
  chatSelectors,
  collectWorkbenchAiRunEvents,
  createWorkbenchNewSession,
  getApprovalCard,
  navigateToWorkbench,
  recordWorkbenchAiEvidence,
  selectWorkbenchExecutionPermission,
  sendWorkbenchMessage,
  settingsSelectors,
  setupWorkbenchWithTempWorkspace,
  waitForWorkbenchAiEvent,
  waitForWorkbenchAiRunCompletion,
  workbenchSelectors
} from './workbench'

const exec = promisify(execFile)
const mac = process.platform === 'darwin'
const editorName = mac ? '文本编辑（TextEdit）' : '记事本（Notepad）'
const target = mac ? /^(文本编辑|TextEdit)$/iu : /^(记事本|Notepad|Windows Notepad)$/iu
const initial = 'CubeBun电脑操作测试'
const timeout = 300_000
const alwaysButton = /^(始终允许|Always allow)$/u
type Request = Extract<AiRunEvent, { type: 'approval_batch_required' }>
type Choice = 'reject' | 'once' | 'always' | { guidance: string }
type Mode = 'edit' | 'keyboard' | 'two-saves'

// Keep the document outside the model's file workspace and launch a separate editor instance.
async function openDocument(runtime: E2ETestRuntime, caseId: string) {
  const { rootPath } = await createEmptyE2EWorkspace(caseId + '-document', 'workbench')
  const file = path.join(rootPath, 'CubeBun电脑操作测试.txt')
  await writeFile(file, initial)
  if (mac) {
    const marker = path.basename(rootPath)
    await exec('/usr/bin/open', [
      '-n',
      '-g',
      '-a',
      'TextEdit',
      file,
      '--args',
      '-ApplePersistenceIgnoreState',
      'YES',
      '-NSQuitAlwaysKeepsWindows',
      'NO',
      '-NCuratorTestDocument',
      marker
    ])
    const pid = async () =>
      (
        await exec('/usr/bin/pgrep', ['-f', 'TextEdit.app/Contents/MacOS/TextEdit .*' + marker])
      ).stdout.trim()
    let owned = ''
    await expect
      .poll(
        async () => {
          owned = await pid().catch(() => '')
          return owned
        },
        { timeout: 10000, message: '未定位独立文本编辑进程' }
      )
      .toMatch(/^\d+$/)
    runtime.registerResource({
      name: 'textedit',
      phase: 'before-app-close',
      dispose: async () => {
        if ((await pid().catch(() => '')) === owned) process.kill(Number(owned), 'SIGTERM')
      }
    })
  } else if (process.platform === 'win32') {
    // Store apps can hand the window to a different process from the launcher.
    const powershell = (command: string) =>
      exec('powershell.exe', ['-NoProfile', '-Command', command])
    const previous = (
      await powershell(
        '(Get-Process -Name Notepad -ErrorAction SilentlyContinue).Id -join ","; exit 0'
      )
    ).stdout.trim()
    if (previous && !/^\d+(,\d+)*$/u.test(previous)) throw new Error('无法确认已有记事本进程')
    const windows = process.env.SystemRoot
    if (!windows) throw new Error('无法定位 Windows 系统目录')
    const app = spawn(path.join(windows, 'System32', 'notepad.exe'), [file], { cwd: homedir(), stdio: 'ignore' })
    await new Promise<void>((resolve, reject) => {
      app.once('spawn', resolve)
      app.once('error', reject)
    })
    runtime.registerResource({
      name: 'notepad',
      phase: 'before-app-close',
      dispose: async () => {
        await powershell(String.raw`
          $windows = @(Get-Process -Name Notepad -ErrorAction SilentlyContinue | Where-Object {
            $_.Id -notin @(${previous}) -and $_.MainWindowTitle -match '^\*?CubeBun电脑操作测试(\.txt)? - (Notepad|记事本|Windows Notepad)$'
          })
          if ($windows.Count -eq 1) { [void]$windows[0].CloseMainWindow() }
          exit 0
        `)
      }
    })
  } else throw new Error('需要 macOS 或 Windows 桌面')
  return async () => (await readFile(file, 'utf8')).replace(/^\uFEFF/, '').trimEnd()
}

const editRequest = (content: string, mode: Mode) =>
  [
    `请通过电脑界面操作已打开的${editorName}，只操作标题为「CubeBun电脑操作测试.txt」的窗口（扩展名可能隐藏）。`,
    '不要操作其他窗口、使用终端或通过文件路径读写。如果被拒绝、取消、关闭或没有找到目标窗口，立即停止任务，不重试也不换方法。',
    mode === 'keyboard'
      ? `这次必须明确请求直接使用系统键盘。在目标文档处于前台且正文有焦点后，用系统键盘全选，逐个键入「${content}」中的大写字母，最后保存。不要用剪贴板、控件赋值或应用定向输入代替。`
      : mode === 'two-saves'
        ? `请直接修改正文，把全文替换为「${content}」并保存。在同一次操作中等待 12 秒，再把全文改成「第二步」并保存。不要使用剪贴板或接管系统键鼠。`
        : `请用窗口定向操作把全文替换为「${content}」并保存，不要接管系统键鼠。`,
    '保留文档打开。'
  ].join('')

export async function openEditorScenario(runtime: E2ETestRuntime, caseId: string) {
  if (process.env.NCURATOR_EDITOR_E2E_CASE !== caseId)
    throw new Error('请通过测试 runner 显式指定电脑操作用例')
  const setup = await setupWorkbenchWithTempWorkspace(runtime.page, {
    caseId
  })
  const model = setup.env.modelName
  const results: string[] = []
  const toggle = async (enabled: boolean) => {
    await navigateToSettingsSection(runtime.page, 'general')
    const checkbox = getSettingsLocator(runtime.page, settingsSelectors.computerUseSwitch)
    expect(await checkbox.isChecked()).toBe(!enabled)
    await checkbox.click()
    await expect
      .poll(() =>
        runtime.page.evaluate(async () => (await window.api.appSettingsGet()).allowAiComputerUse)
      )
      .toBe(enabled)
    await navigateToWorkbench(runtime.page)
  }
  await toggle(true)
  const read = await openDocument(runtime, caseId)
  const start = async (content: string, mode: Mode = 'edit') => {
    const { page } = runtime
    const since = Date.now()
    await sendWorkbenchMessage(page, editRequest(content, mode))
    const { runId } = await waitForWorkbenchAiEvent(runtime, {
      name: 'computer-use start',
      timeoutMs: 30_000,
      matches: (event) => event.type === 'run_started' && event.createdAt >= since
    })
    const events = async () =>
      (await collectWorkbenchAiRunEvents(runtime)).filter((e) => e.runId === runId)
    const card = getApprovalCard(page)
    const answered = new Set<string>()
    const request = async (kind: 'application' | 'systemInput') => {
      const e = await waitForWorkbenchAiEvent(runtime, {
        name: 'computer-use ' + kind,
        timeoutMs: timeout,
        matches: (event) =>
          event.runId === runId &&
          ((event.type === 'approval_batch_required' && !answered.has(event.batchId)) ||
            event.type === 'run_completed' ||
            event.type === 'human_interaction_required' ||
            event.type === 'run_cancelled')
      })
      if (e.type !== 'approval_batch_required')
        throw new Error(`未收到 ${kind}，当前事件 ${e.type}`)
      expect(e.items).toHaveLength(1)
      const consent = e.items[0].computerUse
      if (consent?.kind !== kind) throw new Error('授权类型与预期不同 ' + JSON.stringify(consent))
      await card.waitFor({ state: 'visible', timeout: 10000 })
      expect(await page.getByTestId(workbenchSelectors.input).count()).toBe(0)
      expect(await page.getByTestId(workbenchSelectors.sendButton).count()).toBe(0)
      expect(await card.getByTestId(chatSelectors.approvalBatchCancelButton).isVisible()).toBe(true)
      if (caseId === 'computer-use-approval') {
        const summary = page.getByTestId(workbenchSelectors.assistantApprovalWaiting).last()
        const waiting = summary.locator('[data-process-icon-kind="shield"][data-active]')
        await waiting.waitFor({ state: 'visible', timeout: 10000 })
        expect(await summary.locator('.workbench-thinking-shimmer').count()).toBe(0)
        expect(await card.getByRole('button', { name: /停止任务|Stop task/iu }).isVisible()).toBe(
          true
        )
        await summary.click()
        await summary
          .locator('..')
          .locator(':scope > div > [data-process-item-id]')
          .first()
          .waitFor({ state: 'visible' })
        expect(await waiting.isVisible()).toBe(true)
        expect(await summary.locator('..').locator('.workbench-thinking-shimmer').count()).toBe(0)
        const invoked = (await events()).flatMap((event) =>
          event.type === 'tool_call_started' &&
          ['cua_get_api_reference', 'cua_run_code'].includes(event.toolName)
            ? [event.toolCallId]
            : []
        )
        const currentRows = page.locator('[data-process-item-id]')
        const displayed = await currentRows.evaluateAll(
          (elements, ids) =>
            elements
              .filter((el) => ids.includes(el.getAttribute('data-process-item-id')!))
              .map((el) => ({
                id: el.getAttribute('data-process-item-id'),
                text: el.textContent || ''
              })),
          invoked
        )
        expect(displayed.map((row) => row.id).sort()).toEqual([...invoked].sort())
        const currentIds = await summary
          .locator('..')
          .locator('[data-process-item-id]')
          .evaluateAll((els) => els.map((el) => el.getAttribute('data-process-item-id')))
        const positions = currentIds.flatMap((id) =>
          id && invoked.includes(id) ? [invoked.indexOf(id)] : []
        )
        expect(positions).toEqual([...positions].sort((a, b) => a - b))
        expect(displayed.some((row) => /^电脑操作\s*\d+\s*次$/u.test(row.text))).toBe(false)
        await summary.click()
        await waiting.waitFor({ state: 'visible' })
      }
      if (consent.kind === 'application') {
        expect(consent.name).toMatch(target)
        expect(await card.innerText()).toContain(consent.name)
      } else {
        expect(await card.innerText()).toMatch(/键盘和鼠标|keyboard and mouse/iu)
        expect(await card.getByRole('button', { name: alwaysButton }).count()).toBe(0)
      }
      return e
    }
    const choose = async (kind: 'application' | 'systemInput', action: Choice) => {
      const req = await request(kind)
      const deny = /^(拒绝|Deny)$/u
      const allow = /^(仅本次允许|允许当前连接|Allow once|Allow for this connection)$/u
      if (typeof action === 'object') {
        const input = card.getByTestId(chatSelectors.approvalBatchGuideInput)
        expect([
          `告诉${setup.workspaceName}该怎么做`,
          `Tell ${setup.workspaceName} how to proceed`
        ]).toContain(await input.getAttribute('placeholder'))
        const consentButtons = [deny, allow, alwaysButton].map((name) =>
          card.getByRole('button', { name })
        )
        const counts = () => Promise.all(consentButtons.map((button) => button.count()))
        const initialCounts = await counts()
        expect(initialCounts.slice(0, 2)).toEqual([1, 1])
        await input.press('Enter')
        await input.fill(action.guidance)
        expect(await counts()).toEqual([0, 0, 0])
        expect(await card.getByTestId(chatSelectors.approvalBatchSubmitButton).innerText()).toMatch(
          /发送指导|Send guidance/u
        )
        await input.fill('')
        expect(await counts()).toEqual(initialCounts)
        await input.fill(action.guidance)
        await input.press('Enter')
      } else {
        const label = action === 'reject' ? deny : action === 'always' ? alwaysButton : allow
        await card.getByRole('button', { name: label }).click()
      }
      const event = await waitForWorkbenchAiEvent(runtime, {
        name: 'computer-use decision',
        timeoutMs: 15000,
        matches: (e) =>
          e.type === 'approval_batch_decision' && e.runId === runId && e.batchId === req.batchId
      })
      if (event.type !== 'approval_batch_decision') throw new Error('缺少授权决定')
      expect(event.decisions).toHaveLength(1)
      expect(event.decisions[0].itemId).toBe(req.items[0].itemId)
      if (typeof action === 'object')
        expect(event.decisions[0]).toMatchObject({ action: 'guide', message: action.guidance })
      else expect(event.decisions[0].action).toBe(action === 'reject' ? 'reject' : 'approve')
      expect(Boolean(event.decisions[0].remember)).toBe(action === 'always')
      answered.add(req.batchId)
    }
    const complete = async (expected: string) => {
      const evidence = await waitForWorkbenchAiRunCompletion(runtime, since, model, timeout)
      const requests = evidence.events.filter(
        (e): e is Request => e.type === 'approval_batch_required'
      )
      expect(requests.map((e) => e.batchId)).toEqual([...answered])
      expect(
        evidence.events.some((e) => e.type === 'tool_call_started' && e.toolName === 'cua_run_code')
      ).toBe(true)
      expect(
        evidence.events.some(
          (e) =>
            e.type === 'tool_call_started' && /^(file_write|file_edit|terminal_)/.test(e.toolName)
        )
      ).toBe(false)
      await expect.poll(read, { timeout: 7000 }).toBe(expected)
      await card.waitFor({ state: 'hidden' })
      await page.getByTestId(workbenchSelectors.input).waitFor({ state: 'visible' })
      await page.getByTestId(workbenchSelectors.sendButton).waitFor({ state: 'visible' })
      await assertNoWorkbenchFakeSignals(runtime)
      recordWorkbenchAiEvidence(runtime, evidence, 100)
      results.push(runId)
      return evidence
    }
    const stop = async () => {
      await request('application')
      await card.getByTestId(chatSelectors.approvalBatchCancelButton).click()
      await waitForWorkbenchAiEvent(runtime, {
        name: 'cancelled',
        timeoutMs: 20000,
        matches: (e) => e.type === 'run_cancelled' && e.runId === runId
      })
      await card.waitFor({ state: 'hidden' })
      await page.getByTestId(workbenchSelectors.input).waitFor({ state: 'visible' })
      await page.getByTestId(workbenchSelectors.sendButton).waitFor({ state: 'visible' })
      expect(await read()).toBe(initial)
      expect(
        (await events()).some(
          (e) =>
            e.type === 'approval_batch_decision' && e.decisions.some((d) => d.action === 'approve')
        )
      ).toBe(false)
      results.push(runId)
    }
    const disableAfterSave = async (expected: string) => {
      const deadline = Date.now() + timeout
      for (;;) {
        const current = await events()
        const ended = current.find((event) =>
          ['run_completed', 'run_failed', 'run_cancelled'].includes(event.type)
        )
        if (ended) throw new Error(`关闭开关前任务已经结束（${ended.type}），未验证执行中断`)
        if ((await read()) === expected) break
        if (Date.now() > deadline) throw new Error('等待首次保存超时，未验证执行中断')
        await delay(400)
      }
      const firstSave = Date.now()
      await toggle(false)
      expect(await read()).toBe(expected)
      await complete(expected)
      expect(
        (await events()).some(
          (e) =>
            e.type === 'tool_call_result' &&
            e.toolName === 'cua_run_code' &&
            e.completedAt >= firstSave &&
            e.error?.includes('允许 AI 操作电脑')
        ),
        '应收到关闭电脑操作后的工具结果'
      ).toBe(true)
      await toggle(true)
      await delay(Math.max(1000, firstSave + 14000 - Date.now()))
      expect(await read()).toBe(expected)
      expect(await card.count()).toBe(0)
    }
    return { choose, complete, stop, disableAfterSave }
  }
  return {
    results,
    initial,
    start,
    fullAccess: () => selectWorkbenchExecutionPermission(runtime.page, '完全访问'),
    newPartner: () => createWorkbenchNewSession(runtime.page, { modelName: model }),
    restart: async () => {
      await runtime.restartApp()
      await navigateToWorkbench(runtime.page)
    }
  }
}
