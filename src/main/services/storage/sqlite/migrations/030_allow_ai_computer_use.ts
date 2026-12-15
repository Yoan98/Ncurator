import type { Migration } from './types'

export const allowAiComputerUseMigration: Migration = {
  version: 30,
  name: 'allow_ai_computer_use',
  sql: 'ALTER TABLE app_settings ADD COLUMN allow_ai_computer_use INTEGER NOT NULL DEFAULT 0;'
}
