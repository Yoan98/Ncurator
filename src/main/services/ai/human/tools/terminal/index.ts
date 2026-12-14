import { createWorkspaceBoundToolFamily } from '../utils/workspaceGuards'
import { buildTerminalCapabilityTools } from './terminalTools'
import { terminalSessionManager } from './TerminalSessionManager'
import { getTerminalStartDirectory } from './workingDirectory'
import { mediaBinaries } from '../../../../media/MediaProcess'

export const terminalToolFamily = createWorkspaceBoundToolFamily({
  familyId: 'terminal',
  buildWorkspaceTools: ({ ctx, cache, runId, partnerId, taskId, emitActivity }) =>
    buildTerminalCapabilityTools({
      ctx: {
        runId: ctx.runId,
        ownerPartnerId: partnerId,
        openCommandRuntime: async () => {
          if (!process.versions.electron) return
          try {
            const { openDrawingCommand } = await import('../../../../media/engine/terminal')
            return await openDrawingCommand(ctx)
          } catch (error) {
            // Launcher or loopback failures must not disable ordinary shell commands.
            console.error('[DRAWING] Terminal integration unavailable', error)
            return undefined
          }
        },
        observeTerminal: (toolCallId) => ({ terminalId, command, startedAt, terminate }) => {
          ctx.backgroundTasks.register(
            {
              id: terminalId,
              partnerId,
              runId: ctx.isSubagent ? ctx.ownerRunId : ctx.runId,
              ownerRunId: ctx.ownerRunId,
              toolCallId: ctx.isSubagent ? undefined : toolCallId,
              kind: 'terminal',
              name: '终端',
              status: 'running',
              createdAt: startedAt,
              startedAt,
              messages: [{ id: terminalId, kind: 'request', text: command }]
            },
            terminate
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
        humanRuntimeOverrides: ctx.humanRuntimeOverrides,
        terminalEnvironment: {
          NCURATOR_NODE: process.execPath,
          NCURATOR_FFMPEG: mediaBinaries().ffmpeg,
          NCURATOR_FFPROBE: mediaBinaries().ffprobe
        },
        sendEvent: ctx.sendEvent
      },
      cache,
      runId,
      partnerId: ctx.isSubagent ? runId : partnerId,
      taskId,
      workspaceRootPath: getTerminalStartDirectory(),
      workspaceId: '',
      sessionManager: terminalSessionManager,
      emitActivity
    }).tools
})
