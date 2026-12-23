import { assertToolAllowed } from '../../../run/toolPolicy'
import { randomUUID } from 'node:crypto'
import type { JsonObject, UserQuestion } from '../../../../../../shared/types'
import type { AiRunContext } from '../../../types'
import type { HumanRuntimeCache, HumanState, ToolCallResult } from '../../types'
import { appendLogEntriesToCache } from '../../memory/conversationLogMessages'
import { renderAskUserQuestionModelResult } from '../../shared/modelToolResultRenderers'
import { ASK_USER_QUESTION_SCHEMA } from '../../tools/agentControl/toolSchemas'
import { returnToBrain, returnToDispatch } from '../utils/stateTransitions'
import { emitToolProcessCompleted, emitToolProcessStarted } from '../../../events/processEvents'

export const createHumanInteractionNode = (input: {
  ctx: AiRunContext
  cache: HumanRuntimeCache
}) => {
  return async (state: HumanState): Promise<HumanState> => {
    input.ctx.checkCancelled()
    const action = state.execution.pendingRound?.nextAction
    if (!action || action.action !== 'interaction') return returnToBrain(state)
    assertToolAllowed(input.ctx, 'ask_user_question')
    const questions = ASK_USER_QUESTION_SCHEMA.parse(action.args).questions.map(
      ({ options, ...question }) => ({
        ...question,
        id: randomUUID(),
        ...(options && { options: options.map((option) => ({ ...option, id: randomUUID() })) })
      })
    )
    const displayInput = { questions }
    emitToolProcessStarted({
      sendEvent: input.ctx.sendEvent,
      runId: input.ctx.runId,
      toolCallId: action.toolCallId,
      toolName: 'ask_user_question',
      args: displayInput,
      createdAt: Date.now()
    })
    const interactionId = randomUUID()
    const responseData: JsonObject = { interactionId, status: 'sent' }
    const entry = {
      kind: 'tool' as const,
      toolCallId: action.toolCallId,
      toolName: 'ask_user_question',
      ok: true,
      displayInput,
      content: renderAskUserQuestionModelResult({
        toolName: 'ask_user_question',
        args: action.args,
        data: responseData
      })
    }
    await input.ctx.appendMessageLog([entry])
    appendLogEntriesToCache(input.cache, [entry])
    const response = await input.ctx.requestUserQuestion({
      taskId: state.task.taskId,
      interactionId,
      toolCallId: action.toolCallId,
      questions: questions satisfies UserQuestion[]
    })
    if (!response.accepted) throw new Error(response.error)
    emitToolProcessCompleted({
      sendEvent: input.ctx.sendEvent,
      runId: input.ctx.runId,
      toolCallId: action.toolCallId,
      toolName: 'ask_user_question',
      ok: true,
      completedAt: Date.now()
    })
    const result: ToolCallResult = {
      toolName: 'ask_user_question',
      ok: true,
      data: responseData
    }
    return returnToDispatch(state, {
      execution: { pendingRound: undefined, lastToolResults: [result] }
    })
  }
}
