import { describe, expect, it, vi } from 'vitest'
import { SystemNotificationService } from '../../../../src/main/services/SystemNotificationService'
import { initializeAppRuntime } from '../../../../src/main/services/app/AppRuntime'
import type { AiRunRecord } from '../../../../src/shared/types'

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

const settingsStore = (enabled: boolean) => ({
  get: async () => ({ systemNotificationsEnabled: enabled })
})

const partnerStore = (name: string | null | Error = '写作助手') => ({
  getPartner: vi.fn(async () => {
    if (name instanceof Error) throw name
    return name === null ? null : { name }
  })
})

const locale = (value: 'zh-CN' | 'en'): void => initializeAppRuntime([], { language: value })

const captureNotification = (name: string | null | Error) => {
  const notification = { show: vi.fn(), on: vi.fn() }
  const createNotification = vi.fn<
    (options: Electron.NotificationConstructorOptions) => typeof notification
  >(() => notification)
  const partners = partnerStore(name)
  const service = new SystemNotificationService({
    settingsStore: settingsStore(true),
    partnerStore: partners,
    getMainWindow: () => null,
    isSupported: () => true,
    createNotification
  })
  return { service, partners, createNotification, ...notification }
}

describe('SystemNotificationService', () => {
  it.each([
    ['zh-CN', 'completed', '写作助手', '任务已完成'],
    ['zh-CN', 'failed', '写作助手', '任务失败'],
    ['zh-CN', 'cancelled', '写作助手', '任务已取消'],
    ['zh-CN', 'waiting_human', '写作助手', '需要你的回答'],
    ['en', 'completed', 'Writing Assistant', 'Task completed'],
    ['en', 'failed', 'Writing Assistant', 'Task failed'],
    ['en', 'cancelled', 'Writing Assistant', 'Task cancelled'],
    ['en', 'waiting_human', 'Writing Assistant', 'Your answer is needed']
  ] as const)(
    'uses the partner name as title and only the status in the body (%s, %s)',
    async (language, status, title, body) => {
      locale(language)
      const { service, partners, createNotification, show, on } = captureNotification(
        `  ${title}  `
      )

      if (status === 'waiting_human') await service.notifyRunQuestion(run(status), 'question-1')
      else await service.notifyRunTerminal(run(status), status)

      expect(partners.getPartner).toHaveBeenCalledWith('partner-1')
      expect(on).toHaveBeenCalledWith('click', expect.any(Function))
      expect(show).toHaveBeenCalledOnce()
      expect(createNotification).toHaveBeenCalledOnce()
      const options = createNotification.mock.calls[0]?.[0]
      expect(options).toEqual({ title, body, silent: false })
      expect(options).not.toHaveProperty('icon')
    }
  )

  it.each([
    ['deleted partner', null],
    ['blank partner name', '   '],
    ['failed partner lookup', new Error('partner unavailable')]
  ] as const)('falls back to generic copy for %s', async (_scenario, name) => {
    locale('zh-CN')
    const { service, createNotification } = captureNotification(name)
    await expect(service.notifyRunTerminal(run(), 'completed')).resolves.toBeUndefined()
    expect(createNotification.mock.calls[0]?.[0]).toEqual({
      title: 'AI 运行已完成',
      body: '点击查看对话结果',
      silent: false
    })
  })

  it('uses English generic copy when the partner is unavailable in the English interface', async () => {
    locale('en')
    const { service, createNotification } = captureNotification(null)
    await service.notifyRunTerminal(run(), 'completed')
    expect(createNotification.mock.calls[0]?.[0]).toEqual({
      title: 'AI task completed',
      body: 'Click to view the results',
      silent: false
    })
  })

  it('never includes AI output or user input in system notifications', async () => {
    locale('zh-CN')
    const { service, createNotification } = captureNotification('写作助手')
    const answer = '仅对话中可见的完整答复'
    await service.notifyRunTerminal(
      { ...run('completed'), partialAnswer: answer, input: '私密输入' },
      'completed'
    )
    expect(createNotification).toHaveBeenCalledOnce()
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
      settingsStore: settingsStore(true),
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
      settingsStore: settingsStore(false),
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
      settingsStore: settingsStore(true),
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
      settingsStore: settingsStore(true),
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
      settingsStore: settingsStore(true),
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
