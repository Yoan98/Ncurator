import { hashFile } from '../../../utils/hashFile'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { AiFileChangeCapability, AiFileChangeRecord } from '../../../../shared/types'
import { getPartnerRuntimeDir } from '../../assets/WorkspaceAssetService'
import { notifyOfficeFileWritten, withOfficeFileWrite } from '../../wps/officeFileWriteNotify'
import { getFileChangeDirectory, saveFileChangeSnapshot } from './FileChangeSnapshots'
import type { AiFileChangeRecordStore } from './AiFileChangeService'
import type { AxisEdit } from '../../documentEngines/excel/axes'

export type FileChangeIdentity =
  | {
      kind: 'ppt'
      movedSlides: string[]
      replacedSlides: string[]
      movedElements: string[]
      elementLineage: [string, string][]
    }
  | { kind: 'excel'; axes: AxisEdit[]; deletedSheetIds?: number[] }

function accumulatedIdentity(
  previous?: FileChangeIdentity,
  next?: FileChangeIdentity
): FileChangeIdentity | undefined {
  if (previous?.kind === 'excel' && next?.kind === 'excel') {
    const deletedSheetIds = new Set([...(previous.deletedSheetIds ?? []), ...(next.deletedSheetIds ?? [])])
    return {
      kind: 'excel',
      axes: previous.axes.concat(next.axes).filter((edit) => !deletedSheetIds.has(edit.sheet)),
      ...(deletedSheetIds.size && { deletedSheetIds: [...deletedSheetIds] })
    }
  }
  return next ?? previous
}

export type FileChangeSession = {
  version: 1
  record: AiFileChangeRecord
  workingPath?: string
  identity?: FileChangeIdentity
}
export type FileChangeWrite = {
  sourcePath: string
  capability: AiFileChangeCapability
  identity?: FileChangeIdentity
  resetIdentity?: boolean
  expectedChecksum?: string
  created?: boolean
} & (
  | { buffer: Buffer; encodedFile?: never }
  | { encodedFile: string; buffer?: never; capability: 'video'; created: true }
  | { encodedFile: string; buffer?: never; capability: 'docx' | 'excel' | 'ppt' | 'pdf' }
)
export class FilePublicationError extends Error {
  constructor(message: string, public readonly state: 'not_written' | 'unknown' | 'written_unconfirmed',
    public readonly code: string) {
    super(message)
  }
}

export type ConfirmedFileWrite = {
  checksum: string
  byteSize: number
  modifiedAt: number
  record: AiFileChangeRecord
}
const hash = (buffer: Buffer): string => createHash('sha256').update(buffer).digest('hex')
const exists = async (file: string): Promise<boolean> =>
  fs
    .access(file)
    .then(() => true)
    .catch(() => false)
const isMissing = (error: Error): boolean => 'code' in error && error.code === 'ENOENT'
const readDirectories = async (dir: string) =>
  fs.readdir(dir, { withFileTypes: true }).catch((error: Error) => {
    if (isMissing(error)) return []
    throw error
  })

export class FileChangeSessions {
  private readonly writes = new Map<string, Promise<ConfirmedFileWrite>>()
  private readonly finalizations = new Map<string, Promise<AiFileChangeRecord[]>>()
  public constructor(private readonly store: AiFileChangeRecordStore) {}

  private root(partnerId: string, ownerRunId: string): string {
    return path.join(getPartnerRuntimeDir(partnerId), 'file-changes', ownerRunId)
  }
  public async read(
    partnerId: string,
    ownerRunId: string,
    sourcePath: string
  ): Promise<FileChangeSession | undefined> {
    const root = this.root(partnerId, ownerRunId)
    const entries = await readDirectories(root)
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const pending = path.join(root, entry.name, 'pending.json')
      if (!(await exists(pending))) continue
      const session = JSON.parse(await fs.readFile(pending, 'utf8')) as FileChangeSession
      if (session.version !== 1) throw new Error('不支持的文件会话版本')
      if (session.record.path === path.resolve(sourcePath)) return session
    }
    return undefined
  }

  public async write(
    partnerId: string,
    ownerRunId: string,
    input: FileChangeWrite
  ): Promise<ConfirmedFileWrite> {
    const sourcePath = path.resolve(input.sourcePath)
    const key = `${partnerId}\0${ownerRunId}\0${sourcePath}`
    const previous = this.writes.get(key)
    const writing = (async () => {
      await previous?.catch(() => undefined)
      return await this.publish(partnerId, ownerRunId, { ...input, sourcePath })
    })()
    this.writes.set(key, writing)
    try {
      return await writing
    } finally {
      if (this.writes.get(key) === writing) this.writes.delete(key)
    }
  }

  private async publish(
    partnerId: string,
    runId: string,
    input: FileChangeWrite
  ): Promise<ConfirmedFileWrite> {
    let stage = 'session'
    let written = false
    let attempted = false
    let conflict = false
    let sourceTemp: string | undefined
    let workingPath: string | undefined
    let pendingDir: string | undefined
    let previous: FileChangeSession | undefined
    let recordSaved = false
    try {
      const video = input.capability === 'video'
      if (!video) previous = await this.read(partnerId, runId, input.sourcePath)
      stage = 'baseline'
      const created = input.created || video
      if (created && (await exists(input.sourcePath))) throw new Error('目标文件已经存在')
      const before = created
        ? undefined
        : await fs.readFile(input.sourcePath).catch((error: Error) => {
            if (isMissing(error)) return undefined
            throw error
          })
      const checksum = input.buffer ? hash(input.buffer) : await hashFile(input.encodedFile)
      const writeContent = async (file: string) => {
        if (input.buffer) await fs.writeFile(file, input.buffer, { flag: 'wx' })
        else
          await fs.copyFile(
            input.encodedFile,
            file,
            fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE
          )
      }
      const prior = previous?.record
      const expected = input.expectedChecksum
      // A byte-for-byte restore starts a new edit chain under the same review and backup.
      const restored =
        prior?.source === 'document_engine' &&
        prior.operation === 'updated' &&
        prior.capability === input.capability &&
        !!expected &&
        prior.beforeChecksum === expected
      if (
        expected &&
        (!before || hash(before) !== expected ||
          (prior?.afterChecksum && prior.afterChecksum !== expected && !restored))
      ) {
        conflict = true
        throw new Error('文件在操作期间发生变化，请重新读取后再修改')
      }
      const mode = before ? (await fs.stat(input.sourcePath)).mode : 0o644
      const changeId = previous?.record.id || randomUUID()
      const dir = getFileChangeDirectory(partnerId, runId, changeId)
      const baseline =
        !previous && before
          ? await saveFileChangeSnapshot(
              dir,
              `before${path.extname(input.sourcePath) || '.bin'}`,
              before
            )
          : undefined
      const now = Date.now()
      const record: AiFileChangeRecord = previous?.record || {
        id: changeId,
        partnerId,
        runId,
        status: 'applied',
        capability: input.capability,
        path: input.sourcePath,
        fileName: path.basename(input.sourcePath),
        operation: before ? 'updated' : 'created',
        source: input.capability === 'text_file' ? 'text_tool' :
          input.capability === 'image' ? 'image_tool' : video ? 'video_tool' : 'document_engine',
        beforePath: before ? input.sourcePath : undefined,
        afterPath: input.sourcePath,
        beforeSnapshotPath: baseline?.snapshotPath,
        beforeObjectHash: baseline?.hash,
        beforeChecksum: baseline?.hash,
        changeCount: 0,
        insertCount: 0,
        deleteCount: 0,
        createdAt: now,
        updatedAt: now
      }
      // Video deliveries are create-only and have no review session.
      stage = 'session'
      if (!video && !previous) {
        await fs.mkdir(dir, { recursive: true })
        pendingDir = dir
        await this.savePending(dir, { version: 1, record })
      }
      stage = 'save'
      await fs.mkdir(path.dirname(input.sourcePath), { recursive: true })
      sourceTemp = path.join(
        path.dirname(input.sourcePath),
        `.${path.basename(input.sourcePath)}.${randomUUID()}.tmp`
      )
      await withOfficeFileWrite(input.sourcePath, async () => {
        await writeContent(sourceTemp!)
        await fs.chmod(sourceTemp!, mode)
        if (
          input.expectedChecksum &&
          await hashFile(input.sourcePath) !== input.expectedChecksum
        ) {
          conflict = true
          throw new Error('文件在操作期间发生变化，请重新读取后再修改')
        }
        attempted = true
        if (created) await fs.link(sourceTemp!, input.sourcePath)
        else await fs.rename(sourceTemp!, input.sourcePath)
        written = true
        notifyOfficeFileWritten(input.sourcePath)
        stage = 'verify'
        const verified = input.buffer
          ? (await fs.readFile(input.sourcePath)).equals(input.buffer)
          : (await hashFile(input.sourcePath)) === checksum
        if (!verified) throw new Error('保存校验不一致，请重新读取文件确认实际内容')
      })
      const stat = await fs.stat(input.sourcePath)
      stage = 'snapshot'
      if (!video) {
        workingPath = path.join(dir, `working-${randomUUID()}${path.extname(input.sourcePath)}`)
        await writeContent(workingPath)
      }
      const imageSnapshot =
        input.capability === 'image'
          ? await saveFileChangeSnapshot(
              dir,
              `after-${checksum}${path.extname(input.sourcePath) || '.bin'}`,
              input.buffer
            )
          : undefined
      const nextRecord = {
        ...record,
        afterChecksum: checksum,
        updatedAt: now,
        error: undefined,
        afterSnapshotPath: imageSnapshot?.snapshotPath,
        afterObjectHash: imageSnapshot?.hash,
        changeCount: video || imageSnapshot ? 1 : 0
      }
      stage = 'record'
      await this.store.saveRecord(nextRecord)
      recordSaved = true
      if (workingPath) {
        await this.savePending(dir, {
          version: 1,
          record: nextRecord,
          workingPath,
          identity: accumulatedIdentity(
            restored || input.resetIdentity ? undefined : previous?.identity,
            input.identity
          )
        })
      }
      if (previous?.workingPath)
        await fs.rm(previous.workingPath, { force: true }).catch(() => undefined)
      return {
        checksum: nextRecord.afterChecksum,
        byteSize: stat.size,
        modifiedAt: Math.trunc(stat.mtimeMs),
        record: nextRecord
      }
    } catch (cause) {
      console.error('[FILE-WRITE]', { stage, sourcePath: input.sourcePath, cause })
      if (recordSaved) {
        if (previous?.workingPath) await this.store.saveRecord(previous.record).catch(console.error)
        else {
          const pending = await this.read(partnerId, runId, input.sourcePath).catch(() => undefined)
          if (pending) await this.store.removeRecord(pending.record.id).catch(console.error)
        }
      }
      if (input.capability === 'video' && input.encodedFile && written && sourceTemp) {
        const retained = await fs.stat(sourceTemp).catch(() => undefined)
        const published = await fs.lstat(input.sourcePath).catch(() => undefined)
        if (
          retained &&
          published &&
          retained.ino !== 0 &&
          retained.ino === published.ino &&
          retained.dev === published.dev &&
          (await hashFile(input.sourcePath)) === (await hashFile(input.encodedFile))
        ) {
          await fs.unlink(input.sourcePath)
          written = false
          attempted = false
        }
      }
      if (workingPath) await fs.rm(workingPath, { force: true }).catch(() => undefined)
      // A belongs to the first attempted publication, not an edit that never reached the file.
      if (pendingDir && !attempted) {
        await fs.rm(pendingDir, { recursive: true, force: true }).catch(console.error)
      }
      const error = cause instanceof Error ? cause : new Error(String(cause))
      const code = 'code' in error ? String(error.code) : ''
      const reasons: Record<string, string> = {
        EACCES: '没有文件写入权限',
        EPERM: '文件被占用或没有写入权限',
        EBUSY: '文件被占用',
        ENOSPC: '磁盘空间不足',
        ENOTDIR: '目标位置不是文件夹',
        EISDIR: '目标是文件夹',
        EROFS: '目标位置只读',
        ENOENT: '目标位置不存在'
      }
      const detail = error.message
        .replace(/(?:[A-Za-z]:)?[\\/]\S+/g, '文件位置')
        .replace(/rename|temporary|temp/gi, '保存')
      const internal =
        !code &&
        (stage === 'session' || stage === 'save' || stage === 'snapshot' || stage === 'record')
      const reason =
        reasons[code] ||
        `${internal ? '内部程序错误：' : ''}${detail}${internal ? '；请反馈作者修复' : ''}`
      const state = written
        ? '文件已经写入，但后续处理失败。请重新读取文件后决定下一步。'
        : attempted
          ? '无法确认实际文件状态，请重新读取文件。'
          : '本次尚未保存。'
      throw new FilePublicationError(
        `文件修改失败：${reason}。${state}`,
        written ? 'written_unconfirmed' : attempted ? 'unknown' : 'not_written',
        written ? 'VERIFY_FAILED' : attempted ? 'SAVE_UNCERTAIN' : conflict ? 'FILE_CHANGED' : code || 'SAVE_FAILED'
      )
    } finally {
      if (sourceTemp) await fs.rm(sourceTemp, { force: true }).catch(() => undefined)
    }
  }
  private async savePending(dir: string, session: FileChangeSession): Promise<void> {
    const temp = path.join(dir, `pending-${randomUUID()}.tmp`)
    try {
      await fs.writeFile(temp, JSON.stringify(session), { flag: 'wx' })
      await fs.rename(temp, path.join(dir, 'pending.json'))
    } finally {
      await fs.rm(temp, { force: true }).catch(() => undefined)
    }
  }

  public async recoverPartner(partnerId: string): Promise<AiFileChangeRecord[]> {
    const root = path.join(getPartnerRuntimeDir(partnerId), 'file-changes')
    const runs = await readDirectories(root)
    const records: AiFileChangeRecord[] = []
    for (const run of runs) {
      if (!run.isDirectory()) continue
      const changes = await fs.readdir(path.join(root, run.name), { withFileTypes: true })
      const hasPending = (
        await Promise.all(
          changes
            .filter((change) => change.isDirectory())
            .map((change) => exists(path.join(root, run.name, change.name, 'pending.json')))
        )
      ).some(Boolean)
      if (hasPending) records.push(...(await this.finalize(partnerId, run.name)))
    }
    return records
  }

  public async finalize(partnerId: string, ownerRunId: string): Promise<AiFileChangeRecord[]> {
    const key = `${partnerId}\0${ownerRunId}`
    const current = this.finalizations.get(key)
    if (current) return await current
    const finalizing = this.finish(partnerId, ownerRunId)
    this.finalizations.set(key, finalizing)
    try {
      return await finalizing
    } finally {
      this.finalizations.delete(key)
    }
  }
  private async finish(partnerId: string, ownerRunId: string): Promise<AiFileChangeRecord[]> {
    await Promise.allSettled(
      [...this.writes]
        .filter(([key]) => key.startsWith(`${partnerId}\0${ownerRunId}\0`))
        .map(([, value]) => value)
    )
    const root = this.root(partnerId, ownerRunId)
    const entries = await readDirectories(root)
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const dir = path.join(root, entry.name),
        pending = path.join(dir, 'pending.json')
      if (!(await exists(pending))) continue
      let session: FileChangeSession
      try {
        session = JSON.parse(await fs.readFile(pending, 'utf8')) as FileChangeSession
        if (session.version !== 1 || session.record?.id !== entry.name)
          throw new Error('无效的文件会话记录')
      } catch (error) {
        console.error('[FILE-REVIEW-SESSION]', { ownerRunId, changeId: entry.name, error })
        const stored = (await this.store.getRecord({ changeId: entry.name })).record
        if (stored && !stored.previewPath)
          await this.store
            .saveRecord({
              ...stored,
              error: '文件已保存，审核会话无法读取。',
              updatedAt: Date.now()
            })
            .catch(console.error)
        continue
      }
      if (!session.workingPath) {
        await fs.rm(pending).catch(console.error)
        continue
      }
      let reviewDir: string | undefined
      let saved = false
      try {
        const completed = (await this.store.getRecord({ changeId: session.record.id })).record
        // An intermediate document created and removed in this run has no net output.
        // Preserve existing reviews and updates, even when the path later disappears.
        if (
          session.record.source === 'document_engine' &&
          session.record.operation === 'created' &&
          !completed?.previewPath &&
          !completed?.error &&
          (!completed || completed.status === 'applied') &&
          (await fs.lstat(session.record.path).then(
            () => false,
            (error: Error) => isMissing(error)
          ))
        ) {
          await this.store.removeRecord(session.record.id)
          await fs.rm(dir, { recursive: true, force: true })
          continue
        }
        if (completed?.previewPath && !completed.error) saved = true
        else {
          const before = session.record.beforeSnapshotPath
            ? await fs.readFile(session.record.beforeSnapshotPath)
            : undefined
          const after = await fs.readFile(session.workingPath)
          if (before && hash(before) !== session.record.beforeChecksum)
            throw new Error('原始版本校验不一致')
          if (hash(after) !== session.record.afterChecksum)
            throw new Error('确认工作版本校验不一致')
          reviewDir = path.join(dir, 'review', randomUUID())
          await fs.mkdir(reviewDir, { recursive: true })
          const { materializeFileReview } = await import('./materializeFileReview')
          const { changed, ...artifact } = await materializeFileReview({
            before,
            after,
            session,
            reviewDir
          })
          if (!changed && session.record.operation !== 'created') {
            await this.store.removeRecord(session.record.id)
            await fs.rm(dir, { recursive: true, force: true })
            continue
          } else {
            await this.store.saveRecord({
              ...session.record,
              ...artifact,
              status: completed?.status || 'applied',
              revertedAt: completed?.revertedAt,
              runSummary: completed?.runSummary || session.record.runSummary,
              error: undefined,
              afterSnapshotPath:
                session.record.capability === 'image'
                  ? session.record.afterSnapshotPath
                  : undefined,
              afterObjectHash:
                session.record.capability === 'image' ? session.record.afterObjectHash : undefined,
              updatedAt: Date.now()
            })
          }
          saved = true
        }
      } catch (error) {
        console.error('[FILE-REVIEW]', { ownerRunId, changeId: session.record.id, error })
        if (reviewDir) await fs.rm(reviewDir, { recursive: true, force: true }).catch(console.error)
        const current = (
          await this.store
            .getRecord({ changeId: session.record.id })
            .catch(() => ({ record: undefined }))
        ).record
        await this.store
          .saveRecord({
            ...session.record,
            status: current?.status || 'applied',
            revertedAt: current?.revertedAt,
            error: '文件已保存，审核生成失败。',
            updatedAt: Date.now()
          })
          .catch(console.error)
      }
      if (saved) {
        // Cleanup errors never downgrade a completed immutable review. A retry can finish cleanup.
        try {
          const files = await fs.readdir(dir)
          for (const file of files)
            if (file.startsWith('working-')) await fs.rm(path.join(dir, file), { force: true })
          await fs.rm(pending, { force: true })
        } catch (error) {
          console.error('[FILE-REVIEW-CLEANUP]', { ownerRunId, changeId: session.record.id, error })
        }
      }
    }
    return (await this.store.listRecords({ runId: ownerRunId })).items
  }
}
