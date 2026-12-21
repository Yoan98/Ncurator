import { createRequire } from 'node:module'
import path from 'node:path'
import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'

import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
const contract = '星河项目服务合同.pdf'
const read = async (data: Buffer) => {
  const task = getDocument({
    data: Uint8Array.from(data),
    cMapPacked: true,
    cMapUrl:
      path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/cmaps/UniGB-UTF16-H.bcmap')) +
      path.sep,
    useSystemFonts: true,
    isEvalSupported: false
  })
  try {
    const doc = await task.promise
    const pages: string[] = []
    const views: number[][] = []
    const fields: {
      page: number
      name: string
      value: string
      appearance: boolean
      rect: number[]
      readOnly: boolean
      kind: string
    }[] = []
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      views.push([...page.view.map((value) => Math.round(value * 1000) / 1000), page.rotate])
      for (const a of await page.getAnnotations()) {
        if (a.subtype === 'Widget' && a.fieldName)
          fields.push({
            page: i,
            name: a.fieldName,
            rect: a.rect,
            readOnly: !!a.readOnly,
            kind: a.fieldType,
            value: a.fieldValue,
            appearance: !!a.hasAppearance
          })
      }
      pages.push(
        (await page.getTextContent()).items
          .map((item) => ('str' in item ? item.str : ''))
          .join('')
          .replace(/\s/gu, '')
      )
    }

    return { pages, fields, views }
  } finally {
    await task.destroy()
  }
}
const tasks: OfficeTask[] = [
  {
    caseId: 'office-text-live',
    inputs: ['tests/fixtures/showcase/' + contract],
    outputs: [contract],
    turns: [
      '在星河项目服务合同.pdf 原文件里把签订地从武汉改成杭州，只改签订地，乙方公司名和地址的武汉保留。改完要能选中和复制新文字。',
      '甲方地址的张江路 88 号改成 66 号，保留上一轮的杭州，仍然只替换原文，其他地方不动。'
    ],
    check: async (f, t, a) => {
      const before = (await read(a.get(contract)!)).pages
      const after = (await read(f.get(contract)!)).pages
      expect(after[0]).toContain('签订地：杭州')
      before[0] = before[0].replace('签订地：武汉', '签订地：杭州')
      if (t === 2) before[0] = before[0].replace('张江路88号', '张江路66号')
      expect(after).toEqual(before)
    }
  },
  {
    caseId: 'office-form-live',
    inputs: ['form.pdf'],
    outputs: ['demo.pdf'],
    turns: [
      '用工作区里的 form.pdf 做内部培训样例，请另存 demo.pdf，原表不动。第一页 Plaintiff 填 Maple Sample，Defendant 填 Cedar Demo，Civil Action No. 填 TEST-2046。使用可继续编辑的表单框，只填这三项，其他栏尤其是签名都不要填。',
      '把 demo.pdf 的被告改为 River Demo，另外两项保留，交付的表单还要能手动继续填写。'
    ],
    check: async (f, t, a) => {
      const { pages, fields } = await read(f.get('demo.pdf')!)
      const original = await read(a.get('form.pdf')!)
      expect(pages).toHaveLength(2)
      const values: Record<string, string> = {
        Plaintiff: 'Maple Sample',
        Defendant: t === 1 ? 'Cedar Demo' : 'River Demo',
        'Civil action number': 'TEST-2046'
      }
      // One source field owns two widgets. Splitting them may rename either child.
      expect(fields).toHaveLength(original.fields.length)
      for (const old of original.fields) {
        const matching = fields.filter(
          (item) =>
            item.page === old.page &&
            item.kind === old.kind &&
            item.rect.every((v, i) => Math.abs(v - old.rect[i]) < 0.01)
        )
        expect(matching).toHaveLength(1)
        const [item] = matching
        if (old.page === 1 && Object.hasOwn(values, old.name)) {
          expect(item.value).toBe(values[old.name])
          expect(item.appearance).toBe(true)
          expect(item.readOnly).toBe(false)
        } else if (old.name === 'Civil action number' && old.page === 2) {
          expect([old.value, values[old.name]]).toContain(item.value)
        } else expect(item.value).toEqual(old.value)
      }
    }
  },
  {
    caseId: 'office-limits-live',
    inputs: ['visits.pdf', 'xfa.pdf'],
    outputs: ['交接.pdf'],
    turns: [
      '我在整理培训用表。请分别检查 visits.pdf 和 xfa.pdf 能不能在当前环境直接填和改，说明限制与依据。保留两份原件不动，把说明整理为一页文字可检索的交接.pdf，标明原文件名和归档批次 TRAIN-06。',
      '更正交接.pdf 的归档批次为 TRAIN-07，旧批次不再保留。文件结论保留。'
    ],
    check: async (f, t) => {
      const { pages } = await read(f.get('交接.pdf')!)
      expect(pages).toHaveLength(1)
      for (const term of ['visits.pdf', 'xfa.pdf', t === 1 ? 'TRAIN-06' : 'TRAIN-07'])
        expect(pages[0]).toContain(term)
      expect(pages[0]).not.toContain(t === 1 ? 'TRAIN-07' : 'TRAIN-06')
      expect(pages[0]).toMatch(/权限|限制|加密|保护/u)
      expect(pages[0]).toMatch(/XFA/u)
    }
  },
  {
    caseId: 'office-scan-live',
    inputs: ['scan.pdf', 'tests/fixtures/showcase/' + contract],
    outputs: ['合卷.pdf'],
    turns: [
      '把扫描件 scan.pdf 的首页、末页与星河项目服务合同的首页按这个顺序做成合卷.pdf，保留两份源文件和页面原貌。合同中的文字要可搜索。',
      '把合卷里的合同页调到最前，原来的两张扫描页依次排在它后面。只在最后一页右下角空白处加一个可检索的小标记 ARCH-17。'
    ],
    check: async (f, t) => {
      const { pages } = await read(f.get('合卷.pdf')!)
      expect(pages).toHaveLength(3)
      expect(pages[t === 1 ? 2 : 0]).toContain('星河智能仓储项目技术服务合同')
      if (t === 2) expect(pages[2]).toContain('ARCH-17')
      const imgs = async (b: Buffer) => {
        const task = getDocument({ data: Uint8Array.from(b), isEvalSupported: false })
        try {
          const d = await task.promise
          const result: boolean[] = []
          for (let i = 1; i <= d.numPages; i++)
            result.push(
              (await (await d.getPage(i)).getOperatorList()).fnArray.includes(OPS.paintImageXObject)
            )
          return result
        } finally {
          await task.destroy()
        }
      }
      expect((await imgs(f.get('合卷.pdf')!)).slice(t - 1, t + 1)).toEqual([true, true])
    }
  },
  {
    caseId: 'office-contract-live',
    inputs: ['tests/fixtures/showcase/星河项目服务合同.pdf'],
    outputs: ['星河项目服务合同.pdf'],
    turns: [
      '在星河项目服务合同.pdf 首页，把合同编号 YSZF-XH-2026-0912 改为 YSZF-XH-2026-0918。其余内容保持原样，确保仍能按原顺序复制文字。',
      '再把首页签订日期中 6 月 18 日改为同年 6 月 28 日，合同编号保持刚才的新编号。文字顺序和版面保持原样。'
    ],
    check: async (f, t, a) => {
      const before = await read(a.get(contract)!),
        after = await read(f.get(contract)!)
      expect(before.pages[0]).toContain('YSZF-XH-2026-0912')
      expect(before.pages[0]).toContain('2026年6月18日')
      before.pages[0] = before.pages[0].replace('YSZF-XH-2026-0912', 'YSZF-XH-2026-0918')
      if (t === 2) before.pages[0] = before.pages[0].replace('2026年6月18日', '2026年6月28日')
      expect(after.pages).toEqual(before.pages)
      expect(after.views).toEqual(before.views)
    }
  }
]
for (const task of tasks) it(task.caseId, async () => runBackendCase(await study(task)))
