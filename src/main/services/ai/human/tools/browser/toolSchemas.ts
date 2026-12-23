import { z } from 'zod/v4'

const tabId = z.string().trim().min(1).describe('打开或列出标签页时返回的 ID')

const instruction = z.string().trim().min(1)

export const browserOpenSchema = z.strictObject({
  url: z.string().trim().min(1),
  tabId: tabId.optional().describe('省略时新建标签页，指定时在该页导航')
})

export const browserListTabsSchema = z.strictObject({})

export const browserInspectSchema = z.strictObject({
  tabId,
  mode: z
    .enum(['extract', 'observe'])
    .describe('extract 返回所需正文，observe 返回候选动作及 actionId'),
  instruction: instruction.describe('需要提取的内容或查找的操作目标')
})

export const browserActSchema = z.strictObject({
  actionId: z
    .string()
    .trim()
    .min(1)
    .describe('来自 browser_inspect 的 observe 结果，仅可使用一次，失效时重新观察'),
  text: z.string().optional().describe('仅输入或按键动作可指定内容')
})

export const browserActInstructionSchema = z.strictObject({
  tabId,
  instruction
})

export const browserScrollSchema = z.strictObject({
  tabId,
  direction: z.enum(['up', 'down']).optional().describe('默认向下'),
  percentage: z.number().min(1).max(200).optional().describe('按可视区域高度计算的百分比，默认 80')
})

export const browserScreenshotSchema = z.strictObject({ tabId })
