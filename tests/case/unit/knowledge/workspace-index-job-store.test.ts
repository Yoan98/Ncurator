import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkspaceIndexJobRecord } from '../../../../src/shared/types'
import { StorageService } from '../../../../src/main/services/storage/StorageService'

const NOW = 1_716_200_000_000

const createJob = (input: {
  id: string
  sourceKind: WorkspaceIndexJobRecord['source_kind']
  status?: WorkspaceIndexJobRecord['status']
  startedAt?: number
}): WorkspaceIndexJobRecord => ({
  id: input.id,
  workspace_id: 'workspace-index-job-store-contract',
  source_kind: input.sourceKind,
  action: 'prepare',
  status: input.status || 'running',
  phase: input.sourceKind === 'web' ? 'crawl' : 'index',
  step_index: 1,
  step_total: input.sourceKind === 'web' ? 2 : 1,
  total_count: 3,
  processed_count: 0,
  failed_count: 0,
  target_ids: ['target-a', 'target-b', 'target-c'],
  message: 'running',
  started_at: input.startedAt || NOW,
  updated_at: input.startedAt || NOW
})

describe('workspace index job store', () => {
  let tempDir = ''
  let storage: StorageService

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-index-job-'))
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

  it.each(['file', 'web'] as const)(
    'blocks knowledge search only while a %s prepare job runs, and ends with the job',
    async (sourceKind) => {
      const jobs = storage.workspaceIndexJob
      await jobs.failRunningJobs('reset')
      expect(await jobs.hasRunningPrepareJob()).toBe(false)
      for (const action of ['scan', 'prepare'] as const) {
        for (const status of ['running', 'succeeded', 'failed', 'cancelled'] as const) {
          await jobs.failRunningJobs('reset')
          const job = createJob({
            id: `gate-${sourceKind}-${action}-${status}`,
            sourceKind,
            status,
            startedAt: NOW
          })
          await jobs.saveJob({ ...job, action })
          expect(await jobs.hasRunningPrepareJob(), [sourceKind, action, status].join('/')).toBe(
            action === 'prepare' && status === 'running'
          )
        }
      }
    }
  )

  it('tracks the active job, persists progress, fails running jobs and ignores late updates', async () => {
    const jobs = storage.workspaceIndexJob
    const olderJob = createJob({ id: 'older-running-file-job', sourceKind: 'file', startedAt: NOW })
    const newerJob = createJob({
      id: 'newer-running-file-job',
      sourceKind: 'file',
      startedAt: NOW + 1
    })
    const webJob = createJob({ id: 'running-web-job', sourceKind: 'web', startedAt: NOW + 2 })
    await jobs.saveJob(olderJob)
    await jobs.saveJob(newerJob)
    await jobs.saveJob(webJob)

    await jobs.updateJob(newerJob.id, {
      phase: 'index',
      step_index: 1,
      processed_count: 2,
      failed_count: 1,
      message: '已处理 2/3',
      updated_at: NOW + 3
    })

    expect((await jobs.getActiveJob(olderJob.workspace_id, 'file'))?.id).toBe(
      'newer-running-file-job'
    )
    const updatedFileJob = await jobs.getJobById(newerJob.id)
    expect(updatedFileJob).toMatchObject({
      processed_count: 2,
      failed_count: 1,
      message: '已处理 2/3'
    })
    expect(await jobs.hasRunningPrepareJob()).toBe(true)

    expect(await jobs.failRunningJobs('程序关闭导致索引中断', NOW + 4)).toBe(3)
    expect(await jobs.listRunningJobs()).toHaveLength(0)
    expect(await jobs.hasRunningPrepareJob()).toBe(false)
    expect((await jobs.getJobById(webJob.id))?.last_error).toBe('程序关闭导致索引中断')

    const cancelledJob = createJob({
      id: 'cancelled-file-job',
      sourceKind: 'file',
      status: 'cancelled',
      startedAt: NOW + 5
    })
    await jobs.saveJob(cancelledJob)
    expect(await jobs.getActiveJob(cancelledJob.workspace_id, 'file')).toBeNull()
    expect(await jobs.hasRunningPrepareJob()).toBe(false)
    expect((await jobs.getJobById(cancelledJob.id))?.status).toBe('cancelled')

    const succeededJob = createJob({
      id: 'succeeded-file-job',
      sourceKind: 'file',
      startedAt: NOW + 6
    })
    await jobs.saveJob(succeededJob)
    await jobs.updateJob(succeededJob.id, {
      status: 'succeeded',
      phase: 'complete',
      processed_count: 3,
      message: 'completed',
      updated_at: NOW + 7,
      finished_at: NOW + 7
    })
    for (const id of [newerJob.id, cancelledJob.id, succeededJob.id]) {
      const before = await jobs.getJobById(id)
      if (!before) throw new Error(`terminal job not found: ${id}`)
      await jobs.updateJob(id, {
        phase: 'index',
        processed_count: 0,
        message: 'late progress',
        updated_at: NOW + 8
      })
      for (const status of ['running', 'succeeded', 'failed', 'cancelled'] as const) {
        await jobs.updateJob(id, {
          status,
          phase: 'complete',
          processed_count: 3,
          failed_count: 3,
          message: 'late completion',
          last_error: 'late diagnostic',
          updated_at: NOW + 9,
          finished_at: NOW + 9
        })
      }
      expect(await jobs.getJobById(id)).toEqual(before)
    }
  })
})
