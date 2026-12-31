import { createServer, type ServerResponse } from 'node:http'
import type { E2ETestRuntime } from './run-e2e-case'
import { createModelConfigThroughSettingsUi } from './settings'
import {
  collectWorkbenchAiRunEvents,
  createPartnerThroughWorkbenchUi,
  decideWorkbenchApprovalBatch,
  sendWorkbenchMessage,
  waitForWorkbenchAiEvent,
  navigateToWorkbench,
  prepareWorkbenchWorkspaceThroughUi,
  selectWorkbenchModel
} from './workbench'

// Only the external provider is scripted. Requests still pass through the desktop
// model configuration, run service, tool execution and event persistence.
type Reply = string | { error: number } | { tool: string; args: object }
const model = 'local-e2e'
const stream = (res: ServerResponse, delta: object) => {
  const id = crypto.randomUUID()
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const frame = (chunk: object, finish_reason: string | null) => {
    res.write(
      'data: ' +
        JSON.stringify({
          id,
          model,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: chunk, finish_reason }]
        }) +
        '\n\n'
    )
  }
  frame({ role: 'assistant', ...delta }, null)
  return {
    append: (content: string) => frame({ content }, null),
    finish: (finishReason: 'length' | 'stop' | 'tool_calls') => {
      frame({}, finishReason)
      res.end('data: [DONE]\n\n')
    }
  }
}
const complete = (res: ServerResponse, reply: Reply) => {
  if (typeof reply !== 'string' && 'error' in reply) {
    res.writeHead(reply.error, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'local provider unavailable' } }))
    return
  }
  const text = typeof reply === 'string'
  const delta = text
    ? { content: reply }
    : {
        tool_calls: [
          {
            index: 0,
            id: crypto.randomUUID(),
            type: 'function',
            function: { name: reply.tool, arguments: JSON.stringify(reply.args) }
          }
        ]
      }
  stream(res, delta).finish(text ? 'stop' : 'tool_calls')
}

export const startLocalChat = async (
  runtime: E2ETestRuntime,
  partner: string,
  rootPath?: string
) => {
  const pending: { res: ServerResponse; tools: Set<string> }[] = []
  const steps: Reply[] = []
  const server = createServer((req, res) => {
    req.on('error', () => res.destroy())
    if (req.method === 'GET' && req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          object: 'list',
          data: [{ id: model, object: 'model', owned_by: 'local' }]
        })
      )
      return
    }
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404).end()
      return
    }
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      if (res.destroyed) return
      const step = steps.shift()
      if (step !== undefined) return complete(res, step)
      const request: { tools?: { function?: { name?: string } }[] } = JSON.parse(
        Buffer.concat(chunks).toString()
      )
      const tools = new Set(request.tools?.map((tool) => tool.function?.name ?? ''))
      const call = { res, tools }
      pending.push(call)
      res.on('close', () => {
        const i = pending.indexOf(call)
        if (i !== -1) pending.splice(i, 1)
      })
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  runtime.registerResource({
    name: 'loopback-chat',
    phase: 'after-app-close',
    dispose: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      })
    }
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('missing local chat port')
  const { page } = runtime
  await createModelConfigThroughSettingsUi(page, {
    name: '本机测试模型',
    baseUrl: 'http://127.0.0.1:' + address.port + '/v1',
    apiKey: 'local-only'
  })
  if (rootPath) await prepareWorkbenchWorkspaceThroughUi(page, { rootPath, prepareFiles: false })
  await navigateToWorkbench(page, { waitForSessionListText: false })
  await createPartnerThroughWorkbenchUi(page, partner)
  await selectWorkbenchModel(page, model, { preferCustom: true })
  return {
    waiting: () => pending.length,
    // Parallel parent and child requests can arrive in either order.
    replyWithTool: (tool: string, args: object) => {
      const index = pending.findIndex((call) => call.tools.has(tool))
      if (index < 0) throw Error('没有可调用 ' + tool + ' 的等待请求')
      complete(pending.splice(index, 1)[0].res, { tool, args })
    },
    beginText: (content: string) => {
      const res = pending.shift()?.res
      if (!res) throw Error('没有等待中的模型请求')
      const { finish, append } = stream(res, { content })
      return { append, disconnect: () => res.destroy(), finish }
    },
    reply: (value: Reply) => {
      const res = pending.shift()?.res
      if (res) complete(res, value)
      else steps.push(value)
    }
  }
}

export const disableHostNotifications = async (app: E2ETestRuntime['electronApp']) => {
  await app.evaluate(({ Notification }) => {
    Notification.isSupported = () => false
  })
}

// Handle approval only through the visible card, matching the exact command and workspace.
export const runLocalTerminalTask = async (
  runtime: E2ETestRuntime,
  rootPath: string,
  input: { message: string; command: string; maxWaitSeconds: number }
) => {
  const { page } = runtime
  const chat = await startLocalChat(runtime, '终端伙伴', rootPath)
  const runCommand = async (command: string, maxWaitSeconds: number, message?: string) => {
    const fromIndex = (await collectWorkbenchAiRunEvents(runtime)).length
    chat.reply({
      tool: 'terminal_run',
      args: { workdir: rootPath, command, maxWaitSeconds }
    })
    if (message) await sendWorkbenchMessage(page, message)
    const timeoutMs = (maxWaitSeconds + 10) * 1000
    let event = await waitForWorkbenchAiEvent(runtime, {
      fromIndex,
      name: '终端执行或审批',
      timeoutMs,
      matches: (e) =>
        e.type === 'terminal_review_started' ||
        e.type === 'approval_batch_required' ||
        e.type === 'tool_call_result'
    })
    if (event.type === 'terminal_review_started') {
      // The local provider cannot assess a command. Exercise the normal manual review fallback.
      chat.reply({ error: 401 })
      event = await waitForWorkbenchAiEvent(runtime, {
        fromIndex,
        name: '等待人工审批',
        timeoutMs: 10000,
        matches: (e) => e.type === 'approval_batch_required'
      })
    }
    if (event.type === 'approval_batch_required') {
      const [item] = event.items
      if (
        event.items.length !== 1 ||
        item.toolName !== 'terminal_run' ||
        item.command !== command ||
        item.workdir !== rootPath
      )
        throw Error('审批内容与临时工作区的测试指令不符')
      await decideWorkbenchApprovalBatch(runtime, page, { event, action: 'approve' })
      event = await waitForWorkbenchAiEvent(runtime, {
        fromIndex,
        name: '终端返回',
        timeoutMs,
        matches: (e) => e.type === 'tool_call_result'
      })
    }
    if (event.type !== 'tool_call_result' || event.toolName !== 'terminal_run' || !event.result)
      throw Error('没有终端结果')
    return event.result
  }
  const result = await runCommand(input.command, input.maxWaitSeconds, input.message)
  return { chat, result, runCommand }
}
