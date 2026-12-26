import { bindTool } from '../utils/bindTool'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { JsonObject } from '../../../../../../shared/types'
import type {
  BrowserActionCandidate,
  BrowserStagehandAction,
  BrowserUsePage,
  BrowserUseResult,
  BrowserUseRunRequest
} from '../../../types'
import { ensurePartnerAssetBucket } from '../../../../assets/WorkspaceAssetService'
import { createToolEventEmitter } from '../utils/toolEvents'
import type { ToolFamilyDefinition } from '../types'
import { isCancelledError } from '../../../utils/runFailure'

const toBrowserUsePageJson = (page: BrowserUsePage): JsonObject => ({
  url: page.url,
  ...(page.title ? { title: page.title } : {})
})

const toBrowserActionCandidateJson = (candidate: BrowserActionCandidate): JsonObject => ({
  actionId: candidate.actionId,
  method: candidate.method,
  description: candidate.description,
  arguments: candidate.arguments,
  selector: candidate.selector
})

const normalizeBrowserUseOutput = (
  result: BrowserUseResult,
  observeActions?: BrowserActionCandidate[]
): JsonObject => {
  if ('error' in result) {
    return {
      ...(result.action ? { action: result.action } : {}),
      ...(result.tabId ? { tabId: result.tabId } : {}),
      ...(result.page ? { page: toBrowserUsePageJson(result.page) } : {}),
      error: result.error
    }
  }
  switch (result.action) {
    case 'navigate':
      return {
        action: 'navigate',
        tabId: result.tabId,
        page: toBrowserUsePageJson(result.page)
      }
    case 'list_tabs':
      return {
        action: 'list_tabs',
        tabs: result.tabs.map((tab) => ({
          tabId: tab.tabId,
          title: tab.title,
          url: tab.url,
          active: tab.active
        }))
      }
    case 'extract':
      return {
        action: 'extract',
        tabId: result.tabId,
        page: toBrowserUsePageJson(result.page),
        content: result.result.extracted
      }
    case 'observe':
      return {
        action: 'observe',
        tabId: result.tabId,
        page: toBrowserUsePageJson(result.page),
        actions: (observeActions || []).map(toBrowserActionCandidateJson)
      }
    case 'act': {
      const actBase = {
        action: 'act' as const,
        tabId: result.tabId,
        page: toBrowserUsePageJson(result.page),
        message: result.result.message,
        actionDescription: result.result.actionDescription,
        executed: toBrowserActionCandidateJson(result.result.executed)
      }
      if (!result.result.success) {
        return { ...actBase, error: result.result.message }
      }
      return actBase
    }
    case 'act_instruction': {
      const actBase = {
        action: 'act_instruction' as const,
        tabId: result.tabId,
        page: toBrowserUsePageJson(result.page),
        message: result.result.message,
        actionDescription: result.result.actionDescription
      }
      if (!result.result.success) {
        return { ...actBase, error: result.result.message }
      }
      return actBase
    }
    case 'screenshot':
      return {
        action: 'screenshot',
        tabId: result.tabId,
        page: toBrowserUsePageJson(result.page),
        path: result.result.path
      }
    case 'scroll':
      return {
        action: 'scroll',
        tabId: result.tabId,
        page: toBrowserUsePageJson(result.page),
        message: result.result.message,
        scrolledPixels: result.result.scrolledPixels
      }
  }
}

type Candidate = { tabId: string; pageVersion: string; action: BrowserStagehandAction }
type WithoutConfig<T> = T extends BrowserUseRunRequest
  ? Omit<T, 'ownerId' | 'llmConfig' | 'abortSignal' | 'runId'>
  : never
type Command = WithoutConfig<BrowserUseRunRequest>

export const browserToolFamily: ToolFamilyDefinition = {
  familyId: 'browser',
  buildTools: ({ ctx, runId, taskId }) => {
    const emitter = createToolEventEmitter({ ctx, runId, taskId })
    const ownerId = ctx.partnerOwnerId ?? ctx.partnerId
    const candidates = new Map<string, Candidate>()
    const invalidate = (tabId: string) => {
      for (const [id, c] of candidates) if (c.tabId === tabId) candidates.delete(id)
    }
    const show = (browserTabId: string) =>
      ctx.sendEvent({
        type: 'browser_panel_opened',
        runId,
        taskId,
        browserTabId,
        createdAt: Date.now()
      })
    const run = async (command: Command) => {
      ctx.checkCancelled()
      const service = ctx.browserUseService
      if (!service) return { error: '内置浏览器服务不可用' }
      if ('tabId' in command && command.tabId) {
        if (command.action !== 'navigate') show(command.tabId)
        if (['navigate', 'observe', 'act_instruction', 'scroll'].includes(command.action))
          invalidate(command.tabId)
      }
      const llmConfig = await ctx.getLlmConfig()
      try {
        const result = await service.run({
          ...command,
          ownerId,
          sideChatId: ctx.sideChat ? ctx.partnerId : undefined,
          runId,
          abortSignal: ctx.abortSignal,
          llmConfig
        })
        if (
          command.action === 'act' &&
          ('error' in result || (result.action === 'act' && !result.result.success))
        )
          invalidate(command.tabId)
        if (result.action === 'navigate' && result.tabId) show(result.tabId)
        if (!('error' in result) && result.action === 'observe') {
          const actions = result.result.actions.map((action) => {
            const actionId = 'obs_' + randomUUID().replaceAll('-', '').slice(0, 12)
            candidates.set(actionId, {
              tabId: result.tabId,
              pageVersion: result.result.pageVersion,
              action
            })
            return { ...action, actionId }
          })
          return normalizeBrowserUseOutput(result, actions)
        }
        return normalizeBrowserUseOutput(result)
      } catch (error) {
        if (command.action === 'act') invalidate(command.tabId)
        if (isCancelledError(error)) throw error
        const message = error instanceof Error ? error.message : String(error)
        return {
          action: command.action,
          ...('tabId' in command && command.tabId ? { tabId: command.tabId } : {}),
          error:
            command.action === 'act' || command.action === 'act_instruction'
              ? `${message} 请先核实页面状态再决定是否重试。`
              : message
        }
      }
    }
    return [
      bindTool('browser_open', {
        emitter,
        execute: (args) => run({ action: 'navigate', ...args })
      }),
      bindTool('browser_list_tabs', {
        emitter,
        execute: () => run({ action: 'list_tabs' })
      }),
      bindTool('browser_inspect', {
        emitter,
        execute: ({ tabId, mode, instruction }) => run({ action: mode, tabId, instruction })
      }),
      bindTool('browser_act', {
        emitter,
        display: ({ actionId }) => {
          const c = candidates.get(actionId)
          return c
            ? { action: 'act', method: c.action.method, instruction: c.action.description }
            : undefined
        },
        execute: async ({ actionId, text }) => {
          const cached = candidates.get(actionId)
          if (!cached)
            return { error: '该 actionId 已过期或不存在，本次未执行。请在目标页重新观察。' }
          const { tabId, pageVersion, action } = cached
          if (
            text !== undefined &&
            !['fill', 'type', 'press'].includes(action.method.toLowerCase())
          )
            return { error: '只有输入或按键操作可以指定 text，本次未执行。' }
          candidates.delete(actionId)
          return run({
            action: 'act',
            tabId,
            actionId,
            pageVersion,
            stagehandAction: {
              ...action,
              arguments: text === undefined ? [...action.arguments] : [text]
            }
          })
        }
      }),
      bindTool('browser_act_instruction', {
        emitter,
        execute: (args) => run({ action: 'act_instruction', ...args })
      }),
      bindTool('browser_scroll', {
        emitter,
        execute: (args) => run({ action: 'scroll', ...args })
      }),
      bindTool('browser_screenshot', {
        emitter,
        execute: async ({ tabId }) => {
          const dir = await ensurePartnerAssetBucket(ownerId, 'browser-screenshots')
          return run({
            action: 'screenshot',
            tabId,
            screenshotPath: path.join(dir, `browser-screenshot-${randomUUID()}.png`)
          })
        }
      })
    ]
  }
}
