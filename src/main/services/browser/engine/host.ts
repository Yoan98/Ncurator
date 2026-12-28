import type { IncomingMessage, ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { JsonObject } from '../../../../shared/types'
import type {
  AiRunContext,
  BrowserActionCandidate,
  BrowserUsePage,
  BrowserUseResult,
  BrowserUseRunRequest
} from '../../ai/types'
import { ensurePartnerAssetBucket } from '../../assets/WorkspaceAssetService'
import { isCancelledError } from '../../ai/utils/runFailure'
import {
  renderBrowserUseModelResult,
  renderBrowserUseModelError
} from '../../ai/human/shared/modelToolResultRenderers'
import { parseBrowserCommand } from './command'

// Redact implementation details from diagnostics only. Never rewrite page text.
const diagnostic = (message: string) => message.replace(/stagehand/gi, '浏览器引擎')
const verifyAction = '请先核实页面状态再决定是否重试。'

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
      error: diagnostic(result.error)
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
        const message = diagnostic(result.result.message)
        return { ...actBase, message, error: message + ' ' + verifyAction }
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
        const message = diagnostic(result.result.message)
        return { ...actBase, message, error: message + ' ' + verifyAction }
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

type WithoutConfig<T> = T extends BrowserUseRunRequest
  ? Omit<T, 'ownerId' | 'llmConfig' | 'abortSignal' | 'runId'>
  : never
type Command = WithoutConfig<BrowserUseRunRequest>

export async function executeBrowserCommand(
  ctx: AiRunContext,
  argv: string[],
  connection?: AbortSignal
): Promise<JsonObject> {
  return ctx.engineTask.run(() => execute(ctx, argv, connection))
}

async function execute(
  ctx: AiRunContext,
  argv: string[],
  connection?: AbortSignal
): Promise<JsonObject> {
  const args = parseBrowserCommand(argv)
  const { runId } = ctx
  const { candidates, signal } = ctx.engineTask
  const abortSignal = AbortSignal.any([
    signal,
    ...(ctx.abortSignal ? [ctx.abortSignal] : []),
    ...(connection ? [connection] : [])
  ])
  abortSignal.throwIfAborted()
  ctx.checkCancelled()
  const ownerId = ctx.partnerOwnerId ?? ctx.partnerId
  const invalidate = (tabId: string) => {
    for (const [id, c] of candidates) if (c.tabId === tabId) candidates.delete(id)
  }
  const show = (browserTabId: string) =>
    ctx.sendEvent({
      type: 'browser_panel_opened',
      runId,
      browserTabId,
      createdAt: Date.now()
    })
  const run = async (command: Command): Promise<JsonObject> => {
    ctx.checkCancelled()
    const service = ctx.browserUseService
    if (!service) return { error: '内置浏览器服务不可用' }
    if ('tabId' in command && command.tabId) {
      if (['navigate', 'observe', 'act_instruction', 'scroll'].includes(command.action))
        invalidate(command.tabId)
    }
    const llmConfig = await ctx.getLlmConfig()
    try {
      abortSignal.throwIfAborted()
      const result = await service.run({
        ...command,
        ownerId,
        sideChatId: ctx.sideChat ? ctx.partnerId : undefined,
        runId: ctx.engineTask.id,
        abortSignal,
        llmConfig
      })
      abortSignal.throwIfAborted()
      if (
        command.action === 'act' &&
        ('error' in result || (result.action === 'act' && !result.result.success))
      )
        invalidate(command.tabId)
      // Only open the panel once the service has validated the tab's owner and execution scope.
      if ('tabId' in result && result.tabId) {
        show(result.tabId)
        // A second queued command can start before a preceding observe has returned.
        if (['observe', 'navigate', 'scroll', 'act_instruction'].includes(command.action))
          invalidate(result.tabId)
      }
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
      if (isCancelledError(error) || abortSignal.aborted) throw error
      const message = diagnostic(error instanceof Error ? error.message : String(error))
      return {
        action: command.action,
        ...('tabId' in command && command.tabId ? { tabId: command.tabId } : {}),
        error:
          command.action === 'act' || command.action === 'act_instruction'
            ? `${message} ${verifyAction}`
            : message
      }
    }
  }

  switch (args.action) {
    case 'act': {
      const { actionId, text } = args
      const cached = candidates.get(actionId)
      if (!cached)
        return {
          action: 'act',
          error: '该 actionId 已过期或不存在，本次未执行。请在目标页重新观察。'
        }
      const { tabId, pageVersion, action } = cached
      if (text !== undefined && !['fill', 'type', 'press'].includes(action.method.toLowerCase()))
        return { action: 'act', tabId, error: '只有输入或按键操作可以指定 text，本次未执行。' }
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
    case 'screenshot': {
      const dir = await ensurePartnerAssetBucket(ownerId, 'browser-screenshots')
      return run({
        ...args,
        screenshotPath: path.join(dir, 'browser-screenshot-' + randomUUID() + '.png')
      })
    }
    default:
      return run(args)
  }
}

export async function handleBrowserCommand(
  ctx: AiRunContext,
  toolCallId: string,
  req: IncomingMessage,
  res: ServerResponse
) {
  const connection = new AbortController()
  res.once('close', () => connection.abort())
  const startedAt = Date.now()
  let data: JsonObject
  try {
    let raw = ''
    req.setEncoding('utf8')
    for await (const part of req) {
      raw += part
      if (raw.length > 1_048_576) throw Error('命令参数过长。')
    }
    const argv = JSON.parse(raw)
    if (!Array.isArray(argv) || !argv.every((arg) => typeof arg === 'string'))
      throw Error('参数格式无效。')
    data = await executeBrowserCommand(ctx, argv, connection.signal)
  } catch (error) {
    if (connection.signal.aborted) return
    const reason = diagnostic(error instanceof Error ? error.message : String(error))
    data = {
      error:
        isCancelledError(error) ||
        ctx.engineTask.closed ||
        ctx.abortSignal?.aborted
          ? '浏览器命令已停止。'
          : reason + ' 使用 ncurator-browser --help 查看用法。'
    }
  }
  if (connection.signal.aborted) return
  const ok = !data.error
  const render = ok ? renderBrowserUseModelResult : renderBrowserUseModelError
  const text = render({ toolName: 'ncurator-browser', args: {}, data })
  ctx.sendEvent({
    type: 'browser_command_result',
    runId: ctx.runId,
    toolCallId,
    startedAt,
    completedAt: Date.now(),
    data
  })
  res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(text)
}
