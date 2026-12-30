import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { DOMParser } from '@xmldom/xmldom'

describe('AI excel SDK', () => {
  it('excel-create-read-edit', async () => {
    await runBackendCase({
      caseId: 'excel-create-read-edit',
      evaluation: 'EV-AI-ENGINE-002',
      domain: 'ai',
      suite: 'engine',
      groups: ['excel'],
      harnessMode: 'engine-real',
      fixtures: [],
      runMode: 'single',
      description: '验证二维写入、公式重算、无多余工作表、只读扩展名与新建回退。',
      execute: async (runtime) => {
        const cwd = runtime.workspaceRoot
        const ctx = runtime.createAiRunContext()
        const script = (source: string) => runDocumentScript(ctx, cwd, source)
        const file = path.join(cwd, 'report.xlsx')
        await script(`import {Workbook} from '@ncurator/excel'
const book=Workbook.create(), sheet=book.sheets.add('明细')
sheet.range('A1:B3').values=[['名称','金额'],['一',100],['二',50]]
sheet.cell('B4').formula='=SUM(B2:B3)'
await book.saveAs('report.xlsx')
sheet.cell('B2').value=125
await book.save()`)
        const actual = new ExcelJS.Workbook()
        await actual.xlsx.readFile(file)
        expect(actual.worksheets.map((sheet) => sheet.name)).toEqual(['明细'])
        expect(actual.worksheets[0].getCell('B4').value).toEqual({
          formula: 'SUM(B2:B3)',
          result: 175
        })
        const metadata = 'docMetadata/LabelInfo.xml'
        const type =
          'http://schemas.microsoft.com/office/2020/02/relationships/classificationlabels'
        const contentType = 'application/vnd.ms-office.classificationlabels+xml'
        const label = Buffer.from(
          '<clbl:labelList xmlns:clbl="http://schemas.microsoft.com/office/2020/mipLabelMetadata"><clbl:label id="00000000-0000-0000-0000-000000000001" enabled="1"/></clbl:labelList>'
        )
        const zip = await JSZip.loadAsync(await fs.readFile(file))
        const rels = '_rels/.rels'
        const types = '[Content_Types].xml'
        zip.file(metadata, label)
        // rId1 is reused by the writer for the workbook itself.
        zip.file(
          rels,
          (await zip.file(rels)!.async('string'))
            .replace('Id="rId1"', 'Id="rId100"')
            .replace(
              '</Relationships>',
              `<Relationship Id="rId1" Type="${type}" Target="${metadata}"/></Relationships>`
            )
        )
        zip.file(
          types,
          (await zip.file(types)!.async('string')).replace(
            '</Types>',
            `<Override PartName="/${metadata}" ContentType="${contentType}"/></Types>`
          )
        )
        const source = await zip.generateAsync({ type: 'nodebuffer' })
        await fs.writeFile(path.join(cwd, 'classified.xlsx'), source)
        const labels = runtime.createAiRunContext({ runId: runtime.runId + '-labels' })
        for (const edit of [
          "const book=await Workbook.open('classified.xlsx');book.sheets.add('核对');await book.saveAs('copy.xlsx')",
          "const book=await Workbook.open('copy.xlsx');book.sheets.get('核对').cell('A1').value=1;await book.save()"
        ]) {
          await runDocumentScript(labels, cwd, `import {Workbook} from '@ncurator/excel';${edit}`)
          const saved = await JSZip.loadAsync(await fs.readFile(path.join(cwd, 'copy.xlsx')))
          expect(await saved.file(metadata)?.async('nodebuffer')).toEqual(label)
          const elements = async (part: string, tag: string) =>
            Array.from(
              new DOMParser()
                .parseFromString(await saved.file(part)!.async('string'), 'application/xml')
                .getElementsByTagName(tag)
            )
          const relationships = await elements(rels, 'Relationship')
          expect(new Set(relationships.map((r) => r.getAttribute('Id'))).size).toBe(
            relationships.length
          )
          expect(
            relationships
              .filter((r) => r.getAttribute('Type') === type)
              .map((r) => r.getAttribute('Target'))
          ).toEqual([metadata])
          expect(
            (await elements(types, 'Override'))
              .filter((r) => r.getAttribute('PartName') === '/' + metadata)
              .map((r) => r.getAttribute('ContentType'))
          ).toEqual([contentType])
        }
        expect(await fs.readFile(path.join(cwd, 'classified.xlsx'))).toEqual(source)
        expect(await labels.finalizeRunFileChanges()).toHaveLength(1)
        const copy = path.join(cwd, 'locked.xlsm')
        await fs.copyFile(file, copy)
        const output = await script(`import {Workbook} from '@ncurator/excel'
const file=await Workbook.open('locked.xlsm')
const sheet=file.sheets.get(1)
console.log(sheet.cell('B2').value)
try{sheet.cell('B2').value=0}catch(e){console.log(e.code)}
try{await file.saveAs('unsupported.xlsx')}catch(e){console.log(e.code)}`)
        expect(output).toContain('125')
        expect(output.match(/UNSUPPORTED_WRITE/g)).toHaveLength(2)
        expect(await fs.readFile(copy)).toEqual(await fs.readFile(file))
        await expect(fs.access(path.join(cwd, 'unsupported.xlsx'))).rejects.toThrow()
        const records = await ctx.finalizeRunFileChanges()
        expect(records).toHaveLength(1)
        expect(records[0].operation).toBe('created')
        expect(
          (await runtime.aiFileChangeService.revertRecord({ changeId: records[0].id }))
            .success
        ).toBe(true)
        await expect(fs.access(file)).rejects.toThrow()
      },
      assert: async () => {}
    })
  })
})
