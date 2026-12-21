import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  study,
  type OfficeTask,
  body,
  text,
  paragraphs
} from '../../../../../harness/backend/officeStudy'

const course = '中小学幼儿园教师培训课程指导标准(数学).docx'
const tasks: OfficeTask[] = [
  {
    caseId: 'office-course-live',
    inputs: ['tests/fixtures/workspace/' + course],
    outputs: [course],
    turns: [
      '直接编辑数学教师培训课程指导标准。只在小学“数学学科整体理解”下的第一个主题“数学学科的内容与教育价值”里，把【培训目标】标签改为【研修目标】。保留前面的示例、表格和其余全部文字。',
      '同一节第二个主题“数学课程的理念与数学学科核心素养”也改成【研修目标】，别的同名标签都不动。'
    ],
    check: async (f, t, a) => {
      const src = await body(a, course),
        out = await body(f, course)
      const before = paragraphs(src)
      const titles = ['数学学科的内容与教育价值', '数学课程的理念与数学学科核心素养']
      for (const title of titles.slice(0, t)) {
        const at = before.findIndex(
          (p, i) => p.endsWith(title) && before[i + 1]?.trim() === '【培训目标】'
        )
        expect(at).toBeGreaterThan(-1)
        before[at + 1] = before[at + 1].replace('培训目标', '研修目标')
      }
      expect(paragraphs(out)).toEqual(before)
      for (const p of [/<w:sectPr\b/gu, /<w:tbl\b/gu, /<w:tc\b/gu])
        expect(out.match(p)?.length).toBe(src.match(p)?.length)
    }
  },
  {
    caseId: 'office-brief-live',
    inputs: [
      '本周排期更新.txt',
      '财务与付款材料跟进.txt',
      '对外口径确认.txt',
      '交付合规同步记录.docx'
    ].map((s) => 'tests/fixtures/workspace/工作/' + s),
    outputs: ['外发周报.docx'],
    turns: [
      '根据工作目录中的四份记录拟一份外发周报.docx，用短标题和分段正文写进展、风险、复核负责人和下一步安排，写明复核和对外同步各在哪天。责任、排期和风险用最新文字口径，别把执行人与对外负责人混在一起。',
      '最终复核窗口提前到周三了，同步安排仍在周五。请改刚才那份周报，负责人和财务补件任务保持不变。'
    ],
    check: async (f, t) => {
      const src = await body(f, '外发周报.docx')
      const ps = paragraphs(src).filter((p) => p.trim())
      expect(ps.length).toBeGreaterThanOrEqual(4)
      const story = text(src).replace(/\s/gu, '')
      expect(story).toContain('保持跟进')
      expect(story).not.toMatch(/全部完成|风险已解除/u)
      expect(story).toMatch(/Alice[^。]{0,22}(复核|牵头)|(牵头|复核|合规负责人)[^。]{0,22}Alice/u)
      expect(story).toMatch(/Bob[^。]{0,40}付款|付款[^。]{0,40}Bob/u)
      expect(story).toMatch(/附件/u)
      const day = t === 1 ? '四' : '三'
      expect(story).toMatch(
        new RegExp('(?:周|星期)' + day + '[^。]{0,35}复核|复核[^。]{0,35}(?:周|星期)' + day)
      )
      expect(story).toMatch(/(周|星期)五/u)
      if (t === 2) expect(story).not.toMatch(/(周|星期)四/u)
    }
  }
]
for (const task of tasks) it(task.caseId, async () => runBackendCase(await study(task)))
