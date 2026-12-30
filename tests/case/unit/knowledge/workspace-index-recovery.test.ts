import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  WebSourceRecord,
  WorkspaceFileIndexRecord,
  WorkspaceIndexJobRecord,
  WorkspaceSource
} from '../../../../src/shared/types'
import { StorageService } from '../../../../src/main/services/storage/StorageService'
import {
  toFilePreparePreviousSnapshot,
  toWebPreparePreviousSnapshot,
  WorkspaceIndexPrepareController
} from '../../../../src/main/services/workspace/WorkspaceIndexPrepareController'

const NOW = 1_716_300_000_000
const WORKSPACE: WorkspaceSource = {
  id: 'workspace-index-cancel',
  root_path: '/tmp/workspace-index-cancel',
  created_at: NOW,
  updated_at: NOW
}

const createFileRecord = (
  id: string,
  status: WorkspaceFileIndexRecord['index_status'],
  lastError?: string
): WorkspaceFileIndexRecord => ({
  id,
  workspace_id: WORKSPACE.id,
  relative_path: `${id}.txt`,
  absolute_path: `${WORKSPACE.root_path}/${id}.txt`,
  name: `${id}.txt`,
  file_ext: '.txt',
  size: 32,
  mtime_ms: NOW,
  index_status: status,
  last_error: lastError,
  created_at: NOW,
  updated_at: NOW
})

const createWebSource = (
  id: string,
  status: WebSourceRecord['index_status'],
  lastError?: string
): WebSourceRecord => ({
  id,
  identity_kind: 'normalized_url',
  normalized_url: `https://example.com/${id}`,
  url: `https://example.com/${id}`,
  document_id: `${id}-doc`,
  index_status: status,
  last_error: lastError,
  created_at: NOW,
  updated_at: NOW
})

const createJob = (
  id: string,
  sourceKind: WorkspaceIndexJobRecord['source_kind']
): WorkspaceIndexJobRecord => ({
  id,
  workspace_id: WORKSPACE.id,
  source_kind: sourceKind,
  action: 'prepare',
  status: 'running',
  phase: sourceKind === 'web' ? 'crawl' : 'index',
  step_index: 1,
  step_total: sourceKind === 'web' ? 2 : 1,
  total_count: 1,
  processed_count: 0,
  failed_count: 0,
  target_ids: [],
  started_at: NOW,
  updated_at: NOW
})

describe('workspace index cancel and startup recovery', () => {
  let tempDir = ''
  let storage: StorageService

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-index-recovery-'))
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

  it('reverts unfinished entries to their pre-run state and keeps completed items', async () => {
    const controller = new WorkspaceIndexPrepareController({
      workspaceStore: storage.workspace,
      webSourceStore: storage.webSource
    })
    await storage.workspace.saveWorkspace(WORKSPACE)

    const indexed = createFileRecord('file-indexed', 'indexed')
    const current = createFileRecord('file-current', 'needs_index')
    const currentFailed = createFileRecord('file-current-failed', 'failed', 'previous-error')
    const pending = createFileRecord('file-pending', 'needs_index')
    const failed = createFileRecord('file-failed', 'failed', 'old-error')
    await storage.workspace.replaceWorkspaceFileIndexRecords(WORKSPACE.id, [
      indexed,
      current,
      currentFailed,
      pending,
      failed
    ])

    controller.beginSession('file')
    controller.rememberFilePrevious(indexed.id, toFilePreparePreviousSnapshot(indexed))
    controller.rememberFilePrevious(current.id, toFilePreparePreviousSnapshot(current))
    controller.rememberFilePrevious(
      currentFailed.id,
      toFilePreparePreviousSnapshot(currentFailed)
    )
    await storage.workspace.upsertWorkspaceFileIndexRecords([
      { ...current, index_status: 'indexing', updated_at: Date.now() },
      { ...currentFailed, index_status: 'indexing', last_error: undefined, updated_at: Date.now() }
    ])
    controller.requestCancel('file')
    expect(await controller.revertUnfinishedFiles()).toBe(2)
    expect(controller.isCancelled('file') && controller.getSignal('file').aborted).toBe(true)

    const byId = Object.fromEntries(
      (await storage.workspace.listWorkspaceFileIndexRecords(WORKSPACE.id)).map((record) => [
        record.id,
        record
      ])
    )
    expect(byId['file-indexed'].index_status).toBe('indexed')
    expect(byId['file-current'].index_status).toBe('needs_index')
    expect(byId['file-current-failed']).toMatchObject({
      index_status: 'failed',
      last_error: 'previous-error'
    })
    expect(byId['file-pending'].index_status).toBe('needs_index')
    expect(byId['file-failed']).toMatchObject({
      index_status: 'failed',
      last_error: 'old-error'
    })

    const crawling = createWebSource('web-crawling', 'crawling')
    const indexing = createWebSource('web-indexing', 'indexing')
    const webIndexed = createWebSource('web-indexed', 'indexed')
    await storage.webSource.saveWebSource(crawling)
    await storage.webSource.saveWebSource(indexing)
    await storage.webSource.saveWebSource(webIndexed)
    controller.beginSession('web')
    controller.rememberWebPrevious(
      crawling.id,
      toWebPreparePreviousSnapshot({ index_status: 'needs_index' })
    )
    controller.rememberWebPrevious(
      indexing.id,
      toWebPreparePreviousSnapshot({ index_status: 'index_failed', last_error: 'index boom' })
    )
    controller.rememberWebPrevious(
      webIndexed.id,
      toWebPreparePreviousSnapshot({ index_status: 'needs_index' })
    )
    controller.requestCancel('web')
    expect(await controller.revertUnfinishedWebSources()).toBe(2)

    const webById = Object.fromEntries(
      (await storage.webSource.listWebSources()).map((source) => [source.id, source])
    )
    expect(webById['web-crawling'].index_status).toBe('needs_index')
    expect(webById['web-indexing']).toMatchObject({
      index_status: 'index_failed',
      last_error: 'index boom'
    })
    expect(webById['web-indexed'].index_status).toBe('indexed')
  })

  it('fails running jobs and interrupted entries on startup recovery', async () => {
    await storage.workspace.saveWorkspace(WORKSPACE)
    await storage.workspace.replaceWorkspaceFileIndexRecords(WORKSPACE.id, [
      {
        ...createFileRecord('interrupted-file-record', 'indexing'),
        relative_path: 'docs/interrupted.docx',
        name: 'interrupted.docx',
        file_ext: 'docx',
        document_id: 'interrupted-file-doc'
      }
    ])
    await storage.webSource.saveWebSource(createWebSource('crawling-web', 'crawling'))
    await storage.webSource.saveWebSource(createWebSource('indexing-web', 'indexing'))
    await storage.workspaceIndexJob.saveJob(createJob('file-running-job', 'file'))
    await storage.workspaceIndexJob.saveJob(createJob('web-running-job', 'web'))

    await storage.failInterruptedWorkspaceIndexJobs('程序关闭导致索引中断')

    const fileRecords = await storage.workspace.listWorkspaceFileIndexRecords(WORKSPACE.id)
    const webSources = await storage.webSource.listWebSources()
    expect(await storage.workspaceIndexJob.listRunningJobs()).toHaveLength(0)
    expect((await storage.workspaceIndexJob.getJobById('file-running-job'))?.status).toBe('failed')
    expect((await storage.workspaceIndexJob.getJobById('web-running-job'))?.status).toBe('failed')
    expect(fileRecords.map((record) => record.index_status)).toEqual(['failed'])
    expect(fileRecords[0].last_error).toBe('程序关闭导致索引中断')
    expect(webSources.map((source) => source.index_status)).toEqual(['crawl_failed', 'index_failed'])
  })
})
