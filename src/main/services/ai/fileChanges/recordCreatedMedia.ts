import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { hashFile } from '../../../utils/hashFile'
import type { AiRunContext } from '../types'
import { getFileChangeDirectory, saveFileChangeSnapshot } from './FileChangeSnapshots'

export async function recordCreatedMedia(
  ctx: AiRunContext,
  outputPath: string,
  capability: 'image' | 'video',
  bytes?: Buffer
) {
  ctx.checkCancelled()
  const id = randomUUID()
  const snapshot =
    capability === 'image'
      ? await saveFileChangeSnapshot(
          getFileChangeDirectory(ctx.partnerId, ctx.ownerRunId, id),
          `after${path.extname(outputPath)}`,
          bytes ?? outputPath
        )
      : undefined
  const checksum = snapshot?.hash ?? (await hashFile(outputPath, ctx.abortSignal))
  const now = Date.now()
  await ctx.saveFileChangeRecord({
    id,
    partnerId: ctx.partnerId,
    runId: ctx.ownerRunId,
    status: 'applied',
    capability,
    path: outputPath,
    fileName: path.basename(outputPath),
    operation: 'created',
    source: `${capability}_tool`,
    afterPath: outputPath,
    afterSnapshotPath: snapshot?.snapshotPath,
    afterObjectHash: snapshot?.hash,
    afterChecksum: checksum,
    changeCount: 1,
    insertCount: 0,
    deleteCount: 0,
    createdAt: now,
    updatedAt: now
  })
}
