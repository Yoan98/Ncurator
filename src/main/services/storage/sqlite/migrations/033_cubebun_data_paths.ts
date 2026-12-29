import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Migration } from './types'

// Keep this list scoped to stored file references. Do not replace the brand in arbitrary
// text, account credentials, external project names or application identifiers.
const references = {
  ai_file_change: [
    'path',
    'before_path',
    'after_path',
    'before_snapshot_path',
    'after_snapshot_path',
    'preview_path'
  ],
  docx_apply: ['source_path', 'before_snapshot_path', 'preview_diff_artifact_path'],
  chat_session_message_log: ['entry_json'],
  partner_ui_state: ['state_json'],
  ai_run: [
    'selected_references_json',
    'attachments_json',
    'partial_answer',
    'final_answer',
    'pending_approval_json',
    'pending_user_takeover_json',
    'artifacts_json',
    'pending_interaction_json',
    'pending_messages_json'
  ],
  ai_background_task: ['snapshot_json'],
  ai_background_input: ['input_json'],
  scheduled_task: ['content_nodes_json', 'selected_references_json'],
  workspace_source: ['root_path'],
  workspace_file_index: ['absolute_path'],
  document: ['file_path']
}

export function profilePrefixes(directory: string): string[] {
  const windows = path.win32.isAbsolute(directory) && !path.posix.isAbsolute(directory)
  const native = directory + (windows ? '\\' : '/')
  const prefixes = new Set([native, pathToFileURL(directory, { windows }).href + '/'])
  if (windows) prefixes.add(native.replaceAll('\\', '/'))
  // Stored tool messages can contain a second layer of serialized JSON.
  const escaped = JSON.stringify(native).slice(1, -1)
  prefixes.add(escaped)
  prefixes.add(JSON.stringify(escaped).slice(1, -1))
  return [...prefixes]
}

export const cubeBunDataPathsMigration: Migration = {
  version: 33,
  name: 'cubebun_data_paths',
  run(db) {
    const destination = path.dirname(db.name)
    const name = path.basename(destination)
    if (!/^cubebun(?:-dev|-local)?$/.test(name)) return
    const source = path.join(path.dirname(destination), name.replace('cubebun', 'ncurator'))
    const oldPrefixes = profilePrefixes(source)
    const newPrefixes = profilePrefixes(destination)
    for (const [table, columns] of Object.entries(references)) {
      for (const column of columns) {
        const update = db.prepare(
          `UPDATE ${table} SET ${column} = replace(${column}, @from, @to) WHERE instr(${column}, @from) > 0`
        )
        oldPrefixes.forEach((from, i) => update.run({ from, to: newPrefixes[i] }))
      }
    }
  }
}
