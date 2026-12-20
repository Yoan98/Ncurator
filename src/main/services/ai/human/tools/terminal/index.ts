import { createWorkspaceBoundToolFamily } from '../utils/workspaceGuards'
import { buildTerminalCapabilityTools } from './terminalTools'
import { terminalSessionManager } from './TerminalSessionManager'

export const terminalToolFamily = createWorkspaceBoundToolFamily({
  familyId: 'terminal',
  buildWorkspaceTools: ({ ctx, cache, runId, partnerId, taskId, emitActivity }) =>
    buildTerminalCapabilityTools({
      ctx: {
        runId: ctx.runId,
        runContext: ctx,
        ownerPartnerId: partnerId,
        openCommandRuntime: async () => {
          if (!process.versions.electron) return
          try {
            const { openMediaCommands } = await import('../../../../media/terminal')
            return await openMediaCommands(ctx)
          } catch (error) {
            // Launcher or loopback failures must not disable ordinary shell commands.
            console.error('[MEDIA] Terminal integration unavailable', error)
            return undefined
          }
        },
        observeTerminal:
          (toolCallId) =>
          ({ terminalId, command, startedAt, terminate, number, tty, description, interrupt }) => {
            ctx.backgroundTasks.register(
              {
                id: terminalId,
                partnerId,
                runId: ctx.isSubagent ? ctx.ownerRunId : ctx.runId,
                ownerRunId: ctx.ownerRunId,
                toolCallId: ctx.isSubagent ? undefined : toolCallId,
                kind: 'terminal',
                name: '终端',
                terminalNumber: number,
                tty,
                description,
                status: 'running',
                createdAt: startedAt,
                startedAt,
                messages: [{ id: terminalId, kind: 'request', text: command }]
              },
              terminate,
              tty ? interrupt : undefined
            )
            return {
              append: (text) => ctx.backgroundTasks.appendOutput(terminalId, text),
              finish: (status) => {
                void ctx.backgroundTasks
                  .finish(terminalId, status)
                  .catch((error) => console.error('[TERMINAL-OUTPUT]', error))
              }
            }
          },
        platform: ctx.platform,
        checkCancelled: ctx.checkCancelled,
        hasPendingUserMessages: ctx.hasPendingUserMessages,
        humanRuntimeOverrides: ctx.humanRuntimeOverrides,
        sendEvent: ctx.sendEvent
      },
      cache,
      runId,
      partnerId: ctx.isSubagent ? runId : partnerId,
      taskId,
      workspaceId: '',
      sessionManager: terminalSessionManager,
      emitActivity
    }).tools
})
