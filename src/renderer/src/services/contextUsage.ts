import type { AiContextUsageRequest } from '../../../shared/types'
import type { WorkbenchContextUsage } from '../components/workbench/types'

export async function readContextUsage(
  request: AiContextUsageRequest
): Promise<WorkbenchContextUsage> {
  const response = await window.api.aiContextUsageGet(request)
  if (!response.success) throw new Error(response.error)
  return {
    partnerId: request.partnerId,
    contextWindowTokens: response.contextWindowTokens ?? 0,
    usedContextTokens: response.usedContextTokens ?? 0,
    ratio: response.ratio ?? 0,
    basis: response.basis ?? 'estimate',
    updatedAt: response.updatedAt ?? Date.now()
  }
}
