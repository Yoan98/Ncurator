import { bindTool } from '../utils/bindTool'
import { createWorkspaceBoundToolFamily } from '../utils/workspaceGuards'
import { withToolLifecycle } from '../utils/lifecycle'
import { createToolEventEmitter } from '../utils/toolEvents'

export const imageGenerationToolFamily = createWorkspaceBoundToolFamily({
  familyId: 'image-generation',
  buildWorkspaceTools: (input) => [
    bindTool('generate_image', {
      execute: async (args, toolName) =>
        withToolLifecycle({
          emitter: createToolEventEmitter(input),
          toolName,
          args,
          execute: async (session) => {
            const { generateImage } = await import('./runtime')
            const data = await generateImage(input.ctx, args, session.toolCallId)
            session.succeed({ toolName, ok: true, data })
            return data
          },
          onError: (error, session) =>
            session.fail(error.message, {
              toolName,
              ok: false,
              data: { error: error.message }
            })
        })
    })
  ]
})
