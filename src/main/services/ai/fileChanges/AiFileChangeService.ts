import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ReviewFileVersion } from '../../../../shared/fileReview'
import type {
  AiFileChangeRecord,
  GetAiFileChangeRecordRequest,
  GetAiFileChangeRecordResponse,
  ListAiFileChangeRecordsRequest,
  ListAiFileChangeRecordsResponse,
  RevertAiFileChangeRequest,
  RevertAiFileChangeResponse
} from '../../../../shared/types'
import { hashFile } from '../../../utils/hashFile'
import { FileChangeSessions } from './FileChangeSession'
import {
  normalizeOfficePath,
  notifyOfficeFileWritten,
  withOfficeFileWrite
} from '../../wps/officeFileWriteNotify'

const fileExists = async (filePath: string): Promise<boolean> => {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
}

const FORCE_REVERT_WARNING =
  '当前文件在这次 AI 修改后又发生了变化。继续操作会恢复到这次修改前的版本，并丢失之后的修改。'

export interface AiFileChangeRecordStore {
  removeRecord(id: string): Promise<void>
  saveRecord(record: AiFileChangeRecord): Promise<void>
  listRecords(request?: ListAiFileChangeRecordsRequest): Promise<ListAiFileChangeRecordsResponse>
  getRecord(request: GetAiFileChangeRecordRequest): Promise<GetAiFileChangeRecordResponse>
}

export class AiFileChangeService {
  public constructor(private readonly store: AiFileChangeRecordStore) {
    this.sessions = new FileChangeSessions(store)
  }

  public async removeRecord(id: string): Promise<void> {
    await this.store.removeRecord(id)
  }

  public readonly sessions: FileChangeSessions

  public async saveRecord(record: AiFileChangeRecord): Promise<void> {
    // Content tools pass confirmed versions. Never infer B from a mutable source.
    await this.store.saveRecord(record)
  }

  public async listRecords(
    request?: ListAiFileChangeRecordsRequest
  ): Promise<ListAiFileChangeRecordsResponse> {
    return await this.store.listRecords(request)
  }

  public async getRecord(
    request: GetAiFileChangeRecordRequest
  ): Promise<GetAiFileChangeRecordResponse> {
    return await this.store.getRecord(request)
  }

  // A review is immutable. Check only the file owned by the record and keep
  // this transient observation separate from both history and revert guards.
  public async reviewVersion(changeRecordId: string): Promise<ReviewFileVersion> {
    const { record } = await this.store.getRecord({ changeId: changeRecordId })
    if (!record?.afterChecksum || !['docx', 'excel', 'ppt', 'pdf'].includes(record.capability))
      return 'unknown'
    const file = record.afterPath || record.path
    try {
      const start = await fs.lstat(file)
      if (!start.isFile()) return 'unknown'
      const checksum = await hashFile(file)
      const end = await fs.lstat(file)
      if (
        start.ino !== end.ino ||
        start.dev !== end.dev ||
        start.ctimeMs !== end.ctimeMs ||
        !end.isFile()
      )
        return 'unknown'
      return checksum === record.afterChecksum ? 'same' : 'changed'
    } catch (error) {
      return error instanceof Error && 'code' in error && error.code === 'ENOENT'
        ? 'missing'
        : 'unknown'
    }
  }

  public async revertRecord(
    request: RevertAiFileChangeRequest
  ): Promise<RevertAiFileChangeResponse> {
    const response = await this.store.getRecord({ changeId: request.changeId })
    const record = response.record
    if (!record) return { success: false, error: response.error || 'file change record not found' }
    if (record.status !== 'applied') {
      return { success: false, record, error: 'current file change record cannot be reverted' }
    }

    const currentPath = record.afterPath || record.path
    const publishedHash = record.afterChecksum ?? record.afterObjectHash
    const matchesExpected = async () => {
      if (request.force) return true
      const exists = await fileExists(currentPath)
      if (exists !== (record.operation !== 'deleted')) return false
      if (!exists) return true
      return Boolean(publishedHash) && (await hashFile(currentPath)) === publishedHash
    }
    const updatedAt = Date.now()
    try {
      const restorePath =
        record.operation === 'created' ? currentPath : record.beforePath || record.path
      const applyRevert = async (): Promise<boolean> => {
        if (record.operation === 'created') {
          if (!(await matchesExpected())) return false
          await fs.rm(currentPath, { force: true })
        } else {
          const checksum = record.beforeChecksum ?? record.beforeObjectHash
          if (!record.beforeSnapshotPath || !checksum) throw new Error('缺少可校验的原始备份。')
          await fs.mkdir(path.dirname(restorePath), { recursive: true })
          const staged = path.join(path.dirname(restorePath), '.revert-' + randomUUID() + '.tmp')
          try {
            await fs.copyFile(record.beforeSnapshotPath, staged, fs.constants.COPYFILE_EXCL)
            // Verify the bytes we will publish, even on a user-confirmed overwrite.
            if ((await hashFile(staged)) !== checksum) throw new Error('原始备份校验失败，未回退。')
            if (!(await matchesExpected())) return false
            if (record.operation === 'renamed' && currentPath !== restorePath) {
              // Claim the old name without overwriting a different file that now owns it.
              await fs.link(staged, restorePath).catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'EEXIST') throw new Error('原文件名已被占用，未回退。')
                throw error
              })
              await fs.rm(currentPath, { force: true })
            } else {
              await fs.rename(staged, restorePath)
            }
          } finally {
            await fs.rm(staged, { force: true }).catch(console.error)
          }
        }
        notifyOfficeFileWritten(currentPath)
        if (record.operation !== 'created' && restorePath !== currentPath) {
          notifyOfficeFileWritten(restorePath)
        }
        return true
      }
      const [first, second] = [currentPath, restorePath].sort((a, b) =>
        normalizeOfficePath(a).localeCompare(normalizeOfficePath(b))
      )
      const applied = await withOfficeFileWrite(first!, () =>
        normalizeOfficePath(first!) === normalizeOfficePath(second!)
          ? applyRevert()
          : withOfficeFileWrite(second!, applyRevert)
      )
      if (!applied)
        return {
          success: false,
          record,
          requiresForce: true,
          warning:
            publishedHash || record.operation === 'deleted'
              ? FORCE_REVERT_WARNING
              : '无法核实当前文件是否又被修改。继续回退可能丢失后续修改。'
        }

      const reverted: AiFileChangeRecord = {
        ...record,
        status: 'reverted',
        updatedAt,
        revertedAt: updatedAt,
        error: undefined
      }
      await this.store.saveRecord(reverted)
      return { success: true, record: reverted }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // A failed revert must not invalidate the original review or prevent a retry.
      return { success: false, record, error: message }
    }
  }
}
