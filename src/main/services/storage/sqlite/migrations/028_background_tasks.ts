import type { Migration } from './types'

export const backgroundTasksMigration: Migration = {
  version: 28,
  name: 'background_tasks',
  sql: `
    ALTER TABLE ai_run ADD COLUMN conversation_run_id TEXT;
    ALTER TABLE ai_run ADD COLUMN origin_run_id TEXT;
    ALTER TABLE ai_run ADD COLUMN preference TEXT;
    CREATE TABLE ai_background_task (
      id TEXT PRIMARY KEY,
      partner_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      snapshot_json TEXT NOT NULL
    );
    CREATE INDEX ai_background_task_partner ON ai_background_task (partner_id, created_at);
    CREATE TABLE ai_background_input (
      seq INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      partner_id TEXT NOT NULL,
      input_json TEXT NOT NULL
    );
    CREATE INDEX ai_background_input_partner ON ai_background_input (partner_id, seq);
  `
}
