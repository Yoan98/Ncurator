import { createCanvas, loadImage } from '@napi-rs/canvas'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomInt } from 'node:crypto'
import type { E2ETestRuntime } from './run-e2e-case'
import {
  sendWorkbenchMessage,
  collectWorkbenchAiRunEvents,
  decideWorkbenchApprovalBatch,
  getApprovalCard,
  workbenchSelectors,
  type WorkbenchAiCompletionEvidence,
  type WorkbenchSetupResult
} from './workbench'

// Only the external site is controlled. Browser, model, files and the workbench are real.
export async function openTaskSite(runtime: E2ETestRuntime, render: (url: URL) => string) {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    response.setHeader('Cache-Control', 'no-store')
    if (url.pathname === '/favicon.ico') return void response.writeHead(404).end()
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end(render(url))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  runtime.registerResource({
    name: 'browser-task-site',
    phase: 'before-app-close',
    dispose: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Missing local fixture port')
  return 'http://127.0.0.1:' + address.port
}

// The status tag exists only in the pixels, never in DOM text or image metadata.
export function visualTag(value: string) {
  const canvas = createCanvas(310, 66)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#e5f3ff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#132442'
  ctx.font = 'bold 34px Menlo, monospace'
  ctx.fillText(value, 18, 45)
  return '<img alt="现场校验牌" src="' + canvas.toDataURL('image/png') + '">'
}

export function taskPage(title: string, body: string) {
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><title>${title}</title>
    <style>body{font:17px/1.6 system-ui;margin:20px;color:#123} h1{font-size:22px}
    button,input,select,a{font:inherit;padding:6px;margin:5px}button{cursor:pointer}
    article{background:#f4f7fa;padding:12px;margin:10px 0}img{display:block;max-width:100%}</style>
    <h1>${title}</h1>${body}</html>`
}

export const newTag = () => String(randomInt(100000, 1000000))

export async function runBrowserTurn(
  runtime: E2ETestRuntime,
  setup: WorkbenchSetupResult,
  request: string
) {
  const start = Date.now()
  await sendWorkbenchMessage(runtime.page, request)
  const deadline = start + 480_000
  // A child can still be awaiting approval in the original run after a sibling's
  // completion has created a new foreground run. Track the whole user turn.
  let readyAt = 0
  while (Date.now() < deadline) {
    const all = await collectWorkbenchAiRunEvents(runtime)
    const runIds = new Set(
      all.flatMap((event) =>
        event.type === 'run_started' && event.createdAt >= start ? [event.runId] : []
      )
    )
    const events = all.filter((event) => runIds.has(event.runId))
    const failure = events.find((event) => event.type === 'run_failed')
    if (failure?.type === 'run_failed') throw Error(failure.message)
    const pending = new Set<string>()
    const settled = new Set<string>()
    for (const event of events) {
      if (event.type === 'subagent_updated') {
        const { childRunId, status } = event.update
        if (status === 'running' || status === 'waiting_approval' || status === 'queued')
          pending.add(childRunId)
        else pending.delete(childRunId)
      }
      if (event.type === 'approval_batch_decision' || event.type === 'approval_batch_cancelled')
        settled.add(event.batchId)
      if (event.type === 'run_completed') runIds.delete(event.runId)
    }
    const approval = events.findLast(
      (event) => event.type === 'approval_batch_required' && !settled.has(event.batchId)
    )
    if (
      approval?.type === 'approval_batch_required' &&
      (await getApprovalCard(runtime.page).isVisible())
    ) {
      await decideWorkbenchApprovalBatch(runtime, runtime.page, {
        event: approval,
        action: 'approve'
      })
      readyAt = 0
      continue
    }
    const answers = events.flatMap((event) =>
      event.type === 'answer_completed' ? [event.text] : []
    )
    if (
      answers.length &&
      !approval &&
      !pending.size &&
      !runIds.size &&
      (await runtime.page.getByTestId(workbenchSelectors.input).isVisible())
    ) {
      if (!readyAt) readyAt = Date.now()
      // Allow the completion notification to enqueue a follow-up run.
      if (Date.now() - readyAt >= 750) {
        const evidence: WorkbenchAiCompletionEvidence = {
          modelName: setup.env.modelName,
          durationMs: Date.now() - start,
          events,
          finalAnswerText: answers.join('\n')
        }
        runtime.signal({
          name: 'browser-turn-complete',
          message: '记录该轮实际耗时，交付与操作结果由任务断言独立核验。',
          data: {
            modelName: evidence.modelName,
            durationMs: evidence.durationMs,
            answerLength: evidence.finalAnswerText.length
          }
        })
        return evidence
      }
    } else readyAt = 0
    await runtime.page.waitForTimeout(250)
  }
  throw Error('浏览器任务超时，主任务、子任务或审批未完成。')
}

// Reproduce a user's physical click in a live embedded page. Read-only DOM queries locate it.
export async function clickSiteButton(runtime: E2ETestRuntime, prefix: string, buttonId: string) {
  await runtime.electronApp.evaluate(
    async ({ webContents }, target) => {
      const page = webContents.getAllWebContents().find((c) => c.getURL().startsWith(target.prefix))
      if (!page) throw Error('Missing task page ' + target.prefix)
      const point = (await page.executeJavaScript(`(() => {
      const rect=document.getElementById(${JSON.stringify(target.buttonId)}).getBoundingClientRect()
      return {x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)}
    })()`)) as { x: number; y: number }
      page.focus()
      for (const type of ['mouseDown', 'mouseUp'] as const)
        page.sendInputEvent({ ...point, type, button: 'left', clickCount: 1 })
    },
    { prefix, buttonId }
  )
}

// Verify the source page and the actual image before temporary assets are released.
// This also covers delegated work and multiple commands in a single terminal call.
export async function capturedPages(turn: WorkbenchAiCompletionEvidence, base: string) {
  const pages = new Set<string>()
  for (const event of turn.events) {
    if (event.type !== 'browser_command_result') continue
    const { action, error, path, page } = event.data
    if (
      action !== 'screenshot' ||
      error ||
      typeof path !== 'string' ||
      !page ||
      typeof page !== 'object' ||
      Array.isArray(page) ||
      typeof page.url !== 'string' ||
      !page.url.startsWith(base + '/')
    )
      continue
    const image = await loadImage(path)
    if (image.width > 0 && image.height > 0) pages.add(new URL(page.url).pathname.split('/')[1])
  }
  return [...pages]
}
