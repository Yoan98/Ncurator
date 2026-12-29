import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureServiceEnvironment } from '../../../../src/main/services/app/AppRuntime'
import { PresetModelCatalogService } from '../../../../src/main/services/llm/PresetModelCatalogService'
import { TelemetryService } from '../../../../src/main/services/telemetry/TelemetryService'

vi.mock('../../../../src/main/services/app/ServiceEnvironment', () =>
  import('../../../harness/core/desktopGatewayEnvironment'))

const directories: string[] = []

const createDirectory = async (): Promise<string> => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ncurator-telemetry-test-'))
  directories.push(directory)
  return directory
}

const acceptedResponse = (): Response =>
  new Response(JSON.stringify({ accepted: true }), {
    status: 202,
    headers: { 'content-type': 'application/json' }
  })

beforeEach(() => vi.stubEnv('NCURATOR_APP_SECRET_DESKTOP', 'unit-telemetry-synthetic-key'))

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await Promise.all(
    directories
      .splice(0)
      .map(async (directory) => await rm(directory, { recursive: true, force: true }))
  )
})

const reportLegacyInstallation = async (userDataPath: string) => {
  const fetchMock = vi.fn<typeof fetch>(async () => acceptedResponse())
  vi.stubGlobal('fetch', fetchMock)
  const service = new TelemetryService({ userDataPath, appVersion: '1.2.3', isPackaged: true })
  service.track('app_started')
  await service.flush()
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const [target, request] = fetchMock.mock.calls[0]
  expect(target).toBe('https://api.guanzhangai.cn/api/telemetry/events')
  return JSON.parse(String(request?.body)).installationId
}

describe('TelemetryService', () => {
  it.each([
    { mode: 'packaged E2E', isPackaged: true },
    { mode: 'unpackaged', isPackaged: false }
  ])('disables telemetry for $mode applications', async ({ isPackaged }) => {
    if (isPackaged) vi.stubEnv('NCURATOR_E2E_OBSERVER', '1')
    const userDataPath = await createDirectory()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const service = new TelemetryService({ userDataPath, appVersion: '1.0.0', isPackaged })

    service.track('app_started')
    service.track('message_submitted')
    service.track('run_finished', { outcome: 'cancelled' }, randomUUID())
    await service.flush()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(await readdir(userDataPath)).toEqual([])
  })

  it('persists one installation id and emits the production-only payload', async () => {
    const directory = await createDirectory()
    const fetchMock = vi.fn<typeof fetch>(async () => acceptedResponse())
    vi.stubGlobal('fetch', fetchMock)
    const firstService = new TelemetryService({
      userDataPath: directory,
      appVersion: '1.2.3',
      isPackaged: true,
      endpoint: 'https://example.test/telemetry'
    })

    firstService.track('app_started')
    await firstService.flush()
    const firstPayload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<
      string,
      unknown
    >

    const secondService = new TelemetryService({
      userDataPath: directory,
      appVersion: '1.2.3',
      isPackaged: true,
      endpoint: 'https://example.test/telemetry'
    })
    secondService.track('message_submitted')
    await secondService.flush()
    const secondPayload = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<
      string,
      unknown
    >
    const state = JSON.parse(await readFile(path.join(directory, 'telemetry-domestic.json'), 'utf8')) as {
      schemaVersion: number
      installationId: string
      pending: unknown[]
    }

    expect(firstPayload).toMatchObject({
      eventName: 'app_started',
      source: 'desktop',
      appVersion: '1.2.3'
    })
    expect(secondPayload).toMatchObject({
      eventName: 'message_submitted'
    })
    expect(secondPayload).not.toHaveProperty('mode')
    expect(firstPayload).not.toHaveProperty('environment')
    expect(secondPayload).not.toHaveProperty('environment')
    expect(secondPayload.installationId).toBe(firstPayload.installationId)
    expect(state).toMatchObject({
      schemaVersion: 1, distribution: 'domestic',
      installationId: firstPayload.installationId,
      pending: []
    })
  })

  it('migrates a legacy client id without creating a new installation', async () => {
    const directory = await createDirectory()
    const legacyClientId = '11111111-1111-4111-8111-111111111111'
    await writeFile(
      path.join(directory, 'telemetry.json'),
      JSON.stringify({ clientId: legacyClientId }),
      'utf8'
    )
    const reportedId = await reportLegacyInstallation(directory)
    const state = JSON.parse(await readFile(path.join(directory, 'telemetry-domestic.json'), 'utf8')) as {
      schemaVersion: number
      installationId: string
    }
    expect(reportedId).toBe(legacyClientId)
    expect(state).toMatchObject({ schemaVersion: 1, distribution: 'domestic', installationId: legacyClientId })
    const identity = JSON.parse(await readFile(path.join(directory, 'telemetry-installation.json'), 'utf8'))
    expect(identity).toEqual({ installationId: legacyClientId })
  })

  it('drops the old queue and invalid current entries while preserving the installation id', async () => {
    const directory = await createDirectory()
    const installationId = '22222222-2222-4222-8222-222222222222'
    await writeFile(
      path.join(directory, 'telemetry.json'),
      JSON.stringify({
        schemaVersion: 2,
        installationId,
        pending: [
          {
            eventId: '33333333-3333-4333-8333-333333333333',
            eventName: 'app_started',
            source: 'desktop',
            environment: 'production',
            installationId,
            platform: 'win32',
            arch: 'x64',
            appVersion: '1.2.3'
          }
        ]
      }),
      'utf8'
    )
    const invalidEntries = [
      { source: 'web' },
      { environment: 'production' },
      { input: 'private synthetic content' },
      { apiKey: 'synthetic' },
      { outcome: 'completed', failureCode: 'internal_error' },
      { outcome: 'cancelled', failureStage: 'model' },
      { outcome: 'failed', failureCode: 'raw diagnostic' },
      { eventName: 'message_submitted', outcome: 'completed' }
    ]
    await writeFile(path.join(directory, 'telemetry-domestic.json'), JSON.stringify({
      schemaVersion: 1, distribution: 'domestic', installationId,
      pending: invalidEntries.map(fields => ({
        eventId: randomUUID(), eventName: 'run_finished', source: 'desktop', installationId,
        platform: 'darwin', arch: 'arm64', appVersion: '1.2.3', outcome: 'completed', ...fields
      }))
    }))
    const reportedId = await reportLegacyInstallation(directory)
    expect(reportedId).toBe(installationId)
    const legacy = JSON.parse(await readFile(path.join(directory, 'telemetry.json'), 'utf8'))
    expect(legacy).toMatchObject({ installationId, pending: [] })
  })

  it('keeps a completed run and its permitted attribution in the outbox and retries on launch', async () => {
    const directory = await createDirectory()
    const failingFetch = vi.fn<typeof fetch>(async () => new Response(null, { status: 503 }))
    vi.stubGlobal('fetch', failingFetch)
    const firstService = new TelemetryService({
      userDataPath: directory,
      appVersion: '2.0.0',
      isPackaged: true
    })

    const model = firstService.captureRunModel({ configId: 'private-config-sentinel', modelName: 'private-model-sentinel', manual: true })
    expect(model).toEqual({ modelSource: 'custom' })
    const eventId = randomUUID()
    const runId = randomUUID()
    firstService.track('run_finished', { outcome: 'completed', model, runId }, eventId)
    firstService.track('run_finished', { outcome: 'completed', model, runId }, eventId)
    await firstService.flush()
    await firstService.dispose()
    const failedState = JSON.parse(
      await readFile(path.join(directory, 'telemetry-domestic.json'), 'utf8')
    ) as {
      pending: unknown[]
    }
    expect(failedState.pending).toHaveLength(1)
    expect(failingFetch).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(failedState.pending)).not.toContain('private-')

    const acceptedFetch = vi.fn<typeof fetch>(async () => acceptedResponse())
    vi.stubGlobal('fetch', acceptedFetch)
    const secondService = new TelemetryService({
      userDataPath: directory,
      appVersion: '2.0.0',
      isPackaged: true
    })
    secondService.track('app_started')
    await secondService.flush()
    const recoveredState = JSON.parse(
      await readFile(path.join(directory, 'telemetry-domestic.json'), 'utf8')
    ) as {
      pending: unknown[]
    }

    expect(acceptedFetch).toHaveBeenCalledTimes(2)
    const original = JSON.parse(String(failingFetch.mock.calls[0]?.[1]?.body))
    const replay = JSON.parse(String(acceptedFetch.mock.calls[0]?.[1]?.body))
    expect(failedState.pending).toEqual([original])
    expect(replay).toEqual(original)
    expect(replay).toEqual({
      eventId, runId, source: 'desktop', eventName: 'run_finished', outcome: 'completed',
      modelSource: 'custom', appVersion: '2.0.0', installationId: expect.any(String),
      platform: expect.any(String), arch: expect.any(String)
    })
    expect(recoveredState.pending).toEqual([])
  })

  it('enriches only terminal public presets from disk, preserving the captured account', async () => {
    const directory = await createDirectory()
    vi.stubEnv('NCURATOR_USER_DATA_PATH', directory)
    const modelName = 'published-model-from-disk'
    await writeFile(path.join(directory, 'domestic-zh-CN-preset-models-catalog.json'), JSON.stringify({
      fetchedAt: Date.now() - 7 * 60 * 60_000, updatedAt: null,
      providers: [{ providerId: 'deepseek', models: [{
        id: modelName, label: 'Published Model', priceTier: 'low', description: '',
        iconUrl: 'https://www.guanzhangai.cn/llm/deepseek.png', capabilities: ['text']
      }] }]
    }))
    const catalog = new PresetModelCatalogService()
    const singleton = vi.spyOn(PresetModelCatalogService, 'getInstance').mockReturnValue(catalog)
    const readFromDisk = catalog.findCachedModelById.bind(catalog)
    const allowRead = Promise.withResolvers<void>()
    const read = vi.spyOn(catalog, 'findCachedModelById').mockImplementation(async id => {
      await allowRead.promise
      return await readFromDisk(id)
    })
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      expect(String(url)).toBe('https://api.guanzhangai.cn/api/telemetry/events')
      return acceptedResponse()
    })
    vi.stubGlobal('fetch', fetchMock)
    const firstUser = randomUUID()
    const secondUser = randomUUID()
    let userNo = firstUser
    const service = new TelemetryService({
      userDataPath: directory, isPackaged: true, appVersion: '2.0.0', readUserNo: () => userNo
    })
    try {
      const managed = service.captureRunModel({ configId: 'managed:48', modelName: 'unused' })
      expect(managed).toEqual({ modelSource: 'managed', modelRef: '48' })
      expect(service.captureRunModel(
        { configId: 'free:free-legacy', modelName: 'legacy' }, { id: 'free-legacy' }
      )).toEqual({ modelSource: 'free' })
      const selection = { configId: 'local-config', modelName }
      const model = service.captureRunModel(selection)
      const manual = service.captureRunModel({ ...selection, manual: true })
      const unknown = service.captureRunModel({ ...selection, modelName: 'never-verified-synthetic-name' })
      expect(catalog.findModelById(modelName)).toBeNull()

      const sendId = randomUUID()
      const finishId = randomUUID()
      const runId = randomUUID()
      service.track('message_submitted', { runId, model }, sendId)
      await service.flush()
      expect(read).not.toHaveBeenCalled()
      service.track('run_finished', { runId, model, outcome: 'completed' }, finishId)
      await expect.poll(() => read.mock.calls.length).toBe(1)
      userNo = secondUser
      service.track('run_finished', { model: manual, outcome: 'completed' }, randomUUID())
      service.track('run_finished', { model: unknown, outcome: 'completed' }, randomUUID())
      allowRead.resolve()
      await service.flush()

      const posts = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
      expect(posts).toMatchObject([
        { eventId: sendId, runId, eventName: 'message_submitted', userId: firstUser, modelSource: 'custom' },
        { eventId: finishId, runId, eventName: 'run_finished', userId: firstUser,
          modelSource: 'custom', modelRef: modelName },
        { eventName: 'run_finished', userId: secondUser, modelSource: 'custom' },
        { eventName: 'run_finished', userId: secondUser, modelSource: 'custom' }
      ])
      expect(posts[0]).not.toHaveProperty('modelRef')
      expect(posts[2]).not.toHaveProperty('modelRef')
      expect(posts[3]).not.toHaveProperty('modelRef')
      expect(JSON.stringify(posts)).not.toContain('never-verified-synthetic-name')
      expect(read.mock.calls.map(([id]) => id)).toEqual([modelName, 'never-verified-synthetic-name'])
      expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(
        Array(4).fill('https://api.guanzhangai.cn/api/telemetry/events')
      )
    } finally {
      allowRead.resolve()
      await service.dispose()
      singleton.mockRestore()
    }
  })

  it('persists more events while an upload stalls, with each account fixed before async work', async () => {
    const directory = await createDirectory()
    const runId = randomUUID()
    const firstUser = randomUUID()
    const secondUser = randomUUID()
    let userNo: string | undefined = firstUser
    let settleFirst!: (response: Response) => void
    const hanging = new Promise<Response>(resolve => { settleFirst = resolve })
    const failedFetch = vi.fn<typeof fetch>(async () => hanging)
    vi.stubGlobal('fetch', failedFetch)
    const options = { userDataPath: directory, appVersion: '2.0.0', isPackaged: true, readUserNo: () => userNo }
    const service = new TelemetryService(options)
    const model = { modelSource: 'managed' as const, modelRef: '7' }
    const queue = async () => JSON.parse(await readFile(path.join(directory, 'telemetry-domestic.json'), 'utf8')).pending
    service.track('message_submitted', { model, runId })
    await expect.poll(() => failedFetch.mock.calls.length).toBe(1)
    userNo = secondUser
    service.track('message_submitted', { model })
    service.track('run_finished', { runId, model, outcome: 'failed', failureStage: 'model',
      failureCode: 'llm_request_failed' }, randomUUID())
    userNo = undefined
    await expect.poll(queue).toMatchObject([
      { eventName: 'message_submitted', runId, userId: firstUser, modelSource: 'managed', modelRef: '7' },
      { eventName: 'message_submitted', userId: secondUser },
      { eventName: 'run_finished', runId, userId: secondUser, modelSource: 'managed', modelRef: '7',
        outcome: 'failed', failureStage: 'model', failureCode: 'llm_request_failed' }
    ])
    expect(failedFetch).toHaveBeenCalledTimes(1)
    const recorded = await queue()
    expect(recorded[1]).not.toHaveProperty('runId')
    settleFirst(new Response(null, { status: 503 }))
    await service.flush()
    await service.dispose()

    const recoveredFetch = vi.fn<typeof fetch>(async () => acceptedResponse())
    vi.stubGlobal('fetch', recoveredFetch)
    const restoredLogin = vi.fn(() => randomUUID())
    const recovered = new TelemetryService({ ...options, readUserNo: restoredLogin })
    recovered.track('app_started')
    const interrupted = randomUUID()
    recovered.track('run_finished', {
      runId: interrupted, outcome: 'failed', failureCode: 'process_interrupted', failureStage: 'recovery'
    }, randomUUID())
    await recovered.flush()
    const posts = recoveredFetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
    expect(posts.slice(0, 3)).toEqual(recorded)
    expect(restoredLogin).not.toHaveBeenCalled()
    expect(posts.slice(3)).toMatchObject([
      { source: 'desktop', eventName: 'app_started' },
      { source: 'desktop', eventName: 'run_finished', runId: interrupted, outcome: 'failed',
        failureCode: 'process_interrupted', failureStage: 'recovery' }
    ])
    for (const payload of posts.slice(3)) expect(payload).not.toHaveProperty('userId')
    expect(await queue()).toEqual([])
    await recovered.dispose()
  })

  it('never reads account identity in an overseas installation', async () => {
    configureServiceEnvironment(process.cwd(), { NCURATOR_DISTRIBUTION: 'international' })
    const readUserNo = vi.fn(() => randomUUID())
    const fetchMock = vi.fn<typeof fetch>(async () => acceptedResponse())
    vi.stubGlobal('fetch', fetchMock)
    const service = new TelemetryService({ userDataPath: await createDirectory(), appVersion: '2.0.0',
      isPackaged: true, readUserNo })
    try {
      const runId = randomUUID()
      service.track('message_submitted', { runId, model: { modelSource: 'free', modelRef: 'public-model' } })
      await service.flush()
      expect(readUserNo).not.toHaveBeenCalled()
      const [url, init] = fetchMock.mock.calls[0]
      expect(url).toBe('https://www.ncurator.com/api/telemetry/events')
      const payload = JSON.parse(String(init?.body))
      expect(payload).toMatchObject({ runId, modelSource: 'free', modelRef: 'public-model' })
      expect(payload).not.toHaveProperty('userId')
    } finally {
      await service.dispose()
      configureServiceEnvironment(process.cwd(), { NCURATOR_DISTRIBUTION: 'domestic' })
    }
  })

  it('honors Retry-After while idle and stops retrying on disposal', async () => {
    const requests: { body: { eventId: string }; at: number }[] = []
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { eventId: string }
      requests.push({ body, at: Date.now() })
      if (requests.length !== 2) {
        response.writeHead(429, { 'retry-after': '1' }).end()
        return
      }
      response.writeHead(202, { 'content-type': 'application/json' }).end('{"accepted":true}')
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const directory = await createDirectory()
    const service = new TelemetryService({
      userDataPath: directory,
      appVersion: '2.0.0',
      isPackaged: true,
      endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/telemetry/events`
    })
    try {
      const eventId = randomUUID()
      const runId = randomUUID()
      service.track('run_finished', { runId, outcome: 'cancelled' }, eventId)
      await service.flush()
      expect(requests).toHaveLength(1)
      await expect.poll(() => requests.length, { timeout: 3_000 }).toBe(2)
      expect(requests[0].body).toEqual({
        eventId, runId, source: 'desktop', eventName: 'run_finished', outcome: 'cancelled',
        appVersion: '2.0.0', installationId: expect.any(String),
        platform: expect.any(String), arch: expect.any(String)
      })
      expect(requests[1].body).toEqual(requests[0].body)
      expect(requests[1].at - requests[0].at).toBeGreaterThanOrEqual(1_000)
      await service.flush()
      const queue = path.join(directory, 'telemetry-domestic.json')
      expect(JSON.parse(await readFile(queue, 'utf8')).pending).toEqual([])

      service.track('message_submitted')
      await service.flush()
      expect(requests).toHaveLength(3)
      await service.dispose()
      await new Promise(resolve => setTimeout(resolve, 1_100))
      expect(requests).toHaveLength(3)
      expect(JSON.parse(await readFile(queue, 'utf8')).pending).toEqual([requests[2].body])
    } finally {
      await service.dispose()
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    }
  })

})
