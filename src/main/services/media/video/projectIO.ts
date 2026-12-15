import path from 'node:path'
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { getPartnerAssetsRootDir } from '../../assets/WorkspaceAssetService'
import {
  projectSchema,
  plainText,
  endOf,
  localTime,
  sourceTime,
  playTime,
  type Project
} from './recipe'
import { verifiedMediaOrigin, videoSnapshotDirectory } from '../MediaOrigin'
import type { VideoFeedbackNode } from '../../../../shared/types'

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
  const raw = JSON.parse(bytes.toString('utf8'))
  const p = projectSchema.parse(raw.project ?? raw)
  return mapPaths(p, (f) => path.resolve(path.dirname(editPath), f))
}
export async function loadVideoRecipe(file: string, partnerId?: string) {
  if (!path.isAbsolute(file)) throw Error('Expected absolute project path')
  if (!file.toLowerCase().endsWith('.json')) {
    const origin = await verifiedMediaOrigin(file, partnerId)
    if (!origin?.editPath) throw Error('No matching editable snapshot for ' + file)
    file = origin.editPath
  }
  return decodeProject(await fs.readFile(file), file)
}
type Match = { track: string; id: string; start: number; end?: number; period?: number }
export type FeedbackLocation = {
  projectPath: string
  snapshotPath?: string
  objects: { name: string; track: string; matches: Match[] }[]
}
export function feedbackLocation(
  node: VideoFeedbackNode,
  partnerId?: string
): FeedbackLocation | undefined {
  if (!partnerId || !node.versionPath || !/^([a-f0-9]{64})$/.test(node.version)) return
  const root = getPartnerAssetsRootDir(partnerId)
  const bucket = path.join(root, 'video-reference-' + node.version)
  if (path.dirname(node.versionPath) !== bucket) return
  try {
    const origin = JSON.parse(readFileSync(path.join(bucket, 'origin.json'), 'utf8'))
    if (
      origin.outputPath !== node.versionPath ||
      !origin.editPath ||
      origin.sha256 !== node.version ||
      path.dirname(origin.editPath) !== videoSnapshotDirectory(partnerId)
    )
      return
    const meta = JSON.parse(readFileSync(origin.editPath, 'utf8'))
    if (
      meta.sha256 !== node.version ||
      !Number.isFinite(meta.start) ||
      !path.isAbsolute(meta.projectPath)
    )
      return
    const old = projectSchema.parse(meta.project)
    let current: Project
    let snapshotPath: string | undefined
    try {
      current = decodeProject(readFileSync(meta.projectPath), meta.projectPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      current = old
      snapshotPath = origin.editPath
    }
    const start = (node.range?.startSeconds ?? node.timeSeconds) + meta.start
    const end = (node.range?.endSeconds ?? node.timeSeconds) + meta.start
    const objects: FeedbackLocation['objects'] = []
    for (const clip of old.clips) {
      if (endOf(clip) <= start || (end === start ? clip.start > start : clip.start >= end)) continue
      const t1 = Math.max(clip.start, start) - clip.start,
        t2 = Math.min(endOf(clip), end) - clip.start
      const a = sourceTime(clip, t1),
        b = sourceTime(clip, t2)
      const name = plainText(clip) ?? path.basename(clip.path ?? '')
      const candidates = current.clips.filter(
        (c) =>
          c.lineage === clip.lineage && c.kind === clip.kind && c.fingerprint === clip.fingerprint
      )
      const matches: Match[] = []
      for (const c of candidates) {
        const lo = Math.max(Math.min(a, b), c.sourceRange.start),
          hi = Math.min(Math.max(a, b), c.sourceRange.end)
        if (c.freezeAt !== undefined) {
          if (Math.min(a, b) > c.freezeAt + 1e-6 || Math.max(a, b) < c.freezeAt - 1e-6) continue
          matches.push({ track: c.track, id: c.id, start: c.start + Math.min(t1, c.duration) })
          continue
        }
        if (hi < lo - 1e-7) continue
        const first = Math.min(localTime(c, lo), localTime(c, hi)),
          last = Math.max(localTime(c, lo), localTime(c, hi))
        if (c.mix?.loop) {
          const cycle = playTime(c.rate, c.sourceRange.end - c.sourceRange.start)
          const offset = (((first - (c.loopOffset ?? 0)) % cycle) + cycle) % cycle
          if (offset < c.duration)
            matches.push({ track: c.track, id: c.id, start: c.start + offset, period: cycle })
        } else if (first >= -1e-7 && first < c.duration - 1e-7) {
          matches.push({
            track: c.track,
            id: c.id,
            start: c.start + first,
            end: last - first > 1e-7 ? c.start + Math.min(last, c.duration) : undefined
          })
        }
      }
      objects.push({ name, track: clip.track, matches })
    }
    return { projectPath: meta.projectPath, snapshotPath, objects }
  } catch {
    return undefined
  }
}
