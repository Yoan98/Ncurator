import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod/v4'
import { getUserDataPath } from '../../utils/userDataPath'
import { getPartnerAssetsRootDir } from '../assets/WorkspaceAssetService'
import { hashMediaFile, mediaBinaries, runMediaProcess } from './MediaProcess'

const schema = z.object({
  outputPath: z.string(),
  originalPath: z.string().optional(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u)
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
const snapshotBucket = 'video-snapshots'
export const videoSnapshotDirectory = (partnerId: string) =>
  path.join(getPartnerAssetsRootDir(partnerId), snapshotBucket)

// A copy outside the managed store is an editable project, including a copy
// with the original name. Follow aliases before deciding which file it is.
export async function assertEditableProject(file: string) {
  const directory = path.dirname(await fs.realpath(file))
  if (path.basename(directory) !== snapshotBucket) return
  const root = await fs.realpath(getUserDataPath())
  if (directory.startsWith(root + path.sep))
    throw Error(
      'Video snapshots are read-only. Copy the snapshot to a project file before editing.'
    )
}

// A moved export keeps its snapshot ID inside the media container. The digest
// prevents a re-encoded file from inheriting the original timeline.
export async function verifiedMediaOrigin(
  file: string,
  partnerId?: string,
  mediaFile = file,
  digest?: string
) {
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
  const editPath = path.join(videoSnapshotDirectory(partnerId), id + '.json')
  const meta = await fs
    .readFile(editPath, 'utf8')
    .then((text) => z.object({ sha256: z.string() }).safeParse(JSON.parse(text)).data)
    .catch(() => undefined)
  if (!meta) return
  const sha256 = digest ?? (await hashMediaFile(mediaFile))
  if (meta?.sha256 === sha256) return { outputPath: file, sha256, editPath }
  return undefined
}

// A reference owns immutable bytes. Never hard-link a user-editable source.
export async function freezeVideoReference(file: string, partnerId: string, identity?: string) {
  const assets = getPartnerAssetsRootDir(partnerId)
  const current = await fs.stat(file)
  if (identity && identity !== [file, current.size, current.mtimeMs, current.ctimeMs].join(':'))
    throw Error('视频文件已经变化，请重新打开后添加意见')
  await fs.mkdir(assets, { recursive: true })
  const temp = await fs.mkdtemp(path.join(assets, 'freeze-'))
  try {
    const name = 'video' + path.extname(file).toLowerCase()
    const copy = path.join(temp, name)
    await fs.copyFile(file, copy, fs.constants.COPYFILE_FICLONE)
    const after = await fs.stat(file)
    if (
      after.size !== current.size ||
      after.mtimeMs !== current.mtimeMs ||
      after.ctimeMs !== current.ctimeMs
    )
      throw Error('视频复制时发生变化，请重新打开')
    const version = await hashMediaFile(copy)
    const folder = path.join(assets, 'video-reference-' + version)
    const versionPath = path.join(folder, name)
    const origin = await verifiedMediaOrigin(file, partnerId, copy, version)
    await fs.writeFile(
      path.join(temp, 'origin.json'),
      JSON.stringify({ ...origin, originalPath: file, outputPath: versionPath, sha256: version })
    )
    try {
      await fs.rename(temp, folder)
    } catch (e) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? ''))
        throw e
      const existing = await fs.readdir(folder)
      const saved = existing.find((n) => n.startsWith('video.'))
      if (!saved || (await hashMediaFile(path.join(folder, saved))) !== version)
        throw Error('视频历史版本校验失败')
      return { version, versionPath: path.join(folder, saved) }
    }
    return { version, versionPath }
  } finally {
    await fs.rm(temp, { recursive: true, force: true })
  }
}
