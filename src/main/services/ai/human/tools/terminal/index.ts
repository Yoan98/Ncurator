import path from 'node:path'
import { terminalSearchPath } from './environment/TerminalEnvironment'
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
        openCommandRuntime: async (cwd) => {
          if (!process.versions.electron && !ctx.resolveDocumentCli) return
          // Keep failures isolated: a missing CLI must not disable ordinary commands.
          const media = !process.versions.electron
            ? undefined
            : await import('../../../../media/terminal')
                .then((module) => module.openMediaCommands(ctx))
                .catch((error) => {
                  console.error('[MEDIA] Terminal integration unavailable', error)
                })
          const documents = await import('../../../../documentEngines/runtime/host')
            .then(async (module) => {
              const cli = ctx.resolveDocumentCli
                ? await ctx.resolveDocumentCli()
                : path.join((await import('electron')).app.getAppPath(), 'out/main/documentCli.js')
              return module.openDocumentCommands(ctx, cwd, cli)
            })
            .catch((error) => {
              console.error('[DOCUMENT] Terminal integration unavailable', error)
            })
          if (!documents) return media || undefined
          const searchPath =
            media?.environment.PATH ??
            (await terminalSearchPath().catch((error) => {
              documents.close()
              throw error
            }))
          return {
            environment: { PATH: [documents.bin, searchPath].join(path.delimiter) },
            bind(current) {
              media?.bind(current)
              documents.bind(current)
            },
            close() {
              documents.close()
              media?.close()
            }
          }
        },
        observeTerminal:
          (toolCallId) =>
          ({ terminalId, command, startedAt, terminate, tty, description, interrupt }) => {
            ctx.backgroundTasks.register(
              {
                id: terminalId,
                partnerId,
                runId: ctx.isSubagent ? ctx.ownerRunId : ctx.runId,
                ownerRunId: ctx.ownerRunId,
                toolCallId: ctx.isSubagent ? undefined : toolCallId,
                kind: 'terminal',
                name: '终端',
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
