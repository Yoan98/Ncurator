import type { HumanRuntimeCache } from '../../types'

export const createHumanRuntimeCache = (): HumanRuntimeCache => ({
  familyToolsets: {},
  toolsetTools: {},
  toolCallCount: 0
})
