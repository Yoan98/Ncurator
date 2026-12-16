import path from 'node:path'
import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { z } from 'zod/v4'
import { getPartnerAssetsRootDir } from '../../assets/WorkspaceAssetService'
import { projectSchema, type Project } from './recipe'

function mapPaths(p: Project, resolve: (file: string) => string) {
  for (const c of p.clips) {
    if (c.path) c.path = resolve(c.path)
    if (c.transform?.mask && 'path' in c.transform.mask)
      c.transform.mask.path = resolve(c.transform.mask.path)
  }
  for (const c of [...p.clips, ...Object.values(p.tracks ?? {})])
    for (const { effect } of c.visualEffects ?? [])
      if (effect.type === 'lut') effect.path = resolve(effect.path)
  return p
}
export function projectBytes(p: Project, editPath: string) {
  const copy = mapPaths(structuredClone(p), (file) => {
    const rel = path.relative(path.dirname(editPath), file)
    return rel.startsWith('..' + path.sep) || path.isAbsolute(rel) ? file : rel
  })
  return Buffer.from(JSON.stringify(copy, null, 2) + '\n')
}
export function decodeProject(bytes: Buffer, editPath: string) {
  return mapPaths(projectSchema.parse(JSON.parse(bytes.toString('utf8'))), (f) =>
    path.resolve(path.dirname(editPath), f)
  )
}
export async function loadVideoRecipe(file: string) {
  if (!path.isAbsolute(file)) throw Error('Expected absolute project path')
  return decodeProject(await fs.readFile(file), file)
}

const exportSource = z.strictObject({
  projectPath: z.string().refine(path.isAbsolute),
  start: z.number().nonnegative()
})

// Key the hint by local file attributes. Looking up a note must never scan video bytes.
async function exportSourceFile(file: string, partnerId: string) {
  const stat = await fs.stat(file)
  const key = createHash('sha256')
    .update([file, stat.size, stat.mtimeMs, stat.ctimeMs].join(':'))
    .digest('hex')
  return path.join(getPartnerAssetsRootDir(partnerId), 'video-exports', key + '.json')
}

export async function saveVideoExportSource(
  file: string,
  partnerId: string,
  source: z.infer<typeof exportSource>
) {
  const target = await exportSourceFile(file, partnerId)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, JSON.stringify(source))
}

export async function readVideoExportSource(file: string, partnerId: string) {
  try {
    const target = await exportSourceFile(file, partnerId)
    const source = exportSource.parse(JSON.parse(await fs.readFile(target, 'utf8')))
    if ((await fs.stat(source.projectPath)).isFile()) return source
  } catch {
    // External, replaced or moved videos still support screenshot feedback.
  }
  return undefined
}
