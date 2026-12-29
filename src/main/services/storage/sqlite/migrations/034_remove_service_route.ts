import type { Migration } from './types'

export const removeServiceRouteMigration: Migration = {
  version: 34,
  name: 'remove_service_route',
  run: (db) => {
    db.exec('ALTER TABLE app_settings DROP COLUMN service_route')
  }
}
