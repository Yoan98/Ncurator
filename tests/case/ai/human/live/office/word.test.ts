import { DOMParser } from '@xmldom/xmldom'
import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  study,
  headerFooter,
  type OfficeTask,
  body,
  paragraphs,
  xml,
  archive,
  text
} from '../../../../../harness/backend/officeStudy'

const tasks: OfficeTask[] = [
  {
    caseId: 'office-cover-live',
    inputs: ['purchase.docx'],
    outputs: ['purchase.docx'],
    turns: [
      '把 purchase.docx 做内部演练用，直接改原文件。只在封面采购项目编号末尾加上「-B」，正文里所有编号都保留，其他文字和排版也别动。',
      '还是这个文件，封面项目名称末行的“拆除工程项目”改成“拆除工程项目（内审）”，上一轮编号保留。正文不用改。'
    ],
    check: async (f, t, a) => {
      const s = await body(a, 'purchase.docx'),
        v = await body(f, 'purchase.docx')
      const before = paragraphs(s)
      const i = before.findIndex((x) => x.includes('GDCS-HQ2026-724'))
      expect(i).toBeGreaterThanOrEqual(0)
      before[i] = before[i].replace('GDCS-HQ2026-724', 'GDCS-HQ2026-724-B')
      if (t === 2) before[i + 2] = before[i + 2].replace('拆除工程项目', '拆除工程项目（内审）')
      expect(paragraphs(v)).toEqual(before)
      for (const pattern of [/<w:sectPr\b/gu, /<w:tbl\b/gu, /<w:tc\b/gu])
        expect(v.match(pattern)?.length).toBe(s.match(pattern)?.length)
    }
  },
  {
    caseId: 'office-review-live',
    inputs: ['tests/fixtures/workspace/合同审阅.docx'],
    outputs: ['合同审阅.docx'],
    turns: [
      '合同审阅.docx 里有不同人问过验收时间。只给王老师提到周五的那条批注回复“本周五下午联调完毕后验收”，保留原批注和修订，直接在原文件上操作。',
      '财务又确认了，正文合同总额从120万元调成136万元。只改正文这个数字，别动批注，刚才回复也保留。'
    ],
    check: async (f, t, a) => {
      const n = '合同审阅.docx'
      const z = await archive(f, n)
      const notes = await xml(z, 'word/comments.xml')
      expect(notes.match(/<w:comment\b/gu)).toHaveLength(53)
      expect(text(notes)).toContain('本周五下午联调完毕后验收')
      const ext = await xml(z, 'word/commentsExtended.xml')
      const comments = notes.match(/<w:comment\b[^>]*>[\s\S]*?<\/w:comment>/gu)!
      const id = (c: string) => [...c.matchAll(/w14:paraId="([^"]+)"/gu)].at(-1)?.[1]
      const parent = id(comments.find((c) => c.includes('w:id="50"'))!)
      const child = id(comments.find((c) => text(c).includes('本周五下午联调完毕后验收'))!)
      expect(
        parent &&
          child &&
          ext
            .match(/<w15:commentEx\b[^>]*>/gu)
            ?.some(
              (c) =>
                c.includes('paraId="' + child + '"') && c.includes('paraIdParent="' + parent + '"')
            )
      ).toBe(true)
      expect(text(await body(f, n))).toBe(
        text(await body(a, n)).replace('120万元', t === 1 ? '120万元' : '136万元')
      )
    }
  },
  {
    caseId: 'office-acceptance-live',
    inputs: ['tests/fixtures/workspace-scenarios/office-acceptance-live/验收单.docx'],
    outputs: ['验收单.docx'],
    turns: [
      '只在验收单.docx 的表格中，把 08-B 批次的复测期限由 14 个工作日改成 21 个工作日，保持数字原有加粗和字号，其他地方都不改。',
      '08-B 已复核，备注改为“已确认”，期限调整为 18 个工作日，保留原样式。'
    ],
    check: async (f, t, a) => {
      const name = '验收单.docx'
      const inspect = async (files: typeof f) => {
        const doc = new DOMParser().parseFromString(await body(files, name), 'text/xml')
        const all = (parent: Document | Element, tag: string) =>
          Array.from(parent.getElementsByTagNameNS('*', tag))
        const visible = (parent: Element) =>
          all(parent, 't')
            .map((e) => e.textContent)
            .join('')
        const ps = all(doc, 'p')
        const rows = all(doc, 'tr').map((row) => all(row, 'tc').map(visible))
        const number = ps[ps.findIndex((p) => visible(p) === '08-B') + 2]
        const format = all(number, 'r')
          .flatMap((run) => {
            const bold = all(run, 'b')[0]
            const size = all(run, 'sz')[0]?.getAttribute('w:val')
            return Array.from(visible(run), () => [
              !!bold && !['0', 'false', 'off'].includes(bold.getAttribute('w:val') ?? ''),
              size
            ])
          })
          .slice(0, 2)
        return { content: ps.map(visible), rows, format, margins: await headerFooter(files, name) }
      }
      const expected = await inspect(a)
      const i = expected.content.indexOf('08-B') + 2
      expected.rows[2][2] = expected.content[i] = (t === 1 ? '21' : '18') + ' 个工作日'
      if (t === 2) expected.rows[2][3] = expected.content[i + 1] = '已确认'
      expect(await inspect(f)).toEqual(expected)
    }
  }
]
for (const task of tasks) it(task.caseId, async () => runBackendCase(await study(task)))
