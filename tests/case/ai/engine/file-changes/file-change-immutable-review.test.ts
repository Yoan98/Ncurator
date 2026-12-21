import { getUserDataPath } from '../../../../../src/main/utils/userDataPath'
import { terminalToolFamily } from '../../../../../src/main/services/ai/human/tools/terminal'
import { terminalSessionManager } from '../../../../../src/main/services/ai/human/tools/terminal/TerminalSessionManager'
import { createHumanRuntimeCache } from '../../../../../src/main/services/ai/human/node/utils/runtimeCache'
import type { BackendTestRuntime } from '../../../../harness/backend/test-types'
import { runDocumentScript } from '../../../../harness/backend/documentRuntime'
import { officeReviewIndexSchema } from '../../../../../src/shared/fileReview'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { describe, it, expect } from 'vitest'
import {
  createTextFileToolHarness,
  writeTestDocxFile
} from '../../../../harness/backend/aiToolHarness'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'
import type { PptDiffManifest } from '../../../../../src/main/services/ai/fileChanges/ppt/types'
import type { TextFileDiffArtifact } from '../../../../../src/shared/types'

const hash = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex')
// Start the second script from the same live PTY while the first still owns
// a writer. Both publish after the terminal has switched to the new task.
async function verifyTerminalOwners(runtime: BackendTestRuntime) {
  const turn = (id: string) => {
    const ctx = runtime.createAiRunContext({
      runId: runtime.runId + id,
      executionPermission: 'full_access'
    })
    const tools = terminalToolFamily.buildTools({
      ctx,
      cache: createHumanRuntimeCache(),
      runId: ctx.runId,
      partnerId: ctx.partnerId,
      taskId: runtime.taskId
    })
    return {
      ctx,
      invoke: (name: string, args: object) => tools.find((tool) => tool.name === name)!.invoke(args)
    }
  }
  const first = turn('-one')
  const second = turn('-two')
  const root = runtime.workspaceRoot
  const create = (id: string) => `
    import { Document } from '@ncurator/word'
    const doc = Document.create()
    doc.addParagraph('${id}')
    await doc.saveAs('${id}.docx')
  `
  await fs.writeFile(path.join(root, 'two.mjs'), create('two'))
  await fs.writeFile(
    path.join(root, 'one.mjs'),
    `
    import { execSync } from 'node:child_process'
    import { once } from 'node:events'
    import { writeFileSync } from 'node:fs'
    writeFileSync('waiting', '')
    await once(process.stdin, 'data')
    process.stdin.pause()
    execSync('ncurator-word run two.mjs')
    ${create('one')}
  `
  )
  try {
    const launch = (await first.invoke('terminal_run', {
      workdir: root,
      command: 'ncurator-word run one.mjs',
      tty: true,
      maxWaitSeconds: 1
    })) as { terminalId: string; status: string; output: string }
    expect(launch.status, launch.output).toBe('running')
    await expect
      .poll(
        () =>
          fs.access(path.join(root, 'waiting')).then(
            () => true,
            () => false
          ),
        { timeout: 15000 }
      )
      .toBe(true)
    first.ctx.documentScope.seal()
    const result = (await second.invoke('terminal_write_stdin', {
      terminalId: launch.terminalId,
      chars: 'next\r',
      maxWaitSeconds: 20
    })) as { exitCode: number; output: string }
    expect(result.exitCode, result.output).toBe(0)
    for (const [ctx, id] of [
      [first.ctx, 'one'],
      [second.ctx, 'two']
    ] as const) {
      ctx.documentScope.seal()
      await ctx.backgroundTasks.waitForWriters(ctx.partnerId, ctx.ownerRunId)
      const records = await ctx.finalizeRunFileChanges()
      expect(records.map((record) => record.path)).toEqual([path.join(root, id + '.docx')])
      const doc = await JSZip.loadAsync(await fs.readFile(records[0].path))
      expect(await doc.file('word/document.xml')!.async('text')).toContain('>' + id + '<')
    }
  } finally {
    await terminalSessionManager.closeByChatSession(first.ctx.partnerId)
  }
}

describe('owner file review', () => {
  it('file-change-immutable-review', async () => {
    const originalHome = getUserDataPath()
    let isolatedHome = ''
    await runBackendCase({
      caseId: 'file-change-immutable-review',
      domain: 'ai',
      suite: 'engine',
      groups: ['file-changes'],
      harnessMode: 'engine-real',
      fixtures: [],
      runMode: 'single',
      description:
        '三种文档引擎与文本工具确认落盘、运行中无审核、C 后固定 A→B、清理工作版本与回退。',
      execute: async (runtime) => {
        isolatedHome = getUserDataPath()
        expect(isolatedHome).not.toBe(originalHome)
        const text = createTextFileToolHarness(runtime)
        const wordPath = await writeTestDocxFile(runtime.workspaceRoot, 'word.docx', [
          { type: 'paragraph', text: 'Word A' }
        ])
        const excelPath = path.join(runtime.workspaceRoot, 'book.xlsx'),
          textPath = path.join(runtime.workspaceRoot, 'text.md'),
          pptPath = path.join(runtime.workspaceRoot, 'slides.pptx')
        const book = new ExcelJS.Workbook()
        book.addWorksheet('Data').getCell('A1').value = 'Excel A'
        await fs.writeFile(excelPath, Buffer.from(await book.xlsx.writeBuffer()))
        await fs.writeFile(
          textPath,
          '\ufeffText A\r\n' + Array.from({ length: 20 }, (_, i) => `unchanged ${i}\r\n`).join('')
        )
        const seed = runtime.createAiRunContext({ runId: runtime.runId + '-seed' })
        await runDocumentScript(
          seed,
          runtime.workspaceRoot,
          `
          import {Presentation} from '@ncurator/ppt'
          const deck = Presentation.create()
          deck.slides.add().addTextBox('PPT A', {x:50,y:50,width:500,height:80})
          await deck.saveAs('slides.pptx')
        `
        )
        await seed.finalizeRunFileChanges()
        const originals = await Promise.all(
          [wordPath, pptPath, excelPath, textPath].map((file) => fs.readFile(file))
        )
        await runDocumentScript(
          text.ctx,
          runtime.workspaceRoot,
          `
          import {Document} from '@ncurator/word'
          import {Workbook} from '@ncurator/excel'
          import {Presentation} from '@ncurator/ppt'
          const word = await Document.open('word.docx')
          word.find('Word A').one().replace('Word B')
          await word.save()
          const book = await Workbook.open('book.xlsx')
          book.sheets.get('Data').cell('A1').value='Excel B'
          await book.save()
          const deck = await Presentation.open('slides.pptx')
          deck.slides.get(1).textBoxes[0].text='PPT B'
          await deck.save()
        `
        )
        await text.invoke('file_edit', {
          sourcePath: textPath,
          action: 'edit',
          edits: [{ oldText: 'Text A', newText: 'Text B' }]
        })
        const paths = [wordPath, pptPath, excelPath, textPath]
        const confirmed = await Promise.all(paths.map((file) => fs.readFile(file)))
        const pending = await Promise.all(paths.map((file) => text.ctx.getFileChangeSession(file)))
        expect(
          pending.every((session) => session?.workingPath && !session.record.previewPath)
        ).toBe(true)
        expect(
          (await JSZip.loadAsync(confirmed[0])).file('word/document.xml') && confirmed[0].length > 0
        ).toBeTruthy()
        const formalExcel = new ExcelJS.Workbook()
        await formalExcel.xlsx.load(confirmed[2] as never)
        expect(formalExcel.getWorksheet('Data')!.getCell('A1').value).toBe('Excel B')
        expect(confirmed[3].toString('utf8')).toContain('Text B\r\n')
        // External C remains the current source; no finalizer is allowed to use it as B.
        for (const file of paths) await fs.writeFile(file, 'external C')
        const records = await text.ctx.finalizeRunFileChanges()
        expect(records).toHaveLength(4)
        for (let index = 0; index < paths.length; index++) {
          const record = records.find((record) => record.path === paths[index])!
          expect(record.afterChecksum).toBe(hash(confirmed[index]))
          expect(await fs.readFile(record.beforeSnapshotPath!)).toEqual(originals[index])
          expect(record.afterSnapshotPath).toBeUndefined()
          expect(record.afterObjectHash).toBeUndefined()
          await expect(fs.access(pending[index]!.workingPath!)).rejects.toThrow()
          expect(await text.ctx.getFileChangeSession(paths[index])).toBeUndefined()
          expect(await fs.readFile(paths[index], 'utf8')).toBe('external C')
        }
        const wordRecord = records.find((record) => record.path === wordPath)!
        const changes = runtime.docxApplyService.fileChanges
        for (const record of records.filter((r) => r.capability !== 'text_file'))
          expect(await changes.reviewVersion(record.id)).toBe('changed')
        await fs.rename(wordPath, wordPath + '.moved')
        expect(await changes.reviewVersion(wordRecord.id)).toBe('missing')
        await fs.mkdir(wordPath)
        expect(await changes.reviewVersion(wordRecord.id)).toBe('unknown')
        await fs.rmdir(wordPath)
        await fs.writeFile(wordPath, confirmed[0])
        expect(await changes.reviewVersion(wordRecord.id)).toBe('same')
        const changed = Buffer.from(confirmed[0])
        changed[0] ^= 1
        await fs.writeFile(wordPath, changed)
        expect(await changes.reviewVersion(wordRecord.id)).toBe('changed')
        await fs.rename(wordPath + '.moved', wordPath)
        expect((await changes.getRecord({ changeId: wordRecord.id })).record?.afterChecksum).toBe(
          hash(confirmed[0])
        )
        const wordXml = await (await JSZip.loadAsync(await fs.readFile(wordRecord.previewPath!)))
          .file('word/document.xml')!
          .async('text')
        expect(wordXml).toContain('Word ')
        expect(wordXml).toContain('B')
        expect(wordXml).not.toContain('external C')
        const excelRecord = records.find((record) => record.path === excelPath)!
        const reviewBook = new ExcelJS.Workbook()
        await reviewBook.xlsx.load((await fs.readFile(excelRecord.previewPath!)) as never)
        expect(reviewBook.getWorksheet('Data')!.getCell('A1').value).toBe('Excel B')
        expect(reviewBook.getWorksheet('Data')!.getCell('A1').border.left?.color?.argb).toBe(
          'FF22A06B'
        )
        const pptRecord = records.find((record) => record.path === pptPath)!
        const manifest = JSON.parse(
          await fs.readFile(pptRecord.previewPath!, 'utf8')
        ) as PptDiffManifest
        expect(manifest.slides[0].changed).toBe(true)
        expect(await fs.readFile(manifest.slides[0].after!.svg, 'utf8')).toContain('PPT B')
        expect(JSON.stringify(manifest)).not.toContain('notes')
        const textRecord = records.find((record) => record.path === textPath)!
        const textReview = JSON.parse(
          await fs.readFile(textRecord.previewPath!, 'utf8')
        ) as TextFileDiffArtifact
        expect(textReview.version).toBe(4)
        expect(textReview.before).toContain('Text A')
        expect(textReview.after).toContain('Text B')
        expect(textReview.before.split('\n').length).toBeGreaterThan(20)
        expect(textReview.after).not.toContain('external C')
        for (const record of records.filter((r) => r.capability !== 'text_file')) {
          const index = officeReviewIndexSchema.parse(
            JSON.parse(
              await fs.readFile(
                path.join(path.dirname(record.previewPath!), 'navigation.json'),
                'utf8'
              )
            )
          )
          expect(index.afterChecksum).toBe(record.afterChecksum)
          expect(index.regions.length).toBeGreaterThan(0)
          expect(
            index.regions.some(
              (r) =>
                r.target?.kind ===
                (record.capability === 'ppt'
                  ? 'ppt'
                  : record.capability === 'excel'
                    ? 'excel'
                    : 'docx')
            )
          ).toBe(true)
          if (record.capability === 'docx') {
            expect(wordXml).toContain('ncr:region=')
            expect(
              index.regions.some((r) => r.target?.kind === 'docx' && r.target.text === 'Word B')
            ).toBe(true)
          }
          if (record.capability === 'excel')
            expect(index.regions[0].target).toMatchObject({
              sheet: 'Data',
              address: 'A1',
              value: 'Excel B'
            })
          if (record.capability === 'ppt') {
            const svg = await fs.readFile(manifest.slides[0].after!.svg, 'utf8')
            const shapeRegions = index.regions.filter(
              (region) =>
                region.target?.kind === 'ppt' &&
                region.target.shapeId &&
                region.key === String(region.target.shapeId)
            )
            expect(shapeRegions.length).toBeGreaterThan(0)
            for (const region of shapeRegions)
              expect(svg).toContain(`data-nc-shape-id="${region.key}"`)
          }
        }
        const repeated = await text.ctx.finalizeRunFileChanges()
        expect(repeated.map((record) => record.previewPath)).toEqual(
          records.map((record) => record.previewPath)
        )
        const backup = wordRecord.beforeSnapshotPath!
        // Substitute a separate file so even a content-addressed snapshot stays intact.
        await fs.rename(backup, backup + '.intact')
        try {
          await fs.writeFile(backup, 'damaged snapshot', { flag: 'wx' })
          const rejected = await runtime.docxApplyService.fileChanges.revertRecord({
            changeId: wordRecord.id,
            force: true
          })
          expect(rejected.success).toBe(false)
          expect(rejected.error).toContain('校验失败')
          expect(await fs.readFile(wordPath, 'utf8')).toBe('external C')
        } finally {
          await fs.rm(backup, { force: true })
          await fs.rename(backup + '.intact', backup)
        }
        for (const record of records) {
          expect(
            (await runtime.docxApplyService.fileChanges.revertRecord({ changeId: record.id }))
              .requiresForce
          ).toBe(true)
          expect(
            (
              await runtime.docxApplyService.fileChanges.revertRecord({
                changeId: record.id,
                force: true
              })
            ).success
          ).toBe(true)
        }
        for (let index = 0; index < paths.length; index++)
          expect(await fs.readFile(paths[index])).toEqual(originals[index])
        await verifyTerminalOwners(runtime)
        runtime.assertThat(true, {
          name: 'immutable-four-format-review',
          message: '正式写盘、固定 B、自包含审核、临时清理和精确字节回退均通过'
        })
        return {
          records: records.map((record) => ({
            capability: record.capability,
            checksum: record.afterChecksum,
            previewPath: record.previewPath
          }))
        }
      },
      assert: async () => undefined
    })
    expect(getUserDataPath()).toBe(originalHome)
    await expect(fs.stat(isolatedHome)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
