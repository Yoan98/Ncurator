import { describe, expect, it, vi } from 'vitest'
import { SystemNotificationService } from '../../../src/main/services/SystemNotificationService'
import { initializeAppRuntime } from '../../../src/main/services/app/AppRuntime'
import type { AiRunRecord, AppSettings } from '../../../src/shared/types'

const run = (status: AiRunRecord['status'] = 'completed'): AiRunRecord => ({
  id: 'run-1',
  partnerId: 'partner-1',
  userMessageId: 'user-1',
  assistantMessageId: 'assistant-1',
  status,
  input: '测试输入',
  partialAnswer: '',
  artifacts: [],
  createdAt: 1,
  updatedAt: 1
})

const enabledSettings = {
  get: vi.fn(async () => ({
    systemNotificationsEnabled: true,
    knowledgeIndexSpeed: 'slow'
  } as AppSettings))
}

const partnerStore = (name: string | null | Error = '写作助手') => ({
  getPartner: vi.fn(async () => {
    if (name instanceof Error) throw name
    return name === null ? null : { name }
  })
})

const locale = (value: 'zh-CN' | 'en'): void =>
  initializeAppRuntime([], { language: value, serviceRoute: 'domestic' })

describe('SystemNotificationService', () => {
  it.each([
    ['completed', '写作助手已完成任务', '点击查看结果'],
    ['failed', '写作助手任务失败', '点击查看失败详情'],
    ['cancelled', '写作助手已取消任务', '点击返回对话']
  ] as const)('notifies %s terminal runs with the partner name and no custom icon', async (status, title, body) => {
    locale('zh-CN')
    const show = vi.fn()
    const on = vi.fn()
    const createNotification = vi.fn(() => ({ show, on }))
    const partners = partnerStore('  写作助手  ')
    const service = new SystemNotificationService({
      settingsStore: enabledSettings as never,
      partnerStore: partners,
      getMainWindow: () => null,
      isSupported: () => true,
      createNotification
    })

    await service.notifyRunTerminal(run(status), status)

    expect(partners.getPartner).toHaveBeenCalledWith('partner-1')
    expect(on).toHaveBeenCalledWith('click', expect.any(Function))
    expect(show).toHaveBeenCalledOnce()
    expect(createNotification).toHaveBeenCalledOnce()
    const options = createNotification.mock.calls[0]?.[0]
    expect(options).toEqual({ title, body, silent: false })
    expect(options).not.toHaveProperty('icon')
  })

  it('titles pending questions with the partner name and passes no logo override', async () => {
    locale('zh-CN')
    const createNotification = vi.fn(() => ({ show: vi.fn(), on: vi.fn() }))
    const service = new SystemNotificationService({
      settingsStore: enabledSettings as never,
      partnerStore: partnerStore('写作助手'),
      getMainWindow: () => null,
      isSupported: () => true,
      createNotification
    })

    await service.notifyRunQuestion(run('waiting_human'), 'question-1')

    expect(createNotification.mock.calls[0]?.[0]).toEqual({
      title: '写作助手需要你的回答',
      body: '点击查看待回答的问题',
      silent: false
    })
  })

  it('uses English partner copy in the English interface', async () => {
    locale('en')
    const cases = [
      ['completed', 'Writing Assistant completed a task', 'Click to view the results'],
      ['failed', "Writing Assistant's task failed", 'Click to view details'],
      ['cancelled', 'Writing Assistant cancelled a task', 'Click to return to the conversation']
    ] as const
    for (const [status, title, body] of cases) {
      const createNotification = vi.fn(() => ({ show: vi.fn(), on: vi.fn() }))
      const service = new SystemNotificationService({
        settingsStore: enabledSettings as never,
        partnerStore: partnerStore('Writing Assistant'),
        getMainWindow: () => null,
        isSupported: () => true,
        createNotification
      })
      await service.notifyRunTerminal(run(status), status)
      expect(createNotification.mock.calls[0]?.[0]).toEqual({ title, body, silent: false })
    }
    const createNotification = vi.fn(() => ({ show: vi.fn(), on: vi.fn() }))
    const service = new SystemNotificationService({
      settingsStore: enabledSettings as never,
      partnerStore: partnerStore('Writing Assistant'),
      getMainWindow: () => null,
      isSupported: () => true,
      createNotification
    })
    await service.notifyRunQuestion(run('waiting_human'), 'question-1')
    expect(createNotification.mock.calls[0]?.[0]).toEqual({
      title: 'Writing Assistant needs your answer',
      body: 'Click to view the pending question',
      silent: false
    })
  })

  it.each([
    ['deleted partner', null],
    ['blank partner name', '   '],
    ['failed partner lookup', new Error('partner unavailable')]
  ] as const)('falls back to generic copy for %s', async (_scenario, name) => {
    locale('zh-CN')
    const createNotification = vi.fn(() => ({ show: vi.fn(), on: vi.fn() }))
    const service = new SystemNotificationService({
      settingsStore: enabledSettings as never,
      partnerStore: partnerStore(name),
      getMainWindow: () => null,
      isSupported: () => true,
      createNotification
    })

    await expect(service.notifyRunTerminal(run(), 'completed')).resolves.toBeUndefined()
    expect(createNotification.mock.calls[0]?.[0]).toEqual({
      title: 'AI 运行已完成',
      body: '点击查看对话结果',
      silent: false
    })
  })

  it('uses English generic copy when the partner is unavailable in the English interface', async () => {
    locale('en')
    const createNotification = vi.fn(() => ({ show: vi.fn(), on: vi.fn() }))
    const service = new SystemNotificationService({
      settingsStore: enabledSettings as never,
      partnerStore: partnerStore(null),
      getMainWindow: () => null,
      isSupported: () => true,
      createNotification
    })

    await service.notifyRunTerminal(run(), 'completed')
    expect(createNotification.mock.calls[0]?.[0]).toEqual({
      title: 'AI task completed',
      body: 'Click to view the results',
      silent: false
    })
  })

  it('never includes AI output or user input in system notifications', async () => {
    locale('zh-CN')
    const createNotification = vi.fn(() => ({ show: vi.fn(), on: vi.fn() }))
    const service = new SystemNotificationService({
      settingsStore: enabledSettings as never,
      partnerStore: partnerStore('写作助手'),
      getMainWindow: () => null,
      isSupported: () => true,
      createNotification
    })
    const answer = '仅对话中可见的完整答复'
    await service.notifyRunTerminal(
      { ...run('completed'), partialAnswer: answer, input: '私密输入' },
      'completed'
    )
    const copy = JSON.stringify(createNotification.mock.calls[0]?.[0])
    expect(copy).not.toContain(answer)
    expect(copy).not.toContain('私密输入')
  })

  it('notifies once per pending question batch and opens its partner and interaction', async () => {
    locale('zh-CN')
    const show = vi.fn()
    let click: (() => void) | undefined
    const send = vi.fn()
    const window = {
      isDestroyed: () => false,
      isMinimized: () => false,
      show: vi.fn(),
      focus: vi.fn(),
      webContents: { isLoading: () => false, isDestroyed: () => false, send }
    }
    const service = new SystemNotificationService({
      settingsStore: enabledSettings as never,
      partnerStore: partnerStore(),
      getMainWindow: () => window as never,
      isSupported: () => true,
      createNotification: () => ({
        show,
        on: (_event, listener) => {
          click = listener
        }
      })
    })
    await service.notifyRunQuestion(run('waiting_human'), 'question-1')
    await service.notifyRunQuestion(run('waiting_human'), 'question-1')
    expect(show).toHaveBeenCalledOnce()
    click?.()
    expect(send).toHaveBeenCalledWith('system-notification-open-session', 'partner-1', 'question-1')
    await service.notifyRunQuestion(run('waiting_human'), 'question-2')
    expect(show).toHaveBeenCalledTimes(2)
  })

  it('does not notify when disabled', async () => {
    const createNotification = vi.fn()
    const partners = partnerStore()
    const service = new SystemNotificationService({
      settingsStore: {
        get: vi.fn(async () => ({
          systemNotificationsEnabled: false,
          knowledgeIndexSpeed: 'slow'
        } as AppSettings))
      } as never,
      partnerStore: partners,
      getMainWindow: () => null,
      isSupported: () => true,
      createNotification
    })

    await service.notifyRunTerminal(run(), 'completed')
    expect(partners.getPartner).not.toHaveBeenCalled()
    expect(createNotification).not.toHaveBeenCalled()
  })

  it('does not notify when the operating system does not support notifications', async () => {
    const createNotification = vi.fn()
    const partners = partnerStore()
    const service = new SystemNotificationService({
      settingsStore: enabledSettings as never,
      partnerStore: partners,
      getMainWindow: () => null,
      isSupported: () => false,
      createNotification
    })

    await service.notifyRunTerminal(run(), 'completed')
    expect(partners.getPartner).not.toHaveBeenCalled()
    expect(createNotification).not.toHaveBeenCalled()
  })

  it('opens the matching partner when the notification is clicked', async () => {
    let clickHandler: (() => void) | undefined
    const window = {
      isDestroyed: () => false,
      isMinimized: () => true,
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
      webContents: {
        isDestroyed: () => false,
        isLoading: () => false,
        send: vi.fn()
      }
    }
    const service = new SystemNotificationService({
      settingsStore: enabledSettings as never,
      partnerStore: partnerStore(),
      getMainWindow: () => window as never,
      isSupported: () => true,
      createNotification: () => ({
        show: vi.fn(),
        on: (_event, listener) => {
          clickHandler = listener
        }
      })
    })

    await service.notifyRunTerminal(run(), 'completed')
    clickHandler?.()

    expect(window.restore).toHaveBeenCalledOnce()
    expect(window.show).toHaveBeenCalledOnce()
    expect(window.focus).toHaveBeenCalledOnce()
    expect(window.webContents.send).toHaveBeenCalledWith(
      'system-notification-open-session',
      'partner-1'
    )
  })

  it('creates a window before opening the partner when all windows are closed', async () => {
    let clickHandler: (() => void) | undefined
    const window = {
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
      webContents: {
        isDestroyed: () => false,
        isLoading: () => false,
        send: vi.fn()
      }
    }
    const service = new SystemNotificationService({
      settingsStore: enabledSettings as never,
      partnerStore: partnerStore(),
      getMainWindow: () => null,
      createMainWindow: () => window as never,
      isSupported: () => true,
      createNotification: () => ({
        show: vi.fn(),
        on: (_event, listener) => {
          clickHandler = listener
        }
      })
    })

    await service.notifyRunTerminal(run(), 'completed')
    clickHandler?.()
    await Promise.resolve()

    expect(window.show).toHaveBeenCalledOnce()
    expect(window.focus).toHaveBeenCalledOnce()
    expect(window.webContents.send).toHaveBeenCalledWith(
      'system-notification-open-session',
      'partner-1'
    )
  })
})