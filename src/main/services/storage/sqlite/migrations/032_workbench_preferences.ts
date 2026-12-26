import type { Migration } from './types'

export const workbenchPreferencesMigration: Migration = {
  version: 32,
  name: 'workbench_preferences',
  sql: `
 CREATE TABLE IF NOT EXISTS partner_position (
   partner_id TEXT PRIMARY KEY REFERENCES partner(id) ON DELETE CASCADE,
   position INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS workspace_index_exclusion (
   workspace_id TEXT NOT NULL REFERENCES workspace_source(id) ON DELETE CASCADE,
   path TEXT NOT NULL,
   PRIMARY KEY(workspace_id,path)
 );
 `
}
