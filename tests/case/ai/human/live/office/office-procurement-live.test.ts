import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'
import { body, text, checkQuote } from '../../../../../harness/backend/officeFiles'

const task: OfficeTask = {
  caseId: 'office-procurement-live',
  inputs: ['采购/purchase.docx', '采购/quote.xlsx'],
  turns: [
    { request: '看看采购目录里的磋商文件，给我项目编号和项目名称，先别改文件。', writes: [] },
    {
      request:
        '价格清单另做内部演练，给厨房设备第一项双星洗碗池柜填上单价 1280，保留图片和公式，告诉我合价。',
      writes: ['quote.xlsx']
    },
    {
      request: '用项目编号和这项报价做份内审.docx，写清品名、数量、单价、合价，注明仅供演练。',
      writes: ['内审.docx']
    },
    { request: '单价改成 1460，报价和内审材料一起更新。', writes: ['quote.xlsx', '内审.docx'] }
  ],
  check: async (f, t, a, answer) => {
    const id = 'GDCS-HQ2026-724'
    const reply = answer.replace(/[\s,，*]/gu, '')
    if (t === 1) {
      expect(reply).toContain(id)
      expect(reply).toContain('横琴粤澳深度合作区城市规划和建设局原建筑业安全培训学校拆除工程项目')
      return
    }
    const price = t === 4 ? 1460 : 1280
    await checkQuote(f, price, a)
    if (t === 2) {
      expect(reply).toContain('2560')
      return
    }
    const doc = await body(f, '内审.docx')
    const report = text(doc).replace(/[\s,，]/gu, '')
    for (const key of [id, '双星洗碗池柜', '演练', String(price), String(price * 2)])
      expect(report).toContain(key)
    const separated = text(doc.replaceAll('</w:p>', '</w:p><w:t> </w:t>'))
    expect(separated).toMatch(/(?<![\d.])2(?:\.0+)?(?![\d.])|[两二]\s*[台个套组件只]/u)
  }
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
