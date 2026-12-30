import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { IngestionService, isSupportedLocalFilePath } from '../../../../src/main/services/ingestion/loader'
import { handleWorkspacePrepareWorkerRequest } from '../../../../src/main/services/workspace/worker/workspacePrepareWorker'
import {
  buildWorkspaceKnowledgeSplitSnapshot,
  computeWorkspaceFileContentHash
} from '../../../../src/main/services/workspace/utils/knowledge'

const WORKSPACE_FIXTURES = path.resolve('tests/fixtures/workspace')

describe('workspace prepare worker', () => {
  let rootPath = ''

  afterEach(async () => {
    if (rootPath) await fs.rm(rootPath, { recursive: true, force: true })
  })

  const prepare = (requestId: string, payload: { filePath: string; cachedSplit?: unknown }) =>
    handleWorkspacePrepareWorkerRequest({
      requestId,
      action: 'prepare_source',
      payload
    } as Parameters<typeof handleWorkspacePrepareWorkerRequest>[0])

  it('accepts text and office documents but rejects unrelated scripts', () => {
    expect(isSupportedLocalFilePath(path.join(WORKSPACE_FIXTURES, 'indexed-notes.md'))).toBe(true)
    expect(isSupportedLocalFilePath(path.join(WORKSPACE_FIXTURES, 'notes.markdown'))).toBe(true)
    expect(isSupportedLocalFilePath(path.join(WORKSPACE_FIXTURES, 'indexed-notes.txt'))).toBe(true)
    expect(isSupportedLocalFilePath(path.join(WORKSPACE_FIXTURES, 'legacy.doc'))).toBe(true)
    expect(isSupportedLocalFilePath(path.join(WORKSPACE_FIXTURES, '销售额统计表.xlsx'))).toBe(true)
    expect(isSupportedLocalFilePath(path.join(WORKSPACE_FIXTURES, 'unsupported.js'))).toBe(false)
  })

  it('reads markdown and plain text into searchable chunks with a filename anchor', async () => {
    rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-prepare-worker-'))
    const markdown = path.join(rootPath, 'indexed-notes.md')
    await fs.writeFile(
      markdown,
      '# Indexed notes\n\nUnique markdown marker: cedar-md-index-118.\n',
      'utf8'
    )
    const text = path.join(rootPath, 'indexed-notes.txt')
    await fs.writeFile(text, 'Unique text marker: cedar-txt-index-219.\nSecond line.\n', 'utf8')

    const markdownResult = await prepare('worker-markdown', { filePath: markdown })
    expect(markdownResult.ok).toBe(true)
    expect(markdownResult.payload?.fileExt).toBe('.md')
    const markdownChunks = markdownResult.payload?.splitSnapshot.chunks ?? []
    expect(markdownChunks[0]?.text).toBe('indexed-notes.md')
    expect(markdownChunks.some((chunk) => chunk.text.includes('cedar-md-index-118'))).toBe(true)

    const textResult = await prepare('worker-text', { filePath: text })
    expect(textResult.ok).toBe(true)
    const textChunks = textResult.payload?.splitSnapshot.chunks ?? []
    expect(textChunks[0]?.text).toBe('indexed-notes.txt')
    expect(textChunks.some((chunk) => chunk.text.includes('cedar-txt-index-219'))).toBe(true)
  })

  it('keeps only the filename anchor for an empty text file', async () => {
    rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-prepare-worker-'))
    const emptyText = path.join(rootPath, 'empty-notes.txt')
    await fs.writeFile(emptyText, ' \n\t', 'utf8')

    const result = await prepare('worker-empty-text', { filePath: emptyText })
    expect(result.ok).toBe(true)
    expect(result.payload?.splitSnapshot.chunks).toEqual([
      { text: 'empty-notes.txt', page: 1 }
    ])
  })

  it('indexes spreadsheets by metadata only and keeps legacy word text searchable', async () => {
    const spreadsheet = path.join(WORKSPACE_FIXTURES, '销售额统计表.xlsx')
    const spreadsheetResult = await prepare('worker-xlsx', { filePath: spreadsheet })
    expect(spreadsheetResult.ok).toBe(true)
    const spreadsheetText = (spreadsheetResult.payload?.splitSnapshot.chunks ?? [])
      .map((chunk) => chunk.text)
      .join('\n')
    expect(spreadsheetText).toContain('销售额统计表.xlsx')
    expect(spreadsheetText).toContain('2026年度销售汇总')
    expect(spreadsheetText).toContain('客户明细')
    expect(spreadsheetText).not.toContain('cedar-xlsx-cell-secret')

    const legacyDoc = path.join(
      WORKSPACE_FIXTURES,
      '长江干线（江苏段）大型船舶通航安全风险分级管控办法（初稿）.doc'
    )
    const legacyResult = await prepare('worker-legacy-doc', { filePath: legacyDoc })
    expect(legacyResult.ok).toBe(true)
    expect(legacyResult.payload?.fileExt).toBe('.doc')
    expect(
      (legacyResult.payload?.splitSnapshot.chunks ?? []).some((chunk) =>
        chunk.text.includes('通航安全风险')
      )
    ).toBe(true)
  })

  it('returns the shared PDF fixture through the supported loader in the same split shape', async () => {
    const pdfPath = path.join(WORKSPACE_FIXTURES, '学习笔记', '深度学习.pdf')
    const contentHash = await computeWorkspaceFileContentHash(pdfPath)
    const expected = await buildWorkspaceKnowledgeSplitSnapshot({
      ingestionService: IngestionService.getInstance(),
      filePath: pdfPath,
      contentHash,
      fileExt: '.pdf'
    })

    const result = await prepare('worker-pdf', {
      filePath: pdfPath,
      cachedSplit: expected
    })

    expect(result.ok).toBe(true)
    expect(result.payload?.fileExt).toBe('.pdf')
    expect(result.payload?.contentHash).toBe(contentHash)
    expect(JSON.stringify(result.payload?.splitSnapshot)).toBe(JSON.stringify(expected))
    expect((result.payload?.splitSnapshot.chunks.length ?? 0) > 1).toBe(true)
    expect(
      result.payload?.splitSnapshot.chunks.some((chunk) => chunk.text.includes('深度学习'))
    ).toBe(true)
  })

  it('reuses a matching cached split and reports unsupported files as a file-level failure', async () => {
    rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-prepare-worker-'))
    const filePath = path.join(rootPath, 'cached.txt')
    await fs.writeFile(filePath, 'content', 'utf8')
    const contentHash = await computeWorkspaceFileContentHash(filePath)
    const cachedSplit = {
      contentHash,
      fileExt: '.txt',
      chunks: [{ text: 'cached chunk', page: 1 }]
    }
    const cached = await prepare('worker-cached', { filePath, cachedSplit })
    expect(cached.ok).toBe(true)
    expect(cached.payload?.splitSnapshot).toEqual(cachedSplit)

    const mismatch = await prepare('worker-cached-mismatch', {
      filePath,
      cachedSplit: { ...cachedSplit, contentHash: 'different' }
    })
    expect(mismatch.payload?.splitSnapshot).not.toEqual(cachedSplit)

    const failure = await prepare('worker-unsupported', {
      filePath: path.join(rootPath, 'unsupported.js')
    })
    expect(failure.ok).toBe(false)
    expect(failure.error).toContain('Unsupported file type')
  })
})
