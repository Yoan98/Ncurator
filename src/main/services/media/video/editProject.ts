import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v4'
import {
  mixSchema,
  masterSchema,
  transformSchema
} from '../../ai/human/tools/videoEditing/toolSchemas'
import { projectSchema } from './recipe'
import { sourceTime, localTime, cropRate, playTime, snap, endOf, subtitleCues } from './recipe'
import type { Clip, Project } from './recipe'
import { importMedia } from './mediaInfo'
import type {
  ClipEditInput,
  VisualEditInput,
  AudioEditInput
} from '../../ai/human/tools/videoEditing/toolSchemas'
const eps = 1e-7
const id = () => randomUUID()
export function object(p: Project, id: string) {
  const c = p.clips.find((c) => c.id === id)
  if (!c) throw Error('Unknown object: ' + id)
  return c
}
function children(p: Project, parent: Clip) {
  return p.clips.filter((c) => c.followId === parent.id)
}
function shift(p: Project, c: Clip, delta: number) {
  c.start += delta
  for (const child of children(p, c)) shift(p, child, delta)
}
function downstream(p: Project, track: string, from: number, delta: number, exclude?: Clip) {
  const items = p.clips.filter((c) => c !== exclude && c.track === track && c.start >= from - eps)
  const moved = new Set(items.map((c) => c.id))
  for (const c of items) {
    let parent = c.followId
    while (parent && !moved.has(parent)) parent = object(p, parent).followId
    if (!parent) shift(p, c, delta)
  }
}
function erase(p: Project, c: Clip) {
  for (const child of children(p, c)) erase(p, child)
  for (const other of p.clips) {
    if (other.transition?.fromId === c.id) delete other.transition
    if (other.audioEffects?.some((e) => e.type === 'duck' && e.sidechainId === c.id)) {
      other.audioEffects = other.audioEffects.filter(
        (e) => e.type !== 'duck' || e.sidechainId !== c.id
      )
    }
  }
  p.clips.splice(p.clips.indexOf(c), 1)
}
function bind(p: Project, c: Clip, parent: string | null | undefined, followRate?: boolean) {
  let ref = parent
  while (ref) {
    if (ref === c.id) throw Error('Circular followId')
    ref = object(p, ref).followId
  }
  c.followId = parent ?? undefined
  c.followRate = parent ? followRate : undefined
}
function slice(c: Clip, from: number, to: number) {
  const previous = c.sourceRange,
    first = sourceTime(c, from),
    last = sourceTime(c, to)
  if (c.freezeAt === undefined && !c.mix?.loop) {
    c.sourceRange = { start: Math.min(first, last), end: Math.max(first, last) }
    c.rate = cropRate(
      c.rate,
      c.sourceRange.start - previous.start,
      c.sourceRange.end - previous.start
    )
  }
  if (c.mix?.loop)
    c.loopOffset =
      ((c.loopOffset ?? 0) + from) % playTime(c.rate, c.sourceRange.end - c.sourceRange.start)
  c.animationOffset = (c.animationOffset ?? 0) + from
  c.mixOffset = (c.mixOffset ?? 0) + from
  c.fadeDuration ??= c.duration
  c.start += from
  c.duration = to - from
}
function split(p: Project, c: Clip, at: number): Clip {
  const offset = at - c.start,
    length = c.duration
  if (offset < eps || length - offset < eps) throw Error('Split must lie inside object ' + c.id)
  const right = structuredClone(c)
  right.id = id()
  delete right.transition
  slice(right, offset, length)
  slice(c, 0, offset)
  p.clips.push(right)
  for (const child of children(p, c)) {
    if (child.start >= at - eps) child.followId = right.id
    else if (endOf(child) > at + eps) split(p, child, at).followId = right.id
  }
  for (const other of p.clips)
    if (other.transition?.fromId === c.id) other.transition.fromId = right.id
  return right
}
function duplicate(p: Project, c: Clip, at: number, track: string, parent = c.followId) {
  const copy = structuredClone(c)
  copy.id = id()
  copy.start = at
  copy.track = track
  copy.followId = parent
  delete copy.transition
  const nested = children(p, c)
  p.clips.push(copy)
  for (const child of nested) duplicate(p, child, at + child.start - c.start, child.track, copy.id)
  return copy
}
function makeRoom(p: Project, track: string, at: number, duration: number) {
  const hit = p.clips.find((c) => c.track === track && c.start < at - eps && endOf(c) > at + eps)
  if (hit) split(p, hit, at)
  downstream(p, track, at, duration)
}
function changeTiming(p: Project, c: Clip, mutate: () => void, ripple = false) {
  const old = structuredClone(c)
  mutate()
  if (c.duration < eps) throw Error('Object has no duration')
  if (ripple) downstream(p, c.track, endOf(old), endOf(c) - endOf(old), c)
  for (const child of children(p, c)) {
    const a = sourceTime(old, child.start - old.start),
      b = sourceTime(old, endOf(child) - old.start)
    if (c.freezeAt !== undefined || old.freezeAt !== undefined) {
      shift(p, child, c.start - old.start)
      continue
    }
    const lo = Math.max(c.sourceRange.start, Math.min(a, b)),
      hi = Math.min(c.sourceRange.end, Math.max(a, b))
    if (hi <= lo + eps) {
      erase(p, child)
      continue
    }
    const left = Math.min(localTime(c, lo), localTime(c, hi)),
      right = Math.max(localTime(c, lo), localTime(c, hi))
    const newStart = c.start + left
    if (child.followRate === false) {
      shift(p, child, newStart - child.start)
      continue
    }
    const oldStart = child.start
    const from = Math.max(
      0,
      old.start + Math.min(localTime(old, lo), localTime(old, hi)) - oldStart
    )
    const to = Math.min(
      child.duration,
      old.start + Math.max(localTime(old, lo), localTime(old, hi)) - oldStart
    )
    if (to <= from + eps) {
      erase(p, child)
      continue
    }
    changeTiming(p, child, () => {
      slice(child, from, to)
      child.start = newStart
      child.duration = right - left
      if (child.freezeAt === undefined) {
        const factor = (to - from) / child.duration
        child.rate =
          typeof child.rate === 'number'
            ? child.rate * factor
            : child.rate.map((k) => ({ ...k, rate: k.rate * factor }))
        if (!!c.reverse !== !!old.reverse) child.reverse = !child.reverse
      }
    })
  }
}
export function validateProject(p: Project) {
  projectSchema.parse(p)
  const seen = new Set<string>(),
    tracks = new Map<string, Clip[]>()
  for (const c of p.clips) {
    if (seen.has(c.id)) throw Error('Duplicate object ' + c.id)
    seen.add(c.id)
    if (c.kind === 'caption' || c.kind === 'title') {
      if (!c.text || c.path) throw Error('Invalid text object: ' + c.id)
    } else if (!c.path || !c.fingerprint || !c.mediaDuration)
      throw Error('Missing media source: ' + c.id)
    if (c.freezeAt !== undefined && (c.kind !== 'video' || c.freezeAt >= (c.mediaDuration ?? 0)))
      throw Error('Invalid freeze frame: ' + c.id)
    if (c.start < 0 || c.duration <= 0 || (c.kind === 'audio') !== c.track.startsWith('A'))
      throw Error('Invalid placement ' + c.id)
    const track = tracks.get(c.track) ?? []
    track.push(c)
    tracks.set(c.track, track)
    const chain = new Set([c.id])
    let parent = c.followId
    while (parent) {
      if (chain.has(parent)) throw Error('Circular binding')
      chain.add(parent)
      parent = object(p, parent).followId
    }
    if (c.path && !c.mix?.loop && c.sourceRange.end > (c.mediaDuration ?? 0) + eps)
      throw Error('Source exceeds media duration ' + c.id)
    if (
      c.followId &&
      (c.start < object(p, c.followId).start - eps || c.start >= endOf(object(p, c.followId)) + eps)
    )
      throw Error('Anchor outside parent: ' + c.id)
  }
  const visited = new Set<string>(),
    visiting = new Set<string>()
  function checkSidechains(c: Clip) {
    if (visited.has(c.id)) return
    if (visiting.has(c.id)) throw Error('Circular audio sidechain: ' + c.id)
    visiting.add(c.id)
    for (const e of c.audioEffects ?? [])
      if (e.type === 'duck') {
        const key = object(p, e.sidechainId)
        if (!key.hasAudio || key.includeAudio === false || key.freezeAt !== undefined)
          throw Error('Sidechain has no audio: ' + key.id)
        checkSidechains(key)
      }
    visiting.delete(c.id)
    visited.add(c.id)
  }
  for (const c of p.clips) checkSidechains(c)
  for (const clips of tracks.values()) {
    clips.sort((a, b) => a.start - b.start)
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i],
        prev = clips[i - 1],
        overlap = prev ? endOf(prev) - c.start : 0
      if (
        c.transition &&
        (!prev ||
          c.transition.fromId !== prev.id ||
          Math.abs(c.transition.duration - overlap) > eps)
      )
        throw Error(
          `Invalid transition on ${c.track}: ${c.transition.fromId} → ${c.id} requires ${c.transition.duration}s overlap with its predecessor, found ${Number(overlap.toFixed(6))}s`
        )
      if (prev && overlap > eps && !c.transition)
        throw Error(
          `Track collision on ${c.track} at ${c.start}s: ${prev.id} ends at ${Number(endOf(prev).toFixed(6))}s, overlapping ${c.id}`
        )
    }
  }
}
export async function createProject(
  a: Extract<ClipEditInput, { operation: 'create' }>,
  signal?: AbortSignal
) {
  let canvas = a.canvas
  const clips: Clip[] = []
  let start = 0
  for (const item of a.clips ?? []) {
    const entry = await importMedia(item, 'V1', start, signal)
    canvas ??= entry.canvas
    clips.push(entry.clip)
    start += entry.clip.duration
  }
  if (!canvas) throw Error('canvas required for an empty or still-image project')
  const p: Project = { version: 2, canvas, clips }
  let cursor = 0
  for (const c of clips) {
    c.start = cursor
    c.duration = snap(p, c.duration)
    cursor += c.duration
  }
  return p
}
export async function editClips(
  p: Project,
  a: Exclude<ClipEditInput, { operation: 'create' }>,
  signal?: AbortSignal
): Promise<string[]> {
  if (a.operation === 'canvas') {
    p.canvas = a.canvas
    for (const c of p.clips) {
      if (c.kind === 'audio') continue
      const end = snap(p, endOf(c))
      c.start = snap(p, c.start)
      c.duration = end - c.start
    }
    for (const c of p.clips)
      if (c.transition) c.transition.duration = endOf(object(p, c.transition.fromId)) - c.start
    return []
  }
  if (a.operation === 'insert') {
    const ids: string[] = [],
      shifts: { track: string; at: number; duration: number }[] = []
    for (const item of a.items) {
      const original =
        item.at === undefined
          ? undefined
          : item.track.startsWith('V')
            ? snap(p, item.at)
            : Math.round(item.at * 48000) / 48000
      const at =
        original === undefined
          ? p.clips.filter((c) => c.track === item.track).reduce((s, c) => Math.max(s, endOf(c)), 0)
          : original +
            shifts
              .filter((s) => s.track === item.track && s.at <= original)
              .reduce((s, c) => s + c.duration, 0)
      const { clip } = await importMedia(item, item.track, at, signal)
      if (item.track.startsWith('V')) clip.duration = snap(p, clip.duration)
      if (a.ripple) {
        makeRoom(p, item.track, at, clip.duration)
        shifts.push({ track: item.track, at: original ?? at, duration: clip.duration })
      }
      p.clips.push(clip)
      bind(p, clip, item.followId, item.followRate)
      ids.push(clip.id)
    }
    return ids
  }
  if (a.operation === 'remove') {
    const objects = [...new Set(a.ids)].map((id) => object(p, id)).sort((a, b) => b.start - a.start)
    for (const c of objects) {
      if (!p.clips.includes(c)) continue
      erase(p, c)
      if (a.ripple) downstream(p, c.track, endOf(c), -c.duration)
    }
    return []
  }
  const c = object(p, a.id)
  const quantize = (t: number) =>
    c.track.startsWith('V') ? snap(p, t) : Math.round(48000 * t) / 48000
  switch (a.operation) {
    case 'split':
      return [split(p, c, quantize(a.at)).id]
    case 'bind':
      bind(p, c, a.followId, a.followRate)
      break
    case 'move': {
      let dest = quantize(a.at)
      const track = a.track ?? c.track
      if (a.ripple) {
        if (track === c.track && dest > c.start && dest < endOf(c))
          throw Error('Cannot move into self')
        const oldEnd = endOf(c)
        const oldTrack = c.track
        c.track = 'moving'
        downstream(p, oldTrack, oldEnd, -c.duration, c)
        if (track === oldTrack && dest >= oldEnd) dest -= c.duration
        makeRoom(p, track, dest, c.duration)
      }
      shift(p, c, dest - c.start)
      c.track = track
      break
    }
    case 'duplicate': {
      const ids: string[] = [],
        start = quantize(a.at),
        track = a.track ?? c.track
      if (a.ripple) makeRoom(p, track, start, c.duration * (a.count ?? 1))
      for (let i = 0; i < (a.count ?? 1); i++)
        ids.push(duplicate(p, c, start + i * c.duration, track).id)
      return ids
    }
    case 'replace': {
      if (!c.path) throw Error('Replacement requires media')
      const still = /\.(png|webp|jpe?g|svg)$/i.test(a.path)
      const start = a.sourceRange?.start ?? c.sourceRange.start
      const range = { start, end: start + (c.sourceRange.end - c.sourceRange.start) }
      if (c.freezeAt !== undefined && c.kind === 'video') {
        const offset = c.freezeAt - c.sourceRange.start
        c.freezeAt = start + offset
      }
      if (a.sourceRange && range.end > a.sourceRange.end + eps)
        throw Error('Replacement range too short')
      const { clip } = await importMedia(
        {
          path: a.path,
          ...(still ? { duration: c.duration } : { sourceRange: range }),
          includeAudio: c.includeAudio
        },
        c.track,
        c.start,
        signal
      )
      Object.assign(c, {
        path: clip.path,
        kind: clip.kind,
        fingerprint: clip.fingerprint,
        mediaDuration: clip.mediaDuration,
        sourceRange: clip.sourceRange,
        hasAudio: clip.hasAudio
      })
      break
    }
    case 'freeze':
      if (c.kind !== 'video' || a.sourceAt >= (c.mediaDuration ?? 0))
        throw Error('Freeze requires a valid video source time')
      changeTiming(
        p,
        c,
        () => {
          c.freezeAt = a.sourceAt
          c.duration = quantize(a.duration)
        },
        a.ripple
      )
      break
    case 'trim':
      if (
        !c.path ||
        c.freezeAt !== undefined ||
        c.kind === 'image' ||
        a.sourceRange.end > (c.mediaDuration ?? 0) + eps ||
        typeof c.rate !== 'number'
      )
        throw Error('Invalid source trim')
      changeTiming(
        p,
        c,
        () => {
          c.sourceRange = a.sourceRange
          c.duration = quantize(playTime(c.rate, a.sourceRange.end - a.sourceRange.start))
        },
        a.ripple
      )
      break
    case 'speed':
      if ((c.kind !== 'video' && c.kind !== 'audio') || c.freezeAt !== undefined)
        throw Error('Speed requires moving media')
      if (
        Array.isArray(a.rate) &&
        a.rate.some((k) => k.sourceOffset > c.sourceRange.end - c.sourceRange.start)
      )
        throw Error('Rate key outside source range')
      changeTiming(
        p,
        c,
        () => {
          c.rate = a.rate
          c.reverse = a.reverse
          c.preservePitch = a.preservePitch
          c.duration = quantize(playTime(a.rate, c.sourceRange.end - c.sourceRange.start))
        },
        a.ripple
      )
      break
  }
  return []
}
export async function editVisual(p: Project, a: VisualEditInput): Promise<string[]> {
  if (a.operation === 'captions_import') {
    const cues = subtitleCues(await fs.readFile(a.path, 'utf8'))
    return editVisual(p, {
      editPath: a.editPath,
      operation: 'text_add',
      items: cues.map((c) => ({
        ...c,
        kind: 'caption',
        range: { start: c.range.start + (a.at ?? 0), end: c.range.end + (a.at ?? 0) },
        track: a.track,
        style: a.style,
        followId: a.followId
      }))
    })
  }
  if (a.operation === 'text_add')
    return a.items.map((item) => {
      const cid = id(),
        start = snap(p, item.range.start),
        duration = snap(p, item.range.end) - start
      p.clips.push({
        id: cid,
        lineage: cid,
        kind: item.kind,
        text: item.text,
        style: item.style,
        track: item.track,
        start,
        duration,
        sourceRange: { start: 0, end: duration },
        rate: 1,
        followId: item.followId
      })
      return cid
    })
  if (a.operation === 'text_update') {
    for (const item of a.items) {
      const c = object(p, item.id)
      if (c.text === undefined) throw Error('Expected text object ' + c.id)
      if (item.text) c.text = item.text
      if (item.style) c.style = { ...c.style, ...item.style }
      if (item.range) {
        shift(p, c, snap(p, item.range.start) - c.start)
        c.duration = snap(p, item.range.end) - c.start
        c.sourceRange.end =
          c.sourceRange.start + c.duration * (typeof c.rate === 'number' ? c.rate : 1)
      }
    }
  } else if (a.operation === 'transition') {
    const left = object(p, a.fromId),
      right = object(p, a.toId),
      previous = right.transition?.duration ?? 0
    if (
      left.track !== right.track ||
      !left.track.startsWith('V') ||
      Math.abs(endOf(left) - previous - right.start) > eps
    )
      throw Error('Transition requires adjacent visual objects')
    const next = a.type === 'cut' ? 0 : snap(p, a.duration ?? 0)
    if (a.type !== 'cut' && (next <= 0 || next >= Math.min(left.duration, right.duration)))
      throw Error('Invalid overlap duration')
    downstream(p, right.track, right.start, previous - next)
    right.transition = next ? { fromId: left.id, type: a.type, duration: next } : undefined
  } else {
    const c = object(p, a.id)
    if (!c.track.startsWith('V')) throw Error('Expected visual object')
    if (a.operation === 'effects') {
      if (c.text !== undefined) throw Error('Pixel effects require an image or video layer')
      c.visualEffects = a.effects
    } else {
      const fields = z.object(transformSchema.shape).parse(a)
      const offset = c.animationOffset ?? 0
      for (const key of ['keyframes', 'opacity', 'rotation'] as const) {
        const points = fields[key]
        if (Array.isArray(points)) for (const point of points) point.at += offset
      }
      c.transform = { ...c.transform, ...fields }
    }
  }
  return []
}
export function editAudio(p: Project, a: AudioEditInput): string[] {
  if (a.operation === 'master') {
    const settings = z.object(masterSchema.shape).parse(a)
    p.master = { ...p.master, ...settings }
    return []
  }
  const c = object(p, a.id)
  if (!c.hasAudio) throw Error('Object has no audio: ' + c.id)
  switch (a.operation) {
    case 'detach': {
      if (c.kind !== 'video' || c.freezeAt !== undefined || c.includeAudio === false)
        throw Error('No attached audio')
      const copy: Clip = {
        ...structuredClone(c),
        kind: 'audio',
        id: id(),
        track: a.track,
        followId: undefined,
        transition: undefined,
        transform: undefined,
        visualEffects: undefined
      }
      p.clips.push(copy)
      c.includeAudio = false
      delete c.mix
      delete c.audioEffects
      return [copy.id]
    }
    case 'mix': {
      const settings = z.object(mixSchema.shape).parse(a)
      if (settings.loop && c.kind !== 'audio') throw Error('Only independent audio may loop')
      if (Array.isArray(settings.gainDb))
        for (const point of settings.gainDb) point.at += c.mixOffset ?? 0
      c.mix = { ...c.mix, ...settings }
      if (
        !c.mix.loop &&
        c.kind === 'audio' &&
        c.duration > playTime(c.rate, c.sourceRange.end - c.sourceRange.start) + eps
      )
        throw Error('Shorten the looped audio before disabling loop')
      break
    }
    case 'duration':
      if (
        c.kind !== 'audio' ||
        (!c.mix?.loop &&
          a.duration > playTime(c.rate, c.sourceRange.end - c.sourceRange.start) + eps)
      )
        throw Error('Audio duration exceeds selected source')
      c.duration = a.duration
      break
    case 'effects':
      c.audioEffects = a.effects
      break
    case 'sync': {
      if (c.kind !== 'audio') throw Error('Detach audio before synchronization')
      const [first, last] = a.anchors
      const rate = last
        ? (last.sourceAt - first.sourceAt) / (last.timelineAt - first.timelineAt)
        : typeof c.rate === 'number'
          ? c.rate
          : 1
      if (
        !Number.isFinite(rate) ||
        rate <= 0 ||
        first.sourceAt < c.sourceRange.start ||
        first.sourceAt > c.sourceRange.end ||
        (last &&
          (last.sourceAt > c.sourceRange.end ||
            last.sourceAt < c.sourceRange.start ||
            last.timelineAt <= first.timelineAt))
      )
        throw Error('Invalid sync anchors')
      c.rate = rate
      c.reverse = false
      c.start = first.timelineAt - (first.sourceAt - c.sourceRange.start) / rate
      c.duration = (c.sourceRange.end - c.sourceRange.start) / rate
      break
    }
  }
  return []
}
