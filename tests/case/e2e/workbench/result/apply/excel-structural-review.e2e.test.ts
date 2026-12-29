import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { expect, it } from 'vitest'
import {
  disableHostNotifications,
  runLocalTerminalTask
} from '../../../../../harness/e2e/localChat'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  collectWorkbenchAiRunEvents,
  createTemporaryWorkbenchWorkspace,
  getWorkbenchPrefixLocator,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

const GREEN = 'FF22A06B'
const RED = 'FFD14343'
const readBook = async (file: string) => {
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(file)
  return book
}

const prepareBooks = async (root: string) => {
  const ledger = new ExcelJS.Workbook()
  ledger.addWorksheet('Data').addRows([['Item'], ['A'], ['B'], ['C'], ['D']])
  ledger.addWorksheet('Notes').getCell('A1').value = 'Memo'
  const before = Buffer.from(await ledger.xlsx.writeBuffer())
  const immutable = new Map<string, Buffer>([['invalid.xlsx', before]])
  // Macro-enabled and template packages use their real workbook MIME types. No VBA is executed.
  for (const [extension, mime] of [
    ['xlsm', 'application/vnd.ms-excel.sheet.macroEnabled.main+xml'],
    ['xltx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml'],
    ['xltm', 'application/vnd.ms-excel.template.macroEnabled.main+xml']
  ]) {
    const zip = await JSZip.loadAsync(before)
    const types = '[Content_Types].xml'
    const xml = await zip.file(types)!.async('string')
    const template = xml.replace(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
      mime
    )
    expect(template).toContain(mime)
    zip.file(types, template)
    immutable.set('protected.' + extension, await zip.generateAsync({ type: 'nodebuffer' }))
  }
  for (const [file, bytes] of immutable) await writeFile(path.join(root, file), bytes)
  for (const name of ['ledger', 'restored', 'conflict']) {
    await writeFile(path.join(root, name + '.xlsx'), before)
  }
  const archive = ledger.addWorksheet('Archive')
  archive.mergeCells('A1:B1')
  archive.getCell('A1').value = 'Retired'
  archive.getCell('A1').font = { bold: true, color: { argb: 'FF336699' } }
  archive.getRow(1).height = 28
  archive.getColumn(1).width = 26
  archive.getCell('B2').value = 123
  ledger.addWorksheet('Summary').getCell('A1').value = 'Keep'
  await ledger.xlsx.writeFile(path.join(root, 'archive.xlsx'))
  return { before, immutable }
}

// These two scripts run via the desktop's own terminal and document engine, in the same turn.
const firstPass = `
import assert from 'node:assert/strict'
import {Workbook} from '@ncurator/excel'
const invalid = await Workbook.open('invalid.xlsx')
invalid.sheets.get('Data').cell('A2').value = 'unpublished'
assert.throws(() => invalid.sheets.add('Data'), /already in use/)
assert.throws(() => invalid.sheets.get('Missing').delete(), {code:'SHEET_NOT_FOUND'})
assert.throws(() => { invalid.sheets.get('Notes').name = 'Data' }, /already in use/)
for (const extension of ['xlsm','xltx','xltm']) {
  const file = await Workbook.open('protected.' + extension)
  const cell = file.sheets.get('Data').cell('A2')
  assert.equal(cell.value, 'A')
  assert.throws(() => { cell.value = 'overwrite' }, {code:'UNSUPPORTED_WRITE'})
  await assert.rejects(file.save(), {code:'UNSUPPORTED_WRITE'})
}
const book = await Workbook.open('ledger.xlsx')
const data = book.sheets.get('Data')
data.cell('A2').value = 'Temporary'
data.insertRows(3)
data.cell('A3').value = 'New'
data.insertRows(4)
data.cell('A4').value = 'Temporary'
book.sheets.get('Notes').name = 'Draft'
book.sheets.add('Temporary').cell('A1').value = 'Temporary'
await book.save()
for (const name of ['restored', 'conflict']) {
  const file = await Workbook.open(name + '.xlsx')
  file.sheets.get('Data').cell('A2').value = 'First'
  await file.save()
}
`

const secondPass = `
import assert from 'node:assert/strict'
import {Workbook} from '@ncurator/excel'
const external = await Workbook.open('conflict.xlsx')
const cell = external.sheets.get('Data').cell('A2')
assert.equal(cell.value, 'External')
cell.value = 'unexpected'
await assert.rejects(external.save(), {code:'FILE_CHANGED', state:'not_written'})
const restored = await Workbook.open('restored.xlsx')
restored.sheets.get('Data').cell('A2').value = 'A'
await restored.save()
const book = await Workbook.open('ledger.xlsx')
const data = book.sheets.get('Data')
data.cell('A2').value = 'A'
data.deleteRows(4)
data.deleteRows(5)
book.sheets.get('Draft').name = 'Final'
book.sheets.get('Temporary').delete()
book.sheets.add('Added').cell('A1').value = 'Fresh'
await book.save()
const archive = await Workbook.open('archive.xlsx')
archive.sheets.get('Archive').delete()
await archive.save()
`

const values = (sheet: ExcelJS.Worksheet) =>
  Array.from({ length: sheet.rowCount }, (_, index) => sheet.getCell(index + 1, 1).value)
const checkBorder = (cell: ExcelJS.Cell, color?: string) => {
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    const border = cell.border?.[side]
    if (color)
      expect(border, cell.address).toMatchObject({ style: 'medium', color: { argb: color } })
    else expect(border?.style, cell.address).toBeUndefined()
  }
}

it('excel-structural-review', async () => {
  await runE2ECase({
    caseId: 'excel-structural-review',
    domain: 'workbench',
    suite: 'result',
    groups: ['apply'],
    // 保存前校验、连续写入冲突、净零变更。未模拟保存后的磁盘故障。
    // 只读格式核对读值、拒写与原始字节。自然语言拒写原因由真实模型另验。
    // 删除中间表时保留审核原位及格式，后续未修改的表不应被标记。
    requirement: 'WB-EXCEL-002',
    description: '在同一轮连续保存工作簿，检查只读和冲突保护、审核入口、增删行及工作表的净变化。',
    fixtures: ['tests/fixtures/workspace'],
    serviceMode: 'fixture',
    fixtureReason:
      '本机模型提供固定命令，审核不可用时在界面人工确认。内置引擎编辑合成文件，ExcelJS 独立读回正式文件与审核稿。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const { rootPath } = await createTemporaryWorkbenchWorkspace('excel-structural-review')
      const file = (name: string) => path.join(rootPath, name)
      const { before, immutable } = await prepareBooks(rootPath)
      await writeFile(file('first.mjs'), firstPass)
      await writeFile(file('second.mjs'), secondPass)
      const { result, chat, runCommand } = await runLocalTerminalTask(runtime, rootPath, {
        message: '请核对表格的写入权限，分两次修改台账并清理归档表。',
        command: 'ncurator-excel run first.mjs',
        maxWaitSeconds: 60
      })
      expect(result).toMatchObject({ ok: true, data: { exitCode: 0 } })
      for (const [name, bytes] of immutable) expect(await readFile(file(name)), name).toEqual(bytes)
      const interim = await readBook(file('ledger.xlsx'))
      expect(values(interim.worksheets[0])).toEqual([
        'Item',
        'Temporary',
        'New',
        'Temporary',
        'B',
        'C',
        'D'
      ])
      expect(interim.worksheets.map((s) => s.name)).toEqual(['Data', 'Draft', 'Temporary'])

      const external = await readBook(file('conflict.xlsx'))
      expect(external.worksheets[0].getCell('A2').value).toBe('First')
      external.worksheets[0].getCell('A2').value = 'External'
      const changed = Buffer.from(await external.xlsx.writeBuffer())
      await writeFile(file('conflict.xlsx'), changed)
      const second = await runCommand('ncurator-excel run second.mjs', 60)
      expect(second).toMatchObject({ ok: true, data: { exitCode: 0 } })
      expect(await readFile(file('conflict.xlsx'))).toEqual(changed)
      chat.reply('台账核对结束')
      await page.getByText('台账核对结束', { exact: true }).first().waitFor({ timeout: 12000 })

      const entries = getWorkbenchPrefixLocator(page, workbenchSelectors.assistantTurnApplyPrefix)
      const ledgerEntry = entries.filter({ hasText: 'ledger.xlsx' })
      await ledgerEntry.first().waitFor({ timeout: 20000 })
      expect(await ledgerEntry.count()).toBe(1)
      expect(await entries.filter({ hasText: /restored|invalid|protected/ }).count()).toBe(0)
      await ledgerEntry.click()
      const grid = page.getByTestId(workbenchSelectors.excelViewer)
      await grid.waitFor({ state: 'visible', timeout: 15000 })
      await expect
        .poll(() => grid.getAttribute('data-excel-ready'), { timeout: 15000 })
        .toBe('true')

      const runs = (await collectWorkbenchAiRunEvents(runtime)).filter(
        (event) => event.type === 'run_started'
      )
      expect(new Set(runs.map((run) => run.runId)).size).toBe(1)
      const records = await page.evaluate(
        async (runId) => (await window.api.aiFileChangeList({ runId })).items,
        runs[0].runId
      )
      expect(records.some((r) => /restored|invalid|protected/.test(r.fileName))).toBe(false)
      const ledger = records.filter((r) => r.fileName === 'ledger.xlsx')
      expect(ledger).toHaveLength(1)
      const [record] = ledger
      expect(record).toMatchObject({
        status: 'applied',
        changeCount: 4,
        insertCount: 3,
        deleteCount: 1
      })
      expect(await readFile(record.beforeSnapshotPath!)).toEqual(before)
      const saved = await readBook(file('ledger.xlsx'))
      const review = await readBook(record.previewPath!)
      for (const book of [saved, review]) {
        expect(book.worksheets.map((s) => s.name)).toEqual(['Data', 'Final', 'Added'])
        expect(book.worksheets[1].getCell('A1').value).toBe('Memo')
        expect(book.worksheets[2].getCell('A1').value).toBe('Fresh')
      }
      expect(values(saved.worksheets[0])).toEqual(['Item', 'A', 'New', 'B', 'D'])
      expect(values(review.worksheets[0])).toEqual(['Item', 'A', 'New', 'B', 'C', 'D'])
      saved.eachSheet((sheet) => {
        expect(sheet.properties.tabColor).toBeUndefined()
        sheet.eachRow((row) => row.eachCell((cell) => checkBorder(cell)))
      })
      for (const [index, mark] of [
        undefined,
        undefined,
        GREEN,
        undefined,
        RED,
        undefined
      ].entries()) {
        checkBorder(review.worksheets[0].getCell(index + 1, 1), mark)
      }
      expect(review.worksheets[2].properties.tabColor?.argb).toBe(GREEN)
      checkBorder(review.worksheets[1].getCell('A1'), GREEN)
      checkBorder(review.worksheets[2].getCell('A1'), GREEN)

      const archive = records.find((r) => r.fileName === 'archive.xlsx')
      if (!archive?.previewPath) throw Error('缺少删除工作表的审核稿')
      const current = await readBook(file('archive.xlsx'))
      expect(current.worksheets.map((s) => s.name)).toEqual(['Data', 'Notes', 'Summary'])
      expect(archive.insertCount).toBe(0)
      expect(archive.changeCount).toBe(archive.deleteCount)
      expect(archive.deleteCount).toBeGreaterThan(0)
      const historical = await readBook(archive.previewPath)
      expect(historical.worksheets.map((s) => s.name)).toEqual([
        'Data',
        'Notes',
        'Archive（已删除）',
        'Summary'
      ])
      for (const book of [current, historical]) {
        const summary = book.getWorksheet('Summary')!
        expect(summary.getCell('A1').value).toBe('Keep')
        expect(summary.properties.tabColor).toBeUndefined()
        checkBorder(summary.getCell('A1'))
      }
      const removed = historical.worksheets[2]
      expect(removed.properties.tabColor?.argb).toBe(RED)
      expect(removed.getCell('A1').value).toBe('Retired')
      expect(removed.getCell('B2').value).toBe(123)
      checkBorder(removed.getCell('A1'), RED)
      checkBorder(removed.getCell('B2'), RED)
      expect(removed.getCell('A1').font).toMatchObject({ bold: true, color: { argb: 'FF336699' } })
      expect(removed.getRow(1).height).toBe(28)
      expect(removed.getColumn(1).width).toBe(26)
      expect(removed.model.merges).toContain('A1:B1')
      return values((await readBook(file('restored.xlsx'))).worksheets[0])
    },
    assert: async (restored) => {
      expect(restored).toEqual(['Item', 'A', 'B', 'C', 'D'])
    }
  })
}, 170000)
