import type { Migration } from './types'

export const memoryScopesMigration: Migration = {
  version: 31,
  name: 'memory_scopes',
  sql: `
    CREATE TABLE global_memory (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      confirmed TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO global_memory (id) VALUES (1);

    ALTER TABLE partner_memory RENAME TO previous_memory;
    CREATE TABLE partner_memory (
      partner_id TEXT PRIMARY KEY NOT NULL REFERENCES partner(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      confirmed TEXT NOT NULL DEFAULT '',
      draft TEXT,
      revision INTEGER NOT NULL DEFAULT 0
    );

    -- Keep both old sections private. A null draft inherits its confirmed
    -- section, whereas an empty draft explicitly removes that section.
    WITH merged AS (
      SELECT p.id, min(coalesce(a.enabled, 1), coalesce(b.enabled, 1)) AS enabled,
        concat_ws(char(10), nullif(a.confirmed, ''), nullif(b.confirmed, '')) AS confirmed,
        concat_ws(char(10), nullif(coalesce(a.draft, a.confirmed), ''),
                            nullif(coalesce(b.draft, b.confirmed), '')) AS proposed
      FROM partner p
      LEFT JOIN previous_memory a ON a.partner_id = p.id AND a.category = 'cooperation_preferences'
      LEFT JOIN previous_memory b ON b.partner_id = p.id AND b.category = 'project_background'
    )
    INSERT INTO partner_memory (partner_id, enabled, confirmed, draft)
      SELECT id, enabled, confirmed, nullif(proposed, confirmed) FROM merged;
    DROP TABLE previous_memory;
  `
}
