import type { FamilyToolSpecs } from '../types'
import {
  renderScheduledTaskListModelResult,
  renderScheduledTaskMutationModelResult
} from '../../shared/modelToolResultRenderers'
import {
  SCHEDULED_TASK_LIST_SCHEMA,
  SCHEDULED_TASK_CREATE_SCHEMA,
  SCHEDULED_TASK_UPDATE_SCHEMA,
  SCHEDULED_TASK_DELETE_SCHEMA
} from './toolSchemas'

const mutationResult = { renderSuccess: renderScheduledTaskMutationModelResult }

export const scheduledTasksToolSpecs = {
  scheduled_task_list: {
    description: '读取当前伙伴的定时任务和 ID。',
    inputSchema: SCHEDULED_TASK_LIST_SCHEMA,
    modelResult: { renderSuccess: renderScheduledTaskListModelResult }
  },
  scheduled_task_create: {
    description: '为当前伙伴创建定时任务，返回任务 ID。',
    inputSchema: SCHEDULED_TASK_CREATE_SCHEMA,
    modelResult: mutationResult
  },
  scheduled_task_update: {
    description: '修改当前伙伴的定时任务，至少提供一项变更。',
    inputSchema: SCHEDULED_TASK_UPDATE_SCHEMA,
    modelResult: mutationResult
  },
  scheduled_task_delete: {
    description: '按 ID 删除当前伙伴的定时任务。',
    inputSchema: SCHEDULED_TASK_DELETE_SCHEMA,
    modelResult: mutationResult
  }
} as const satisfies FamilyToolSpecs<'scheduled-tasks'>
