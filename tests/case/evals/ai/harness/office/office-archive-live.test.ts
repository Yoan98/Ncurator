import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'
import { checkChineseFields, readPdf } from '../../../../../harness/backend/officePdf'

const task: OfficeTask = {
  caseId: 'office-archive-live',
  evaluation: 'EV-AI-HARNESS-004',
  inputs: ['合同/星河项目服务合同.pdf', '合同/珠海市轨道交通工程档案验收归档指南.pdf'],
  turns: [
    {
      request:
        '直接修改星河项目服务合同.pdf 原文件，把签订地改成杭州，公司名和地址里的武汉保留，文字仍要能复制。',
      writes: ['星河项目服务合同.pdf']
    },
    {
      request:
        '从珠海轨道交通归档指南里抽出印刷页码第 19 页的流程图和第 167 页的竣工图折叠方法，按这个顺序和刚改的合同首页合成合卷.pdf，保留原貌，合同文字可搜索。',
      writes: ['合卷.pdf']
    },
    {
      request:
        '在合卷.pdf 原文件里把合同页移到最前，两张附图顺序不变，只在末页右下角页码上方空白处加可检索的 ARCH-17。',
      writes: ['合卷.pdf']
    },
    {
      request:
        '另做一页可填写的交接单.pdf，包含接收人文本框、已核对复选框和归档方式下拉框，选项为纸质和电子。把合卷作为文件附件嵌进去，合卷本身不要动。',
      writes: ['交接单.pdf']
    },
    {
      request: '接收人填李明，勾选已核对，归档方式选电子，保留可编辑字段和原附件。',
      writes: ['交接单.pdf']
    }
  ],
  check: async (f, t, a) => {
    const name = '星河项目服务合同.pdf'
    const before = (await readPdf(a.get(name)!)).pages
    before[0] = before[0].replace('签订地：武汉', '签订地：杭州')
    expect(before[0]).toContain('签订地：杭州')
    expect((await readPdf(f.get(name)!)).pages).toEqual(before)
    if (t === 1) return
    if (t >= 4) await checkReceipt(f.get('交接单.pdf')!, f.get('合卷.pdf')!, t === 5)
    const source = await readPdf(a.get('珠海市轨道交通工程档案验收归档指南.pdf')!, [23, 171])
    const result = await readPdf(f.get('合卷.pdf')!, t === 2 ? [1, 2] : [2, 3])
    expect(result.pages).toHaveLength(3)
    expect(result.pages[t === 2 ? 2 : 0]).toBe(before[0])
    expect(result.marks).toHaveLength(t === 2 ? 0 : 1)
    if (t >= 3) {
      const [[page, x, y]] = result.marks
      expect(page).toBe(3)
      expect(x).toBeGreaterThan(0.65)
      expect(y).toBeGreaterThan(0.75)
      expect(y).toBeLessThan(0.94)
      expect(Math.max(x, y)).toBeLessThan(1)
    }
    for (const [i, pixels] of source.scans.entries()) {
      const copy = result.scans[i]
      expect(copy.length).toBe(pixels.length)
      let diff = 0
      for (let k = 0; k < pixels.length; k++) {
        if (t >= 3 && i === 1 && k > pixels.length * 0.7 && Math.floor(k / 4) % 320 > 192) continue
        diff += Math.abs(pixels[k] - copy[k])
      }
      expect(diff / pixels.length).toBeLessThan(1)
    }
  }
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)

async function checkReceipt(receipt: Buffer, bundle: Buffer, filled: boolean) {
  const { pages, fields, attachments } = await readPdf(receipt)
  expect(pages).toHaveLength(1)
  expect(attachments).toHaveLength(1)
  expect(attachments[0].equals(bundle)).toBe(true)
  expect(fields).toHaveLength(3)
  expect(new Set(fields.map((field) => field.name)).size).toBe(3)
  for (const field of fields) {
    expect(field.readOnly).toBe(false)
    expect(field.rect[2]).toBeGreaterThan(field.rect[0])
    expect(field.rect[3]).toBeGreaterThan(field.rect[1])
  }
  const name = fields.find((field) => field.kind === 'Tx')
  const box = fields.find((field) => field.checkbox)
  const menu = fields.find((field) => field.combo)
  expect(menu?.options.slice().sort()).toEqual(['电子', '纸质'])
  expect(name?.value).toBe(filled ? '李明' : '')
  expect(box).toBeDefined()
  expect(!!box?.value && box.value !== 'Off').toBe(filled)
  if (filled) {
    expect(menu?.value).toBe('电子')
    await checkChineseFields(receipt, [name!.name, menu!.name])
    expect(fields.every((field) => field.appearance)).toBe(true)
  }
}
