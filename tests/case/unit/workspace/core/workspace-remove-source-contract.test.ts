import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkspaceFileIndexRecord, WorkspaceSource } from '../../../../../src/shared/types'
import { StorageService } from '../../../../../src/main/services/storage/StorageService'

const NOW = 1_716_000_000_000

const WORKSPACE: WorkspaceSource = {
  id: 'settings-workspace-remove-contract',
  root_path: '/tmp/settings-workspace-remove-contract',
  created_at: NOW,
  updated_at: NOW
}

const FILE_RECORD: WorkspaceFileIndexRecord = {
  id: 'settings-workspace-remove-contract-file',
  workspace_id: WORKSPACE.id,
  relative_path: 'docs/brief.docx',
  absolute_path: `${WORKSPACE.root_path}/docs/brief.docx`,
  name: 'brief.docx',
  file_ext: 'docx',
  size: 128,
  mtime_ms: NOW,
  content_hash: 'fixture-hash',
  index_status: 'indexed',
  document_id: 'settings-workspace-remove-contract-doc',
  indexed_at: NOW,
  last_checked_at: NOW,
  created_at: NOW,
  updated_at: NOW
}

describe('workspace removal storage', () => {
  let tempDir = ''
  let storage: StorageService

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-workspace-remove-'))
    storage = new StorageService({
      sqlitePath: path.join(tempDir, 'app.sqlite'),
      vectorPath: path.join(tempDir, 'lancedb')
    })
    await storage.initialize()
  })

  afterEach(async () => {
    await storage.close()
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('removes the workspace and its file index records while keeping global web sources', async () => {
    await storage.workspace.saveWorkspace(WORKSPACE)
    await storage.workspace.replaceWorkspaceFileIndexRecords(WORKSPACE.id, [FILE_RECORD])
    await storage.webSource.saveWebSource({
      id: 'global-web',
      url: 'https://example.invalid/global',
      normalized_url: 'https://example.invalid/global',
      identity_kind: 'normalized_url',
      index_status: 'needs_index',
      created_at: NOW,
      updated_at: NOW
    })

    await storage.workspace.deleteWorkspace(WORKSPACE.id)

    const remainingWorkspaceIds = (await storage.workspace.listWorkspaces()).map((item) => item.id)
    const remainingFileRecordIds = (
      await storage.workspace.listWorkspaceFileIndexRecords(WORKSPACE.id)
    ).map((item) => item.id)
    const webSourceIds = (await storage.webSource.listWebSources()).map((item) => item.id)

    expect(webSourceIds).toContain('global-web')
    expect(remainingWorkspaceIds).not.toContain(WORKSPACE.id)
    expect(remainingFileRecordIds).toEqual([])
  })
})
