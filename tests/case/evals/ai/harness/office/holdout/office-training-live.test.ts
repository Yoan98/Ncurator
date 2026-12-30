import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../../harness/backend/officeStudy'
import { text, body, archive } from '../../../../../../harness/backend/officeFiles'
import { slideParts, slideTextOnCanvas } from '../../../../../../harness/backend/officeCharts'
import { readPdf } from '../../../../../../harness/backend/officePdf'

const task: OfficeTask = {
  caseId: 'office-training-live',
  evaluation: 'EV-AI-HARNESS-005',
  inputs: ['培训资料/门店安全指引.md'],
  holdout: true,
  turns: [
    {
      request: '根据培训资料里的门店安全指引做一份培训.docx，包含核心步骤和练习题。',
      writes: ['培训.docx']
    },
    {
      request: '再做一份培训.pptx 和一页可搜索的速查.pdf，店员可以直接拿来用。',
      writes: ['培训.pptx', '速查.pdf']
    },
    {
      request: '上报时限改为 15 分钟，三份材料同步更新，保留其余要求。',
      writes: ['培训.docx', '培训.pptx', '速查.pdf']
    }
  ],
  check: async (f, t) => {
    const handout = text(await body(f, '培训.docx'))
    expect(handout).toMatch(/练习|问题|测验|思考|[？?]/u)
    const materials = [handout]
    if (t >= 2) {
      const ppt = await archive(f, '培训.pptx')
      const parts = await slideParts(ppt)
      materials.push((await Promise.all(parts.map((p) => slideTextOnCanvas(ppt, p)))).join(''))
      const { pages } = await readPdf(f.get('速查.pdf')!)
      expect(pages).toHaveLength(1)
      materials.push(pages[0])
    }
    for (const material of materials) {
      const content = material.replace(/\s/gu, '')
      for (const pattern of [
        /停用|停止使用|停止操作/u,
        /标[识志记]|挂牌|挂[牌签]/u,
        /店长/u,
        /编号|设备号|设备ID/u,
        /时间|时刻/u,
        /确认|批准|许可/u
      ])
        expect(content).toMatch(pattern)
      const old = /30分钟|三十分钟|半小时/u
      const next = /15分钟|十五分钟|一刻钟/u
      expect(content).toMatch(t === 3 ? next : old)
      expect(content).not.toMatch(t === 3 ? old : next)
    }
  }
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
