import { convertToOpenAITool } from '@langchain/core/utils/function_calling'
import { getToolSpec, resolveToolSchema } from './tools/registry'
import { getEffectiveLoadedToolsetIds, getToolsetAccess } from './toolsets'
import type { AiRunContext } from '../types'
import type { RuntimeToolsetId } from './types'
import { estimateTextTokens } from './utils/tokenEstimate'

// Use the same schemas as bindTool without instantiating terminal/browser runtimes.
const costBySchema = new WeakMap<object, Map<string, number>>()
export function estimateToolTokens(ctx: AiRunContext, loaded: RuntimeToolsetId[]): number {
  const { budget } = getToolsetAccess(ctx)
  const names = getEffectiveLoadedToolsetIds(loaded).flatMap(budget.getToolNames)
  let tokens = 0
  for (const name of new Set(names)) {
    const spec = getToolSpec(name)
    if (!spec) continue
    const schema = resolveToolSchema(spec, ctx)
    const costs = costBySchema.get(schema) ?? new Map<string, number>()
    let cost = costs.get(name)
    if (cost === undefined) {
      const tool = convertToOpenAITool({ name, description: spec.description, schema })
      cost = estimateTextTokens(JSON.stringify(tool))
      costs.set(name, cost)
      costBySchema.set(schema, costs)
    }
    tokens += cost
  }
  return tokens
}
