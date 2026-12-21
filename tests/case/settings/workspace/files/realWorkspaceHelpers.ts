import type { WorkspaceTreeListResponse } from '../../../../../src/shared/types'
import { copyE2EWorkspaceFixture } from '../../../../harness/e2e/workspaceFixture'

export type SupportedFileStatus = {
  name: string
  relativePath: string
  status: string
  lastError: string
}

export const copySettingsWorkspace = async (caseId: string): Promise<string> => {
  const workspace = await copyE2EWorkspaceFixture(caseId, 'settings')
  return workspace.rootPath
}

export const toSupportedFileStatuses = (tree: WorkspaceTreeListResponse): SupportedFileStatus[] =>
  tree.items
    .filter((item) => item.kind === 'file' && item.supported_for_index)
    .map((item) => ({
      name: item.name,
      relativePath: item.relative_path,
      status: item.index_status || '',
      lastError: item.last_error || ''
    }))
