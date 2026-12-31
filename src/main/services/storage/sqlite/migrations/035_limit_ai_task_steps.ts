import type { Migration } from './types'

export const limitAiTaskStepsMigration: Migration = {
  version: 35,
  name: 'limit_ai_task_steps',
  sql: 'ALTER TABLE app_settings ADD COLUMN limit_ai_task_steps INTEGER NOT NULL DEFAULT 0;'
}
