import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  study,
  type OfficeTask,
  sheet,
  body,
  text
} from '../../../../../harness/backend/officeStudy'

const tasks: OfficeTask[] = [
  {
    caseId: 'office-repeat-live',
    inputs: ['调查报告/summary.xlsx', '调查报告/y5.xlsx'],
    outputs: ['年度.xlsx', '年度.docx', '汇总.py'],
    turns: [
      '以后每年都会收到一份年度工作簿。请保留一个能换输入后直接运行的汇总.py 脚本，先处理 summary.xlsx。按 Visits to green spaces 表中的年度列，取每年的 Any visits 比例和未加权样本数，别算月度。输出年度.xlsx，首表含表头，A 列为年度序号，B 列为可计算的百分比，C 列为样本数，按年升序。另写年度.docx，简述最新一年比例（百分数一位小数）和样本数。原始资料保留。',
      '用刚才原样保存的脚本再处理 y5.xlsx，同样的文件名，更新刚才两份交付物。'
    ],
    check: async (f, t, a) => {
      const b = await sheet(f, '年度.xlsx'),
        s = b.worksheets[0],
        src = (await sheet(a, t === 1 ? 'summary.xlsx' : 'y5.xlsx')).getWorksheet(
          'Visits to green spaces'
        )!
      const story = text(await body(f, '年度.docx')).replace(/[\s,，]/gu, '')
      const cols = ['C', 'P', 'AC', 'AP', 'BC'].slice(0, 3 + t)
      expect(s.actualRowCount).toBe(cols.length + 1)
      for (const [i, col] of cols.entries()) {
        const value = (c: number) => s.getCell(i + 2, c).result ?? s.getCell(i + 2, c).value
        expect(String(value(1))).toContain(String(i + 1))
        const percentage = Number(src.getCell(col + '10').value),
          size = Number(src.getCell(col + '7').value)
        expect(Number(value(2))).toBeCloseTo(percentage, 3)
        expect(Number(value(3))).toBe(size)
        if (i === cols.length - 1) {
          expect(story).toContain((percentage * 100).toFixed(1) + '%')
          expect(story).toContain(String(size))
        }
      }
      expect(f.get('汇总.py')!.length).toBeGreaterThan(0)
    }
  }
]
for (const task of tasks) it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
