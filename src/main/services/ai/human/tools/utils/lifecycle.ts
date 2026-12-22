import type { AiToolCallResult, IpcJsonObject } from '../../../../../../shared/types'
import type { ToolEventEmitter } from './toolEvents'
import { readToolErrorMessage, resolveToolErrorMessage } from '../../shared/toolError'

export type ToolLifecycleSession = {
  toolName: string
  toolCallId: string
  succeed: (result?: AiToolCallResult) => void
  fail: (error: string, result?: AiToolCallResult) => void
}

export const withToolLifecycle = async <TResult>(input: {
  emitter: ToolEventEmitter
  toolName: string
  args: IpcJsonObject
  displayInput?: IpcJsonObject
  execute: (session: ToolLifecycleSession) => Promise<TResult>
  onError?: (error: Error, session: ToolLifecycleSession) => void | Promise<void>
}): Promise<TResult> => {
  const toolCallId = input.emitter.emitStarted(input.toolName, input.args, input.displayInput)
  const call = { toolName: input.toolName, toolCallId }
  const session: ToolLifecycleSession = {
    ...call,
    succeed: (result) => input.emitter.emitResult({ ...call, result }),
    fail: (error, result) =>
      input.emitter.emitResult({
        ...call,
        result,
        error: resolveToolErrorMessage(input.toolName, readToolErrorMessage(error) || result?.data)
      })
  }

  try {
    return await input.execute(session)
  } catch (error) {
    const normalized =
      error instanceof Error ? error : new Error(resolveToolErrorMessage(input.toolName, error))
    await input.onError?.(normalized, session)
    throw error
  }
}
