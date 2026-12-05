import type { Migration } from './types'

export const imageGenerationPreferenceMigration: Migration = {
  version: 27,
  name: 'image_generation_preference',
  sql: 'ALTER TABLE app_settings ADD COLUMN image_generation_enabled INTEGER NOT NULL DEFAULT 0;'
}
