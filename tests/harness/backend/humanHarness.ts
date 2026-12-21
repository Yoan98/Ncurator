import { createHumanGraphRunner } from '../../../src/main/services/ai/human/graph/humanGraph'
import { releaseRunFiles } from '../../../src/main/services/ai/run/fileLease'
import type {
  HumanRunDispatchOptions,
  HumanTaskInput,
  HumanTaskOutput
} from '../../../src/main/services/ai/types'
import type { BackendTestRuntime, CreateAiRunContextInput } from './test-types'

export const createHumanTestRunner = (
  runtime: BackendTestRuntime,
  contextInput: CreateAiRunContextInput = {}
) => {
  const ctx = runtime.createAiRunContext({
    ...contextInput
  })
  const run = createHumanGraphRunner({ ctx })

  return {
    ctx,
    runner: run,
    run: async (taskInput: HumanTaskInput, dispatchOptions?: HumanRunDispatchOptions) => {
      try {
        return (await run(taskInput, dispatchOptions)) as HumanTaskOutput
      } finally {
        releaseRunFiles(ctx.runId)
      }
    }
  }
}
