import { it } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'
import { checkOrders } from '../../../../../harness/backend/officeOrders'

const task: OfficeTask = {
  caseId: 'office-orders-live',
  evaluation: 'EV-AI-HARNESS-004',
  inputs: ['出库管理/出库.xlsx', '出库管理/交付摘要.docx'],
  turns: [
    {
      request:
        '只统计已完成的出库订单，在原表新增交付汇总，按站点列出订单数、设备台数和应收款，金额按数量乘单价算。',
      writes: ['出库.xlsx']
    },
    {
      request: '直接在交付摘要.docx 原文件里填好四处空，站点填设备台数最多的那个，保留原文和页脚。',
      writes: ['交付摘要.docx']
    },
    {
      request: 'D008 和 D026 取消了，更新原始状态、汇总和摘要，其他记录不动。',
      writes: ['出库.xlsx', '交付摘要.docx']
    },
    {
      request:
        '在出库表里加一张“站点透视”，用能刷新的数据透视表按站点、订单状态汇总设备台数，横向打印，宽度限制在一页。',
      writes: ['出库.xlsx']
    },
    {
      request: 'D008 恢复完成，更新原始状态、交付汇总、透视表和摘要，D026 仍取消。',
      writes: ['出库.xlsx', '交付摘要.docx']
    }
  ],
  check: checkOrders
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
