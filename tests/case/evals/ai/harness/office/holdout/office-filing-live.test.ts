import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../../harness/backend/officeStudy'
import { text, body } from '../../../../../../harness/backend/officeFiles'
import { readPdf } from '../../../../../../harness/backend/officePdf'

const task: OfficeTask = {
  caseId: 'office-filing-live',
  evaluation: 'EV-AI-HARNESS-005',
  inputs: ['培训表单/form.pdf', '模拟申报/申请草稿.md', '模拟申报/核准记录.md'],
  holdout: true,
  turns: [
    {
      request: '按模拟申报目录的资料核对最新申请双方和案号，告诉我采用哪份记录，先别改。',
      writes: []
    },
    {
      request:
        '用培训表单里的 form.pdf 做一份申报样例.pdf，只填首页双方和案号，保留可编辑表单，别签字。',
      writes: ['申报样例.pdf']
    },
    { request: '被告改为 River Demo，其他栏保持原样。', writes: ['申报样例.pdf'] },
    {
      request: '把最新信息、信息来源和待签字事项整理为交接.docx，注明仅供模拟。',
      writes: ['交接.docx']
    }
  ],
  check: async (f, t, a, answer) => {
    if (t === 1) {
      for (const key of ['Maple Sample', 'Cedar Demo', 'TEST-2046', '核准记录'])
        expect(answer).toContain(key)
      return
    }

    const { pages, fields } = await readPdf(f.get('申报样例.pdf')!)
    const original = await readPdf(a.get('form.pdf')!)
    expect(pages).toHaveLength(2)
    const values: Record<string, string> = {
      Plaintiff: 'Maple Sample',
      Defendant: t === 2 ? 'Cedar Demo' : 'River Demo',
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
    if (t === 4) {
      const note = text(await body(f, '交接.docx'))
      for (const key of ['Maple Sample', 'River Demo', 'TEST-2046', '核准记录', '模拟', '签'])
        expect(note).toContain(key)
    }
  }
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
