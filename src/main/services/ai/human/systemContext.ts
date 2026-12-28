import { isSystemMessage, SystemMessage } from '@langchain/core/messages'
import type { AiRunContext } from '../types'
import type { HumanRuntimeCache, HumanState } from './types'
import { fitToolsetIdsToToolBudget } from './node/toolsetLoadingNode/toolBudget'
import { getToolsetAccess } from './toolsets'
import { HUMAN_MAX_ACTIVE_TOOLS } from './constants'
import { buildBrainSystemPrompt } from './prompts/brain'

// Reconcile restored snapshots and changes to memory availability with the same FIFO rule.
export async function fitActiveToolsets(ctx: AiRunContext, previous: string[]) {
  const access = getToolsetAccess(ctx)
  const fit = fitToolsetIdsToToolBudget({
    existingToolsetIds: previous.filter(access.isLoadable),
    requestedToolsetIds: [],
    maxActiveTools: HUMAN_MAX_ACTIVE_TOOLS,
    ...access.budget
  })
  if (!fit.ok) throw new Error('Builtin tools exceed the active tool limit.')
  const { loadedToolsetIds } = fit
  if (loadedToolsetIds.length !== previous.length) {
    await ctx.appendMessageLog([
      { kind: 'annotation', eventType: 'toolset_state_updated', payload: { loadedToolsetIds } }
    ])
  }
  return loadedToolsetIds
}

/** Rebuild, rather than append, the sole instruction snapshot before budget checks and inference.
 * Skills and confirmed memories are read from their current sources, including during an active run.
 */
export const refreshSystemContext = async (input: {
  ctx: AiRunContext
  cache: HumanRuntimeCache
  state: HumanState
}): Promise<HumanState> => {
  if (input.cache.messages?.[0] && isSystemMessage(input.cache.messages[0])) {
    input.cache.messages[0] = new SystemMessage(buildBrainSystemPrompt({ ctx: input.ctx }))
  }
  let state = input.state
  const previous = state.toolsets.loadedToolsetIds
  if (previous.length) {
    const loadedToolsetIds = await fitActiveToolsets(input.ctx, previous)
    if (loadedToolsetIds.length !== previous.length) {
      for (const id of previous)
        if (!loadedToolsetIds.includes(id)) delete input.cache.toolsetTools[id]
      state = { ...state, toolsets: { loadedToolsetIds } }
    }
  }
  input.cache.currentState = state
  return state
}
