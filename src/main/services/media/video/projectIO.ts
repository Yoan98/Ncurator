import path from 'node:path'
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { projectSchema, endOf, localTime, sourceTime, playTime, type Project } from './recipe'
import { verifiedMediaOrigin } from '../MediaOrigin'
import type { VideoFeedbackNode } from '../../../../shared/types'

export function projectBytes(p: Project, editPath: string) {
  const copy = structuredClone(p)
  for (const c of copy.clips)
    if (c.path) {
      const relative = path.relative(path.dirname(editPath), c.path)
      if (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) c.path = relative
    }
  return Buffer.from(JSON.stringify(copy, null, 2) + '\n')
}
export function decodeProject(bytes: Buffer, editPath: string) {
  const p = projectSchema.parse(JSON.parse(bytes.toString('utf8')))
  for (const c of p.clips) if (c.path) c.path = path.resolve(path.dirname(editPath), c.path)
  return p
}
export async function loadVideoRecipe(file: string, partnerId?: string) {
  if (!path.isAbsolute(file)) throw Error('Expected absolute project path')
  let source = file
  if (path.extname(file).toLowerCase() !== '.json') {
    const origin = await verifiedMediaOrigin(file, partnerId)
    if (!origin?.editPath) throw Error('No matching editable snapshot for ' + file)
    source = origin.editPath
  }
  return decodeProject(await fs.readFile(source), source)
}
export type ReviewedProject = { projectPath: string; snapshotPath: string; start: number }
type Match = { track: string; id: string; start: number; end?: number; period?: number }
export type FeedbackLocation = {
  projectPath: string
  snapshotPath?: string
  objects: { name: string; track: string; matches: Match[] }[]
}
export function feedbackLocation(node: VideoFeedbackNode): FeedbackLocation | undefined {
  const file = node.versionPath ?? node.filePath
  for (const originPath of [file + '.origin.json', path.join(path.dirname(file), 'origin.json')]) {
    try {
      const origin = JSON.parse(readFileSync(originPath, 'utf8'))
      const frozenVersion =
        node.versionPath && path.basename(path.dirname(file)) === 'video-reference-' + node.version
      if (
        (!frozenVersion && origin.sha256 !== node.version) ||
        origin.outputPath !== file ||
        typeof origin.editPath !== 'string'
      )
        continue
      const meta = JSON.parse(
        readFileSync(origin.editPath + '.review.json', 'utf8')
      ) as ReviewedProject
      const old = decodeProject(readFileSync(origin.editPath), origin.editPath)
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
        if (endOf(clip) <= start || (end === start ? clip.start > start : clip.start >= end))
          continue
        const t1 = Math.max(clip.start, start) - clip.start,
          t2 = Math.min(endOf(clip), end) - clip.start
        const a = sourceTime(clip, t1),
          b = sourceTime(clip, t2)
        const name = clip.text ?? path.basename(clip.path ?? '')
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
      continue
    }
  }
  return undefined
}
