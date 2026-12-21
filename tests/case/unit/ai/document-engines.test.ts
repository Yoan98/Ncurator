import {
  compareWordChanges,
  openingPositions
} from '../../../../src/main/services/documentEngines/word/changes'
import { describe, it, expect } from 'vitest'
import { BackgroundTasks } from '../../../../src/main/services/ai/run/BackgroundTasks'
import { Workbook } from '../../../../src/main/services/documentEngines/excel'
import { Presentation } from '../../../../src/main/services/documentEngines/ppt'
import { Document } from '../../../../src/main/services/documentEngines/word'
import {
  add,
  appendTable,
  appendText,
  first,
  parse,
  remove,
  W,
  WordPackage,
  xml
} from '../../../../src/main/services/documentEngines/word/package'
import {
  appendParagraphText,
  format,
  paragraphNodes,
  replace
} from '../../../../src/main/services/documentEngines/word/text'
import { FileBinding } from '../../../../src/main/services/documentEngines/runtime/file'
import { query } from '../../../../src/main/services/documentEngines/api/query'
import { documentApi, documentInputs } from '../../../../scripts/build/runtime/document-api.mjs'

describe('document engines', () => {
  it('waits for registered scripts, isolates owners and rejects late starts', async () => {
    const finished: string[] = []
    const tasks = new BackgroundTasks(undefined, undefined, (owner) =>
      finished.push(owner.ownerRunId)
    )
    const a = tasks.documentScope('partner', 'main')
    const b = tasks.documentScope('partner', 'other')
    expect(tasks.hasWork('partner')).toBe(false)
    const first = a.start(),
      second = a.start(),
      third = b.start()
    a.seal()
    expect(() => a.start()).toThrow('RUN_CLOSED')
    const pending = tasks.waitForWriters('partner', 'main')
    first()
    first()
    expect(tasks.hasWork('partner', 'main', false)).toBe(true)
    second()
    await pending
    expect(tasks.fileChangeOwners()).toEqual(new Set(['other']))
    third()
    expect(finished).toEqual(['main', 'main', 'other'])
    expect(tasks.hasWork('partner')).toBe(false)
  })
  it('binds references to the file and byte version', () => {
    const binding = (target: string, version: string) =>
      new FileBinding('.pptx', { target, version })
    const current = binding('slides.pptx', 'initial')
    const ref = current.ref('s1')
    expect(current.resolve(ref)).toBe('s1')
    expect(() => current.resolve('s1')).toThrow(
      expect.objectContaining({ code: 'STALE_REF', details: { reason: 'invalid_format' } })
    )
    expect(() => binding('slides.pptx', 'updated').resolve(ref)).toThrow(
      expect.objectContaining({ code: 'STALE_REF', details: { reason: 'file_or_version_changed' } })
    )
    expect(() => binding('copy.pptx', 'initial').resolve(ref)).toThrow('STALE_REF')
    expect(() => binding('slides.pptx', 'changed').resolve(ref)).toThrow('STALE_REF')
  })
  it('derives nested API declarations from public types without exposing internals', () => {
    const index = documentApi(documentInputs['document-ppt'], 'Presentation')
    const api = query(index, ['TextBox.fontSize', 'TextBox.measure', 'TableCell.measure'])
    expect(api).toContain('get fontSize(): number | null')
    expect(api).toContain('set fontSize(value: number)')
    expect(api.match(/type Overflow =/g)).toHaveLength(1)
    expect(query(index, [])).toContain('TableCell ← Table.cell')
    expect(query(index, [])).not.toContain('set fontSize(')
    expect(query(index, ['addTextBox'])).toEqual(query(index, ['Slide.addTextBox']))
    const addTextBox = query(index, ['addTextBox'])
    expect(addTextBox).toContain('addTextBox(text: string, bounds: Bounds): TextBox')
    expect(addTextBox).toContain('左上角为原点，单位为 pt，宽高须大于 0。')
    expect(addTextBox).not.toMatch(/文件尚未保存|INVALID_BOUNDS/)
    expect(query(index, ['addtable'])).toContain('Slide.addTable')
    expect(query(index, ['slides.get'])).toContain('get(index: number): Slide')
    expect(query(index, ['slides.get', 'slides.add']).split('← Presentation.slides')).toHaveLength(
      2
    )
    expect(() => query(index, ['badName', 'missingMember'])).toThrow('UNKNOWN_API')
    expect(query(index, ['Slide.addTextBox', 'Slide.background'])).toContain('UNKNOWN_API')
    expect(query(index, ['Slide.addTextBox', 'Slide.background'])).toContain('Slide.addTextBox')
    expect(query(index, ['get'])).toContain('SlideCollection.get')
    expect(query(index, ['get'])).toContain('Presentation.get')
    expect(query(index, ['charts'])).toContain('Slide.charts')
    for (const member of ['Chart.title', 'ChartSeries.color', 'ChartSeries.pointColors']) {
      expect(query(index, [member])).toContain(member)
    }
    expect(() => query(index, ['chartDataX'])).toThrow(
      expect.objectContaining({
        code: 'UNKNOWN_API',
        details: expect.objectContaining({ target: 'chartDataX', candidates: expect.any(Array) })
      })
    )
    expect(query(index, ['slides.add'])).toEqual(query(index, ['SlideCollection.add']))
    expect(query(index, ['slides'])).toEqual(query(index, ['SlideCollection']))
    const note = '表格行号和列号从 1 开始。宽高单位为 pt。'
    const members = ['Table.cell', 'Table.setColumnWidth', 'Table.setRowHeight']
    for (const targets of [['Table'], members, ...members.map((name) => [name])])
      expect(query(index, targets).split(note)).toHaveLength(2)
    expect(query(index, ['Table.columnCount'])).not.toContain(note)
    expect(query(index, ['TextBox'])).toContain('type Bounds')
    expect(query(index, ['TextBox'])).toContain('TextBox extends Element')
    expect(query(index, ['TextBox.x'])).toContain('set x(value: number)')
    expect(query(index, [])).not.toMatch(/applyText|native|Canvas|SlideShapeData/)
    expect(query(index, [])).not.toMatch(/inspect|#canvas|constructor|serialize/)
    expect(query(index, ['SlideCollection.get'])).toContain('幻灯片序号从 1 开始。')
    expect(query(index, ['Slide.inheritedElements'])).toContain('type InheritedElement')
    const pdf = documentApi(documentInputs['document-pdf'], 'PDF')
    const sample = { members: ['Pages.copy'], code: 'result.pages.copy(page)' }
    expect(query(pdf, ['pages.copy', 'Pages.copy'], [sample]).split(sample.code)).toHaveLength(2)
    expect(query(pdf, ['pages.remove'], [sample])).not.toContain(sample.code)
    expect(query(pdf, ['pages.copy'])).toContain('页码从 1 开始。')
    expect(query(pdf, [])).not.toMatch(/pageSource|pageRef/)
    const excel = documentApi(documentInputs['document-excel'], 'Workbook')
    const details = query(excel, ['Range.cells', 'Cell.value', 'Range.values'])
    expect(details).toContain('type CellSnapshot')
    expect(details).toContain('type CalculationState')
    expect(details.split('await workbook.recalculate()')).toHaveLength(2)
    expect(details).toContain('pending')
    expect(query(excel, ['setColumnWidth'])).toContain('宽度单位为字符')
    expect(query(excel, ['setColumnWidth'])).toContain('column: number | string')
    expect(query(excel, ['Range.values'])).toContain('只读快照')
    expect(query(excel, [])).not.toContain('rangeRef')
    expect(query(excel, ['range'])).toContain('Worksheet.range')
    expect(query(excel, ['border'])).toEqual(query(excel, ['CellStyle']))
    expect(query(excel, ['CellStyle.border'])).toContain('type CellStyle')
    expect(query(excel, ['Workbook.sheets.get()'])).toEqual(query(excel, ['sheets.get']))
    expect(query(excel, ['charts'])).toContain('type ChartInfo')
    expect(query(index, ['fontSize'])).not.toContain('type TextStyle')
    const word = documentApi(documentInputs['document-word'], 'Document')
    expect(query(word, ['Document.section'])).toContain('节序号从 1 开始')
    expect(query(word, ['runs'])).toContain('get runs(): readonly TextRange[]')
    expect(query(word, ['Run'])).toEqual(query(word, ['Paragraph.runs']))
    expect(query(word, ['comment'])).toContain('type CommentInfo')
    expect(() => query(word, ['Paragraph.run'])).toThrow('UNKNOWN_API')
    expect(query(excel, ['worksheet'])).toContain('Worksheet ←')
    expect(query(excel, ['sheets.get'])).toContain('nameOrIndex: string | number')
    expect(query(pdf, ['pages.get'])).toContain('页码从 1 开始。')
    expect(() => query(index, ['__proto__'])).toThrow()
    expect(() => query(index, ['Slide.notAFunction'])).toThrow()
  })
  it('reports unknown members, preserves normal JS probes and rejects read-only assignments', async () => {
    const doc = Document.create()
    expect(await Promise.resolve(doc)).toBe(doc)
    expect(JSON.stringify(doc)).toBe('{}')
    expect(() => Reflect.get(doc, 'paragraps')).toThrow(
      expect.objectContaining({
        code: 'UNKNOWN_PROPERTY',
        details: expect.objectContaining({
          object: 'Document',
          property: 'paragraps',
          members: expect.arrayContaining(['paragraphs'])
        })
      })
    )
    expect(() => Reflect.set(doc, 'paragraps', [])).toThrow(/paragraps/)
    expect(() => Reflect.set(doc, 'paragraphs', [])).toThrow(/paragraphs/)
    expect(Reflect.defineProperty(doc, 'paragraps', { value: [] })).toBe(false)
  })
  it('reads one-based collections with stable iteration and explicit selection', () => {
    const book = Workbook.create()
    book.sheets.add('数据')
    book.sheets.add('合计')
    book.sheets.get(1).cell('A1').value = 42
    expect(book.sheets.get('数据').cell('A1').value).toBe(42)
    const names: string[] = []
    for (const sheet of book.sheets) {
      names.push(sheet.name)
      if (sheet.name === '数据') book.sheets.add('追加')
    }
    expect(names).toEqual(['数据', '合计'])
    expect(book.sheets.length).toBe(3)
    expect(() => book.sheets.get(0)).toThrow(
      expect.objectContaining({
        code: 'INVALID_INDEX',
        details: { parameter: 'nameOrIndex', actual: 0, min: 1, max: 3 }
      })
    )
    const deck = Presentation.create()
    const slide = deck.slides.add()
    for (const current of deck.slides) current.duplicate()
    expect(deck.slides.length).toBe(2)
    expect(deck.slides.get(1).id).toBe(slide.id)
    expect(deck.slides.get(2).id).not.toBe(slide.id)
  })
  it('validates nested chart parameters before editing a slide', () => {
    const deck = Presentation.create()
    const slide = deck.slides.add()
    const bounds = { x: 10, y: 20, width: 200, height: 150 }
    const config = {
      kind: 'column' as const,
      categories: ['A', 'B'],
      series: [{ name: '销量', values: [1, 2], color: '11223344' }]
    }
    expect(() => slide.addChart(config, bounds)).toThrow(
      expect.objectContaining({
        code: 'INVALID_CHART',
        details: {
          relatedApi: 'ChartData',
          issues: [{ parameter: 'series.0.color', expected: 'RRGGBB | #RRGGBB' }]
        }
      })
    )
    expect(slide.charts).toHaveLength(0)
    config.series[0].color = '112233'
    slide.addChart(config, bounds)
    expect(slide.charts[0].series[0].color).toBe('#112233')
  })
  it('edits titles and series or point colors without replacing the chart', () => {
    const slide = Presentation.create().slides.add()
    const chart = slide.addChart(
      {
        kind: 'column',
        categories: ['A', 'B'],
        series: [{ name: 'counts', values: [2, 4], pointColors: [null, '#ff0022'] }]
      },
      { x: 10, y: 10, width: 400, height: 200 }
    )
    expect(chart.title).toBeNull()
    chart.title = 'A & B <C>'
    expect(chart.title).toBe('A & B <C>')
    chart.title = '新标题'
    const series = chart.series[0]
    expect(series.pointColors).toEqual([null, '#FF0022'])
    series.color = '123456'
    expect(series.color).toBe('#123456')
    expect(() => (series.pointColors = ['abcdef'])).toThrow(
      expect.objectContaining({ code: 'CHART_SIZE_MISMATCH' })
    )
    expect(() => (series.pointColors = ['#ffffff', 'x'])).toThrow(
      expect.objectContaining({ code: 'INVALID_COLOR' })
    )
    expect(() => (series.color = 'x')).toThrow(expect.objectContaining({ code: 'INVALID_COLOR' }))
    expect(series.pointColors).toEqual([null, '#FF0022'])
    series.pointColors = ['#654321', null]
    series.values = [3, 7]
    expect(slide.charts[0].title).toBe('新标题')
    expect(slide.charts[0].series[0].pointColors).toEqual(['#654321', null])
    chart.title = null
    expect(chart.title).toBeNull()
    chart.remove()
    expect(() => (series.color = '#000000')).toThrow(
      expect.objectContaining({ code: 'DELETED_OBJECT' })
    )
  })
  it('checks chart sources by series, including horizontal and non-numeric data', async () => {
    const book = Workbook.create()
    const sheet = book.sheets.add('数据')
    sheet.range('A1:B2').values = [
      ['1月', '2月'],
      [10, 20]
    ]
    sheet.addChart({
      kind: 'column',
      at: 'A4',
      categories: 'A1:B1',
      series: [{ name: '用量', values: 'A2:B2' }]
    })
    expect(sheet.charts[0].series).toMatchObject([
      { kind: 'column', values: expect.stringContaining('$A$2:$B$2') }
    ])
    expect(() => sheet.setChartLabels(1, { title: '错误', seriesNames: ['a', 'b'] })).toThrow(
      'CHART_SIZE_MISMATCH'
    )
    expect(sheet.charts[0].title).toBeNull()
    sheet.setChartLabels(1, { title: '支出', seriesNames: ['净支出'] })
    expect(sheet.charts[0]).toMatchObject({ index: 1, title: '支出', series: [{ name: '净支出' }] })
    expect(await book.check()).toMatchObject({
      chartSeries: { checked: 1, unchecked: 0 },
      issues: []
    })
    sheet.cell('B2').value = 'text'
    expect((await book.check()).issues).toMatchObject([
      { code: 'CHART_NON_NUMERIC', chart: 1, series: 1 }
    ])
  })
  it('supports creation, table text, exact matches and stale range detection', async () => {
    const doc = Document.create()
    doc.addParagraph('A 100 B 100')
    doc.addTable([['Rate', '10%']])
    const same = doc.find('100')
    expect(() => same.one()).toThrow('AMBIGUOUS_MATCH')
    expect(same.first()).toBe(same.all()[0])
    expect(() => doc.find('absent').first()).toThrow('NO_MATCH')
    const [first, second] = same.all()
    first.replace('120')
    expect(first.text).toBe('120')
    expect(() => second.replace('200')).toThrow('STALE_RANGE')
    const rate = doc.tables[0].cell(1, 2).paragraphs[0]
    rate.range(0, 2).bold = true
    expect(rate.runs.map((r) => r.text)).toEqual(['10', '%'])
    doc.find('10%').one().replace('15%')
    expect(rate.runs[0].bold).toBe(true)
    expect(rate.runs[1].bold).not.toBe(true)
    expect(doc.paragraphs.map((p) => p.text)).toEqual(['A 120 B 100', 'Rate', '15%'])
    expect(() => doc.find('missing').one()).toThrow('NO_MATCH')
    await expect(doc.saveAs('never-created.docx')).rejects.toThrow('RUN_CLOSED')
  })
  it('compares Word changes against the opening package across saves and duplicate paragraphs', () => {
    const seed = new WordPackage()
    seed.edit()
    const title = add(seed.body, 'p')
    appendText(title, '标题')
    format(title, 0, 2, { bold: true })
    for (let i = 0; i < 2; i++) appendText(add(seed.body, 'p'), '相同')
    appendTable(seed.body, [['原文']])
    const doc = new WordPackage(seed.bytes())
    const nodes = paragraphNodes(doc.body)
    const positions = openingPositions(nodes)
    const read = () => compareWordChanges(doc, positions)
    expect(read()).toEqual({ paragraphs: [], tableStructureChanged: false, changedParts: [] })
    doc.edit()
    // Splitting an identically styled run cannot count as a formatting change.
    format(nodes[0], 0, 1, { bold: true })
    expect(read().paragraphs).toEqual([])
    appendParagraphText(nodes[0], '（内审）')
    remove(nodes[1])
    format(nodes[2], 0, 1, { italic: true })
    replace(nodes[3], 0, 2, '新文')
    doc.bytes()
    appendText(add(doc.body, 'p', {}, nodes[0]), '插入')
    const changes = read()
    expect(changes.tableStructureChanged).toBe(false)
    expect(changes.changedParts).toEqual([])
    expect(changes.paragraphs).toEqual([
      { before: 1, after: 2, textChanged: true, directFormatChanged: false },
      { before: 2, after: null, textChanged: true, directFormatChanged: false },
      { before: 3, after: 3, textChanged: false, directFormatChanged: true },
      { before: 4, after: 4, textChanged: true, directFormatChanged: false },
      { before: null, after: 1, textChanged: true, directFormatChanged: false }
    ])
    const cell = nodes[3].parentNode as Element
    add(first(cell, 'tcPr') ?? add(cell, 'tcPr'), 'gridSpan', { val: 2 })
    doc.root('word/header1.xml', '<w:hdr xmlns:w="' + W + '"/>')
    expect(read()).toEqual({
      ...changes,
      tableStructureChanged: true,
      changedParts: ['word/header1.xml']
    })
  })
  it('does not report unchanged paragraphs shifted by a single Word block move', () => {
    const seed = new WordPackage()
    seed.edit()
    for (const text of ['一', '二', '三']) appendText(add(seed.body, 'p'), text)
    const doc = new WordPackage(seed.bytes())
    const nodes = paragraphNodes(doc.body)
    const positions = openingPositions(nodes)
    doc.body.insertBefore(nodes[2], nodes[0])
    expect(compareWordChanges(doc, positions).paragraphs).toEqual([
      { before: 3, after: 1, textChanged: false, directFormatChanged: false }
    ])
  })
  it('keeps the formatting of unchanged Word runs when replacing a mixed range', () => {
    const p = Document.create().addParagraph('项目申请表')
    p.range(0, 2).setStyle({ bold: true })
    p.range(2, 5).setStyle({ color: '115577' })
    p.range(0, 5).replace('项目申请表（内审）')
    expect(p.text).toBe('项目申请表（内审）')
    expect(p.range(0, 2).style.bold).toBe(true)
    expect(p.range(2, p.text.length).style.color).toBe('#115577')
    p.range(0, p.text.length).replace('更新申请表（内审）')
    expect(p.range(0, 2).style.bold).toBe(true)
    expect(p.range(2, p.text.length).style.color).toBe('#115577')
  })
  it('continues plain Word runs and formats only the appended range', () => {
    const p = Document.create().addParagraph('编号 ABC')
    p.range(3, 6).setStyle({ bold: true, fontSize: 12 })
    const suffix = p.appendText('-B')
    expect(suffix.style).toMatchObject({ bold: true, fontSize: 12 })
    suffix.setStyle({ bold: false })
    expect(p.range(3, 6).style.bold).toBe(true)
    expect(p.range(6, 8).style.bold).toBe(false)
    expect(p.appendText(' 终稿').style.fontSize).toBe(12)
    expect(p.text).toBe('编号 ABC-B 终稿')
  })
  it('does not extend Word metadata, hidden text or hyperlinks', () => {
    for (const markup of [
      '<w:hyperlink><w:r><w:t>link</w:t></w:r></w:hyperlink>',
      '<w:ins><w:r><w:t>insert</w:t></w:r></w:ins>',
      '<w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t></w:r>',
      '<w:r><w:rPr><w:rPrChange/></w:rPr><w:t>revision</w:t></w:r>',
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
      '<w:r><w:t>text</w:t></w:r><w:bookmarkEnd w:id="1"/>'
    ]) {
      const p = parse('<w:p xmlns:w="' + W + '">' + markup + '</w:p>').documentElement
      const before = xml(p)
      appendParagraphText(p, 'suffix')
      expect(xml(p)).toBe(before.replace('</w:p>', '<w:r><w:t>suffix</w:t></w:r></w:p>'))
    }
  })
  it('accepts Excel column letters and ordinals but rejects cells, ranges and invalid dimensions', () => {
    const sheet = Workbook.create().sheets.add('Data')
    for (const column of ['A', 'aa', 'XfD', 1, 16384]) sheet.setColumnWidth(column, 255)
    for (const column of ['', ' ', '1', 'A1', 'A:B', 'XFE', 'AAAA', -1, 0, 1.5, 16385, NaN]) {
      expect(() => sheet.setColumnWidth(column, 12)).toThrow(
        expect.objectContaining({
          code: 'INVALID_BOUNDS',
          details: expect.objectContaining({ parameter: 'column' })
        })
      )
    }
    for (const width of [0, -1, 256, NaN, Infinity]) {
      expect(() => sheet.setColumnWidth('C', width)).toThrow(
        expect.objectContaining({
          code: 'INVALID_BOUNDS',
          details: expect.objectContaining({ parameter: 'width' })
        })
      )
    }
  })
  it('validates all inputs before assigning a range and invalidates formula results', async () => {
    const book = Workbook.create()
    const sheet = book.sheets.add('Data')
    const row = sheet.range('A1:B1')
    row.values = [[4, 5]]
    const total = sheet.cell('C1')
    total.formula = '=SUM(A1:B1)'
    expect(total.formula).toBe('=SUM(A1:B1)')
    expect(() => total.value).toThrow('FORMULA_PENDING')
    await book.recalculate()
    expect(total.value).toBe(9)
    expect(() => {
      row.values = [[1, NaN]]
    }).toThrow('INVALID_CELL_VALUE')
    expect(() => {
      row.values = [[1]]
    }).toThrow('RANGE_SIZE_MISMATCH')
    const snapshot = row.values
    expect(Object.isFrozen(snapshot[0])).toBe(true)
    sheet.cell('A1').value = 10
    expect(snapshot).toEqual([[4, 5]])
    expect(row.values).toEqual([[10, 5]])
    expect(total.calculationState).toBe('pending')
    await book.recalculate()
    expect(total.value).toBe(15)
  })
  it('tracks original cells across row edits and never revives deleted references', () => {
    const book = Workbook.create()
    const items = book.sheets.add('Items')
    const other = book.sheets.add('Other')
    items.range('A1:A4').values = [['A'], ['B'], ['C'], ['D']]
    const removed = items.cell('A2')
    const last = items.cell('A4')
    const area = items.range('A2:A4')
    const first = items.range('A1:A2')
    const otherArea = other.range('A1:A4')
    items.deleteRows(2, 2)
    items.insertRows(2, 2)
    items.cell('A2').value = 'new'
    expect(() => removed.address).toThrow('DELETED_OBJECT')
    expect(() => {
      removed.value = 'wrong'
    }).toThrow('DELETED_OBJECT')
    expect(items.cell('A2').value).toBe('new')
    expect(area.values).toEqual([['D']])
    expect(last.address).toBe('A4')
    expect(first.rowCount).toBe(1)
    items.insertRows(1)
    expect(last.address).toBe('A5')
    expect(otherArea.address).toBe('A1:A4')
    expect(() => items.insertRows(0)).toThrow('INVALID_ROW_RANGE')
    expect(() => items.deleteRows(1, -1)).toThrow('INVALID_ROW_RANGE')
    expect(() => items.insertRows(1, 1.5)).toThrow('INVALID_ROW_RANGE')
    items.cell('A1048576').value = 1
    expect(() => items.insertRows(1)).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED_ROW_EDIT' })
    )
    expect(last.address).toBe('A5')
    expect(last.value).toBe('D')
  })
  it('rejects misspelled and read-only properties and keeps duplicated slides independent', () => {
    const deck = Presentation.create()
    const page = deck.slides.add()
    const rect = page.addShape({ preset: 'rect', x: 4, y: 4, width: 20, height: 12 })
    expect(() => page.addShape({ preset: 'invalid', x: 0, y: 0, width: 20, height: 12 })).toThrow(
      expect.objectContaining({
        code: 'INVALID_PRESET',
        details: expect.objectContaining({
          parameter: 'preset',
          candidates: expect.arrayContaining(['ellipse'])
        })
      })
    )
    expect(() => rect.setStroke('#227788', 0)).not.toThrow()
    expect(() => rect.setStroke('#227788', -1)).toThrow('INVALID_BOUNDS')
    rect.remove()
    const box = page.addTextBox('初稿', { x: 10, y: 20, width: 100, height: 30 })
    expect(() => box.setMargins({})).toThrow(
      expect.objectContaining({
        code: 'INVALID_MARGINS',
        details: { relatedApi: 'Margins', issues: [{ parameter: 'options', reason: 'empty' }] }
      })
    )
    expect(() => box.setMargins({ left: 0, top: undefined })).not.toThrow()
    box.fontSize = 18
    expect(box.fontSize).toBe(18)
    expect(box.bounds).toMatchObject({ x: 10, y: 20, width: 100, height: 30 })
    expect(() => Reflect.set(box, 'fontsize', 13)).toThrow('fontsize')
    expect(() => Reflect.set(box, 'bounds', {})).toThrow('bounds')
    expect(() => {
      box.fontSize = 0
    }).toThrow('INVALID_FONT_SIZE')
    const copy = page.duplicate()
    copy.textBoxes[0].text = '副本'
    expect(deck.slides.get(1).textBoxes[0].text).toBe('初稿')
    expect(copy.textBoxes[0].text).toBe('副本')
    expect(() => deck.slides.get(0)).toThrow('INVALID_INDEX')
  })
  it('re-resolves native shapes after edits, rejects ambiguous matches and preserves table rows', () => {
    const deck = Presentation.create()
    const slide = deck.slides.add()
    const bounds = { x: 15, y: 30, width: 200, height: 40 }
    const title = slide.addTextBox('收入 4,820 元', bounds)
    const same = slide.textBoxes[0]
    slide.find('4,820').one().replace('5,060')
    expect(title.text).toBe('收入 5,060 元')
    expect(same.text).toBe(title.text)
    title.text = '标题'
    expect(title.text).toBe('标题')
    expect(same.text).toBe('标题')
    title.x = 40
    title.rotation = 90
    expect(same.bounds?.x).toBeCloseTo(120)
    expect(same.bounds?.y).toBeCloseTo(-50)
    expect(same.bounds?.width).toBeCloseTo(40)
    expect(same.bounds?.height).toBeCloseTo(200)
    expect(() => slide.addTable([['列一'], ['A', 'B']], bounds)).toThrow('INVALID_TABLE')
    const table = slide.addTable(
      [
        ['标题', '金额'],
        ['甲', '1,060 元']
      ],
      { ...bounds, y: 200 }
    )
    expect(() => slide.find('标题').one()).toThrow(
      expect.objectContaining({ code: 'AMBIGUOUS_MATCH' })
    )
    expect(() => table.cell(1, 3)).toThrow('INVALID_INDEX')
    expect(() => table.setRowHeight(0, 10)).toThrow(
      expect.objectContaining({
        code: 'INVALID_INDEX',
        details: { parameter: 'row', actual: 0, min: 1, max: 2 }
      })
    )
    expect(() => table.setColumnWidth(3, 10)).toThrow(
      expect.objectContaining({
        code: 'INVALID_INDEX',
        details: { parameter: 'column', actual: 3, min: 1, max: 2 }
      })
    )
    expect(table.rowCount).toBe(2)
    expect(table.columnCount).toBe(2)
    const cell = table.cell(2, 2)
    const hit = slide.find('1,060').one()
    hit.replace('6,000')
    expect(hit.text).toBe('6,000')
    expect(cell.text).toBe('6,000 元')
    cell.text = '7,000 元'
    expect(() => hit.text).toThrow('STALE_RANGE')
    const extra = deck.slides.add()
    extra.moveTo(1)
    expect(deck.slides.get(2).id).toBe(slide.id)
    slide.remove()
    expect(() => title.text).toThrow('DELETED_OBJECT')
    expect(() => cell.text).toThrow('DELETED_OBJECT')
    expect(() => slide.duplicate()).toThrow('DELETED_OBJECT')
  })
})
