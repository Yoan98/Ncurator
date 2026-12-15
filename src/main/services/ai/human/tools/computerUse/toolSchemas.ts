import { z } from 'zod/v4'

export const computerUseReferenceSchema = z.strictObject({})
export const computerUseCodeSchema = z.strictObject({
  code: z
    .string()
    .min(1)
    .describe(
      '在当前任务中执行的 TypeScript 程序。可用全局 cua、顶层 await 和 inspect，应用与窗口对象可跨调用复用。'
    ),
  description: z.string().trim().min(1).describe('本次操作目的的简短说明。'),
  timeoutMs: z
    .number()
    .positive()
    .max(600000)
    .optional()
    .describe(
      '单次程序的时间预算，单位为毫秒，包含嵌套调用和等待授权的时间。默认 120000，上限 600000。'
    )
})
export type ComputerUseProgram = z.infer<typeof computerUseCodeSchema>
