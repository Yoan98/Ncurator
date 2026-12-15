import { randomUUID } from 'node:crypto'
import type { ComputerUseConsent } from '../../../shared/types'
import type { AiRunContext } from '../ai/types'
import type { ComputerUseProgram } from '../ai/human/tools/computerUse/toolSchemas'

export const COMPUTER_USE_DISABLED = '用户已在设置中关闭了「允许 AI 操作电脑」。'
export type ComputerUseCall = {
  partnerId: string
  runId: string
  taskId: string
  signal?: AbortSignal
  requestApproval: AiRunContext['requestApprovalBatch']
  program?: ComputerUseProgram
}

// The standalone server sends the original English wire labels in every locale.
// Don't treat an unrelated form, program output or the model's description as consent.
export function readConsent(message: string, labels: string[]): ComputerUseConsent | undefined {
  if (!labels.includes('Deny') || !labels.includes('Allow for this session')) return
  const question = message.split('\n', 1)[0]
  if (question === 'Allow the agent to directly control your keyboard and mouse?')
    return { kind: 'systemInput' }
  const name = /^Allow computer use to launch if needed, read, capture, and control (.+)\?$/u.exec(
    question
  )?.[1]
  if (!name?.trim()) return
  return { kind: 'application', name, canRemember: labels.includes('Always allow') }
}

export async function askConsent(
  call: ComputerUseCall,
  consent: ComputerUseConsent,
  signal: AbortSignal
) {
  signal.throwIfAborted()
  const id = randomUUID()
  const result = await call.requestApproval({
    runId: call.runId,
    taskId: call.taskId,
    batchId: id,
    abortSignal: signal,
    stage: 'human_hand',
    items: [
      {
        itemId: id,
        order: 0,
        toolName: 'cua_run_code',
        command: '',
        commandExplanation: call.program?.description || '电脑操作',
        reason: '',
        computerUse: consent
      }
    ]
  })
  signal.throwIfAborted()
  if (!result.accepted) return 'Deny'
  const answer = result.decisions.find((item) => item.itemId === id)
  if (answer?.action !== 'approve') return 'Deny'
  if (answer.remember && consent.kind === 'application' && consent.canRemember)
    return 'Always allow'
  return 'Allow for this session'
}
