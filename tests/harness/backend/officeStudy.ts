import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { expect } from 'vitest'
import JSZip from 'jszip'
import ExcelJS from 'exceljs'
import { createAiServiceTestRunner } from './aiServiceHarness'
import { resolveRunArtifactsDir } from './write-run-log'
import { officeInput, verifyOfficeInput } from './officeSamples'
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

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
type Round = { status: string; violations: string[] }
export const study = async (task: OfficeTask): Promise<TestCaseDefinition<{ rounds: Round[] }>> => {
  const fixtures = await Promise.all(task.inputs.map(officeInput))
  return {
    caseId: task.caseId,
    domain: 'ai',
    suite: 'human',
    groups: ['live', 'office'],
    harnessMode: 'live',
    runMode: 'single',
    description: task.turns[0],
    fixtures,
    execute: async (runtime) => {
      const original: OfficeFiles = new Map()
      for (const [index, f] of fixtures.entries()) {
        const bytes = await fs.readFile(runtime.getFixtureWorkspacePath(f))
        verifyOfficeInput(task.inputs[index], bytes)
        original.set(path.basename(f), bytes)
      }
      const inputs = Array.from(original, ([name, bytes]) => ({ name, sha256: digest(bytes) }))
      const folders = Array.from(
        new Set([
          runtime.workspaceRoot,
          ...fixtures.map((input) => path.dirname(runtime.getFixtureWorkspacePath(input)))
        ])
      )
      const formats = new Set(task.outputs.map((name) => path.extname(name).toLowerCase()))
      const rounds: Round[] = []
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
        const dir = path.join(
          resolveRunArtifactsDir({
            scope: 'ai/human/live/office',
            caseId: task.caseId,
            runId: runtime.runId
          }),
          'turn-' + (i + 1)
        )
        await fs.mkdir(dir, { recursive: true })
        const files: OfficeFiles = new Map(),
          violations: string[] = []
        const records = (await runtime.storageService.aiFileChange.listRecords({ runId })).items
        // Compare with this turn's saved version before a later turn changes the same path.
        const evidence = async (file: string, name: string, bytes: Buffer) => {
          const real = await fs.realpath(file)
          const record = records.find((item) => item.path === file || item.path === real)
          const sha256 = digest(bytes)
          const review = !record
            ? 'untracked'
            : !record.afterChecksum ||
                !record.previewPath ||
                record.error ||
                !(await fs.stat(record.previewPath).then(
                  (st) => st.isFile() && st.size > 0,
                  () => false
                ))
              ? 'unavailable'
              : record.afterChecksum !== sha256
                ? 'changed'
                : 'matched'
          return {
            name,
            sha256,
            review,
            bytes: bytes.length,
            reviewSha256: record?.afterChecksum
          }
        }
        type Delivery = Awaited<ReturnType<typeof evidence>>
        const outputs: Delivery[] = []
        for (const name of task.outputs) {
          const source = fixtures.find((input) => path.basename(input) === name)
          const paths = source
            ? [runtime.getFixtureWorkspacePath(source)]
            : folders.map((folder) => path.join(folder, name))
          // A newly created report may live beside its inputs. Never silently choose between duplicates.
          const found: string[] = []
          for (const file of paths) {
            if (
              await fs.lstat(file).then(
                (stat) => stat.isFile(),
                () => false
              )
            )
              found.push(file)
          }
          if (found.length !== 1) {
            violations.push((found.length ? 'ambiguous ' : 'missing ') + name)
            continue
          }
          const [f] = found
          const data = await fs.readFile(f)
          if (name.endsWith('.py')) {
            if (i > 0 && !previousScript?.equals(data)) violations.push('changed script ' + name)
            previousScript = data
          }
          files.set(name, data)
          await fs.writeFile(path.join(dir, name), data)
          outputs.push(await evidence(f, name, data))
        }
        for (const f of fixtures) {
          if (task.outputs.includes(path.basename(f))) continue
          const now = await fs.readFile(runtime.getFixtureWorkspacePath(f)).catch(() => null)
          if (!now?.equals(original.get(path.basename(f))!))
            violations.push('source ' + path.basename(f))
        }
        // Preserve alternate deliveries from ordinary scripts as well as SDK saves.
        // Keep them out of the named-output oracle and never follow symlinks.
        const versions: Delivery[] = []
        for (const [index, folder] of folders.entries()) {
          const entries = await fs.readdir(folder, { withFileTypes: true })
          for (const entry of entries) {
            const name = entry.name
            if (
              !entry.isFile() ||
              files.has(name) ||
              original.has(name) ||
              !/[.](docx|xlsx|pptx|pdf)$/iu.test(name) ||
              !formats.has(path.extname(name).toLowerCase())
            )
              continue
            const relative = path.join(String(index), name)
            const target = path.join(dir, 'versions', relative)
            await fs.mkdir(path.dirname(target), { recursive: true })
            const source = path.join(folder, name)
            const data = await fs.readFile(source)
            await fs.writeFile(target, data)
            versions.push(await evidence(source, relative, data))
          }
        }
        // A valid file may already exist when a run ends without a final reply.
        if (files.size === task.outputs.length) {
          try {
            await task.check(files, i + 1, original)
          } catch (error) {
            violations.push(String(error).slice(0, 600))
          }
        }
        const data = {
          turn: i + 1,
          model: runtime.runtimeModelName,
          elapsed,
          toolCalls: runner.events.filter((event) => event.type === 'tool_call_started').length,
          calls: runner.io.map(({ model, status, usage }) => ({
            model,
            status,
            input: usage?.inputTokens,
            output: usage?.outputTokens,
            cached: usage?.cachedInputTokens
          })),
          filePass: !violations.length,
          status: result.status,
          violations,
          inputs,
          outputs,
          reviews: records.map((record) => record.fileName),
          versions
        }
        await fs.writeFile(path.join(dir, 'observed.json'), JSON.stringify(data))
        rounds.push({ status: result.status, violations })
        if (result.status !== 'completed') break
      }
      return { rounds }
    },
    assert: async ({ rounds }, runtime) => {
      const missing = rounds.flatMap(({ status, violations }, i) => {
        const problems = status === 'completed' ? violations : [status, ...violations]
        return problems.map((issue) => 'turn ' + (i + 1) + ': ' + issue)
      })
      runtime.assertThat(rounds.length === 2 && !missing.length, {
        name: 'office-deliveries',
        message: '两轮应完成并独立核验提交文件与输入保真。',
        data: { missing, turns: rounds.length }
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
