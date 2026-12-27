import fs, { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createCanvas } from '@napi-rs/canvas'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiRunContext } from '../../../../src/main/services/ai/types'
import { executeToolCall } from '../../../../src/main/services/ai/human/node/handNode/toolExecutor'
import { createHumanRuntimeCache } from '../../../../src/main/services/ai/human/node/utils/runtimeCache'
import { buildModelToolResultDelivery } from '../../../../src/main/services/ai/human/shared/modelToolResult'
import { generateImage } from '../../../../src/main/services/ai/human/tools/imageGeneration/runtime'
import { getToolSpec } from '../../../../src/main/services/ai/human/tools/registry'
import { imageRequestId } from '../../../../src/main/services/officialApi/managedImage'

const session = new AbortController()
const scope = {
  session: session.signal,
  assertCurrent: vi.fn(),
  accessToken: vi.fn(async () => 'fixture-token'),
  applyWallet: vi.fn(),
  recover: vi.fn()
}
const account = { getSnapshot: vi.fn(), managedCallScope: () => scope }
vi.mock('../../../../src/main/services/officialApi/desktopAccount', async (importActual) => ({
  ...(await importActual<
    typeof import('../../../../src/main/services/officialApi/desktopAccount')
  >()),
  currentDomesticDesktopAccount: () => account
}))
vi.mock(
  '../../../../src/main/services/app/ServiceEnvironment',
  () => import('../../../harness/core/desktopGatewayEnvironment')
)

let directory: string
const toolCallId = 'test-call'
const saveFileChangeRecord = vi.fn()
const isImageGenerationEnabled = vi.fn(async () => true)
const ctx = {
  isImageGenerationEnabled,
  ownerRunId: 'run',
  runId: 'run',
  partnerId: 'partner',
  workspaceRoots: [],
  platform: 'macos',
  sendEvent: vi.fn(),
  checkCancelled: vi.fn(),
  acquireFile: vi.fn(),
  saveFileChangeRecord
} as Partial<AiRunContext> as AiRunContext
const requestId = imageRequestId(ctx.ownerRunId, toolCallId)
const mockFetch = vi.fn<typeof fetch>()
const imageUrl = 'https://example.test/signed-output'

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ncurator-generate-image-'))
  vi.stubEnv('NCURATOR_USER_DATA_PATH', directory)
  vi.stubEnv('NCURATOR_APP_SECRET_DESKTOP', 'synthetic-desktop-gateway-test-key')
  vi.stubGlobal('fetch', mockFetch)
  account.getSnapshot.mockReturnValue({ status: 'signed_in' })
  scope.recover.mockResolvedValue({
    status: 'settled',
    feeDecision: 'charge',
    executionStatus: 'completed'
  })
})
afterEach(async () => {
  vi.clearAllMocks()
  mockFetch.mockReset()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(directory, { recursive: true, force: true })
})

function receipt() {
  return Response.json({
    image: { url: imageUrl, width: 32, height: 32, format: 'png' },
    ncurator: { requestId, billing: { status: 'settled', wallet: {}, feeDecision: 'charge' } }
  })
}

describe('managed image generation', () => {
  it('blocks model image generation even with a previously enabled preference and loaded toolset', async () => {
    const args = { prompt: '横幅', outputPath: join(directory, 'disabled.png') }
    const result = await executeToolCall({
      ctx,
      cache: createHumanRuntimeCache(),
      taskId: 'task',
      toolCallId,
      toolName: 'generate_image',
      args,
      loadedToolsetIds: ['image-generation']
    })
    expect(result).toEqual({
      toolName: 'generate_image',
      ok: false,
      data: { error: '工具 generate_image 未加载或当前不可用。' }
    })
    expect(isImageGenerationEnabled).not.toHaveBeenCalled()
    expect(account.getSnapshot).not.toHaveBeenCalled()
    expect(ctx.acquireFile).not.toHaveBeenCalled()
    expect(mockFetch).not.toHaveBeenCalled()
    expect(await readdir(directory)).toEqual([])
  })

  it('keeps the saved preference and sign-in checks in the retained image generation implementation', async () => {
    const args = { prompt: '一只猫', outputPath: join(directory, 'new.png') }
    isImageGenerationEnabled.mockResolvedValueOnce(false)
    const disabled = await generateImage(ctx, args, toolCallId).catch((error: Error) => error)
    expect(disabled).toBeInstanceOf(Error)
    if (!(disabled instanceof Error)) throw new Error('Expected image generation to be disabled')
    const result = { toolName: 'generate_image', ok: false, data: { error: disabled.message } }
    expect(await buildModelToolResultDelivery({ ctx, toolCallId, args, result })).toEqual({
      ok: false,
      content: '生图工具已被用户关闭'
    })
    expect(account.getSnapshot).not.toHaveBeenCalled()
    expect(ctx.acquireFile).not.toHaveBeenCalled()
    expect(mockFetch).not.toHaveBeenCalled()
    expect(await readdir(directory)).toEqual([])
    account.getSnapshot.mockReturnValue({ status: 'signed_out' })
    await expect(generateImage(ctx, args, toolCallId)).rejects.toThrow('请提示用户登录后才能使用')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('returns the provider explanation and applies the released wallet without retrying', async () => {
    mockFetch.mockResolvedValueOnce(
      Response.json(
        {
          error: 'provider_rejected',
          message: '此型号不支持该尺寸',
          ncurator: { requestId, billing: { status: 'settled', wallet: { version: '12' } } }
        },
        { status: 422 }
      )
    )
    await expect(
      generateImage(
        ctx,
        { prompt: '图标', outputPath: join(directory, 'out.png'), size: '700x200' },
        toolCallId
      )
    ).rejects.toThrow('此型号不支持该尺寸')
    expect(scope.applyWallet).toHaveBeenCalledWith({ version: '12' })
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(await readdir(directory)).toEqual([])
  })

  it('transmits references in order, signs the gateway request, and writes a verified transparent PNG and snapshot', async () => {
    const canvas = createCanvas(32, 32)
    const transparent = await canvas.encode('png')
    const context = canvas.getContext('2d')
    context.fillRect(0, 0, 32, 32)
    const opaque = await canvas.encode('png')
    const source1 = join(directory, 'a.png'),
      source2 = join(directory, 'b.png')
    await writeFile(source1, opaque)
    await writeFile(source2, transparent)
    mockFetch.mockResolvedValueOnce(receipt()).mockResolvedValueOnce(new Response(transparent))
    const outputPath = join(directory, 'output.png')
    await generateImage(
      ctx,
      {
        prompt: '透明背景',
        outputPath,
        referencePaths: [source2, source1],
        size: '32x32',
        transparent: true
      },
      toolCallId
    )
    const [endpoint, options] = mockFetch.mock.calls[0]
    expect(String(endpoint)).toMatch(/\/api\/v2\/managed\/images\/generations$/)
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer fixture-token')
    expect(new Headers(options?.headers).get('x-ncurator-signature')).toBeTruthy()
    expect(JSON.parse(String(options?.body))).not.toHaveProperty('model')
    expect(JSON.parse(String(options?.body))).toMatchObject({
      requestId,
      outputFormat: 'png',
      referenceImages: [transparent, opaque].map(
        (bytes) => 'data:image/png;base64,' + bytes.toString('base64')
      )
    })
    expect(mockFetch.mock.calls[1][0]).toBe(imageUrl)
    expect(mockFetch.mock.calls[1][1]?.headers).toBeUndefined()
    expect(await readFile(outputPath)).toEqual(transparent)
    const [artifact] = saveFileChangeRecord.mock.calls[0]
    expect(artifact).toMatchObject({ path: outputPath, capability: 'image', operation: 'created' })
    expect(await readFile(artifact.afterSnapshotPath)).toEqual(transparent)
    expect(scope.applyWallet).toHaveBeenCalledTimes(1)
  })

  it('validates generation arguments with field paths in the registered schema', () => {
    const schema = getToolSpec('generate_image')!.inputSchema
    const base = { prompt: '图标', outputPath: join(directory, 'icon.png') }
    expect(schema.safeParse(base).success).toBe(true)
    expect(
      schema.safeParse({ ...base, outputPath: join(directory, 'icon.JPEG'), size: '987x321' })
        .success
    ).toBe(true)
    for (const [args, field] of [
      [{ size: '0x200' }, ['size']],
      [{ outputPath: join(directory, 'result.bmp') }, ['outputPath']],
      [{ outputPath: 'relative.png' }, ['outputPath']],
      [{ outputPath: join(directory, 'opaque.jpg'), transparent: true }, ['outputPath']],
      [{ referencePaths: [base.outputPath, 'relative.png'] }, ['referencePaths', 1]]
    ] as const) {
      const parsed = schema.safeParse({ ...base, ...args })
      expect(parsed.error?.issues.map((issue) => issue.path)).toContainEqual(field)
    }
  })

  it('preserves an existing output before admission', async () => {
    const outputPath = join(directory, 'existing.png')
    await writeFile(outputPath, 'original')
    await expect(generateImage(ctx, { prompt: 'test', outputPath }, toolCallId)).rejects.toThrow(
      '已存在'
    )
    expect(await readFile(outputPath, 'utf8')).toBe('original')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('accepts a Flash RGBA reference with fully opaque pixels and validates the transparent result', async () => {
    const canvas = createCanvas(32, 32)
    const transparent = await canvas.encode('png')
    canvas.getContext('2d').fillRect(0, 0, 32, 32)
    const opaque = await canvas.encode('png')
    expect(opaque[25]).toBe(6)
    const reference = join(directory, 'opaque-rgba.png')
    await writeFile(reference, opaque)
    mockFetch.mockResolvedValueOnce(receipt()).mockResolvedValueOnce(new Response(transparent))
    const outputPath = join(directory, 'out.png')
    await generateImage(
      ctx,
      { prompt: '去掉背景', outputPath, transparent: true, referencePaths: [reference] },
      toolCallId
    )
    expect(await readFile(outputPath)).toEqual(transparent)
  })

  it('delivers the verified provider size and tells the model when it differs from the request', async () => {
    const args = { prompt: '正方形', size: '32x34', outputPath: join(directory, 'out.png') }
    const bytes = await createCanvas(32, 32).encode('png')
    mockFetch.mockResolvedValueOnce(receipt()).mockResolvedValueOnce(new Response(bytes))
    const data = await generateImage(ctx, args, toolCallId)
    expect(data).toEqual({ actualSize: '32x32' })
    const result = { toolName: 'generate_image', ok: true, data }
    expect(
      (await buildModelToolResultDelivery({ ctx, toolCallId, args, result })).content
    ).toContain('实际尺寸 32x32，请求尺寸 32x34')
    expect(await readFile(args.outputPath)).toEqual(bytes)
    expect(saveFileChangeRecord).toHaveBeenCalledTimes(1)
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('rejects an image whose actual pixels disagree with the receipt', async () => {
    const bytes = await createCanvas(64, 32).encode('png')
    mockFetch.mockResolvedValueOnce(receipt()).mockResolvedValueOnce(new Response(bytes))
    await expect(
      generateImage(ctx, { prompt: 'test', outputPath: join(directory, 'out.png') }, toolCallId)
    ).rejects.toThrow('服务端返回的尺寸与文件不一致')
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(await readdir(directory)).toEqual([])
  })

  it('preserves a file created at the destination during generation', async () => {
    const outputPath = join(directory, 'out.png')
    const bytes = await createCanvas(32, 32).encode('png')
    mockFetch.mockResolvedValueOnce(receipt()).mockImplementationOnce(async () => {
      await writeFile(outputPath, 'existing')
      return new Response(bytes)
    })
    await expect(generateImage(ctx, { prompt: 'test', outputPath }, toolCallId)).rejects.toThrow(
      '保存失败'
    )
    expect(await readFile(outputPath, 'utf8')).toBe('existing')
    expect(await readdir(directory)).toEqual(['out.png'])
    expect(saveFileChangeRecord).not.toHaveBeenCalled()
  })

  it('checks exclusive output support in the destination before submitting a paid request', async () => {
    const link = vi.spyOn(fs, 'link').mockRejectedValueOnce(new Error('ENOTSUP'))
    try {
      await expect(
        generateImage(ctx, { prompt: 'test', outputPath: join(directory, 'out.png') }, toolCallId)
      ).rejects.toThrow('请选择其他输出目录')
      expect(mockFetch).not.toHaveBeenCalled()
      expect(await readdir(directory)).toEqual([])
    } finally {
      link.mockRestore()
    }
  })

  it('rejects an opaque result even if the PNG has an alpha channel, without regenerating or leaving partial files', async () => {
    const canvas = createCanvas(32, 32)
    canvas.getContext('2d').fillRect(0, 0, 32, 32)
    mockFetch
      .mockResolvedValueOnce(receipt())
      .mockResolvedValueOnce(new Response(await canvas.encode('png')))
    await expect(
      generateImage(
        ctx,
        { prompt: 'test', outputPath: join(directory, 'out.png'), transparent: true },
        toolCallId
      )
    ).rejects.toThrow('成品没有透明像素')
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(await readdir(directory)).toEqual([])
  })

  it('looks up a generation timeout without submitting another paid request', async () => {
    scope.recover.mockResolvedValueOnce({ status: 'not_found' })
    mockFetch.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'))
    await expect(
      generateImage(ctx, { prompt: 'test', outputPath: join(directory, 'out.png') }, toolCallId)
    ).rejects.toThrow(requestId)
    expect(scope.recover).toHaveBeenCalledTimes(1)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('uses the same id after a not-admitted disconnect and only downloads again when the first download fails', async () => {
    scope.recover.mockResolvedValueOnce({ status: 'not_found' })
    const bytes = await createCanvas(32, 32).encode('png')
    mockFetch
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(receipt())
      .mockRejectedValueOnce(new Error('download'))
      .mockResolvedValueOnce(new Response(bytes))
    await generateImage(ctx, { prompt: 'test', outputPath: join(directory, 'out.png') }, toolCallId)
    expect(mockFetch.mock.calls[0][1]?.body).toBe(mockFetch.mock.calls[1][1]?.body)
    expect(mockFetch.mock.calls.slice(2).map((call) => call[0])).toEqual([imageUrl, imageUrl])
  })

  it('delivers an available image while a pending receipt recovers its wallet', async () => {
    const outputPath = join(directory, 'out.png')
    const bytes = await createCanvas(32, 32).encode('png')
    mockFetch
      .mockResolvedValueOnce(
        Response.json({
          image: { url: imageUrl, width: 32, height: 32, format: 'png' },
          ncurator: { requestId, billing: { status: 'settlement_pending' } }
        })
      )
      .mockResolvedValueOnce(new Response(bytes))
    await generateImage(ctx, { prompt: 'test', outputPath }, toolCallId)
    expect(scope.recover.mock.calls[0][0]).toBe(requestId)
    expect(await readFile(outputPath)).toEqual(bytes)
  })

  it('finishes only the submitted image on stop and acknowledges after the file is saved', async () => {
    const stop = new AbortController()
    const outputPath = join(directory, 'saved.png')
    const bytes = await createCanvas(32, 32).encode('png')
    mockFetch
      .mockImplementationOnce(async () => {
        stop.abort()
        return Response.json({
          image: { url: imageUrl, width: 32, height: 32, format: 'png' },
          ncurator: { requestId, deliveryRequired: true, billing: { status: 'settlement_pending' } }
        })
      })
      .mockResolvedValueOnce(new Response(bytes))
      .mockResolvedValueOnce(
        Response.json({
          requestId,
          billing: { status: 'settled', wallet: {}, feeDecision: 'charge' }
        })
      )
    const stopped = { ...ctx, abortSignal: stop.signal }
    await generateImage(stopped, { prompt: 'test', outputPath }, toolCallId)
    expect(JSON.parse(String(mockFetch.mock.calls[2][1]?.body))).toEqual({
      requestId,
      delivered: true
    })
    expect(await readFile(outputPath)).toEqual(bytes)
    await expect(
      generateImage(stopped, { prompt: 'test', outputPath: join(directory, 'next.png') }, 'next')
    ).rejects.toThrow()
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })

  it('recovers a duplicate submission by the original billing request id', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ status: 'lookup', requestId }, { status: 202 }))
    await expect(
      generateImage(ctx, { prompt: 'test', outputPath: join(directory, 'out.png') }, toolCallId)
    ).rejects.toThrow(/已计费.*请求号/)
    expect(scope.recover.mock.calls[0][0]).toBe(requestId)
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(await readdir(directory)).toEqual([])
  })

  it('recovers a malformed wallet without discarding a paid result or generating it again', async () => {
    scope.applyWallet.mockImplementationOnce(() => {
      throw new Error('invalid wallet')
    })
    const bytes = await createCanvas(32, 32).encode('png')
    mockFetch.mockResolvedValueOnce(receipt()).mockResolvedValueOnce(new Response(bytes))
    const outputPath = join(directory, 'out.png')
    await generateImage(ctx, { prompt: 'test', outputPath }, toolCallId)
    expect(await readFile(outputPath)).toEqual(bytes)
    expect(scope.recover.mock.calls[0][0]).toBe(requestId)
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('does not download or publish the previous account result after the account changes', async () => {
    mockFetch.mockImplementationOnce(async () => {
      scope.assertCurrent.mockImplementationOnce(() => {
        throw new Error('cancelled')
      })
      return receipt()
    })
    await expect(
      generateImage(ctx, { prompt: 'test', outputPath: join(directory, 'out.png') }, toolCallId)
    ).rejects.toThrow('cancelled')
    expect(scope.applyWallet).not.toHaveBeenCalled()
    expect(saveFileChangeRecord).not.toHaveBeenCalled()
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(await readdir(directory)).toEqual([])
  })
})
