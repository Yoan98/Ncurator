import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DocumentRecord, WorkspaceFileIndexRecord } from '../../../../src/shared/types'
import { StorageService } from '../../../../src/main/services/storage/StorageService'
import { WorkspaceSourceService } from '../../../../src/main/services/workspace/WorkspaceSourceService'
import { pruneBlacklistedWorkspaceFiles } from '../../../../src/main/services/workspace/workspaceEntryBlacklist'
import {
  listReferenceItemsPage,
  type ReferenceListDeps
} from '../../../../src/main/services/sourceScope/referenceList'

const NOW = 1_716_400_000_000
const DIMENSION = 768
const vector = Float32Array.from({ length: DIMENSION }, (_, index) => (index === 0 ? 1 : 0))

const ignoredPaths = ['node_modules/guide.md', '.private/notes.md', 'python-env/guide.md']
const keptPaths = ['node_modules_backup/guide.md', 'visible/leaf.txt']

describe('workspace blacklist exclusion and cleanup', () => {
  let tempDir = ''
  let rootPath = ''
  let storage: StorageService
  let source: WorkspaceSourceService
  let workspaceId = ''

  beforeEach(async () => {
    tempDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-blacklist-exclusion-')))
    rootPath = path.join(tempDir, 'workspace')
    for (const relativePath of [...ignoredPaths, ...keptPaths]) {
      const absolutePath = path.join(rootPath, relativePath)
      await fs.mkdir(path.dirname(absolutePath), { recursive: true })
      await fs.writeFile(absolutePath, 'kept source file\n', 'utf8')
    }
    await fs.writeFile(path.join(rootPath, 'python-env', 'pyvenv.cfg'), 'home = python\n')
    await fs.mkdir(path.join(rootPath, 'visible'), { recursive: true })
    storage = new StorageService({
      sqlitePath: path.join(tempDir, 'app.sqlite'),
      vectorPath: path.join(tempDir, 'lancedb')
    })
    await storage.initialize()
    source = new WorkspaceSourceService()
    const scanned = await source.scanWorkspaceTree({
      workspaceId: 'blacklist-exclusion',
      rootPath,
      now: NOW
    })
    workspaceId = scanned.workspace.id
    await storage.workspace.saveWorkspace(scanned.workspace)
  })

  afterEach(async () => {
    await storage.close()
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true })
  })

  const seedLegacyDocuments = async (): Promise<string[]> => {
    const records: WorkspaceFileIndexRecord[] = []
    const documents: DocumentRecord[] = []
    for (const [index, relativePath] of ignoredPaths.entries()) {
      const absolutePath = path.join(rootPath, relativePath)
      const documentId = `legacy-document-${index}`
      const document: DocumentRecord = {
        id: documentId,
        name: path.basename(relativePath),
        source_type: 'file',
        workspace_id: workspaceId,
        file_path: absolutePath,
        import_status: 2,
        active_generation_id: 'legacy-generation',
        created_at: NOW
      }
      documents.push(document)
      records.push({
        id: `legacy-record-${index}`,
        workspace_id: workspaceId,
        relative_path: relativePath,
        absolute_path: absolutePath,
        name: document.name,
        file_ext: path.extname(relativePath).slice(1),
        index_status: 'indexed',
        document_id: documentId,
        created_at: NOW,
        updated_at: NOW
      })
    }
    for (const document of documents) await storage.documents.addDocument(document)
    await storage.documents.addChunks({
      chunks: documents.map((document) => ({
        id: `${document.id}-chunk`,
        document_id: document.id,
        document_name: document.name,
        workspace_id: workspaceId,
        source_type: 'file' as const,
        text: 'blacklistlegacycontent',
        metadata: { page: 1 }
      })),
      vectors: documents.map(() => vector),
      generationId: 'legacy-generation'
    })
    await storage.workspace.replaceWorkspaceFileIndexRecords(workspaceId, records)
    return documents.map((document) => document.id)
  }

  it('excludes legacy blacklisted files from search and lists before any manual cleanup', async () => {
    const documentIds = await seedLegacyDocuments()
    await storage.close()
    await storage.initialize()

    expect(await storage.documents.ftsSearch('blacklistlegacycontent')).toEqual([])
    expect(
      await storage.documents.listDocuments({ page: 1, pageSize: 20, documentIds })
    ).toEqual({ items: [], total: 0 })
    expect(await storage.documents.countChunksByDocumentIds(documentIds)).toBe(
      documentIds.length
    )
  })

  it('prunes blacklisted records, documents and vectors while keeping source files, and repeats cleanly', async () => {
    const documentIds = await seedLegacyDocuments()
    const cleanup = {
      workspaceId,
      workspaceStore: storage.workspace,
      documentsStore: storage.documents
    }

    await pruneBlacklistedWorkspaceFiles(cleanup)
    await pruneBlacklistedWorkspaceFiles(cleanup)

    expect(await storage.documents.listDocumentsBySourceType('file', workspaceId)).toEqual([])
    expect(await storage.documents.countChunksByDocumentIds(documentIds)).toBe(0)
    expect(await storage.documents.ftsSearch('blacklistlegacycontent')).toEqual([])
    expect(
      await storage.workspace.listWorkspaceFileIndexRecords(workspaceId)
    ).toEqual([])
    for (const relativePath of ignoredPaths) {
      expect(await fs.readFile(path.join(rootPath, relativePath), 'utf8')).toBe(
        'kept source file\n'
      )
    }
  })

  it('excludes blacklisted roots, directories and files from reference candidates and keyword search', async () => {
    const referenceDeps: ReferenceListDeps = {
      listWorkspaces: () => storage.workspace.listWorkspaces(),
      listWorkspaceFileIndexRecords: (id) => storage.workspace.listWorkspaceFileIndexRecords(id),
      listDirectory: (input) => source.listDirectory(input),
      listWebSources: async () => [],
      normalizeWorkspaceRoot: (root) => source.normalizeWorkspaceRoot(root)
    }
    for (const ignoredRoot of ['node_modules', 'python-env', '.private']) {
      await storage.workspace.saveWorkspace({
        id: `ignored-root-${ignoredRoot}`,
        root_path: path.join(rootPath, ignoredRoot),
        created_at: NOW,
        updated_at: NOW
      })
    }

    const referencePaths: string[] = []
    let offset = 0
    for (;;) {
      const page = await listReferenceItemsPage(referenceDeps, { offset }, null)
      referencePaths.push(
        ...page.items.filter((item) => item.kind !== 'web').map((item) => item.relativePath)
      )
      if (!page.hasMore) break
      offset += page.items.length
    }
    const markerSearch = await listReferenceItemsPage(
      referenceDeps,
      { query: 'python-env' },
      null
    )

    expect(referencePaths.filter((item) => item === '').length).toBe(1)
    for (const ignored of ignoredPaths) expect(referencePaths).not.toContain(ignored)
    for (const ignoredRoot of ['node_modules', 'python-env', '.private']) {
      expect(referencePaths).not.toContain(ignoredRoot)
    }
    expect(referencePaths).toContain('node_modules_backup/guide.md')
    expect(referencePaths).toContain('visible/leaf.txt')
    expect(markerSearch.total).toBe(0)
  })
})
