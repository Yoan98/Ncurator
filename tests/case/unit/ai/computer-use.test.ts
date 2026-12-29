import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import {
  computerUseBuildKey,
  computerUseCacheIssue
} from '../../../../scripts/build/computer-use/prepare.mjs'
import { desktopAppName } from '../../../../src/shared/appPreferences'
import { ComputerUseService } from '../../../../src/main/services/computerUse/ComputerUseService'
import { computerUseResources } from '../../../../src/main/services/computerUse/paths'
import {
  readConsent,
  askConsent,
  type ComputerUseCall
} from '../../../../src/main/services/computerUse/consent'
import {
  createMacPermissionCheck,
  type ensurePermissions
} from '../../../../src/main/services/computerUse/permissions'
import { executeToolCall } from '../../../../src/main/services/ai/human/node/handNode/toolExecutor'
import { createHumanRuntimeCache } from '../../../../src/main/services/ai/human/node/utils/runtimeCache'
import { buildModelToolResultDelivery } from '../../../../src/main/services/ai/human/shared/modelToolResult'
import { getToolsetDefinition } from '../../../../src/main/services/ai/human/toolsets'
import type { AiRunContext } from '../../../../src/main/services/ai/types'

const call: ComputerUseCall = {
  partnerId: 'partner',
  runId: 'run',
  taskId: 'task',
  requestApproval: async () => ({ accepted: false, error: 'not expected' })
}
const program = { code: 'inspect(42)', description: '检查运行结果' }
const closed = '用户已在设置中关闭了「允许 AI 操作电脑」。'
const setup = (enabled = true) => {
  const create = vi.fn(async () => ({
    connect: vi.fn(async () => {}),
    invoke: vi.fn(async () => ({ text: '42' })),
    close: vi.fn(async () => {})
  }))
  const permissions = vi.fn<typeof ensurePermissions>(async () => true)
  const open = vi.fn(async () => {})
  const service = new ComputerUseService({
    paths: { dir: '', command: '', home: '', helper: '' },
    enabled: async () => enabled,
    create,
    permissions,
    open
  })
  return { service, create, permissions, open }
}

describe('built-in computer use', () => {
  it('keeps development names and permissions separate from both distributions', () => {
    expect(desktopAppName({distribution: 'domestic', locale: 'zh-CN', theme: 'light'}, true)).toBe('方丸子（开发版）')
    expect(desktopAppName({distribution: 'domestic', locale: 'en', theme: 'light'}, true)).toBe('方丸子 (Development)')
    expect(desktopAppName({distribution: 'domestic', locale: 'en', theme: 'light'}, false)).toBe('方丸子')
    expect(desktopAppName({distribution: 'international', locale: 'zh-CN', theme: 'light'}, false)).toBe('CubeBun')
    for (const [variant, directory, title] of [
      ['development', 'computer-use-dev', '方丸子电脑操作（开发版）'],
      ['domestic', 'computer-use', '方丸子电脑操作'],
      ['international', 'computer-use', 'CubeBun Computer Use']
    ] as const) {
      const dir = path.resolve('resources', directory)
      const resources = path.dirname(dir)
      expect(computerUseResources(resources, variant, 'darwin')).toEqual({
        dir,
        helper: path.join(dir, 'native', title + '.app/Contents/MacOS/NCuratorComputerUse')
      })
      expect(computerUseResources(resources, variant, 'win32')).toEqual({
        dir,
        helper: path.join(dir, 'native', title + '.exe')
      })
    }
  })

  it('only fingerprints the native build scripts of the current platform', () => {
    const read = vi.spyOn(fs, 'readFileSync')
    try {
      computerUseBuildKey('development')
      const inputs = read.mock.calls.map(([file]) => path.basename(String(file)))
      const mac = process.platform === 'darwin'
      expect(inputs).toContain('native.mjs')
      expect(inputs).toContain(mac ? 'macos.mjs' : 'windows.mjs')
      expect(inputs).not.toContain(mac ? 'windows.mjs' : 'macos.mjs')
      expect(inputs).not.toContain(mac ? 'windows-json.patch' : 'ComputerUseMain.swift')
    } finally {
      read.mockRestore()
    }
  })

  it('reuses a complete development cache and detects stale or missing entry points', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ncurator-cua-cache-'))
    try {
      const { dir, helper } = computerUseResources(root, 'development')
      const key = computerUseBuildKey('development')
      const issue = () => computerUseCacheIssue(dir, 'development', key)
      const mac = process.platform === 'darwin'
      const provider = mac ? 'macos' : 'windows'
      const entries = [
        helper,
        path.join(dir, 'provider.yml'),
        path.join(dir, 'node_modules/@deepseek-ai/dsh/lib/bin.js'),
        path.join(dir, 'node_modules/@deepseek-ai/dsh-cua-' + provider + '/lib/index.js')
      ]
      if (mac) {
        const contents = path.resolve(helper, '../..')
        entries.push(
          path.join(contents, 'Info.plist'),
          path.join(contents, 'Helpers/NCuratorWindowCapture')
        )
      }
      expect(issue()).toBe('首次构建或缺少缓存')
      for (const entry of entries) {
        fs.mkdirSync(path.dirname(entry), { recursive: true })
        fs.writeFileSync(entry, 'test', { mode: 0o755 })
      }
      const marker = path.join(dir, 'version')
      fs.writeFileSync(marker, computerUseBuildKey('domestic'))
      expect(issue()).toBe('构建输入已变化')
      fs.writeFileSync(marker, key)
      expect(issue()).toBeNull()
      fs.truncateSync(entries[2], 0)
      expect(issue()).toBe('组件文件缺失或为空')
      fs.writeFileSync(entries[2], 'test')
      fs.unlinkSync(helper)
      expect(issue()).toBe('组件文件缺失或不可用')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('registers exactly two tools, returns the verbatim disabled message through hand and never starts a provider', async () => {
    const { service, create, permissions } = setup(false)
    const ctx = {
      ...call,
      computerUse: service.scope('run'),
      sendEvent: vi.fn(),
      checkCancelled: vi.fn(),
      platform: 'macos'
    } as Partial<AiRunContext> as AiRunContext
    const cache = createHumanRuntimeCache()
    expect(getToolsetDefinition('computer-use')).toMatchObject({
      source: 'external',
      toolNames: ['cua_get_api_reference', 'cua_run_code']
    })
    for (const toolName of ['cua_get_api_reference', 'cua_run_code']) {
      const args = toolName === 'cua_run_code' ? program : {}
      const result = await executeToolCall({
        ctx,
        cache,
        taskId: 'task',
        loadedToolsetIds: ['computer-use'],
        toolCallId: 'id',
        toolName,
        args
      })
      expect(result).toMatchObject({ ok: false, data: { error: closed } })
      expect(await buildModelToolResultDelivery({ ctx, toolCallId: 'id', args, result })).toEqual({
        ok: false,
        content: closed
      })
    }
    expect(create).not.toHaveBeenCalled()
    expect(permissions).not.toHaveBeenCalled()
  })

  it('runs code immediately, delivers image references and only shows the purpose in progress', async () => {
    const image = {
      path: '/fixture/window.png',
      mimeType: 'image/png',
      width: 400,
      height: 300,
      sizeBytes: 560
    }
    const computerUse = vi.fn(async () => ({ text: 'window', images: [image] }))
    const sendEvent = vi.fn()
    const ctx = {
      ...call,
      computerUse,
      sendEvent,
      checkCancelled: vi.fn(),
      platform: 'macos'
    } as Partial<AiRunContext> as AiRunContext
    const result = await executeToolCall({
      ctx,
      cache: createHumanRuntimeCache(),
      taskId: 'task',
      loadedToolsetIds: ['computer-use'],
      toolCallId: 'action',
      toolName: 'cua_run_code',
      args: program
    })
    expect(computerUse).toHaveBeenCalledOnce()
    expect(computerUse).toHaveBeenCalledWith(expect.objectContaining({ program }))
    expect(result).toMatchObject({ ok: true, imageRefs: [image] })
    expect(JSON.stringify(sendEvent.mock.calls)).toContain(program.description)
    expect(JSON.stringify(sendEvent.mock.calls)).not.toContain(program.code)
    expect(
      await buildModelToolResultDelivery({ ctx, toolCallId: 'action', args: program, result })
    ).toEqual({
      ok: true,
      content: 'window'
    })
  })

  it('requests missing Mac permissions once and rechecks the actual component after each user action', async () => {
    const application = '/verified/方丸子电脑操作.app'
    const granted = { application, accessibility: true, screenRecording: true }
    const read = vi
      .fn(async () => granted)
      .mockResolvedValueOnce({ ...granted, accessibility: false, screenRecording: false })
      .mockResolvedValueOnce({ ...granted, screenRecording: false })
    const request = vi.fn(async () => {})
    const check = createMacPermissionCheck(read, request)
    const signal = new AbortController().signal
    const target = vi.fn()
    const requestApproval = vi.fn<ComputerUseCall['requestApproval']>(async ({ items }) => ({
      accepted: true,
      decisions: [{ itemId: items[0].itemId, action: 'approve' }]
    }))
    expect(await check('helper', { ...call, requestApproval }, signal, target)).toBe(true)
    expect(request).toHaveBeenCalledExactlyOnceWith(
      application,
      ['accessibility', 'screenRecording'],
      signal
    )
    expect(requestApproval.mock.calls.map(([req]) => req.items[0].computerUse)).toEqual([
      { kind: 'permissions', name: '方丸子电脑操作', accessibility: true, screenRecording: true },
      { kind: 'permissions', name: '方丸子电脑操作', accessibility: false, screenRecording: true }
    ])
    expect(target).toHaveBeenLastCalledWith()
    expect(await check('helper', call, signal, target)).toBe(true)
    read.mockResolvedValueOnce({ ...granted, screenRecording: false })
    expect(await check('helper', call, signal, target)).toBe(false)
    expect(request).toHaveBeenCalledOnce()
  })

  it('delivers Mac permission guidance once as the original tool result and checks access again on the next call', async () => {
    const { service, create, permissions } = setup()
    const granted = {
      application: '/verified/方丸子电脑操作.app',
      accessibility: true,
      screenRecording: true
    }
    const read = vi
      .fn(async () => granted)
      .mockResolvedValueOnce({ ...granted, accessibility: false })
    permissions.mockImplementation(
      createMacPermissionCheck(
        read,
        vi.fn(async () => {})
      )
    )
    const message = '暂时无法开启。\n请告诉我手动操作步骤。'
    const requestApprovalBatch = vi.fn<ComputerUseCall['requestApproval']>(async ({ items }) => ({
      accepted: true,
      decisions: [{ itemId: items[0].itemId, action: 'guide', message }]
    }))
    const computerUse = service.scope('run')
    const sendEvent = vi.fn()
    const ctx = {
      ...call,
      computerUse,
      requestApprovalBatch,
      sendEvent,
      checkCancelled: vi.fn(),
      platform: 'macos'
    } as Partial<AiRunContext> as AiRunContext
    const result = await executeToolCall({
      ctx,
      cache: createHumanRuntimeCache(),
      taskId: 'task',
      loadedToolsetIds: ['computer-use'],
      toolCallId: 'id',
      toolName: 'cua_run_code',
      args: program
    })
    expect(
      await buildModelToolResultDelivery({ ctx, toolCallId: 'id', args: program, result })
    ).toEqual({
      ok: true,
      content: '用户指导（本次未确认系统权限）\n' + message
    })
    expect(
      sendEvent.mock.calls.filter(([event]) => event.type === 'tool_call_result')
    ).toHaveLength(1)
    expect(requestApprovalBatch).toHaveBeenCalledOnce()
    expect(await service.permissionAction('reveal')).toBe(false)
    expect(read).toHaveBeenCalledOnce()
    const connection = await create.mock.results[0].value
    expect(connection.invoke).not.toHaveBeenCalled()
    expect(await computerUse({ ...call, program })).toEqual({ text: '42' })
    expect(read).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenCalledOnce()
    expect(connection.invoke).toHaveBeenCalledOnce()
    await service.shutdown()
  })

  it('only requests missing access and leaves manual permission actions available if launch fails', async () => {
    const application = '/verified/CubeBun Computer Use.app'
    const read = async () => ({ application, accessibility: false, screenRecording: true })
    const request = vi.fn(async () => {
      throw new Error('launch failed')
    })
    const check = createMacPermissionCheck(read, request)
    const signal = new AbortController().signal
    const target = vi.fn()
    const requestApproval = vi.fn<ComputerUseCall['requestApproval']>(async () => ({
      accepted: false,
      error: 'denied'
    }))
    expect(await check('helper', { ...call, requestApproval }, signal, target)).toBe(false)
    expect(request).toHaveBeenCalledExactlyOnceWith(application, ['accessibility'], signal)
    expect(requestApproval.mock.calls[0][0].items[0].computerUse).toEqual({
      kind: 'permissions',
      name: 'CubeBun Computer Use',
      accessibility: true,
      screenRecording: false
    })
    expect(target.mock.calls).toEqual([[application], []])
    await expect(check('helper', call, AbortSignal.abort(), target)).rejects.toMatchObject({
      name: 'AbortError'
    })
    expect(request).toHaveBeenCalledOnce()
  })

  it('only opens a trusted system permissions target during its active request', async () => {
    const { service, permissions, open, create } = setup()
    expect(await service.permissionAction('reveal')).toBe(false)
    permissions.mockImplementationOnce(async (_helper, _call, _signal, onTarget) => {
      onTarget('/test/方丸子电脑操作.app')
      expect(await service.permissionAction('reveal')).toBe(true)
      expect(open).toHaveBeenCalledWith('reveal', '/test/方丸子电脑操作.app')
      onTarget()
      return false
    })
    const response = await service.scope('one')({ ...call, program })
    expect(response).toEqual({ error: '尚未获得操作电脑所需的系统权限。' })
    expect(await service.permissionAction('reveal')).toBe(false)
    expect((await create.mock.results[0].value).invoke).not.toHaveBeenCalled()
    await service.shutdown()
  })

  it('drops a late consent result when a child run is cancelled', async () => {
    const waiting = Promise.withResolvers<void>()
    const decision =
      Promise.withResolvers<Awaited<ReturnType<ComputerUseCall['requestApproval']>>>()
    const stop = new AbortController()
    let itemId = ''
    const result = askConsent(
      {
        ...call,
        requestApproval: async (req) => {
          itemId = req.items[0].itemId
          waiting.resolve()
          return decision.promise
        }
      },
      { kind: 'application', name: '测试应用', canRemember: true },
      stop.signal
    )
    await waiting.promise
    stop.abort()
    decision.resolve({ accepted: true, decisions: [{ itemId, action: 'approve', remember: true }] })
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('queries without opening an app, reuses one connection in a task and isolates new tasks', async () => {
    const { service, create, permissions } = setup()
    const scope = service.scope('one')
    expect(await scope(call)).toEqual({ text: '42' })
    expect(permissions).not.toHaveBeenCalled()
    await Promise.all([scope({ ...call, program }), scope({ ...call, runId: 'child', program })])
    expect(create).toHaveBeenCalledOnce()
    expect(permissions).toHaveBeenCalledOnce()
    const conn = await create.mock.results[0].value
    expect(conn.invoke).toHaveBeenCalledTimes(3)
    service.finish('one')
    expect(conn.close).toHaveBeenCalledOnce()
    await service.scope('two')({ ...call, program })
    expect(create).toHaveBeenCalledTimes(2)
    await service.shutdown()
  })

  it('reports a broken connection without replaying changes or mistaking cleanup for user cancellation', async () => {
    const { service, create } = setup()
    const scope = service.scope('broken')
    const connection = await create()
    create.mockResolvedValueOnce(connection)
    connection.invoke.mockRejectedValueOnce(new Error('closed'))
    const result = await scope({ ...call, program })
    expect(result).toMatchObject({ error: expect.stringContaining('连接失败') })
    expect(connection.invoke).toHaveBeenCalledOnce()
    expect(connection.close).toHaveBeenCalledOnce()
    await service.shutdown()
  })

  it('cancels running and queued actions when the preference changes, including outstanding consent', async () => {
    const { service, permissions, create } = setup()
    const entered = Promise.withResolvers<void>()
    permissions.mockImplementationOnce(async (_helper, _call, signal) => {
      entered.resolve()
      return await new Promise((resolve) =>
        signal.addEventListener('abort', () => resolve(false), { once: true })
      )
    })
    const first = service.scope('one')({ ...call, program })
    await entered.promise
    const second = service.scope('two')({ ...call, program })
    await service.shutdown()
    expect(await first).toEqual({ error: closed })
    expect(await second).toEqual({ error: closed })
    expect(create).toHaveBeenCalledOnce()
    expect((await create.mock.results[0].value).invoke).not.toHaveBeenCalled()
  })

  it('recognizes protocol questions and only sends persistent consent when the server offered it', async () => {
    const message =
      'Allow computer use to launch if needed, read, capture, and control 文本编辑?\n\nDetails'
    const labels = ['Allow for this session', 'Deny']
    const consent = readConsent(message, [...labels, 'Always allow', 'Always deny'])
    expect(consent).toEqual({ kind: 'application', name: '文本编辑', canRemember: true })
    const signal = new AbortController().signal
    const approve: ComputerUseCall = {
      ...call,
      requestApproval: async (request) => ({
        accepted: true,
        decisions: [
          {
            itemId: request.items[0].itemId,
            action: 'approve',
            remember: true
          }
        ]
      })
    }
    expect(await askConsent(approve, consent!, signal)).toBe('Always allow')
    expect(await askConsent(approve, readConsent(message, labels)!, signal)).toBe(labels[0])
    expect(await askConsent(call, consent!, signal)).toBe('Deny')
    const keyboard = readConsent(
      'Allow the agent to directly control your keyboard and mouse?',
      labels
    )
    expect(keyboard).toEqual({ kind: 'systemInput' })
    expect(await askConsent(approve, keyboard!, signal)).toBe(labels[0])
    expect(readConsent('unknown', labels)).toBeUndefined()
    expect(readConsent(message, [])).toBeUndefined()
  })
})
