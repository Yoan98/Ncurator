import { tool } from '@langchain/core/tools'
import { createWorkspaceBoundToolFamily } from '../utils/workspaceGuards'
import { withToolLifecycle } from '../utils/lifecycle'
import { createToolEventEmitter } from '../utils/toolEvents'
import { GENERATE_IMAGE_TOOL_SPEC as spec } from './toolSpecs'

export const imageGenerationToolFamily = createWorkspaceBoundToolFamily({
  familyId: 'image-generation',
  buildWorkspaceTools: (input) => [
    tool(
      async (args) =>
        withToolLifecycle({
          emitter: createToolEventEmitter(input),
          toolName: spec.name,
          args,
          execute: async (session) => {
            const { generateImage } = await import('./runtime')
            const data = await generateImage(input.ctx, args, session.toolCallId)
            session.succeed(undefined, { toolName: spec.name, ok: true, data })
            return data
          },
          onError: (error, session) =>
            session.fail(error.message, undefined, {
              toolName: spec.name,
              ok: false,
              data: { error: error.message }
            })
        }),
      {
        ...spec.promptSpec,
        schema: spec.inputSchema
      }
    )
  ]
})
