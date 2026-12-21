import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { expect } from 'vitest'
import JSZip from 'jszip'
import ExcelJS from 'exceljs'
import type { JsonObject } from '../../../src/shared/types'
import { createAiServiceTestRunner } from './aiServiceHarness'
import { assertRunFileReviews } from './fileReviewAssertions'
import {
  checkOfficeWorkspace,
  digest,
  officeReviewStatus,
  officeSdkErrors,
  snapshotOfficeWorkspace,
  verifyOfficeReverts,
  type OfficeRevert
} from './officeEvidence'
import { WORKSPACE_FIXTURE } from '../core/workspace'
import type { TestCaseDefinition } from './test-types'

export type OfficeFiles = Map<string, Buffer>
export type OfficeTask = {
  caseId: string
  inputs: string[]
  outputs: string[]
  turns: [string, string]
  check: (files: OfficeFiles, turn: number, original: OfficeFiles) => Promise<void>
}
export const sheet = async (files: OfficeFiles, name: string, ignoreMerges = false) => {
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(
    files.get(name)! as never,
    ignoreMerges ? { ignoreNodes: ['mergeCells'] } : undefined
  )
  return book
}
export const archive = (files: OfficeFiles, name: string) => JSZip.loadAsync(files.get(name)!)
export const xml = async (zip: JSZip, part: string) => {
  const entry = zip.file(part)
  if (!entry) throw Error('Missing part ' + part)
  return entry.async('text')
}
// Only read text runs and chart values. Indentation and tracked deletions are not visible text.
export const text = (src: string) =>
  [...src.matchAll(/<(w:t|a:t|c:v)(?:\s[^>]*?)?>([\s\S]*?)<\/\1>/gu)]
    .map((m) => m[2])
    .join('')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&apos;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
export const paragraphs = (src: string) =>
  Array.from(src.matchAll(/<w:p\b[^>]*?(?:\/>|>[\s\S]*?<\/w:p>)/gu), (m) => text(m[0]))
export const body = async (files: OfficeFiles, name: string) =>
  xml(await archive(files, name), 'word/document.xml')
export const headerFooter = async (files: OfficeFiles, name: string) => {
  const zip = await archive(files, name)
  const parts = zip.file(/^word\/(?:header|footer)\d*\.xml$/u)
  return (await Promise.all(parts.map(async (part) => text(await part.async('text'))))).sort()
}
export const slides = (zip: JSZip) => zip.file(/^ppt\/slides\/slide\d+\.xml$/u)
export const slide = async (zip: JSZip, n: number) =>
  text(await xml(zip, 'ppt/slides/slide' + n + '.xml'))

type StudyResult = { rounds: string[][]; revertFailures: string[] }
export const study = (task: OfficeTask): TestCaseDefinition<StudyResult> => {
  return {
    caseId: task.caseId,
    domain: 'ai',
    suite: 'human',
    groups: ['live', 'office'],
    harnessMode: 'live',
    runMode: 'single',
    description: task.turns[0],
    fixtures: [WORKSPACE_FIXTURE],
    execute: async (runtime) => {
      const original: OfficeFiles = new Map()
      const sources = new Map<string, string>()
      for (const input of task.inputs) {
        const file = runtime.getFixtureWorkspacePath(path.join(WORKSPACE_FIXTURE, input))
        sources.set(path.basename(file), file)
        original.set(path.basename(file), await fs.readFile(file))
      }
      const inputs = Array.from(sources, ([name, file]) => ({
        name: path.relative(runtime.workspaceRoot, file),
        sha256: digest(original.get(name)!)
      }))
      const formats = new Set(task.outputs.map((name) => path.extname(name).toLowerCase()))
      const originals = new Map(runtime.fixtureBindings.map((f) => [f.workspacePath, f.sha256]))
      let before = originals
      const rounds: string[][] = []
      const reverts: OfficeRevert[] = []
      let previousScript: Buffer | undefined
      for (const [i, userInput] of task.turns.entries()) {
        const runId = runtime.runId + '-part-' + (i + 1)
        const runner = await createAiServiceTestRunner(runtime, {
          partnerId: task.caseId,
          runId,
          userInput
        })
        const started = Date.now()
        const result = await runner.run()
        const elapsed = Date.now() - started
        const dir = path.join(runtime.outputsDir, 'turn-' + (i + 1))
        await fs.mkdir(dir, { recursive: true })
        const files: OfficeFiles = new Map()
        const fileIssues: string[] = []
        const reviewIssues: string[] = []
        const records = (await runtime.storageService.aiFileChange.listRecords({ runId })).items
        const attachments = runner.events.filter((event) => event.type === 'file_artifact')
        const outputs: JsonObject[] = []
        const current = await snapshotOfficeWorkspace(runtime.workspaceRoot)
        const { created, targets, damaged } = checkOfficeWorkspace(
          originals,
          current,
          sources,
          task.outputs
        )
        for (const file of damaged)
          fileIssues.push('source ' + path.relative(runtime.workspaceRoot, file))
        const delivered = new Set<string>()
        for (const target of targets) {
          const { name } = target
          if (target.issue !== undefined) {
            fileIssues.push(target.issue)
            if (!name.endsWith('.py')) reviewIssues.push(target.issue)
            continue
          }
          const f = target.file
          delivered.add(f)
          const data = await fs.readFile(f)
          if (name.endsWith('.py')) {
            if (i > 0 && !previousScript?.equals(data)) fileIssues.push('changed script ' + name)
            previousScript = data
          }
          files.set(name, data)
          await fs.writeFile(path.join(dir, name), data)
          const real = await fs.realpath(f)
          const record = records.find((item) => item.path === f || item.path === real)
          const sha256 = digest(data)
          const baseline = before.get(f) ?? null
          const review = name.endsWith('.py')
            ? 'not-applicable'
            : officeReviewStatus(baseline, sha256, record)
          outputs.push({
            name,
            path: path.relative(runtime.workspaceRoot, f),
            sha256,
            bytes: data.length,
            review,
            beforeSha256: baseline,
            reviewBeforeSha256: record?.beforeChecksum ?? null,
            reviewSha256: record?.afterChecksum ?? null
          })
          if (review === 'unchanged' || review === 'not-applicable') continue
          const changeId = review === 'matched' && record ? record.id : null
          reverts.push({ turn: i + 1, name, file: f, changeId, before: baseline })
          if (!changeId) {
            reviewIssues.push(review + ' ' + name)
            continue
          }
          const artifact = attachments.find((item) => item.applyId === changeId)
          if (!artifact) {
            reviewIssues.push('missing attachment ' + name)
            continue
          }
          try {
            await assertRunFileReviews(runtime, {
              finalArtifacts: [{ ...artifact, kind: 'file' }]
            })
          } catch (error) {
            reviewIssues.push(name + ' ' + String(error).slice(0, 300))
          }
        }
        const versions: JsonObject[] = []
        for (const source of created) {
          const ext = path.extname(source).toLowerCase()
          if (delivered.has(source) || !formats.has(ext) || ext === '.py') continue
          const relative = path.relative(runtime.workspaceRoot, source)
          const target = path.join(dir, 'versions', relative)
          await fs.mkdir(path.dirname(target), { recursive: true })
          await fs.copyFile(source, target)
          const record = records.find((item) => item.path === source)
          const sha256 = current.get(source)!
          versions.push({
            name: relative,
            bytes: (await fs.stat(source)).size,
            sha256,
            review: officeReviewStatus(before.get(source) ?? null, sha256, record),
            reviewSha256: record?.afterChecksum ?? null
          })
        }
        before = current
        // A valid file may already exist when a run ends without a final reply.
        if (files.size === task.outputs.length) {
          try {
            await task.check(files, i + 1, original)
          } catch (error) {
            fileIssues.push(String(error).slice(0, 600))
          }
        }
        const taskPass = result.status === 'completed'
        const answerPass =
          Boolean(result.finalDeliveryMarkdown?.trim()) &&
          runner.events.some(
            (event) =>
              event.runId === runId && event.type === 'answer_completed' && event.text.trim()
          )
        const violations = [
          ...(!taskPass ? [result.status] : []),
          ...fileIssues,
          ...reviewIssues.map((issue) => 'review ' + issue),
          ...(!answerPass ? ['empty answer'] : [])
        ]
        runtime.recordEvent({
          type: 'step',
          name: 'office-turn',
          id: runId,
          status: violations.length ? 'failed' : 'ok',
          message: `第 ${i + 1} 轮交付核验`,
          data: {
            turn: i + 1,
            runId,
            elapsedMs: elapsed,
            toolCalls: runner.events.filter((event) => event.type === 'tool_call_started').length,
            llmCalls: runner.io.length,
            taskPass,
            filePass: !fileIssues.length,
            reviewPass: !reviewIssues.length,
            answerPass,
            sdkErrors: officeSdkErrors(runner.events),
            status: result.status,
            violations,
            inputs,
            outputs,
            reviews: records.map((record) => record.fileName),
            versions
          }
        })
        rounds.push(violations)
        if (!taskPass) break
      }
      return { rounds, revertFailures: await verifyOfficeReverts(runtime, reverts) }
    },
    assert: async ({ rounds, revertFailures }, runtime) => {
      const missing = rounds.flatMap((issues, i) =>
        issues.map((issue) => 'turn ' + (i + 1) + ': ' + issue)
      )
      runtime.assertThat(rounds.length === 2 && !missing.length && !revertFailures.length, {
        name: 'office-deliveries',
        message: '两轮均应完成，文件、审核、最终回复和回退均应通过核验。',
        data: { missing, revertFailures, turns: rounds.length }
      })
    }
  }
}

export const checkQuote: OfficeTask['check'] = async (f, t, a) => {
  const n = 'quote.xlsx',
    before = await sheet(a, n, true),
    after = await sheet(f, n, true)
  expect(after.worksheets.map((s) => [s.name, s.state])).toEqual(
    before.worksheets.map((s) => [s.name, s.state])
  )
  const k = after.getWorksheet('厨房设备报价清单')!
  const price = t === 1 ? 1280 : 1460
  expect(k.getCell('G3').value).toBe(price)
  expect(k.getCell('H3').result).toBe(2 * price)
  // ExcelJS represents both <u/> and <u val="single"/>. Compare their effective style.
  function entries(ws: ExcelJS.Worksheet) {
    const cells = new Map<string, ExcelJS.CellValue>()
    ws.eachRow((row) =>
      row.eachCell((c) => {
        if (ws.name === k.name && c.address === 'G3') return
        const value = c.value
        if (c.formula) cells.set(c.address, { formula: c.formula })
        else if (value && typeof value === 'object' && 'richText' in value) {
          cells.set(c.address, {
            richText: value.richText.map((run) =>
              run.font?.underline === true
                ? { ...run, font: { ...run.font, underline: 'single' as const } }
                : run
            )
          })
        } else cells.set(c.address, value)
      })
    )
    return cells
  }
  for (const s of before.worksheets)
    expect(entries(after.getWorksheet(s.name)!)).toEqual(entries(s))
  const src = await archive(a, n),
    out = await archive(f, n)
  for (const key of ['xl/cellimages.xml', 'xl/_rels/cellimages.xml.rels'])
    expect(await xml(out, key)).toBe(await xml(src, key))
  expect(await xml(out, 'xl/_rels/workbook.xml.rels')).toContain('/cellImage')
  expect(await xml(out, '[Content_Types].xml')).toContain('/xl/cellimages.xml')
  const media = async (z: typeof src) =>
    new Set(
      await Promise.all(
        z.file(/^xl\/media\/.+/u).map(async (part) =>
          createHash('sha256')
            .update(await part.async('nodebuffer'))
            .digest('hex')
        )
      )
    )
  expect(await media(out)).toEqual(await media(src))
  for (const r of (await xml(src, 'xl/_rels/cellimages.xml.rels')).matchAll(/Target="([^"]+)"/gu)) {
    const key = 'xl/' + r[1]
    expect(
      (await src.file(key)!.async('nodebuffer')).equals(await out.file(key)!.async('nodebuffer'))
    ).toBe(true)
  }
  for (let i = 1; i <= before.worksheets.length; i++) {
    const ranges = async (z: typeof src) =>
      [
        ...(await xml(z, 'xl/worksheets/sheet' + i + '.xml')).matchAll(
          /<mergeCell\b[^>]*\bref="([^"]+)"/gu
        )
      ]
        .map((m) => m[1])
        .sort()
    expect(await ranges(out)).toEqual(await ranges(src))
  }
}
