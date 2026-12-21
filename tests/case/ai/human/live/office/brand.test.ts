import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  study,
  type OfficeTask,
  slide,
  slides,
  archive,
  xml,
  text
} from '../../../../../harness/backend/officeStudy'

const original = '品牌策略提案.pptx'
const tasks: OfficeTask[] = [
  {
    caseId: 'office-brand-live',
    inputs: ['tests/fixtures/workspace/' + original],
    outputs: [original],
    turns: [
      '把品牌策略提案.pptx 最后增加一页“试点预算”，沿用现有风格，保留前面全部页面。放一张能在 PPT 里直接改的表格，按元列出调研 18000、设计 32000、投放 50000 和合计。',
      '试点投放预算降到 42000 元，请更新刚才表里的投放和合计，表格仍需可编辑。'
    ],
    check: async (f, t, a) => {
      const old = await archive(a, original),
        out = await archive(f, original),
        n = slides(old).length
      expect(slides(out)).toHaveLength(n + 1)
      for (let i = 1; i <= n; i++) expect(await slide(out, i)).toBe(await slide(old, i))
      const raw = await xml(out, 'ppt/slides/slide' + (n + 1) + '.xml')
      expect(text(raw)).toContain('试点预算')
      const table = raw.match(/<a:tbl\b[\s\S]*?<\/a:tbl>/u)?.[0]
      expect(table).toBeTruthy()
      const rows = [...table!.matchAll(/<a:tr\b[\s\S]*?<\/a:tr>/gu)].map((m) =>
        text(m[0]).replace(/[,，\s]/gu, '')
      )
      for (const [key, value] of Object.entries({
        调研: 18000,
        设计: 32000,
        投放: t === 1 ? 50000 : 42000,
        合计: t === 1 ? 100000 : 92000
      })) {
        expect(rows.find((row) => row.includes(key))).toContain(String(value))
      }
    }
  }
]
for (const task of tasks) it(task.caseId, async () => runBackendCase(await study(task)))
