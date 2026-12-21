import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AiFileChangeRecord, AiRunEvent, JsonObject } from '../../../src/shared/types'
import type { BackendTestRuntime } from './test-types'

export const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

// Ignore links, including directories that point outside the disposable workspace.
export async function snapshotOfficeWorkspace(root: string) {
  const files = new Map<string, string>()
  for (const entry of await fs.readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    files.set(file, digest(await fs.readFile(file)))
  }
  return files
}

export function checkOfficeWorkspace(
  originals: ReadonlyMap<string, string>,
  current: ReadonlyMap<string, string>,
  locations: ReadonlyMap<string, string>,
  outputs: readonly string[],
  newAttachments: ReadonlySet<string> = new Set()
) {
  const created = [...current.keys()].filter((file) => !originals.has(file))
  const targets = outputs.map((name) => {
    // A backup with the same basename never replaces an established delivery.
    const source = locations.get(name)
    if (source)
      return current.has(source) ? { name, file: source } : { name, issue: 'missing ' + name }
    const matches = created.filter((file) => path.basename(file) === name)
    // Keep a naming violation, but follow a unique newly delivered attachment
    // so the business checks and real reverts still run on its actual path.
    if (!matches.length && newAttachments.size) {
      const ext = path.extname(name).toLowerCase()
      const sameFormat = (file: string) => path.extname(file).toLowerCase() === ext
      const pending = outputs.filter((output) => !locations.has(output) && sameFormat(output))
      const candidates = created.filter((file) => newAttachments.has(file) && sameFormat(file))
      if (pending.length === 1 && candidates.length === 1)
        return {
          name,
          file: candidates[0],
          issue: 'filename ' + path.basename(candidates[0]) + ' expected ' + name
        }
    }
    if (matches.length !== 1)
      return { name, issue: (matches.length ? 'ambiguous ' : 'missing ') + name }
    return { name, file: matches[0] }
  })
  const editable = new Set(outputs.map((name) => locations.get(name)))
  const damaged = [...originals.keys()].filter(
    (file) => !editable.has(file) && current.get(file) !== originals.get(file)
  )
  return { created, targets, damaged }
}

export function officeEditIssue(requested: boolean, before: string | null, after: string) {
  if (requested) return before === after ? 'unchanged' : null
  return before === after ? null : 'unexpected edit'
}

export const officeReviewStatus = (
  before: string | null,
  after: string,
  record?: Pick<
    AiFileChangeRecord,
    'operation' | 'beforeChecksum' | 'afterChecksum' | 'status' | 'previewPath' | 'error'
  >
) => {
  if (before === after) return 'unchanged'
  if (!record) return 'untracked'
  if (record.status !== 'applied' || !record.previewPath || record.error || !record.afterChecksum)
    return 'unavailable'
  if (
    record.operation !== (before === null ? 'created' : 'updated') ||
    (record.beforeChecksum ?? null) !== before
  )
    return 'baseline-mismatch'
  return record.afterChecksum === after ? 'matched' : 'changed'
}

// Check the disk after each production revert, including removal of newly created files.
export type OfficeRevert = {
  turn: number
  name: string
  file: string
  changeId: string | null
  before: string | null
}

export const verifyOfficeReverts = async (runtime: BackendTestRuntime, changes: OfficeRevert[]) => {
  const failures: string[] = []
  for (const { turn, name, file, changeId, before } of changes.toReversed()) {
    const result = changeId ? await runtime.aiFileChangeService.revertRecord({ changeId }) : null
    const actual = await fs.readFile(file).then(digest, (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    const passed = result?.success && actual === before
    runtime.recordEvent({
      type: 'step',
      name: 'office-revert',
      status: passed ? 'ok' : 'failed',
      message: `回退第 ${turn} 轮的 ${name}`,
      data: {
        turn,
        name,
        changeId,
        expected: before,
        actual,
        error: result ? result.error || result.warning || null : '缺少与本轮首尾版本匹配的回退记录'
      }
    })
    if (!passed) failures.push(`turn ${turn} revert ${name}`)
  }
  return failures
}

// A pipeline may return the exit code of its last process even when the SDK failed.
export const officeSdkErrors = (events: AiRunEvent[]) => {
  const calls = new Set<string>()
  const terminals = new Set<string>()
  const errors: JsonObject[] = []
  for (const event of events) {
    if (
      event.type === 'tool_call_started' &&
      event.toolName === 'terminal_run' &&
      'command' in event.input &&
      typeof event.input.command === 'string' &&
      /\bncurator-(word|excel|ppt|pdf)\b/u.test(event.input.command)
    )
      calls.add(event.toolCallId)
    if (event.type !== 'tool_call_result') continue
    const data = event.result?.data
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue
    const id = typeof data.terminalId === 'string' ? data.terminalId : ''
    if (!calls.has(event.toolCallId) && !terminals.has(id)) continue
    if (id) terminals.add(id)
    if (typeof data.output !== 'string') continue
    for (const line of data.output.split('\n')) {
      if (!line.trimStart().startsWith('{')) continue
      try {
        const info: JsonObject = JSON.parse(line)
        if (typeof info.code !== 'string' || typeof info.message !== 'string') continue
        errors.push({
          toolCallId: event.toolCallId,
          code: info.code,
          message: info.message.slice(0, 300),
          exitCode: data.exitCode ?? null,
          masked: data.exitCode === 0
        })
      } catch {
        // Ordinary command output can contain partial JSON.
      }
    }
  }
  return errors
}
