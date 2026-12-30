import { it } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'
import { checkRetail } from '../../../../../harness/backend/officeRetail'

const task: OfficeTask = {
  caseId: 'office-retail-live',
  evaluation: 'EV-AI-HARNESS-004',
  inputs: ['财务/retail.xlsx'],
  turns: [
    {
      request:
        '国内团队要复盘跨境订单。用零售交易原始明细做销量.xlsx，只看法国、德国、葡萄牙，统计全期正销量，不筛客户和发票。首表用中文国名和销量两列，每国一行。',
      writes: ['销量.xlsx']
    },
    { request: '现在退货也要冲减，更新成净销量。', writes: ['销量.xlsx'] },
    { request: '加一列用公式算各国占比，再做张能编辑的净销量柱形图。', writes: ['销量.xlsx'] }
  ],
  check: checkRetail
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
