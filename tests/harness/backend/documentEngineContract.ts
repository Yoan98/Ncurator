import fs from 'node:fs/promises'
import path from 'node:path'
import JSZip from 'jszip'
import type { AiRunContext } from '../../../src/main/services/ai/types'
import { terminalSessionManager } from '../../../src/main/services/ai/human/tools/terminal/TerminalSessionManager'
import { openDocumentCommands } from '../../../src/main/services/ai/human/tools/terminal/commandRuntime'
import type { BackendTestRuntime } from './test-types'

const presentation = 'Q2经营复盘.pptx'
const budget = '云枢智服-9月费用预算.xlsx'
const contract = '星河项目服务合同.pdf'

const script = `import { Workbook } from '@ncurator/excel'
import { Presentation } from '@ncurator/ppt'
import { Document } from '@ncurator/word'
import { PDF } from '@ncurator/pdf'
import { writeFile, copyFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { amount } from './amount.mjs'
const book = await Workbook.open('${budget}')
const total = book.sheets.get('汇总').cell('C8')
await book.recalculate()
const before = total.value
book.sheets.get('部门').cell('C4').value = amount
await book.recalculate()
const after = total.value
const cells=await book.sheets.get('汇总').range('A1:F8').render()
await book.saveAs('result.xlsx')
const deck = await Presentation.open('${presentation}')
const slide = deck.slides.get(3)
const cell = slide.tables[0].cell(2,2)
const original = cell.text
cell.text = '同比增长 23%'
cell.fontSize = 18
const large = await cell.measure()
const overflow = async file => (await file.check()).issues.filter(issue=>issue.code==='TEXT_OVERFLOW' && issue.row===2 && issue.column===2 && issue.id===slide.tables[0].id)
const introduced = await overflow(deck)
await deck.save()
const baseline = await overflow(await Presentation.open('Q2经营复盘.pptx'))
cell.fontSize = 17
const small = await cell.measure()
const fixed = await overflow(deck)
const image = await slide.render()
const comparison = deck.slides.add()
comparison.addChart({
  kind: 'column',
  categories: ['调整前', '调整后'],
  series: [{ name: '预算金额', values: [before, after] }]
}, {x: 20, y: 20, width: deck.width - 40, height: deck.height - 40})
await deck.save()
const pdf = await PDF.open('${contract}')
const pages = pdf.pages.length
const text = await pdf.pages.get(1).text()
pdf.pages.get(1).find('签订地：武汉').one().replace('签订地：杭州')
await pdf.save()
await pdf.close()
const doc = Document.create()
doc.addParagraph(process.argv[2] + after)
doc.addTable([['甲','乙'],['丙','丁']])
const layout=await doc.render({page:1})
const outside=join(tmpdir(),randomUUID()+'.docx')
let scope
try { await doc.saveAs(outside) } catch (error) {
  scope = { code:error.code, state:error.state, ...error.details }
}
await doc.saveAs('result.docx')
await copyFile('result.docx','conflict.docx')
const other = await Document.open('conflict.docx')
other.addParagraph('edit')
await writeFile('conflict.docx','external')
let conflict
try { await other.save() } catch(error) { conflict = [error.code,error.state] }
try { await other.saveAs('conflict.docx'); throw Error('stale overwrite') }
catch(error) { if(error.code !== 'FILE_CHANGED') throw error }
console.log(JSON.stringify({before,after,original,large,small,introduced,baseline,fixed,image,layout,cells,pages,text:text.length,conflict,scope,outside}))
throw Error('after-save-test')`

export async function verifyDocuments(
  ctx: AiRunContext,
  runtime: BackendTestRuntime,
  directory: string
) {
  const cwd = path.join(directory, '中文 资料')
  const file = (name: string) => path.join(cwd, name)
  await fs.mkdir(cwd)
  for (const name of [presentation, budget, contract])
    await fs.copyFile(path.join(directory, name), file(name))
  await fs.writeFile(file('amount.mjs'), 'export const amount = 100000')
  await fs.writeFile(file('update.mjs'), script)
  const bridge = await openDocumentCommands(
    ctx,
    cwd,
    path.join(directory, 'out/main/documentCli.js')
  )
  const outputs: string[] = []
  const checks: Record<string, boolean> = {}
  const cli = async (command: string, exit = 0) => {
    const result = await terminalSessionManager.run({
      chatSessionId: ctx.partnerId,
      runId: ctx.runId,
      platform: ctx.platform,
      workspaceId: '',
      workspaceRootPath: cwd,
      environment: { PATH: [bridge.bin, process.env.PATH].join(path.delimiter) },
      command,
      maxWaitSeconds: 90
    })
    if (result.exitCode !== exit) throw Error(command + ' ' + JSON.stringify(result))
    outputs.push(result.output)
    return result.output
  }
  try {
    const examples: string[] = []
    const creations: string[] = []
    const targets: Record<string, string> = {
      word: 'TextRange.replace',
      excel: 'Range.cells',
      ppt: 'Slide.addChart',
      pdf: 'pages.copy'
    }
    for (const name of ['word', 'excel', 'ppt', 'pdf']) {
      const help = (await cli('ncurator-' + name + ' --help')).replaceAll('\r', '').trim()
      const commands = help
        .split('\n')
        .filter((line) => line.startsWith('ncurator-' + name + ' run -e '))
      if (commands.length !== 1 || !commands[0].includes('@ncurator/' + name))
        throw Error('Expected one runnable ' + name + ' example')
      creations.push(commands[0])
      checks[name + 'Help'] =
        ['--cursor', 'render <', 'check <', '--examples'].every((flag) => help.includes(flag)) &&
        !help.includes('.save()')
      checks[name + 'SaveHelp'] =
        help.includes('save() 原位保存，以支持差异审核和回退') &&
        help.includes('新建或另存文档用 saveAs(path)，目标路径须位于工作区、启动目录或引用目录') &&
        help.includes('后续失败不撤销已保存的更改')
      checks[name + 'LocationHelp'] =
        help.includes('--ref <引用>') &&
        help.includes('文件变化后重新查询') &&
        help.includes('--page <页码>') === (name !== 'excel') &&
        help.includes('--range <工作表!A1:B2>') === (name === 'excel')
      const api = await cli('ncurator-' + name + ' api --examples')
      const lines = api.split(/\r?\n/)
      const header = lines.find(
        (line) => line.startsWith('import ') && line.includes('@ncurator/' + name)
      )
      const edit = lines.find((line) => line.startsWith('const ') && line.includes('.save()'))
      if (!header || !api.includes('saveAs(') || !edit) throw Error(api)
      const output = await cli('ncurator-' + name + ' api ' + targets[name] + ' --examples')
      const member = output
        .split(/\r?\n/)
        .find((line) => line.startsWith('const ') && !line.includes('.save()'))
      if (!member || member.includes('saveAs(')) throw Error(output)
      examples.push(header, ...[member, edit].map((code) => '{\n' + code + '\n}'))
    }
    const { PDFDocument } = await import('mupdf')
    const blank = new PDFDocument()
    try {
      for (let i = 0; i < 42; i++) blank.insertPage(-1, blank.addPage([0, 0, 120, 90], 0, {}, ''))
      await fs.writeFile(file('scans.pdf'), blank.saveToBuffer('compress').asUint8Array())
    } finally {
      blank.destroy()
    }
    const first = await cli('ncurator-pdf check scans.pdf')
    const cursor = first.match(/"cursor":"([a-f0-9]+:check:40:)"/)?.[1]
    if (!cursor) throw Error(first)
    const more = await cli('ncurator-pdf check scans.pdf --cursor "' + cursor + '"')
    checks.pagination =
      more.includes('"issueCount":42') &&
      more.includes('"page":41') &&
      more.includes('"page":42') &&
      !more.includes('"page":40') &&
      !more.includes('"cursor"')
    const pageInfo = await cli('ncurator-pdf inspect scans.pdf --page 42')
    const pageRef = pageInfo.match(/"ref":"([^"]+:p42)"/)?.[1]
    if (!pageRef) throw Error(pageInfo)
    checks.page =
      pageInfo.includes('"type":"Page"') &&
      (await cli('ncurator-pdf check scans.pdf --page 42')).includes('"issueCount":1')
    await fs.copyFile(file(contract), file('scans.pdf'))
    checks.version =
      (await cli('ncurator-pdf inspect scans.pdf --ref "' + pageRef + '"', 1)).includes(
        'file_or_version_changed'
      ) && (await cli('ncurator-pdf inspect scans.pdf --ref p1', 1)).includes('invalid_format')
    const badPage = await cli('ncurator-pdf check scans.pdf --page 0', 1)
    checks.pageError = badPage.includes('"actual":0') && badPage.includes('"max":2')
    const range = await cli('ncurator-excel inspect "' + budget + '" --range "汇总!B7:C8"')
    checks.range =
      range.includes('"address":"B7:C8"') &&
      range.includes('"calculationState":"pending"') &&
      (await cli('ncurator-excel check "' + budget + '" --range "汇总!C8"')).includes(
        '"formulas":1'
      )
    const nextRange = async (args: string) => {
      const raw = await cli('ncurator-excel inspect "' + budget + '" ' + args)
      return JSON.parse(
        raw.split(/\r?\n/).find((line) => line.startsWith('{"type":"Range"')) ?? '{}'
      ) as { ref: string; shownRange: string; cursor?: string }
    }
    const start = await nextRange('--range "汇总!A1:F8"')
    const last = await nextRange('--cursor "' + start.cursor + '"')
    checks.rangeCursor =
      start.shownRange === 'A1:F6' &&
      last.shownRange === 'A7:F8' &&
      last.ref === start.ref &&
      !last.cursor
    const wide = await nextRange('--range "汇总!A3:AS4"')
    const tail = await nextRange('--cursor "' + wide.cursor + '"')
    const below = await nextRange('--cursor "' + tail.cursor + '"')
    checks.wideCursor =
      wide.shownRange === 'A3:AN3' && tail.shownRange === 'AO3:AS3' && below.shownRange === 'A4:AN4'
    const wrong = await cli('ncurator-pdf inspect scans.pdf --cursor "' + start.cursor + '"', 1)
    checks.rangeCursorStale = wrong.includes('STALE_CURSOR')
    checks.invalidRange = (
      await cli('ncurator-excel inspect "' + budget + '" --range "A1"', 1)
    ).includes('INVALID_ADDRESS')
    checks.exclusive = (await cli('ncurator-pdf check scans.pdf --page 1 --ref x', 1)).includes(
      'INVALID_ARGUMENT'
    )
    checks.staleCursor = (
      await cli('ncurator-pdf check scans.pdf --cursor "' + cursor + '"', 1)
    ).includes('STALE_CURSOR')
    const checkedPdf = await cli('ncurator-pdf check "' + contract + '"')
    checks.pdfCheck = checkedPdf.includes('textLayer') && checkedPdf.includes('"pages":2')
    const checkedExcel = await cli('ncurator-excel check "' + budget + '"')
    checks.excelCheck =
      checkedExcel.includes('"scope":"formulas,chartSources"') &&
      checkedExcel.includes('"issueCount":0')
    const api = await cli('ncurator-ppt api Slide.addTextBox TextBox.fontSize TableCell.measure')
    checks.types =
      [
        'type Bounds',
        'get fontSize',
        'set fontSize',
        'fits: boolean | null',
        'type Overflow'
      ].every((t) => api.includes(t)) && !api.includes('#canvas')
    const inspected = await cli('ncurator-ppt inspect "' + presentation + '"')
    checks.structure = inspected.includes('"index":3') && inspected.includes('"tables":1')
    const slideRef = JSON.parse(
      inspected.split(/\r?\n/).find((line) => line.startsWith('{"type":"Presentation"')) ?? '{}'
    ).items[2].ref
    const checked = await cli('ncurator-ppt check "' + presentation + '" --ref "' + slideRef + '"')
    checks.scopedCheck = checked.includes('slide3.xml') && checked.includes('tableCells')
    const located = await cli('ncurator-ppt inspect "' + presentation + '" --page 3')
    checks.slideLocation = located.includes(slideRef) && located.includes('"inheritedElements"')
    checks.scopedRender =
      (await cli('ncurator-ppt render "' + presentation + '" --page 3')).includes('"images"') &&
      (await cli('ncurator-pdf render scans.pdf --page 2')).includes('"images"') &&
      (await cli('ncurator-excel render "' + budget + '" --range "汇总!C7:C8"')).includes(
        '"images"'
      )
    checks.readOnly = !ctx.backgroundTasks.fileChangeOwners().has(ctx.ownerRunId)
    for (const command of creations) await cli(command)
    await fs.writeFile(file('examples.mjs'), examples.join('\n'))
    const exampleResult = await cli('ncurator-word run examples.mjs')
    checks.examples = ['进展.docx', '数据.xlsx', '进展.pptx', '进展.pdf'].every((name) =>
      exampleResult.includes(name)
    )
    const originals = new Map<string, Buffer>()
    for (const source of ['进展.docx', '数据.xlsx', '进展.pptx', '进展.pdf']) {
      const name = 'overwrite' + path.extname(source)
      const bytes = await fs.readFile(file(source))
      originals.set(name, bytes)
      await fs.writeFile(file(name), bytes)
    }
    await fs.writeFile(
      file('overwrite.mjs'),
      `
      import { Document } from '@ncurator/word'
      import { Workbook } from '@ncurator/excel'
      import { Presentation } from '@ncurator/ppt'
      import { PDF } from '@ncurator/pdf'
      for (const label of ['v2', 'v3']) {
        const word = Document.create()
        word.addParagraph(label)
        await word.saveAs('overwrite.docx')
        const excel = Workbook.create()
        excel.sheets.add('数据').cell('A1').value = label
        await excel.saveAs('overwrite.xlsx')
        const ppt = Presentation.create()
        ppt.slides.add().addTextBox(label, { x: 36, y: 36, width: 320, height: 48 })
        await ppt.saveAs('overwrite.pptx')
        const pdf = PDF.create()
        pdf.pages.add({size:'A4'}).drawText(label, {x:36,y:36,fontSize:18})
        await pdf.saveAs('overwrite.pdf')
        pdf.pages.add({size:'A4'})
        await pdf.save()
        await pdf.close()
      }
    `
    )
    await cli('ncurator-word run overwrite.mjs')
    checks.inline = (await cli('ncurator-word run -e "console.log(6*7)"')).includes('42')
    const invalid = await cli(
      `ncurator-ppt run -e "import {Presentation} from '@ncurator/ppt'; Presentation.create().slides.add().addTable([['A','B']],{x:20,y:20,width:400,height:50}).setColumnWidth(0,100)"`,
      1
    )
    const indexError = JSON.parse(
      invalid.split(/\r?\n/).find((line) => line.startsWith('{"code":"INVALID_INDEX"')) ?? '{}'
    )
    checks.indexRange =
      indexError.parameter === 'column' &&
      indexError.actual === 0 &&
      indexError.min === 1 &&
      indexError.max === 2
    const output = await cli('ncurator-excel run update.mjs -- total-', 1)
    if (!output.includes('after-save-test')) throw Error(output)
    const receipt = JSON.parse(
      output.split(/\r?\n/).find((line) => line.startsWith('{"saved":')) ?? '{}'
    )
    const wordInfo = await cli('ncurator-word inspect result.docx')
    const version = receipt.saved.find((save: { path: string }) =>
      save.path.endsWith('result.docx')
    )?.version
    checks.savedVersion =
      Boolean(version) &&
      wordInfo.includes('"version":"' + version + '"') &&
      wordInfo.includes('"ref":"' + version + ':')
    checks.cellLocation = wordInfo.includes('"cell":{"tableIndex":0,"row":2,"column":2}')
    checks.wordPage = (await cli('ncurator-word render result.docx --page 1')).includes('"index":1')
    const missing = await cli('ncurator-excel run -e "Document.create()"', 1)
    checks.missingImport = missing.includes("import { Document } from '@ncurator/word'")
    const invalidRef = await cli('ncurator-excel inspect result.xlsx --ref "汇总!C8"', 1)
    checks.refRecovery =
      invalidRef.includes('"position":"--range"') &&
      invalidRef.includes('"version"') &&
      invalidRef.includes('"retry":"inspect"')
    const slideCount = JSON.parse(
      inspected.split(/\r?\n/).find((line) => line.startsWith('{"type":"Presentation"')) ?? '{}'
    ).slides
    const pageChart = await cli(
      'ncurator-ppt inspect "' + presentation + '" --page ' + (slideCount + 1)
    )
    checks.chartSummary =
      pageChart.includes('"seriesCount":1') && pageChart.includes('"categoryCount":2')
    checks.saved = output.includes('"saved"') && output.includes('result.docx')
    const report = JSON.parse(
      output.split(/\r?\n/).find((line) => line.startsWith('{"before":')) ?? '{}'
    )
    const page = report.layout.images[0]
    checks.saveScope =
      report.scope?.code === 'PATH_OUT_OF_SCOPE' &&
      report.scope.state === 'not_written' &&
      report.scope.parameter === 'path' &&
      report.scope.target === report.outside &&
      report.scope.allowedDirectory === cwd &&
      !(await fs.stat(report.outside).catch(() => null))
    const { loadImage, createCanvas } = await import('@napi-rs/canvas')
    const rendered = await loadImage(page.path)
    const canvas = createCanvas(rendered.width, rendered.height)
    const context = canvas.getContext('2d')
    context.drawImage(rendered, 0, 0)
    const pixels = context.getImageData(0, 0, rendered.width, rendered.height).data
    let ink = 0
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 100 && pixels[i + 3] > 150) ink++
    checks.wordInk =
      page.width === rendered.width &&
      page.height === rendered.height &&
      ink > 40 &&
      ink < pixels.length / 40
    await fs.copyFile(page.path, file('word-preview.png'))
    checks.wordLayout =
      report.layout.renderer === 'SuperDoc' &&
      report.layout.pages === 1 &&
      page.width > 600 &&
      page.height > 800 &&
      (await fs.stat(page.path)).size > 5000
    await fs.copyFile(report.cells.path, file('excel-preview.png'))
    checks.excelPreview =
      report.cells.address === 'A1:F8' &&
      !report.cells.clipped &&
      report.cells.width > 100 &&
      report.cells.unresolved === 0
    checks.recalculation = report.before === 803000 && report.after === 823000
    checks.measurement =
      report.original === '4,820' &&
      report.large.requiredHeight > report.small.requiredHeight &&
      report.large.fits === false &&
      report.small.fits === true &&
      report.large.lines > report.small.lines
    checks.diagnostics =
      report.introduced.length === 1 &&
      report.introduced[0].origin === 'new' &&
      report.introduced[0].lines > 1 &&
      report.baseline.length === 1 &&
      report.baseline[0].origin === 'existing' &&
      report.fixed.length === 0
    checks.render = (await fs.readFile(report.image.path)).subarray(1, 4).toString() === 'PNG'
    checks.pdf = report.pages === 2 && report.text > 0
    checks.conflict =
      report.conflict?.[0] === 'FILE_CHANGED' &&
      report.conflict[1] === 'not_written' &&
      (await fs.readFile(file('conflict.docx'), 'utf8')) === 'external'
    const xml = async (name: string, part: string) =>
      (await JSZip.loadAsync(await fs.readFile(file(name)))).file(part)!.async('string')
    checks.word = (await xml('result.docx', 'word/document.xml')).includes('total-823000')
    checks.ppt = (await xml(presentation, 'ppt/slides/slide3.xml')).includes('同比增长 23%')
    const archive = await JSZip.loadAsync(await fs.readFile(file(presentation)))
    const charts = await Promise.all(
      archive.file(/^ppt\/charts\/chart\d+\.xml$/).map((entry) => entry.async('string'))
    )
    const embedded = await Promise.all(
      archive.file(/^ppt\/embeddings\/.+\.xlsx$/).map(async (entry) => {
        const book = await JSZip.loadAsync(await entry.async('nodebuffer'))
        return book.file('xl/worksheets/sheet1.xml')!.async('string')
      })
    )
    checks.budgetChart =
      charts.some((chart) => /<c:v>803000<\/c:v>.*<c:v>823000<\/c:v>/s.test(chart)) &&
      embedded.some(
        (sheet) =>
          /<c\b[^>]*r="B2"[^>]*><v>803000<\/v>/.test(sheet) &&
          /<c\b[^>]*r="B3"[^>]*><v>823000<\/v>/.test(sheet)
      )
    checks.excel = /<c\b[^>]*r="C8"[^>]*><f[^>]*>[^<]+<\/f><v>823000<\/v>/.test(
      await xml('result.xlsx', 'xl/worksheets/sheet2.xml')
    )
    ctx.documentScope.seal()
    await ctx.backgroundTasks.waitForWriters(ctx.partnerId, ctx.ownerRunId)
    checks.closed = !ctx.backgroundTasks.fileChangeOwners().has(ctx.ownerRunId)
    const records = await ctx.finalizeRunFileChanges()
    const ppt = records.find((record) => path.basename(record.path) === presentation)
    checks.netChanges =
      records.length === 8 + originals.size &&
      !!ppt &&
      records.filter((r) => r.operation === 'created').length === 6
    for (const [name, original] of originals) {
      const changes = records.filter((record) => record.fileName === name)
      const [change] = changes
      checks[name] =
        changes.length === 1 &&
        change.operation === 'updated' &&
        !!change.previewPath &&
        !(await fs.readFile(file(name))).equals(original) &&
        (await runtime.aiFileChangeService.revertRecord({ changeId: change.id })).success &&
        (await fs.readFile(file(name))).equals(original)
    }
    const pdf = records.find((record) => path.basename(record.path) === contract)
    checks.pdfRollback =
      !!pdf &&
      (await runtime.aiFileChangeService.revertRecord({ changeId: pdf.id })).success &&
      (await fs.readFile(file(contract))).equals(await fs.readFile(path.join(directory, contract)))
    if (ppt) {
      const reverted = await runtime.aiFileChangeService.revertRecord({ changeId: ppt.id })
      checks.rollback =
        reverted.success &&
        (await fs.readFile(file(presentation))).equals(
          await fs.readFile(path.join(directory, presentation))
        )
    }
    return { checks, outputs }
  } finally {
    bridge.close()
    await terminalSessionManager.closeByChatSession(ctx.partnerId)
  }
}
