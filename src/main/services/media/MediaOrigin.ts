import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod/v4'
import { getPartnerAssetsRootDir } from '../assets/WorkspaceAssetService'
import { hashMediaFile, mediaBinaries, runMediaProcess } from './MediaProcess'

const schema = z.object({
  outputPath: z.string(),
  originalPath: z.string().optional(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  editPath: z.string().optional(),
  sourcePath: z.string().optional()
})
/** A snapshot has its own sidecar; asset directories keep their regular origin.json. */
export const readMediaOrigin = async (
  file: string
): Promise<z.infer<typeof schema> | undefined> => {
  for (const candidate of [`${file}.origin.json`, path.join(path.dirname(file), 'origin.json')]) {
    const origin = await fs
      .readFile(candidate, 'utf8')
      .then((text) => schema.safeParse(JSON.parse(text)).data)
      .catch(() => undefined)
    if (origin?.outputPath === file) return origin
  }
  return undefined
}

export const videoSnapshotTag = 'ncurator-edit/'

// A moved export keeps its snapshot ID inside the media container. The digest
// prevents a re-encoded file from inheriting the original timeline.
export async function verifiedMediaOrigin(file: string, partnerId?: string, mediaFile = file) {
  const sha256 = await hashMediaFile(mediaFile)
  const direct = await readMediaOrigin(file)
  if (direct?.sha256 === sha256) return direct
  if (!partnerId) return undefined
  const tags = await runMediaProcess(mediaBinaries().ffprobe, [
    '-v',
    'error',
    '-show_entries',
    'format_tags=comment',
    '-of',
    'json',
    mediaFile
  ])
  const format = z
    .object({ format: z.object({ tags: z.record(z.string(), z.string()).optional() }) })
    .parse(JSON.parse(tags)).format
  const comment = format.tags?.comment ?? format.tags?.COMMENT
  if (!comment?.startsWith(videoSnapshotTag)) return undefined
  const id = comment.slice(videoSnapshotTag.length)
  if (!z.uuid().safeParse(id).success) return undefined
  const editPath = path.join(getPartnerAssetsRootDir(partnerId), 'video-snapshots', id + '.json')
  const meta = await fs.readFile(editPath + '.review.json', 'utf8').then(
    (text) => z.object({ sha256: z.string() }).safeParse(JSON.parse(text)).data,
    () => undefined
  )
  if (meta?.sha256 === sha256) return { outputPath: file, sha256, editPath }
  return undefined
}
