import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { JsonObject } from '../../../../shared/types'
import type { AiRunContext } from '../../ai/types'
import {
  resolveSafeTextFilePath,
  withTextFileMutationQueue
} from '../../ai/human/tools/textFile/textFileUtils'
import {
  videoClipEditSchema,
  videoVisualEditSchema,
  videoAudioEditSchema,
  videoExportSchema
} from '../../ai/human/tools/videoEditing/toolSchemas'
import { createProject, editClips, editAudio, editVisual, validateProject } from './editProject'
import { decodeProject, projectBytes, loadVideoRecipe } from './projectIO'
import { exportProject } from './exportProject'
export { loadVideoRecipe }
export async function executeVideoEdit(
  ctx: AiRunContext,
  kind: 'clip' | 'visual' | 'audio' | 'export',
  raw: JsonObject
): Promise<{ createdIds?: string[]; frames?: { path: string; time: number }[] }> {
  if (kind === 'export') {
    const a = videoExportSchema.parse(raw)
    if (a.editPath && path.extname(a.editPath).toLowerCase() !== '.json')
      throw Error('editPath must name an editable JSON project')
    return exportProject(ctx, a.editPath ? await loadVideoRecipe(a.editPath) : undefined, a)
  }
  if (
    typeof raw.editPath !== 'string' ||
    !path.isAbsolute(raw.editPath) ||
    path.extname(raw.editPath).toLowerCase() !== '.json'
  )
    throw Error('editPath must be an absolute JSON file path')
  const file = await resolveSafeTextFilePath({ sourcePath: raw.editPath, allowMissing: true })
  return withTextFileMutationQueue(file, async () => {
    ctx.checkCancelled()
    const clip = kind === 'clip' ? videoClipEditSchema.parse(raw) : undefined
    const created = clip?.operation === 'create'
    const bytes = created ? undefined : await fs.readFile(file)
    const p =
      clip?.operation === 'create'
        ? await createProject(clip, ctx.abortSignal)
        : decodeProject(bytes!, file)
    if (!created) validateProject(p)
    let ids: string[] = []
    if (clip)
      ids =
        clip.operation === 'create'
          ? p.clips.map((c) => c.id)
          : await editClips(p, clip, ctx.abortSignal)
    else if (kind === 'visual') ids = await editVisual(p, videoVisualEditSchema.parse(raw))
    else ids = editAudio(p, videoAudioEditSchema.parse(raw))
    validateProject(p)
    ctx.checkCancelled()
    await ctx.writeFileChange({
      sourcePath: file,
      buffer: projectBytes(p, file),
      capability: 'text_file',
      created,
      expectedChecksum: bytes ? createHash('sha256').update(bytes).digest('hex') : undefined
    })
    return ids.length ? { createdIds: ids } : {}
  })
}
