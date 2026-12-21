import { describe, expect, it } from 'vitest'
import { parseEffort } from '../../../../src/shared/llmEffort'
import { mergePresetCatalogProviders, getPresetModel } from '../../../../src/shared/llmPresets'

describe('merge keeps effort', () => {
  it('does not drop effort when merging remote providers', () => {
    const merged = mergePresetCatalogProviders([
      {
        providerId: 'deepseek',
        models: [
          {
            id: 'deepseek-flash',
            label: 'DeepSeek V4.1 Flash',
            iconUrl: 'https://www.guanzhangai.cn/llm/deepseek.png',
            priceTier: 'low',
            description: '',
            capabilities: ['text', 'vision'],
            effort: parseEffort({
              default: 'high',
              options: [
                { value: 'low', label: '低' },
                { value: 'high', label: '高' },
                { value: 'max', label: '极高' }
              ]
            })
          }
        ]
      },
      {
        providerId: 'dashscope',
        models: [
          {
            id: 'qwen3.8-max',
            label: 'Qwen3.8 Max',
            iconUrl: 'https://www.guanzhangai.cn/llm/qwen.png',
            priceTier: 'high',
            description: '',
            capabilities: ['text', 'vision'],
            effort: parseEffort({
              default: 'xhigh',
              options: [
                { value: 'low', label: '低' },
                { value: 'medium', label: '中' },
                { value: 'xhigh', label: '极高' }
              ]
            })
          }
        ]
      }
    ])
    const dashscope = merged.find((provider) => provider.providerId === 'dashscope')!
    expect(getPresetModel(dashscope, 'qwen3.8-max')?.effort?.default).toBe('xhigh')
    const deepseek = merged
      .find((p) => p.providerId === 'deepseek')
      ?.models.find((m) => m.id === 'deepseek-flash')
    expect(deepseek?.effort?.options.map((o) => o.value)).toEqual(['low', 'high', 'max'])
    expect(deepseek?.effort?.default).toBe('high')

    // getPresetModel 是选择器真正走的路径，必须也能取到。
    const provider = merged.find((p) => p.providerId === 'deepseek')!
    expect(getPresetModel(provider, 'deepseek-flash')?.effort).toBeDefined()
  })

  it('keeps models without effort untouched', () => {
    const merged = mergePresetCatalogProviders([
      {
        providerId: 'mimo',
        models: [
          {
            id: 'mimo-v2.6-pro',
            label: 'MiMo Pro',
            iconUrl: 'https://x/y.png',
            priceTier: 'mid',
            description: '',
            capabilities: ['text']
          }
        ]
      }
    ])
    expect(merged[0].models[0].effort).toBeUndefined()
  })
})
