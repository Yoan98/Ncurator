import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkspaceFileIndexRecord, WorkspaceSource } from '../../../../src/shared/types'
import { StorageService } from '../../../../src/main/services/storage/StorageService'
import { WorkspaceSourceService } from '../../../../src/main/services/workspace/WorkspaceSourceService'

const NOW = 1_716_400_000_000
const WORKSPACE: WorkspaceSource = {
  id: 'workspace-scan-rules',
  root_path: '/tmp/workspace-scan-rules',
  created_at: NOW,
  updated_at: NOW
}

const ignoredPaths = [
  '.private/notes.md',
  'node_modules/guide.md',
  'bower_components/guide.md',
  '__pycache__/guide.md',
  '__pypackages__/guide.md',
  'venv/guide.md',
  'coverage/guide.md',
  'htmlcov/guide.md',
  'playwright-report/guide.md',
  '__MACOSX/guide.md',
  'visible/deep/node_modules/guide.md',
  'python-env/deep/guide.md'
]
const keptPaths = [
  'node_modules_backup/guide.md',
  'build/report.txt',
  'dist/report.txt',
  'out/report.txt',
  'target/report.txt',
  'vendor/guide.md',
  'bin/guide.md',
  'obj/guide.md',
  'coverage.txt',
  '~$notes.txt',
  'ordinary-env/guide.md'
]

describe('workspace scan rules', () => {
  let tempDir = ''
  let rootPath = ''
  let storage: StorageService

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-scan-rules-'))
    rootPath = path.join(tempDir, 'workspace')
    await fs.mkdir(path.join(rootPath, '.git'), { recursive: true })
    await fs.mkdir(path.join(rootPath, 'node_modules'), { recursive: true })
    await fs.mkdir(path.join(rootPath, 'visible', 'deep'), { recursive: true })
    await fs.mkdir(path.join(rootPath, '工作', '.drafts'), { recursive: true })
    await fs.writeFile(path.join(rootPath, '.env'), 'SECRET=hidden\n')
    await fs.writeFile(path.join(rootPath, '.git', 'config'), '[core]\n')
    await fs.writeFile(path.join(rootPath, 'node_modules', 'noise.js'), 'noise\n')
    await fs.writeFile(path.join(rootPath, 'visible', 'deep', 'leaf.txt'), 'leaf\n')
    await fs.writeFile(path.join(rootPath, '工作', '.drafts', 'hidden.md'), 'hidden\n')
    for (const relativePath of [...ignoredPaths, ...keptPaths]) {
      const absolutePath = path.join(rootPath, relativePath)
      await fs.mkdir(path.dirname(absolutePath), { recursive: true })
      await fs.writeFile(absolutePath, 'workspace blacklist contract\n')
    }
    await fs.writeFile(path.join(rootPath, 'python-env', 'pyvenv.cfg'), 'home = python\n')
    await fs.mkdir(path.join(rootPath, 'ordinary-env', 'pyvenv.cfg'))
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

  it('scans the tree with progress, filters hidden and blacklisted paths, and derives summaries', async () => {
    const source = new WorkspaceSourceService()
    const scanProgress: Array<{ scannedEntryCount: number; supportedFileCount: number }> = []
    const diffProgress: Array<{ processedCount: number; totalCount: number }> = []
    const scanResult = await source.scanWorkspaceTree({
      workspaceId: WORKSPACE.id,
      rootPath,
      now: NOW,
      onProgress: (progress) => scanProgress.push({ ...progress })
    })
    const scannedPaths = scanResult.entries.map((entry) => entry.relative_path)
    const fileEntries = scanResult.entries.filter(
      (entry) => entry.kind === 'file' && entry.supported_for_index
    )
    const records = fileEntries.map((entry) =>
      source.buildWorkspaceFileIndexRecord({
        workspaceId: scanResult.workspace.id,
        entry,
        now: NOW
      })
    )
    const indexedPaths = records.map((record) => record.relative_path)

    expect(scanProgress.length).toBeGreaterThan(0)
    expect(scanProgress.at(-1)?.scannedEntryCount).toBe(scannedPaths.length)
    expect(scanProgress.at(-1)?.supportedFileCount).toBe(indexedPaths.length)

    const hiddenDiff = await source.diffWorkspaceTreeAgainstIndex({
      entries: scanResult.entries,
      records: [
        ...ignoredPaths.map<WorkspaceFileIndexRecord>((relativePath, index) => ({
          id: `ignored-record-${index}`,
          workspace_id: WORKSPACE.id,
          relative_path: relativePath,
          absolute_path: path.join(rootPath, relativePath),
          name: path.basename(relativePath),
          file_ext: 'md',
          index_status: 'indexed',
          document_id: `ignored-document-${index}`,
          created_at: NOW,
          updated_at: NOW
        })),
        {
          id: 'hidden-env-record',
          workspace_id: WORKSPACE.id,
          relative_path: '.env',
          absolute_path: path.join(rootPath, '.env'),
          name: '.env',
          file_ext: 'env',
          size: 14,
          mtime_ms: NOW,
          index_status: 'indexed',
          document_id: 'hidden-env-doc',
          indexed_at: NOW,
          last_checked_at: NOW,
          created_at: NOW,
          updated_at: NOW
        }
      ],
      onProgress: (progress) => diffProgress.push(progress)
    })
    const removedPaths = hiddenDiff.removed.map((record) => record.relative_path)
    expect(diffProgress.length).toBeGreaterThan(0)
    expect(diffProgress.at(-1)).toMatchObject({
      processedCount: indexedPaths.length,
      totalCount: indexedPaths.length
    })

    expect(scannedPaths).not.toContain('.env')
    expect(scannedPaths).not.toContain('.git/config')
    expect(scannedPaths).not.toContain('node_modules/noise.js')
    expect(scannedPaths.some((item) => item.includes('.drafts'))).toBe(false)
    for (const ignored of ignoredPaths) {
      expect(scannedPaths).not.toContain(ignored)
      expect(indexedPaths).not.toContain(ignored)
      expect(removedPaths).toContain(ignored)
    }
    for (const kept of keptPaths) expect(indexedPaths).toContain(kept)
    expect(removedPaths).toContain('.env')

    const rootDirectory = await source.listDirectory({
      workspaceId: scanResult.workspace.id,
      rootPath
    })
    const rootPaths = rootDirectory.map((entry) => entry.relative_path)
    expect(rootPaths).toContain('工作')
    expect(rootPaths.some((item) => item.startsWith('.'))).toBe(false)
    expect(rootPaths).not.toContain('node_modules')
    expect(rootPaths).not.toContain('python-env')
    const nested = await source.listDirectory({
      workspaceId: scanResult.workspace.id,
      rootPath,
      relativePath: '工作'
    })
    expect(nested.some((entry) => entry.relative_path.includes('.drafts'))).toBe(false)
    const visible = await source.listDirectory({
      workspaceId: scanResult.workspace.id,
      rootPath,
      relativePath: 'visible'
    })
    expect(visible.map((entry) => entry.relative_path)).toContain('visible/deep')
    expect(visible.map((entry) => entry.relative_path)).not.toContain('visible/deep/leaf.txt')
    const deep = await source.listDirectory({
      workspaceId: scanResult.workspace.id,
      rootPath,
      relativePath: 'visible/deep'
    })
    expect(deep.map((entry) => entry.relative_path)).toContain('visible/deep/leaf.txt')
    const modules = await source.listDirectory({
      workspaceId: scanResult.workspace.id,
      rootPath,
      relativePath: 'node_modules'
    })
    expect(modules).toHaveLength(0)

    await storage.workspace.saveWorkspace(scanResult.workspace)
    await storage.workspace.replaceWorkspaceFileIndexRecords(scanResult.workspace.id, records)
    const savedWorkspace = await storage.workspace.getWorkspaceById(scanResult.workspace.id)
    const summary = await storage.workspace.getWorkspaceFileSummary(scanResult.workspace.id)
    expect(savedWorkspace?.root_path).toBeTruthy()
    expect(summary.file_count).toBe(indexedPaths.length)

    await fs.rm(path.join(rootPath, 'python-env', 'pyvenv.cfg'))
    const afterMarkerRemoval = await source.listDirectory({
      workspaceId: scanResult.workspace.id,
      rootPath
    })
    expect(afterMarkerRemoval.map((entry) => entry.relative_path)).toContain('python-env')
  })
})
