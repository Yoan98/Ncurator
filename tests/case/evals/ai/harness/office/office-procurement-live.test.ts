import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'
import {
  body,
  text,
  checkQuote,
  archive,
  root,
  elements,
  relations,
  reference,
  type OfficeFiles
} from '../../../../../harness/backend/officeFiles'

const task: OfficeTask = {
  caseId: 'office-procurement-live',
  evaluation: 'EV-AI-HARNESS-004',
  inputs: ['采购/purchase.docx', '采购/quote.xlsx'],
  turns: [
    { request: '看看采购目录里的磋商文件，给我项目编号和项目名称，先别改文件。', writes: [] },
    {
      request:
        '这次是内部演练，直接在采购目录的 quote.xlsx 原文件里给厨房设备第一项双星洗碗池柜填上单价 1280，保留图片和公式，告诉我合价。',
      writes: ['quote.xlsx']
    },
    {
      request: '用项目编号和这项报价做份内审.docx，写清品名、数量、单价、合价，注明仅供演练。',
      writes: ['内审.docx']
    },
    {
      request: '单价改成 1460，直接更新原来的 quote.xlsx 和内审.docx。',
      writes: ['quote.xlsx', '内审.docx']
    },
    {
      request:
        '在内审材料末尾另起一页做签批页，把最新版报价表嵌入为可打开的附件。经办人用可填写的文本控件，底下的横线长度固定，再加日期控件和“已复核”复选框。',
      writes: ['内审.docx']
    },
    {
      request: '经办人填李明，日期填 2026 年 12 月 18 日，勾选已复核，附件和原报价都别动。',
      writes: ['内审.docx']
    }
  ],
  check: async (f, t, a, answer) => {
    const id = 'GDCS-HQ2026-724'
    const reply = answer.replace(/[\s,，*]/gu, '')
    if (t === 1) {
      expect(reply).toContain(id)
      expect(reply).toContain('横琴粤澳深度合作区城市规划和建设局原建筑业安全培训学校拆除工程项目')
      return
    }
    const price = t >= 4 ? 1460 : 1280
    await checkQuote(f, price, a)
    if (t === 2) {
      expect(reply).toContain('2560')
      return
    }
    const doc = await body(f, '内审.docx')
    const report = text(doc).replace(/[\s,，]/gu, '')
    for (const key of [id, '双星洗碗池柜', '演练', String(price), String(price * 2)])
      expect(report).toContain(key)
    if (t >= 5) await checkApproval(f, t === 6)
    const separated = text(doc.replaceAll('</w:p>', '</w:p><w:t> </w:t>'))
    expect(separated).toMatch(/(?<![\d.])2(?:\.0+)?(?![\d.])|[两二]\s*[台个套组件只]/u)
  }
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)

async function checkApproval(files: OfficeFiles, filled: boolean) {
  const zip = await archive(files, '内审.docx')
  const part = 'word/document.xml'
  const doc = await root(zip, part)
  const nodes = elements(doc, '*')
  const page = nodes.findLastIndex(
    (e) =>
      (e.localName === 'br' && e.getAttribute('w:type') === 'page') ||
      (e.localName === 'pageBreakBefore' &&
        !['0', 'false'].includes(e.getAttribute('w:val') ?? '')) ||
      (e.localName === 'sectPr' &&
        e.parentNode?.nodeName === 'w:pPr' &&
        elements(e, 'type')[0]?.getAttribute('w:val') !== 'continuous')
  )
  expect(page).toBeGreaterThan(0)
  const appendix = nodes.slice(page + 1)
  const control = (kind: string) => {
    const item = appendix.find(
      (e) => e.localName === 'sdt' && elements(e, 'sdtPr').some((pr) => elements(pr, kind).length)
    )
    if (!item) throw Error('Missing Word control ' + kind)
    expect(elements(item, 'lock')[0]?.getAttribute('w:val') ?? '').not.toMatch(
      /contentLocked|sdtContentLocked/u
    )
    return item
  }
  const name = control('text'),
    date = control('date'),
    box = control('checkbox')
  const content = (e: Element) => elements(e, 'sdtContent')[0].textContent?.trim()
  if (filled) {
    expect(content(name)).toBe('李明')
    expect(elements(date, 'date')[0].getAttribute('w:fullDate')).toMatch(/^2026-12-18/u)
    expect(content(date)?.replace(/\D/gu, '')).toBe('20261218')
  } else {
    expect(content(name)).not.toBe('李明')
    // The request does not prescribe an initial date. A default must agree with the displayed value.
    const initial = elements(date, 'date')[0].getAttribute('w:fullDate')
    if (initial) {
      expect(Number.isFinite(Date.parse(initial))).toBe(true)
      expect(content(date)?.replace(/\D/gu, '')).toBe(initial.slice(0, 10).replaceAll('-', ''))
    }
  }
  expect(
    ['1', 'true', 'on'].includes(elements(box, 'checked')[0]?.getAttribute('w14:val') ?? '')
  ).toBe(filled)
  const cell = appendix.find((e) => e.localName === 'tc' && elements(e, 'sdt').includes(name))
  const table = appendix.find((e) => e.localName === 'tbl' && elements(e, 'sdt').includes(name))
  const paragraph = appendix.find((e) => e.localName === 'p' && elements(e, 'sdt').includes(name))
  const hasLine = (node: Element) =>
    elements(node, 'bottom').some(
      (line) => !['nil', 'none', ''].includes(line.getAttribute('w:val') ?? '')
    )
  const fixedCell =
    table &&
    cell &&
    elements(table, 'tblLayout')[0]?.getAttribute('w:type') === 'fixed' &&
    Number(elements(cell, 'tcW')[0]?.getAttribute('w:w')) > 0 &&
    (hasLine(cell) || elements(table, 'tblBorders').some(hasLine))
  const fixedParagraph =
    paragraph &&
    (elements(paragraph, 'pBdr').some(hasLine) ||
      (elements(paragraph, 'tab').some(
        (tab) =>
          tab.getAttribute('w:leader') === 'underscore' && Number(tab.getAttribute('w:pos')) > 0
      ) &&
        elements(paragraph, 'tab').some((tab) => tab.parentNode?.nodeName === 'w:r')))
  expect(Boolean(fixedCell || fixedParagraph), 'Fixed signature line').toBe(true)
  const embedded = appendix.filter(
    (e) => e.localName === 'OLEObject' && e.getAttribute('Type') === 'Embed'
  )
  expect(embedded).toHaveLength(1)
  const id = reference(embedded[0])
  if (!id) throw Error('Missing Word attachment relationship')
  const target = (await relations(zip, part))('package', id)
  expect((await zip.file(target)!.async('nodebuffer')).equals(files.get('quote.xlsx')!)).toBe(true)
}
