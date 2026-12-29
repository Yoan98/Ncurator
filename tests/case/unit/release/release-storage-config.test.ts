import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assertLivePublishAllowed,
  resolveReleaseStorageConfig
} from '../../../../scripts/release/storage/config.mjs'
import {
  prepareReleaseStoragePublication,
  publishReleaseStorage
} from '../../../../scripts/release/storage/publish.mjs'
import * as liveTag from '../../../../scripts/release/shared/live-tag.mjs'

const environment = {
  SecretId: 'cos-id',
  SecretKey: 'cos-key'
}

const fragment = {
  tag: 'windows-v1.0.10',
  platform: 'windows-x64',
  files: [{ name: 'installer.exe', role: 'installer', size: 123, sha512: 'release-hash' }]
}

const channelResponse = (url: string, version: string) => {
  const base = new URL(url).origin
  const asset = `../../artifacts/windows/windows-v${version}/installer.exe`
  if (url.includes('/updates/')) {
    return new Response(
      `version: ${version}\nfiles:\n  - url: ${asset}\n    size: 123\n    sha512: release-hash\n`
    )
  }
  return Response.json({
    tag: `windows-v${version}`,
    version,
    downloads: {
      x64: {
        name: 'installer.exe',
        url: `${base}/artifacts/windows/windows-v${version}/installer.exe`,
        size: 123,
        sha512: 'release-hash'
      }
    }
  })
}

describe('release storage config', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('uses the COS download channel', () => {
    const config = resolveReleaseStorageConfig({
      SecretId: 'test-id',
      SecretKey: 'test-key'
    })

    expect(config.target).toBe('cos')
    expect(config.bucket).toBe('ncurator-1324873382')
    expect(config.endpoint).toBe('https://cos.ap-guangzhou.myqcloud.com')
    expect(config.addressingStyle).toBe('virtual')
    expect(config.publicBaseUrl).toBe('https://dl.cubebun.com')
  })

  it('rejects unrecognized release targets', () => {
    expect(() => resolveReleaseStorageConfig({ RELEASE_STORAGE_TARGET: 'unknown' })).toThrow(
      'Only Tencent COS'
    )
  })

  it('prepares exactly the storage for the release', async () => {
    {
      const target = 'cos',
        base = 'https://dl.cubebun.com'
      const requests: string[] = []
      const channel = await prepareReleaseStoragePublication(
        fragment,
        environment,
        async (url: string) => {
          requests.push(url)
          return channelResponse(url, '1.0.10')
        }
      )
      expect(channel).toMatchObject({ config: { target }, current: true })
      expect(requests).toHaveLength(2)
      expect(requests.every((url) => url.startsWith(base))).toBe(true)
    }
  })

  it('rejects incomplete credentials before any public lookup', async () => {
    let requests = 0
    await expect(
      prepareReleaseStoragePublication(fragment, {}, async () => {
        requests++
        return new Response('', { status: 404 })
      })
    ).rejects.toThrow('missing environment variable')
    expect(requests).toBe(0)
  })

  it('rejects newer versions on the corresponding manifest or update feed', async () => {
    for (const endpoint of ['/releases/', '/updates/']) {
      await expect(
        prepareReleaseStoragePublication(fragment, environment, async (url: string) =>
          channelResponse(url, url.includes(endpoint) ? '1.0.11' : '1.0.10')
        )
      ).rejects.toThrow('refuse to downgrade')
    }
  })

  it('fails closed when the selected COS channel cannot be read', async () => {
    await expect(
      prepareReleaseStoragePublication(
        fragment,
        environment,
        async () => new Response('', { status: 503 })
      )
    ).rejects.toThrow('HTTP 503')
  })

  it('resumes the missing COS publication and verifies its own storage', async () => {
    let version = '1.0.1'
    vi.stubGlobal('fetch', async (url: string, options?: RequestInit) =>
      options?.method === 'HEAD'
        ? new Response(null, { headers: { 'content-length': '123' } })
        : channelResponse(url, version)
    )
    const verifyStorage = vi
      .spyOn(liveTag, 'verifyReleaseStorageFragment')
      .mockResolvedValue(undefined)
    const writes: string[] = []
    const options = {
      root: process.cwd(),
      awsExecutable: 'test-aws',
      run: async (_command: string, args: string[]) => {
        writes.push(args[0])
        if (args[0].endsWith('finalize.mjs')) version = '1.0.10'
      }
    }
    const verified = {
      fragment,
      directory: '/candidate',
      fragmentPath: '/candidate/fragment.json'
    }
    await publishReleaseStorage(
      verified,
      await prepareReleaseStoragePublication(fragment, environment),
      options
    )
    expect(writes).toHaveLength(2)
    await publishReleaseStorage(
      verified,
      await prepareReleaseStoragePublication(fragment, environment),
      options
    )
    expect(writes).toHaveLength(2)
    expect(verifyStorage.mock.calls.map((call) => call[2]?.target)).toEqual(['cos', 'cos'])
  })

  it('refuses to publish through an unexpected channel', async () => {
    const run = vi.fn()
    const channel = await prepareReleaseStoragePublication(
      fragment,
      environment,
      async (url: string) => channelResponse(url, '1.0.10')
    )
    await expect(
      publishReleaseStorage(
        { fragment, directory: '/candidate', fragmentPath: '/candidate/fragment.json' },
        { ...channel, config: { ...channel.config, target: 'unknown' } },
        { root: process.cwd(), run }
      )
    ).rejects.toThrow('Unexpected release storage')
    expect(run).not.toHaveBeenCalled()
  })

  it.each(['public download', 'storage hash'])(
    'stops publication when its storage fails %s verification',
    async (failure) => {
      vi.stubGlobal('fetch', async (url: string, options?: RequestInit) =>
        options?.method === 'HEAD'
          ? new Response(null, {
              headers: { 'content-length': failure === 'public download' ? '124' : '123' }
            })
          : channelResponse(url, '1.0.10')
      )
      const verifyStorage = vi.spyOn(liveTag, 'verifyReleaseStorageFragment')
      if (failure === 'storage hash') {
        verifyStorage.mockRejectedValue(new Error('storage hash mismatch'))
      }
      const run = vi.fn()
      await expect(
        publishReleaseStorage(
          { fragment, directory: '/candidate', fragmentPath: '/candidate/fragment.json' },
          await prepareReleaseStoragePublication(fragment, environment),
          { root: process.cwd(), awsExecutable: 'test-aws', run }
        )
      ).rejects.toThrow(
        failure === 'public download' ? 'asset verification failed' : 'hash mismatch'
      )
      expect(run).not.toHaveBeenCalled()
    }
  )

  it('blocks every real publish unless the explicit confirmation is present', () => {
    expect(() => assertLivePublishAllowed({})).toThrow('live publish is locked')
    expect(() =>
      assertLivePublishAllowed({ NCURATOR_ALLOW_LIVE_PUBLISH: 'publish-to-production' })
    ).not.toThrow()
  })
})
