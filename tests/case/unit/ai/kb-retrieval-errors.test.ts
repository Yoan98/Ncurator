import { describe, expect, it } from 'vitest'
import { buildKbCapabilityTools } from '../../../../src/main/services/ai/human/tools/kb/retrievalTools'
import type { KnowledgeRetrievalContext } from '../../../../src/main/services/ai/types'
import { EmbeddingService } from '../../../../src/main/services/vector/EmbeddingService'
import type { EmbeddingExecutor } from '../../../../src/main/services/vector/runtime/types'

const identityExecutor = (): EmbeddingExecutor => ({
  initialize: async () => undefined,
  embed: async () => ({ data: Float32Array.from([1, 2, 3]), dims: [1, 3] })
})

const createContext = (overrides: {
  embeddingService: EmbeddingService
  assertKbAvailable: () => Promise<void>
  documentsStore: unknown
}): KnowledgeRetrievalContext =>
  ({
    runId: 'unit-kb-run',
    checkCancelled: () => undefined,
    sendEvent: () => undefined,
    workspace: { workspaceId: 'unit-workspace', workspaceName: 'unit', rootPath: '/isolated' },
    documentsStore: overrides.documentsStore,
    embeddingService: overrides.embeddingService,
    assertKbAvailable: overrides.assertKbAvailable
  }) as KnowledgeRetrievalContext

describe('KB retrieval guards', () => {
  it('blocks every search strategy and document listing when the index is stale', async () => {
    const embeddingService = new EmbeddingService({ executor: identityExecutor() })
    await embeddingService.configure({
      executor: identityExecutor(),
      modelName: 'unit-model',
      identity: 'remote:unit-model',
      kind: 'remote'
    })
    let dataCalls = 0
    const documentsStore = {
      ftsSearch: async () => {
        dataCalls += 1
        return []
      },
      vectorSearch: async () => {
        dataCalls += 1
        return []
      },
      hybridSearch: async () => {
        dataCalls += 1
        return []
      },
      listDocuments: async () => {
        dataCalls += 1
        return { items: [], total: 0 }
      }
    }
    const ctx = createContext({
      embeddingService,
      documentsStore,
      assertKbAvailable: async () => {
        throw new Error('知识库索引与当前向量模型不匹配')
      }
    })
    const tools = buildKbCapabilityTools({ ctx, runId: 'unit-kb-run' })
    const search = tools.find((entry) => entry.name === 'kb_search')!
    for (const strategy of ['keyword', 'semantic', 'auto']) {
      for (const sourceType of ['file', 'web']) {
        await expect(
          search.invoke({ queryText: 'quartz', strategy, sourceType })
        ).rejects.toThrow('知识库索引与当前向量模型不匹配')
      }
    }
    await expect(
      tools.find((entry) => entry.name === 'kb_list_documents')!.invoke({})
    ).rejects.toThrow('知识库索引与当前向量模型不匹配')
    expect(dataCalls).toBe(0)
  })

  it('rejects a semantic result when the embedding identity changes while the search is in flight', async () => {
    const embeddingService = new EmbeddingService({ executor: identityExecutor() })
    const configure = (identity: string) =>
      embeddingService.configure({
        executor: identityExecutor(),
        modelName: identity,
        identity,
        kind: 'remote'
      })
    await configure('remote:first')
    const documentsStore = {
      assertEmbeddingDimension: () => undefined,
      vectorSearch: async () => {
        await configure('remote:second')
        return []
      },
      listDocuments: async () => ({ items: [], total: 0 })
    }
    const ctx = createContext({
      embeddingService,
      documentsStore,
      assertKbAvailable: async () => undefined
    })
    const search = buildKbCapabilityTools({ ctx, runId: 'unit-kb-run' }).find(
      (entry) => entry.name === 'kb_search'
    )!
    await expect(search.invoke({ queryText: 'quartz', strategy: 'semantic' })).rejects.toThrow(
      '向量模型已切换'
    )
  })

  it('never falls back to keyword search after an embedding failure', async () => {
    const executor: EmbeddingExecutor = {
      initialize: async () => undefined,
      embed: async () => {
        throw new Error('embedding computation failed')
      }
    }
    const embeddingService = new EmbeddingService({ executor })
    await embeddingService.configure({
      executor,
      modelName: 'unit-model',
      identity: 'remote:unit-model',
      kind: 'remote'
    })
    let keywordCalls = 0
    const documentsStore = {
      assertEmbeddingDimension: () => undefined,
      ftsSearch: async () => {
        keywordCalls += 1
        return []
      },
      vectorSearch: async () => [],
      hybridSearch: async () => [],
      listDocuments: async () => ({ items: [], total: 0 })
    }
    const ctx = createContext({
      embeddingService,
      documentsStore,
      assertKbAvailable: async () => undefined
    })
    const search = buildKbCapabilityTools({ ctx, runId: 'unit-kb-run' }).find(
      (entry) => entry.name === 'kb_search'
    )!
    for (const strategy of ['auto', 'semantic']) {
      await expect(search.invoke({ queryText: 'query', strategy })).rejects.toThrow(
        'embedding computation failed'
      )
    }
    expect(keywordCalls).toBe(0)
  })
})

describe('KB indexing gate', () => {
  it('blocks every search strategy and listing while indexing runs, and resumes after it ends', async () => {
    const embeddingService = new EmbeddingService({ executor: identityExecutor() })
    await embeddingService.configure({
      executor: identityExecutor(),
      modelName: 'unit-model',
      identity: 'remote:unit-model',
      kind: 'remote'
    })
    let busy = true
    const documentsStore = {
      assertEmbeddingDimension: () => undefined,
      ftsSearch: async () => [],
      vectorSearch: async () => [],
      hybridSearch: async () => [],
      listDocuments: async () => ({ items: [], total: 0 })
    }
    const ctx = createContext({
      embeddingService,
      documentsStore,
      assertKbAvailable: async () => {
        if (busy) throw new Error('知识库索引正在更新，请等待索引更新完成后再搜索。')
      }
    })
    const tools = buildKbCapabilityTools({ ctx, runId: 'unit-kb-run' })
    const search = tools.find((entry) => entry.name === 'kb_search')!
    const list = tools.find((entry) => entry.name === 'kb_list_documents')!
    for (const strategy of ['keyword', 'semantic', 'auto']) {
      for (const sourceType of ['file', 'web']) {
        await expect(search.invoke({ queryText: '合同', strategy, sourceType })).rejects.toThrow(
          '知识库索引正在更新'
        )
      }
    }
    await expect(list.invoke({})).rejects.toThrow('知识库索引正在更新')
    busy = false
    for (const strategy of ['keyword', 'semantic', 'auto']) {
      expect(await search.invoke({ queryText: '合同', strategy })).toEqual({ items: [], total: 0 })
    }
    expect(await list.invoke({})).toEqual({ items: [], total: 0 })
  })
})
