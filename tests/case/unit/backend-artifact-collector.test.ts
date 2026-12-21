import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AiRunEvent } from '../../../src/shared/types'
import {
  archiveBackendFileArtifact,
  collectBackendRunArtifacts
} from '../../harness/backend/artifactCollector'
import { resolveRunArtifactsDir, resolveRunLogDir } from '../../harness/backend/write-run-log'
import {
  checkOfficeWorkspace,
  officeReviewStatus,
  officeSdkErrors,
  snapshotOfficeWorkspace
} from '../../harness/backend/officeEvidence'

const createdDirs: string[] = []

describe('backend artifact collector', () => {
  afterEach(async () => {
    await Promise.all(
      createdDirs.map(async (dirPath) => {
        await fs.rm(dirPath, { recursive: true, force: true })
      })
    )
    createdDirs.length = 0
  })

  it('checks all sources and finds unique deliveries in nested workspace folders', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'office-evidence-'))
    createdDirs.push(root)
    const original = path.join(root, '合同.docx')
    const untouched = path.join(root, '记录.txt')
    const missing = path.join(root, '参考.pdf')
    const nested = path.join(root, '交付')
    await fs.mkdir(nested)
    for (const file of [original, untouched, missing]) await fs.writeFile(file, 'before')
    const before = await snapshotOfficeWorkspace(root)
    const inputs = new Map([['合同.docx', original]])
    const outputs = ['合同.docx', '分析.xlsx']
    const report = path.join(nested, '分析.xlsx')
    await fs.writeFile(original, 'edited')
    await fs.writeFile(report, 'result')
    const expected = checkOfficeWorkspace(
      before,
      await snapshotOfficeWorkspace(root),
      inputs,
      outputs
    )
    expect(expected.damaged).toEqual([])
    expect(expected.created).toEqual([report])
    expect(expected.targets.map((target) => target.file)).toEqual([original, report])
    await fs.rename(original, path.join(nested, '合同.docx'))
    await fs.copyFile(report, path.join(root, '分析.xlsx'))
    await fs.writeFile(untouched, 'wrong edit')
    await fs.rm(missing)
    const damaged = checkOfficeWorkspace(
      before,
      await snapshotOfficeWorkspace(root),
      inputs,
      outputs
    )
    expect(damaged.damaged.sort()).toEqual([untouched, missing].sort())
    expect(damaged.targets.map((target) => target.issue)).toEqual([
      'missing 合同.docx',
      'ambiguous 分析.xlsx'
    ])
  })

  it('requires the review to start and end at the actual versions of the turn', () => {
    const record = {
      operation: 'updated',
      status: 'applied',
      previewPath: 'review.xlsx',
      beforeChecksum: 'original',
      afterChecksum: 'delivered'
    } as const
    expect(officeReviewStatus('original', 'delivered', record)).toBe('matched')
    expect(
      officeReviewStatus('original', 'delivered', { ...record, beforeChecksum: 'partial' })
    ).toBe('baseline-mismatch')
    expect(officeReviewStatus('original', 'external', record)).toBe('changed')
    expect(officeReviewStatus('original', 'original')).toBe('unchanged')
    expect(officeReviewStatus(null, 'delivered')).toBe('untracked')
    expect(officeReviewStatus(null, 'delivered', record)).toBe('baseline-mismatch')
    expect(
      officeReviewStatus(null, 'delivered', {
        ...record,
        operation: 'created',
        beforeChecksum: undefined
      })
    ).toBe('matched')
  })

  it('records structured SDK failures even when a pipeline exits successfully', () => {
    const call = { runId: 'turn', toolCallId: 'call', toolName: 'terminal_run' }
    const data = {
      output: 'other text\n{"code":"SCRIPT_ERROR","message":"get failed"}\n',
      exitCode: 0
    }
    const events: AiRunEvent[] = [
      {
        ...call,
        type: 'tool_call_started',
        input: { command: 'ncurator-excel run a.js | head' },
        createdAt: 1
      },
      {
        ...call,
        type: 'tool_call_result',
        result: { toolName: call.toolName, ok: true, data },
        completedAt: 2
      }
    ]
    expect(officeSdkErrors(events)).toEqual([
      { toolCallId: 'call', code: 'SCRIPT_ERROR', message: 'get failed', exitCode: 0, masked: true }
    ])
    expect(officeSdkErrors(events.slice(1))).toEqual([])
  })

  it('keeps each version and display metadata after editing and reverting the same path', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-backend-artifacts-'))
    createdDirs.push(tempRoot)
    const previousCwd = process.cwd()
    process.chdir(tempRoot)

    try {
      const workspaceRoot = path.join(tempRoot, 'workspace')
      const runtimeEventsPath = path.join(tempRoot, 'runtime-events.jsonl')
      const artifactSourcePath = path.join(
        workspaceRoot,
        '输出',
        'draft-深度学习与图形学复习总结.docx'
      )
      await fs.mkdir(path.dirname(artifactSourcePath), { recursive: true })
      await fs.writeFile(artifactSourcePath, 'draft-bytes', 'utf8')

      const event = {
        type: 'file_artifact',
        runId: 'run-1',
        taskId: 'task-1',
        artifactId: 'artifact-123',
        capability: 'docx',
        path: artifactSourcePath,
        fileName: 'draft-深度学习与图形学复习总结.docx',
        operation: 'created',
        applyId: 'apply-123',
        createdAt: Date.now()
      } satisfies Extract<AiRunEvent, { type: 'file_artifact' }>
      const logTarget = {
        scope: 'temp/unit',
        caseId: 'backend-artifact-collector',
        runId: '20260428-120000-000'
      }
      const artifactsDir = resolveRunArtifactsDir(logTarget)
      const edited = { ...event, runId: 'run-2', artifactId: 'artifact-456', applyId: 'apply-456' }
      archiveBackendFileArtifact(event, workspaceRoot, artifactsDir)
      await fs.writeFile(artifactSourcePath, 'edited-bytes')
      archiveBackendFileArtifact(edited, workspaceRoot, artifactsDir)
      await fs.rm(artifactSourcePath)
      await fs.writeFile(
        runtimeEventsPath,
        [event, edited].map((item) => JSON.stringify(item)).join('\n')
      )

      const artifacts = await collectBackendRunArtifacts({
        ...logTarget,
        workspaceRoot,
        runtimeEventsPath
      })

      expect(artifacts).toHaveLength(2)
      expect(artifacts[0]).toMatchObject({
        id: 'artifact-123',
        kind: 'other',
        path: 'artifacts/file-artifacts/artifact-123.docx',
        fileName: 'draft-深度学习与图形学复习总结.docx',
        capability: 'docx'
      })
      expect(artifacts[0]?.path).not.toContain('深度学习')

      const logDir = resolveRunLogDir(logTarget)
      const copied = await fs.readFile(path.join(logDir, artifacts[0]!.path), 'utf8')
      expect(copied).toBe('draft-bytes')
      expect(await fs.readFile(path.join(logDir, artifacts[1]!.path), 'utf8')).toBe('edited-bytes')
    } finally {
      process.chdir(previousCwd)
    }
  })
})
