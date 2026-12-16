import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod/v4'
import { loadImage } from '@napi-rs/canvas'
import { ensurePartnerAssetBucket } from '../assets/WorkspaceAssetService'
import type { ReadImageRef } from '../ai/human/tools/agentControl/readImage'
import { askConsent, readConsent, type ComputerUseCall, type ComputerUseGuidance } from './consent'

export type ComputerUsePaths = { dir: string; home: string; helper: string; command: string }
type ActiveCall = {
  call: ComputerUseCall
  signal: AbortSignal
  scope: AbortController
  guidance?: ComputerUseGuidance
}
const form = z.object({
  message: z.string(),
  requestedSchema: z.object({
    properties: z.object({ decision: z.object({ enum: z.array(z.string()) }) })
  })
})

// Keep the program's diagnostic, without the engine stack or paths inside the installation.
const operationError = (message: string) => {
  const detail = message
    .split(/\n\s+at\s/u, 1)[0]
    .replace(/^code run failed \([^)]+\):\s*(?:ToolCallError:\s*)?/u, '')
    .trim()
  if (detail.startsWith('APP_ACCESS_DENIED:')) return '用户拒绝了本次应用访问请求。'
  if (detail.startsWith('SYSTEM_INPUT_DENIED:')) return '用户拒绝了本次直接使用键盘和鼠标的请求。'
  if (/node_modules|file:\/\/|DeepSeek Harness|\b(?:DSH|MCP)\b/iu.test(detail))
    return '电脑操作组件执行失败，请核对应用状态和系统权限。'
  return detail || '电脑操作失败。'
}

async function storeImage(
  partnerId: string,
  mimeType: string,
  base64: string
): Promise<ReadImageRef> {
  const ext =
    mimeType === 'image/png'
      ? 'png'
      : mimeType === 'image/jpeg'
        ? 'jpg'
        : mimeType === 'image/webp'
          ? 'webp'
          : undefined
  if (!ext) throw new Error('Unsupported image type')
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length > 2097152) throw new Error('Screenshot exceeds provider budget')
  const image = await loadImage(bytes)
  const dir = await ensurePartnerAssetBucket(partnerId, 'computer-use')
  const file = path.join(dir, createHash('sha256').update(bytes).digest('hex') + '.' + ext)
  await fs.writeFile(file, bytes, { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error
  })
  return { path: file, mimeType, sizeBytes: bytes.length, width: image.width, height: image.height }
}

export class ComputerUseConnection {
  private readonly client = new Client(
    { name: 'ncurator', version: '1' },
    {
      capabilities: { elicitation: {} },
      versionNegotiation: { mode: 'legacy' }
    }
  )
  private active?: ActiveCall
  private closed = false
  constructor(
    private readonly paths: ComputerUsePaths,
    private readonly workspace: string
  ) {
    this.client.onclose = () => {
      this.closed = true
    }
    this.client.setRequestHandler('elicitation/create', async (request, context) => {
      const active = this.active
      const parsed = form.safeParse(request.params)
      if (!active?.call.program || active.signal.aborted || !parsed.success)
        return { action: 'cancel' as const }
      const labels = parsed.data.requestedSchema.properties.decision.enum
      const consent = readConsent(parsed.data.message, labels)
      if (!consent) return { action: 'cancel' as const }
      const signal = AbortSignal.any([active.signal, context.mcpReq.signal])
      const decision = await askConsent(active.call, consent, signal)
      if (this.active !== active || signal.aborted) return { action: 'cancel' as const }
      if (typeof decision !== 'string') {
        // Deny would persist a keyboard refusal for the session. Cancel this program
        // only, keeping the user's words local to the originating tool result.
        active.guidance = decision
        active.scope.abort()
        return { action: 'cancel' as const }
      }
      if (!labels.includes(decision)) return { action: 'cancel' as const }
      return { action: 'accept' as const, content: { decision } }
    })
  }
  async connect(signal: AbortSignal) {
    const { dir, home, command, helper } = this.paths
    await fs.mkdir(this.workspace, { recursive: true, mode: 0o700 })
    signal.throwIfAborted()
    const transport = new StdioClientTransport({
      command,
      args: [
        '--expose-internals',
        path.join(dir, 'node_modules/@deepseek-ai/dsh/lib/bin.js'),
        '--profile',
        'cua-mcp',
        '--patch',
        path.join(dir, 'provider.yml')
      ],
      cwd: this.workspace,
      stderr: 'ignore',
      maxBufferSize: 64 * 1024 * 1024,
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        DSH_HOME: path.join(home, 'runtime'),
        DSH_CUA_WORKSPACE: this.workspace,
        DSH_CUA_CONSENT: 'elicit',
        DSH_PERMISSION_MODE: 'workspace-write',
        NCURATOR_CUA_HELPER_PATH: helper
      }
    })
    await this.client.connect(transport, { signal, timeout: 30000 })
    if (!this.client.getNegotiatedProtocolVersion()?.startsWith('2025-'))
      throw new Error('Unsupported consent protocol')
    const tools = await this.client.listTools({}, { signal, timeout: 10000 })
    if (
      !['cua_get_api_reference', 'cua_run_code'].every((name) =>
        tools.tools.some((tool) => tool.name === name)
      )
    )
      throw new Error('Incompatible desktop provider')
  }
  async invoke(call: ComputerUseCall, signal: AbortSignal) {
    if (this.closed) throw new Error('Connection closed')
    const scope = new AbortController()
    const combined = AbortSignal.any([scope.signal, signal])
    const active: ActiveCall = { call, scope, signal: combined }
    this.active = active
    try {
      const result = await this.client.callTool(
        {
          name: call.program ? 'cua_run_code' : 'cua_get_api_reference',
          arguments: call.program || {}
        },
        { signal: combined, timeout: Math.ceil(call.program?.timeoutMs ?? 120000) + 2000 }
      )
      combined.throwIfAborted()
      const text = result.content
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join('\n')
      if (result.isError) return { error: operationError(text) }
      const images: ReadImageRef[] = []
      for (const part of result.content) {
        if (part.type === 'image')
          images.push(await storeImage(call.partnerId, part.mimeType, part.data))
      }
      return images.length ? { text, images } : { text }
    } catch (error) {
      if (active.guidance && !signal.aborted) return active.guidance
      throw error
    } finally {
      this.active = undefined
      scope.abort()
    }
  }
  async close() {
    try {
      await this.client.close()
    } finally {
      this.closed = true
      await fs.rm(this.workspace, { force: true, recursive: true, maxRetries: 3 })
    }
  }
}
