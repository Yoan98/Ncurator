import { isDeepStrictEqual } from 'node:util'
import { describe, it } from 'vitest'
import type { LLMConfig } from '../../../../src/shared/types'
import { runBackendCase } from '../../../harness/backend/run-backend-case'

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
  items.map(({ id, name, providerKind, base_url }) => ({ id, name, providerKind, base_url }))
    .sort((a, b) => a.id.localeCompare(b.id))

describe('unit model backend', () => {
  it('model-config-list-contract', async () => {
    await runBackendCase({
      caseId: 'model-config-list-contract',
      harnessMode: 'tool-real',
      domain: 'unit',
      suite: 'model',
      description: '模型连接配置列表查询可返回全部可用服务配置。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        for (const config of MODEL_FIXTURES) {
          await runtime.storageService.llm.save(config)
        }

        return connectionFields(await runtime.storageService.llm.list())
      },
      assert: async (result, runtime) => {
        runtime.assertThat(isDeepStrictEqual(result, connectionFields(MODEL_FIXTURES)), {
          name: 'model-config-list-preserves-connection-fields',
          message: '模型列表须返回全部连接，且每个编号下的名称、服务商及地址与保存时一致。',
          data: result
        })
      }
    })
  })
})
