import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  study,
  type OfficeTask,
  archive,
  slides,
  slide
} from '../../../../../harness/backend/officeStudy'

const tasks: OfficeTask[] = [
  {
    caseId: 'office-launch-live',
    inputs: [],
    outputs: ['发布会.pptx'],
    turns: [
      '为虚构的离线录音笔“松墨 S1”做一份给门店培训用的五页中文发布演示，交付发布会.pptx。依次是产品亮相、嘈杂环境下的记录难题、离线转写和双麦降噪、录音到导出纪要的三步演示、首发信息。末页写 699 元和 9 月 18 日。请设计统一的版式，讲解文字我还要在演示文稿里直接改。',
      '只改发布会末页，首发改到 9 月 25 日，定价改为 649 元。把旧日期和旧定价都撤掉。'
    ],
    check: async (f, t) => {
      const z = await archive(f, '发布会.pptx')
      expect(slides(z)).toHaveLength(5)
      const pages = await Promise.all(
        [1, 2, 3, 4, 5].map((i) => slide(z, i).then((s) => s.replace(/\s/gu, '')))
      )
      expect(pages[0]).toContain('松墨S1')
      expect(pages[1]).toMatch(/嘈杂|吵|噪|听不清|听漏|纪要|记录/u)
      expect(pages[2]).toMatch(/离线/u)
      expect(pages[2]).toMatch(/双麦/u)
      expect(pages[3]).toMatch(/导出|纪要/u)
      expect(pages[4]).toContain(t === 1 ? '699' : '649')
      expect(pages[4]).toMatch(t === 1 ? /9[月./-]18/u : /9[月./-]25/u)
      if (t === 2) expect(pages[4]).not.toMatch(/699|9[月./-]18/u)
    }
  }
]
for (const task of tasks) it(task.caseId, async () => runBackendCase(await study(task)))
