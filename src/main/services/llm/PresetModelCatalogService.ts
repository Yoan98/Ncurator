import { getAppRuntime, serviceApiUrl } from '../app/AppRuntime'
import {
  officialUrl,
  routeForOfficialUrl,
  type AppRuntimeSnapshot
} from '../../../shared/appPreferences'
import fs from 'fs/promises'
import path from 'path'
import {
  PRESET_MODEL_CATALOG_TTL_MS,
  emptyPresetModelsSnapshot,
  mergePresetCatalogProviders,
  type LlmPresetModel,
  type LlmPresetProvider,
  type PresetCatalogModelPayload,
  type PresetCatalogProviderPayload,
  type PresetModelsCatalogResponse,
  type PresetModelsSnapshot,
  isLlmPresetProviderId
} from '../../../shared/llmPresets'
import { parseCatalogContextWindowTokens } from '../../../shared/freeModels'
import { parseEffort } from '../../../shared/llmEffort'
import { cacheModelIcons, resolveCachedIconUrls } from './modelIconCache'
import { getUserDataPath } from '../../utils/paths'
import { buildDesktopAppGatewayHeaders } from '../officialApi/appClient'

const CACHE_FILE_NAME = 'preset-models-catalog.json'
const FETCH_TIMEOUT_MS = 15_000

type CachePayload = {
  fetchedAt: number
  updatedAt: string | null
  providers: LlmPresetProvider[]
}

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0

const parseRemoteModel = (value: unknown): PresetCatalogModelPayload | null => {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const id = String(row.id || '').trim()
  const label = String(row.label || '').trim()
  const iconUrl = String(row.iconUrl || '').trim()
  const priceTier = row.priceTier
  if (!id || !label || !iconUrl) return null
  if (priceTier !== 'low' && priceTier !== 'mid' && priceTier !== 'high') return null
  const capabilities = Array.isArray(row.capabilities)
    ? row.capabilities.filter(
        (item): item is 'text' | 'vision' => item === 'text' || item === 'vision'
      )
    : []
  if (capabilities.length === 0) return null
  const effort = parseEffort(row.effort)
  return {
    id,
    label,
    iconUrl,
    priceTier,
    description: typeof row.description === 'string' ? row.description.trim() : '',
    capabilities,
    contextWindowTokens: parseCatalogContextWindowTokens(row.contextWindowTokens),
    ...(effort && { effort })
  }
}

const parseRemoteProvider = (value: unknown): PresetCatalogProviderPayload | null => {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const providerId = String(row.providerId || '').trim()
  if (!isLlmPresetProviderId(providerId) || !Array.isArray(row.models)) return null
  const models: PresetCatalogModelPayload[] = []
  for (const item of row.models) {
    const model = parseRemoteModel(item)
    if (!model) continue
    models.push(model)
  }
  return {
    providerId,
    models
  }
}

const parseResponse = (value: unknown): PresetModelsCatalogResponse | null => {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (!Array.isArray(row.providers)) return null
  const remote: PresetCatalogProviderPayload[] = []
  for (const item of row.providers) {
    if (
      item &&
      typeof item === 'object' &&
      'providerId' in item &&
      typeof item.providerId === 'string' &&
      !isLlmPresetProviderId(item.providerId)
    )
      continue
    const parsed = parseRemoteProvider(item)
    if (!parsed) return null
    remote.push(parsed)
  }
  const providers = mergePresetCatalogProviders(remote)
  if (providers.length === 0) return null
  return {
    updatedAt: isNonEmptyString(row.updatedAt) ? row.updatedAt.trim() : new Date().toISOString(),
    providers: providers.map((provider) => ({
      providerId: provider.providerId,
      models: provider.models
    }))
  }
}

const parseDomesticResponse = (
  value: unknown
):
  | (Omit<PresetModelsCatalogResponse, 'updatedAt'> & {
      updatedAt: null
    })
  | null => {
  if (!value || typeof value !== 'object') return null
  const { protocolVersion, revision, models } = value as Record<string, unknown>
  if (
    protocolVersion !== 1 ||
    typeof revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(revision) ||
    !Array.isArray(models)
  )
    return null

  const providers = new Map<string, PresetCatalogProviderPayload>()
  for (const value of models) {
    if (!value || typeof value !== 'object') return null
    const row = value as Record<string, unknown>
    if (row.kind !== 'custom') continue
    if (typeof row.providerKey !== 'string' || !isLlmPresetProviderId(row.providerKey)) continue
    if (!isNonEmptyString(row.modelName)) return null
    // Keep the exact provider model name as the local selection identity.
    const model = parseRemoteModel({ ...row, id: row.modelName })
    if (!model) {
      if (row.priceTier === null) continue
      return null
    }
    const provider = providers.get(row.providerKey)
    if (provider) provider.models.push(model)
    else providers.set(row.providerKey, { providerId: row.providerKey, models: [model] })
  }
  return { updatedAt: null, providers: [...providers.values()] }
}

export class PresetModelCatalogService {
  private static instances = new Map<string, PresetModelCatalogService>()

  public constructor(
    private readonly context: Readonly<AppRuntimeSnapshot> = { ...getAppRuntime() }
  ) {}

  private cache: CachePayload | null = null
  private loadPromise: Promise<void> | null = null
  private refreshPromise: Promise<PresetModelsSnapshot> | null = null

  static getInstance(): PresetModelCatalogService {
    const context = { ...getAppRuntime() }
    const key = `${context.serviceRoute}-${context.locale}`
    let instance = this.instances.get(key)
    if (!instance) {
      instance = new PresetModelCatalogService(context)
      this.instances.set(key, instance)
    }
    return instance
  }

  private resolveIconUrl(value: string): string {
    if (!routeForOfficialUrl(value)) return value
    const url = new URL(value)
    return officialUrl(this.context.serviceRoute, `${url.pathname}${url.search}`)
  }

  private cachePath(): string {
    return path.join(
      getUserDataPath(),
      `${this.context.serviceRoute}-${this.context.locale}-${CACHE_FILE_NAME}`
    )
  }

  private collectIconUrls(providers: readonly LlmPresetProvider[]): string[] {
    return providers.flatMap((provider) => provider.models.map((model) => model.iconUrl))
  }

  private async toSnapshot(cache: CachePayload | null): Promise<PresetModelsSnapshot> {
    if (!cache) {
      return emptyPresetModelsSnapshot()
    }
    const resolvedIcons = await resolveCachedIconUrls(this.collectIconUrls(cache.providers))
    return {
      updatedAt: cache.updatedAt,
      fetchedAt: cache.fetchedAt,
      providers: cache.providers.map((provider) => ({
        ...provider,
        models: provider.models.map((model) => ({
          ...model,
          iconUrl: resolvedIcons.get(model.iconUrl) || model.iconUrl
        }))
      }))
    }
  }

  private isStale(cache: CachePayload | null, now = Date.now()): boolean {
    if (!cache) return true
    return now - cache.fetchedAt >= PRESET_MODEL_CATALOG_TTL_MS
  }

  private async ensureLoaded(): Promise<void> {
    if (this.cache) return
    if (this.loadPromise) {
      await this.loadPromise
      return
    }
    this.loadPromise = (async () => {
      try {
        const raw = await fs.readFile(this.cachePath(), 'utf8')
        const parsed = JSON.parse(raw) as Partial<CachePayload>
        if (typeof parsed.fetchedAt !== 'number' || !Array.isArray(parsed.providers)) {
          return
        }
        const providers = mergePresetCatalogProviders(
          parsed.providers.map((provider) => ({
            providerId: provider.providerId,
            models: provider.models
          }))
        )
        this.cache = {
          fetchedAt: parsed.fetchedAt,
          updatedAt: isNonEmptyString(parsed.updatedAt) ? parsed.updatedAt : null,
          providers
        }
      } catch {
        // no cache yet
      }
    })()
    try {
      await this.loadPromise
    } finally {
      this.loadPromise = null
    }
  }

  private async persist(cache: CachePayload): Promise<void> {
    await fs.mkdir(path.dirname(this.cachePath()), { recursive: true })
    await fs.writeFile(this.cachePath(), JSON.stringify(cache), 'utf8')
  }

  private async fetchRemote(): Promise<CachePayload> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    try {
      const domestic = this.context.serviceRoute === 'domestic'
      const url = serviceApiUrl(
        this.context.serviceRoute,
        domestic ? '/api/v1/model-catalog' : '/api/v1/preset-models'
      )
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'error',
        headers: {
          Accept: 'application/json',
          ...buildDesktopAppGatewayHeaders({ method: 'GET', url, body: '' })
        },
        signal: controller.signal
      })
      if (!response.ok) {
        const body = await response.text()
        throw new Error(
          [`HTTP ${response.status} ${response.statusText}`.trim(), body]
            .filter(Boolean)
            .join('\n\n')
        )
      }
      const body: unknown = await response.json()
      const parsed = domestic ? parseDomesticResponse(body) : parseResponse(body)
      if (parsed)
        parsed.providers = parsed.providers.map((provider) => ({
          ...provider,
          models: provider.models.map((model) => ({
            ...model,
            iconUrl: this.resolveIconUrl(model.iconUrl)
          }))
        }))
      if (!parsed) {
        throw new Error('预设模型目录数据无效')
      }
      return {
        fetchedAt: Date.now(),
        updatedAt: parsed.updatedAt,
        providers: mergePresetCatalogProviders(parsed.providers)
      }
    } finally {
      clearTimeout(timer)
    }
  }

  async getSnapshot(options?: { refreshIfStale?: boolean }): Promise<PresetModelsSnapshot> {
    await this.ensureLoaded()
    if (options?.refreshIfStale && this.isStale(this.cache)) {
      void this.refresh().catch((error) => {
        console.error('[PRESET-MODELS] Background refresh failed', error)
      })
    }
    return await this.toSnapshot(this.cache)
  }

  async refresh(): Promise<PresetModelsSnapshot> {
    if (this.refreshPromise) return this.refreshPromise
    this.refreshPromise = (async () => {
      await this.ensureLoaded()
      const next = await this.fetchRemote()
      this.cache = next
      await this.persist(next)
      await cacheModelIcons(this.collectIconUrls(next.providers))
      return await this.toSnapshot(next)
    })()
    try {
      return await this.refreshPromise
    } finally {
      this.refreshPromise = null
    }
  }

  async findCachedModelById(modelId: string): Promise<LlmPresetModel | null> {
    await this.ensureLoaded()
    return this.findModelById(modelId)
  }

  findModelById(modelId: string): LlmPresetModel | null {
    const id = String(modelId || '').trim()
    if (!id) return null
    for (const provider of this.cache?.providers || []) {
      const model = provider.models.find((item) => item.id === id)
      if (model) return model
    }
    return null
  }
}
