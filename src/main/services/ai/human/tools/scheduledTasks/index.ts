import { bindTool } from '../utils/bindTool'
import type { ToolFamilyDefinition } from '../types'
import { createToolEventEmitter } from '../utils/toolEvents'
import { weekdays } from './toolSchemas'
import type { ScheduledTaskListItemOutput } from './outputTypes'

const toListItem = (task: {
  id: string
  name: string
  description: string
  scheduleType: 'daily' | 'weekly'
  timeOfDay: string
  weekday: number | null
  enabled: boolean
}): ScheduledTaskListItemOutput => ({
  id: task.id,
  name: task.name,
  description: task.description,
  scheduleType: task.scheduleType,
  timeOfDay: task.timeOfDay,
  weekday: task.weekday,
  enabled: task.enabled
})

const schedule = (day: 'daily' | (typeof weekdays)[number]) =>
  day === 'daily'
    ? { scheduleType: 'daily' as const, weekday: null }
    : { scheduleType: 'weekly' as const, weekday: weekdays.indexOf(day) }

export const scheduledTasksToolFamily: ToolFamilyDefinition = {
  familyId: 'scheduled-tasks',
  buildTools: ({ ctx, runId, taskId }) => {
    const emitter = createToolEventEmitter({ ctx, runId, taskId })
    const service = () => {
      ctx.checkCancelled()
      if (!ctx.scheduledTaskService) throw new Error('定时任务服务不可用')
      return ctx.scheduledTaskService
    }
    return [
      bindTool('scheduled_task_list', {
        emitter,
        execute: async () => ({
          tasks: (await service().listForPartner(ctx.partnerOwnerId ?? ctx.partnerId)).map(
            toListItem
          )
        })
      }),
      bindTool('scheduled_task_create', {
        emitter,
        execute: async ({ name, description, day, timeOfDay }) => {
          const result = await service().saveForPartner(ctx.partnerOwnerId ?? ctx.partnerId, {
            name,
            description,
            timeOfDay,
            ...schedule(day),
            contentNodes: [{ kind: 'text', text: description }],
            selectedReferences: []
          })
          if (!result.success || !result.task) throw new Error(result.error || '创建定时任务失败')
          return { id: result.task.id }
        }
      }),
      bindTool('scheduled_task_update', {
        emitter,
        execute: async ({
          id,
          name,
          description,
          day,
          timeOfDay,
          enabled
        }): Promise<{ id: string } | { error: string }> => {
          const current = await service().getForPartner(id, ctx.partnerOwnerId ?? ctx.partnerId)
          if (!current) return { error: '找不到定时任务' }
          const changeText = description !== undefined && description !== current.description
          if (
            changeText &&
            (current.selectedReferences.length ||
              current.contentNodes.some((n) => n.kind !== 'text'))
          )
            throw new Error('任务描述中包含资料引用，请在定时任务界面修改描述。本次未修改。')
          const result = await service().saveForPartner(ctx.partnerOwnerId ?? ctx.partnerId, {
            id,
            name: name ?? current.name,
            description: description ?? current.description,
            timeOfDay: timeOfDay ?? current.timeOfDay,
            ...(day
              ? schedule(day)
              : { scheduleType: current.scheduleType, weekday: current.weekday }),
            contentNodes: changeText ? [{ kind: 'text', text: description }] : current.contentNodes,
            selectedReferences: current.selectedReferences,
            enabled: enabled ?? current.enabled
          })
          if (!result.success) throw new Error(result.error || '更新定时任务失败')
          return { id }
        }
      }),
      bindTool('scheduled_task_delete', {
        emitter,
        execute: async ({ id }): Promise<{ id: string } | { error: string }> => {
          if (!(await service().getForPartner(id, ctx.partnerOwnerId ?? ctx.partnerId)))
            return { error: '找不到定时任务' }
          const result = await service().deleteForPartner(id, ctx.partnerOwnerId ?? ctx.partnerId)
          if (!result.success) throw new Error(result.error || '删除定时任务失败')
          return { id }
        }
      })
    ]
  }
}
