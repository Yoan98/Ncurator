import { z } from 'zod/v4'

export const weekdays = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday'
] as const
const id = z
  .string()
  .trim()
  .min(1)
  .describe('scheduled_task_list 或 scheduled_task_create 返回的任务 ID')
export const SCHEDULED_TASK_LIST_SCHEMA = z.strictObject({})
export const SCHEDULED_TASK_CREATE_SCHEMA = z.strictObject({
  name: z.string().trim().min(1).describe('任务名称'),
  description: z.string().trim().min(1).describe('执行时的完整任务说明'),
  day: z.enum(['daily', ...weekdays]).describe('daily 表示每天，具体星期表示每周的执行日'),
  timeOfDay: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .describe('执行时间 HH:mm')
})
export const SCHEDULED_TASK_UPDATE_SCHEMA = SCHEDULED_TASK_CREATE_SCHEMA.partial()
  .extend({
    id,
    description: SCHEDULED_TASK_CREATE_SCHEMA.shape.description
      .optional()
      .describe('执行时的完整任务说明。含资料引用的任务描述请在界面编辑。'),
    enabled: z.boolean().optional().describe('是否启用')
  })
  .refine(
    (input) => Object.entries(input).some(([k, v]) => k !== 'id' && v !== undefined),
    '至少需要修改一个字段'
  )
export const SCHEDULED_TASK_DELETE_SCHEMA = z.strictObject({ id })
