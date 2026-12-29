import type { Page } from 'playwright'
import { importSelectors } from '../../../../../../src/renderer/src/testing/selectors'
import { waitForFileIndexJobIdle } from '../../../../../harness/e2e/settings'
import type { WorkspaceIndexJobRecord, WorkspaceTreeListResponse } from '../../../../../../src/shared/types'
import { copyE2EWorkspaceFixture } from '../../../../../harness/e2e/workspaceFixture'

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

// 先订阅再点击，避免短任务在第一次查询前结束，或把上次的空闲状态当成这次完成。
export const runFileIndex = async (
  page: Page,
  workspaceId: string,
  action: WorkspaceIndexJobRecord['action']
) => {
  const selector = action === 'prepare'
    ? importSelectors.workspaceQuickPrepareButton
    : importSelectors.workspaceQuickScanButton
  const finished = page.evaluate(
    ({ id, action }) =>
      new Promise<WorkspaceIndexJobRecord>((resolve, reject) => {
        const timer = setTimeout(() => {
          unsubscribe()
          reject(new Error('未收到文件索引任务终态 ' + action))
        }, 120_000)
        const unsubscribe = window.api.onWorkspaceIndexJobProgress((job) => {
          if (
            job.workspace_id !== id || job.source_kind !== 'file' ||
            job.action !== action || job.status === 'running'
          ) return
          clearTimeout(timer)
          unsubscribe()
          resolve(job)
        })
      }),
    { id: workspaceId, action }
  )
  const [job] = await Promise.all([
    finished,
    page.evaluate(() => true).then(() => page.getByTestId(selector).click())
  ])
  const { tree } = await waitForFileIndexJobIdle(page, workspaceId)
  return {
    job: {
      id: job.id,
      status: job.status,
      total: job.total_count,
      processed: job.processed_count,
      failed: job.failed_count
    },
    tree
  }
}
