import { ChatOpenAI } from '@langchain/openai'
import { ChatDeepSeek } from '@langchain/deepseek'
import type { LlmRuntimeConfig } from '../../types/store'
import { resolveLlmProviderKind } from '../../../shared/llmProvider'
import { resolveOpenAICompatibleRuntimeOptions } from './openaiCompatible'
import { createFreeModelFetch } from '../officialApi/appClient'
import { isFreeModelConfigId } from '../../../shared/freeModels'
import { createManagedModelFetch, isManagedModelConfigId } from '../officialApi/managedModel'

export type ChatModelFactoryOptions = {
  temperature?: number
  streaming?: boolean
}

// 不向 ChatOpenAI/ChatDeepSeek 的 timeout 传调用时长：openai SDK 的 timeout 是等待响应头的整请求定时器，
// 会绕过调用层的空闲语义。模型调用的等待上限统一由桌面 240 秒空闲看门狗控制（见 AI_LLM_CALL_IDLE_TIMEOUT_MS）。

export const createChatModel = (cfg: LlmRuntimeConfig, opts?: ChatModelFactoryOptions) => {
  const providerKind = resolveLlmProviderKind({
    providerKind: cfg.providerKind,
    baseUrl: cfg.base_url
  })
  const managed = isManagedModelConfigId(cfg.id)
  if (managed && providerKind !== 'openai-compatible') throw new Error('CubeBun模型配置无效')
  // 思考强度只能经 modelKwargs 下发：ChatOpenAI 的 reasoningEffort 选项只对 o*/gpt-5*
  // 生效（isReasoningModel），deepseek/glm 型号会被静默丢弃。
  const effortKwargs = cfg.effort ? { modelKwargs: { reasoning_effort: cfg.effort } } : {}
  if (providerKind === 'deepseek') {
    return new ChatDeepSeek({
      model: cfg.model_name,
      apiKey: cfg.api_key,
      temperature: opts?.temperature ?? 0.2,
      maxRetries: 0,
      streaming: opts?.streaming === true,
      ...effortKwargs
    })
  }

  const runtimeOptions = resolveOpenAICompatibleRuntimeOptions(cfg, {
    consumerName: 'chat_model',
    supportedProviderKinds: ['openai', 'openai-compatible']
  })

  return new ChatOpenAI({
    model: runtimeOptions.modelName,
    apiKey: runtimeOptions.apiKey,
    useResponsesApi: providerKind === 'openai',
    temperature: opts?.temperature ?? 0.2,
    maxRetries: 0,
    streaming: opts?.streaming === true,
    ...effortKwargs,
    configuration: {
      baseURL: runtimeOptions.baseURL,
      ...(managed ? { fetch: createManagedModelFetch(cfg) }
        : isFreeModelConfigId(cfg.id) ? { fetch: createFreeModelFetch(cfg.base_url) } : {})
    }
  })
}
