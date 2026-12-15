import type { Migration } from './types'

export const keepScreenOnDuringTasksMigration: Migration = {
  version: 29,
  name: 'keep_screen_on_during_tasks',
  sql: 'ALTER TABLE app_settings ADD COLUMN keep_screen_on_during_tasks INTEGER NOT NULL DEFAULT 0;'
}
