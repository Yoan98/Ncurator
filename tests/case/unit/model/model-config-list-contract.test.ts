import { isDeepStrictEqual } from 'node:util'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LLMConfig } from '../../../../src/shared/types'
import { StorageService } from '../../../../src/main/services/storage/StorageService'

const MODEL_FIXTURES: readonly LLMConfig[] = [
  {
    id: 'model-openai',
    name: '公司 OpenAI',
    providerKind: 'openai',
    base_url: 'https://api.openai.com/v1',
    api_key: 'sk-openai'
  },
  {
    id: 'model-deepseek',
    name: 'DeepSeek 配置',
    providerKind: 'deepseek',
    base_url: 'https://api.deepseek.com',
    api_key: 'sk-deepseek'
  }
]

// 按连接核对完整展示字段。各列分开排序会漏掉两条连接间的字段串换。
const connectionFields = (items: readonly LLMConfig[]) =>
  items
    .map(({ id, name, providerKind, base_url }) => ({ id, name, providerKind, base_url }))
    .sort((a, b) => a.id.localeCompare(b.id))

describe('model connection store', () => {
  let tempDir = ''
  let storage: StorageService

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-model-config-'))
    storage = new StorageService({
      sqlitePath: path.join(tempDir, 'app.sqlite'),
      vectorPath: path.join(tempDir, 'lancedb')
    })
    await storage.initialize()
  })

  afterEach(async () => {
    await storage.close()
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('returns every saved connection with its own name, provider and address', async () => {
    for (const config of MODEL_FIXTURES) await storage.llm.save(config)
    expect(isDeepStrictEqual(connectionFields(await storage.llm.list()), connectionFields(MODEL_FIXTURES))).toBe(true)
  })
})
