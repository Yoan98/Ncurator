import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import {
  audioEffect,
  visualEffect,
  mixSchema,
  masterSchema,
  transformSchema,
  type Operation
} from './schema'
import {
  projectSchema,
  sourceTime,
  localTime,
  cropRate,
  playTime,
  snap,
  endOf,
  subtitleCues,
  type Clip,
  type Project
} from './recipe'
import { importMedia, type ImportCache } from './mediaInfo'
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
    if (other.audioEffects?.some(({ effect: e }) => e.type === 'duck' && e.sidechainId === c.id)) {
      other.audioEffects = other.audioEffects.filter(
        ({ effect: e }) => e.type !== 'duck' || e.sidechainId !== c.id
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
  // Effect ranges are local to the clip. Keep only the intersection with this slice.
  for (const key of ['visualEffects', 'audioEffects'] as const) {
    const list = c[key]
    if (!list) continue
    for (let i = list.length - 1; i >= 0; i--) {
      const effect = list[i]
      if (!effect.range) continue
      const start = Math.max(from, effect.range.start),
        end = Math.min(to, effect.range.end)
      if (end <= start) list.splice(i, 1)
      else effect.range = { start: start - from, end: end - from }
    }
  }
  c.animationOffset = (c.animationOffset ?? 0) + from
  c.mixOffset = (c.mixOffset ?? 0) + from
  c.fadeDuration ??= c.duration
  c.start += from
  c.duration = to - from
}
function split(p: Project, c: Clip, at: number, rightId?: string): Clip {
  const offset = at - c.start,
    length = c.duration
  if (offset < eps || length - offset < eps) throw Error('Split must lie inside object ' + c.id)
  const right = structuredClone(c)
  right.id = rightId ?? id()
  delete right.transition
  slice(right, offset, length)
  slice(c, 0, offset)
  p.clips.push(right)
  for (const child of children(p, c)) {
    if (child.start >= at - eps) child.followId = right.id
    else if (child.followRate !== false && endOf(child) > at + eps)
      split(p, child, at).followId = right.id
  }
  for (const other of p.clips)
    if (other.transition?.fromId === c.id) other.transition.fromId = right.id
  return right
}
function duplicate(
  p: Project,
  c: Clip,
  at: number,
  track: string,
  parent = c.followId,
  newId?: string
) {
  const copy = structuredClone(c)
  copy.id = newId ?? id()
  copy.lineage = id()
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
      if (a < c.sourceRange.start || a >= c.sourceRange.end) {
        erase(p, child)
        continue
      }
      shift(p, child, c.start + localTime(c, a) - child.start)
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
export class TrackConflict extends Error {}

export function validateProject(p: Project, checkSchema = true) {
  if (checkSchema) projectSchema.parse(p)
  const byId = new Map(p.clips.map((c) => [c.id, c]))
  const seen = new Set<string>(),
    tracks = new Map<string, Clip[]>()
  for (const c of p.clips) {
    if (/^[AV][1-9]\d*$/.test(c.id))
      throw Error('Use an object id distinct from track names: ' + c.id)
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
      if (!byId.has(parent)) throw Error('Missing parent ' + parent)
      parent = byId.get(parent)!.followId
    }
    if (c.path && !c.mix?.loop && c.sourceRange.end > (c.mediaDuration ?? 0) + eps)
      throw Error('Source exceeds media duration ' + c.id)
    if (
      c.followId &&
      (c.start < byId.get(c.followId)!.start - eps || c.start >= endOf(byId.get(c.followId)!) + eps)
    )
      throw Error('Anchor outside parent: ' + c.id)
  }
  const visited = new Set<string>(),
    visiting = new Set<string>()
  function checkSidechains(c: Clip) {
    if (visited.has(c.id)) return
    if (visiting.has(c.id)) throw Error('Circular audio sidechain: ' + c.id)
    visiting.add(c.id)
    for (const { effect: e } of [
      ...(c.audioEffects ?? []),
      ...(p.tracks?.[c.track]?.audioEffects ?? [])
    ])
      if (e.type === 'duck') {
        const keys = p.clips.filter((k) => k.id === e.sidechainId || k.track === e.sidechainId)
        if (!keys.length) throw Error('Missing sidechain ' + e.sidechainId)
        for (const key of keys) {
          if (!key.hasAudio || key.includeAudio === false || key.freezeAt !== undefined)
            throw Error('Sidechain has no audio: ' + key.id)
          checkSidechains(key)
        }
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
          Math.abs((c.transition.ripple ? c.transition.duration : 0) - overlap) > eps)
      )
        throw new TrackConflict(
          `Invalid transition on ${c.track}: ${c.transition.fromId} → ${c.id} requires ${c.transition.duration}s overlap with its predecessor, found ${Number(overlap.toFixed(6))}s`
        )
      if (prev && overlap > eps && !c.transition)
        throw new TrackConflict(
          `Track collision on ${c.track} at ${c.start}s: ${prev.id} ends at ${Number(endOf(prev).toFixed(6))}s, overlapping ${c.id}`
        )
    }
  }
}

function atTime(p: Project, track: string, t: number) {
  return track.startsWith('V') ? snap(p, t) : Math.round(48000 * t) / 48000
}
type Op<K extends Operation['op']> = Extract<Operation, { op: K }>

async function insert(
  p: Project,
  a: Op<'insert'>,
  dir: string,
  signal?: AbortSignal,
  cache?: ImportCache
) {
  const ids: string[] = []
  const track = a.track
  let cursor = p.clips.reduce((t, c) => (c.track === track ? Math.max(t, endOf(c)) : t), 0)
  const push = (c: Clip, item: Op<'insert'>['items'][number]) => {
    if (c.duration < eps) throw Error('Empty object ' + c.id)
    if (a.ripple) makeRoom(p, track, c.start, c.duration)
    bind(p, c, item.followId, item.followRate)
    p.clips.push(c)
    cursor = Math.max(cursor, endOf(c))
    ids.push(c.id)
  }
  for (const [i, item] of a.items.entries()) {
    signal?.throwIfAborted()
    const start = atTime(p, track, item.at ?? cursor)
    const file = item.path ? path.resolve(dir, item.path) : undefined
    const captions = file && /\.(srt|vtt)$/i.test(file)
    if (item.text || captions) {
      if (
        !track.startsWith('V') ||
        item.sourceRange ||
        item.audioStream !== undefined ||
        item.includeAudio !== undefined
      )
        throw Error('Expected text on video track')
      if (!captions && !item.duration) throw Error('items[' + i + '].duration required for text')
      if (captions && (item.id || item.duration))
        throw Error('Subtitle files have their own durations and generated IDs')
      const offset = atTime(p, track, item.at ?? (captions ? 0 : start))
      const cues = captions
        ? subtitleCues(await fs.readFile(file!, 'utf8'))
        : [{ text: item.text!, range: { start: 0, end: item.duration! } }]
      for (const cue of cues) {
        const cid = item.id ?? id(),
          from = snap(p, offset + cue.range.start),
          d = snap(p, offset + cue.range.end) - from
        push(
          {
            id: cid,
            lineage: id(),
            track,
            kind: 'caption',
            text: cue.text,
            start: from,
            duration: d,
            sourceRange: { start: 0, end: d },
            style: item.style,
            rate: 1
          },
          item
        )
      }
    } else {
      if (item.style) throw Error('Style requires text or subtitles')
      const { clip } = await importMedia(
        { ...item, path: file! },
        track,
        start,
        signal,
        cache
      ).catch((e) => {
        throw Error('items[' + i + '].' + (e instanceof Error ? e.message : String(e)))
      })
      if (item.id) clip.id = item.id
      clip.duration = atTime(p, track, clip.duration)
      push(clip, item)
    }
  }
  return ids
}

function editTime(p: Project, c: Clip, a: Op<'edit_time'>) {
  const ids: string[] = []
  const time = (t: number) => atTime(p, c.track, t)
  const start = c.start,
    end = endOf(c)
  const steps = a.edits
    .map((e) => {
      const from = e.type === 'freeze' ? (e.at ?? start) : (e.range?.start ?? start)
      const to = e.type === 'freeze' ? (e.at ?? end) : (e.range?.end ?? end)
      return { e, from: time(from), to: time(to) }
    })
    .sort((a, b) => b.from - a.from)
  let boundary = end
  for (const { e, from, to } of steps) {
    if (
      from < start - eps ||
      to > boundary + eps ||
      from >= end - eps ||
      (from >= to && e.type !== 'freeze')
    )
      throw Error('Overlapping or out-of-bounds edit range')
    boundary = from
    if (e.type === 'freeze' && e.at !== undefined) {
      if (c.kind !== 'video') throw Error('Freeze requires a video')
      const frozen: Clip = {
        ...structuredClone(c),
        id: id(),
        start: from,
        duration: time(e.duration),
        freezeAt: e.sourceAt ?? sourceTime(c, from - start),
        transition: undefined
      }
      if (a.ripple) makeRoom(p, c.track, from, frozen.duration)
      else throw Error('Inserting a freeze requires ripple:true to make room')
      p.clips.push(frozen)
      ids.push(frozen.id)
      continue
    }
    if (to < endOf(c) - eps) ids.push(split(p, c, to).id)
    const part = from > start + eps ? split(p, c, from) : c
    if (e.type === 'remove') {
      erase(p, part)
      if (a.ripple) downstream(p, c.track, to, from - to)
      continue
    }
    if (part !== c) ids.push(part.id)
    changeTiming(
      p,
      part,
      () => {
        if (e.type === 'freeze') {
          if (part.kind !== 'video') throw Error('Freeze requires a video')
          part.freezeAt = e.sourceAt ?? sourceTime(part, 0)
          part.duration = time(e.duration)
          return
        }
        if (
          (part.kind !== 'video' && part.kind !== 'audio') ||
          part.freezeAt != null ||
          part.mix?.loop
        )
          throw Error('Expected moving video or non-looping audio')
        const length = part.sourceRange.end - part.sourceRange.start
        if (e.type === 'reverse') part.reverse = !part.reverse
        else {
          if (Array.isArray(e.rate) && e.rate.some((k) => k.sourceOffset > length + eps))
            throw Error('Rate key outside source range')
          part.rate = e.rate
          if (e.reverse !== undefined) part.reverse = e.reverse
          if (e.preservePitch !== undefined) part.preservePitch = e.preservePitch
          part.duration = time(playTime(part.rate, length))
        }
      },
      a.ripple
    )
  }
  return ids
}
function transition(p: Project, a: Op<'transition'>) {
  const left = object(p, a.fromId),
    right = object(p, a.toId)
  const previous = right.transition?.ripple ? right.transition.duration : 0
  if (
    left.track !== right.track ||
    !left.track.startsWith('V') ||
    Math.abs(endOf(left) - previous - right.start) > eps
  )
    throw Error('Transition requires adjacent visual objects')
  const next = a.type === 'cut' ? 0 : snap(p, a.duration ?? 0)
  if (a.type !== 'cut' && (next <= 0 || next >= Math.min(left.duration, right.duration)))
    throw Error('Invalid transition duration')
  if (next && !a.ripple && left.kind === 'video' && left.freezeAt === undefined) {
    const extra = left.reverse ? left.sourceRange.start : left.mediaDuration! - left.sourceRange.end
    const rate =
      typeof left.rate === 'number'
        ? left.rate
        : (left.reverse ? left.rate[0] : left.rate.at(-1)!).rate
    if (extra + eps < next * rate)
      throw Error(
        'Insufficient source after ' + left.id + ' for transition. Trim it or use ripple:true'
      )
  }
  downstream(p, right.track, right.start, previous - (a.ripple ? next : 0))
  right.transition = next
    ? { type: a.type, fromId: left.id, duration: next, ripple: a.ripple }
    : undefined
}
function trackState(p: Project, track: string) {
  if (!p.clips.some((c) => c.track === track)) throw Error('Unknown track ' + track)
  p.tracks ??= {}
  return (p.tracks[track] ??= {})
}

function setEffect(p: Project, a: Op<'effect'>, dir: string) {
  const clip = a.id ? object(p, a.id) : undefined
  const target = clip ?? trackState(p, a.track!)
  const eid = a.effectId ?? id()
  const store = [...(target.visualEffects ?? []), ...(target.audioEffects ?? [])]
  const existing = store.find((x) => x.effectId === eid)
  if (a.effect === null) {
    if (!existing) throw Error('Unknown effect ' + eid)
    if (target.visualEffects)
      target.visualEffects = target.visualEffects.filter((e) => e !== existing)
    if (target.audioEffects) target.audioEffects = target.audioEffects.filter((e) => e !== existing)
    return []
  }
  const range = a.range
    ? { start: a.range.start - (clip?.start ?? 0), end: a.range.end - (clip?.start ?? 0) }
    : undefined
  if (range && (range.start < 0 || (clip && range.end > clip.duration + eps)))
    throw Error('Effect range outside target')
  const visual = visualEffect.safeParse(a.effect)
  if (visual.success) {
    if (!(clip?.track ?? a.track!).startsWith('V'))
      throw Error('Visual effect requires a video track')
    if (visual.data.type === 'lut') visual.data.path = path.resolve(dir, visual.data.path)
    const list = (target.visualEffects ??= [])
    const index = list.findIndex((x) => x.effectId === eid)
    if (existing && index < 0) throw Error('Effect type mismatch')
    list[index < 0 ? list.length : index] = { effectId: eid, range, effect: visual.data }
  } else {
    if (clip && (!clip.hasAudio || clip.includeAudio === false || clip.freezeAt != null))
      throw Error('Audio effect requires sound')
    const list = (target.audioEffects ??= [])
    const index = list.findIndex((x) => x.effectId === eid)
    if (existing && index < 0) throw Error('Effect type mismatch')
    list[index < 0 ? list.length : index] = {
      effectId: eid,
      range,
      effect: audioEffect.parse(a.effect)
    }
  }
  return existing ? [] : [eid]
}

const mixFields = masterSchema.extend(mixSchema.shape).strip()
function mix(p: Project, a: Op<'mix'>) {
  const { id: cid, track, master, duration } = a
  const settings = mixFields.parse(a)
  if (master) {
    if (settings.loop !== undefined || duration !== undefined)
      throw Error('Loop requires an audio object')
    p.master = { ...p.master, ...settings }
    return
  }
  if (settings.targetLufs !== undefined || settings.ceilingDbtp !== undefined)
    throw Error('Loudness requires master:true')
  if (track) {
    if (settings.loop !== undefined || duration !== undefined)
      throw Error('Loop requires an audio object')
    const group = trackState(p, track)
    group.mix = { ...group.mix, ...settings }
    return
  }
  const c = object(p, cid!)
  if (!c.hasAudio || c.includeAudio === false) throw Error('Object has no audio: ' + cid)
  if (Array.isArray(settings.gainDb))
    for (const point of settings.gainDb) point.at += c.mixOffset ?? 0
  if ((settings.loop !== undefined || duration !== undefined) && c.kind !== 'audio')
    throw Error('Only independent audio may loop')
  c.mix = { ...c.mix, ...settings }
  if (duration !== undefined) c.duration = duration
  if (
    !c.mix.loop &&
    c.kind === 'audio' &&
    c.duration > playTime(c.rate, c.sourceRange.end - c.sourceRange.start) + eps
  )
    throw Error('Audio duration exceeds selected source')
}
function sync(p: Project, c: Clip, a: Op<'sync'>) {
  if (c.kind !== 'audio' || c.mix?.loop || c.reverse)
    throw Error('Sync requires forward independent audio')
  const points = a.anchors
  for (const [i, k] of points.entries())
    if (
      k.sourceAt < c.sourceRange.start ||
      k.sourceAt > c.sourceRange.end ||
      (i && (points[i - 1].sourceAt >= k.sourceAt || points[i - 1].timelineAt >= k.timelineAt))
    )
      throw Error('Invalid sync anchors')
  if (points.length === 1) {
    shift(p, c, points[0].timelineAt - localTime(c, points[0].sourceAt) - c.start)
    return []
  }
  const parts = [c]
  for (const anchor of points.slice(1, -1)) {
    const last = parts.at(-1)!
    parts.push(split(p, last, last.start + localTime(last, anchor.sourceAt)))
  }
  for (const [i, part] of parts.entries()) {
    const left = points[i],
      right = points[i + 1]
    changeTiming(p, part, () => {
      part.rate = (right.sourceAt - left.sourceAt) / (right.timelineAt - left.timelineAt)
      part.start = left.timelineAt - (left.sourceAt - part.sourceRange.start) / part.rate
      part.duration = (part.sourceRange.end - part.sourceRange.start) / part.rate
    })
  }
  return parts.slice(1).map((x) => x.id)
}

export async function applyOperation(
  p: Project,
  a: Operation,
  dir: string,
  signal?: AbortSignal,
  cache?: ImportCache
): Promise<string[]> {
  switch (a.op) {
    case 'canvas':
      p.canvas = { width: a.width, height: a.height, fps: a.fps }
      return []
    case 'insert':
      return insert(p, a, dir, signal, cache)
    case 'remove': {
      const targets = [...new Set(a.ids)].map((k) => object(p, k)).sort((a, b) => b.start - a.start)
      for (const c of targets)
        if (p.clips.includes(c)) {
          erase(p, c)
          if (a.ripple) downstream(p, c.track, endOf(c), -c.duration)
        }
      return []
    }
    case 'transition':
      transition(p, a)
      return []
    case 'effect':
      return setEffect(p, a, dir)
    case 'mix':
      mix(p, a)
      return []
    case 'text_update': {
      if (a.track) {
        if (!a.track.startsWith('V')) throw Error('Text requires a visual track')
        const track = trackState(p, a.track)
        track.style = { ...track.style, ...a.style }
      } else {
        const c = object(p, a.id!)
        if (!c.text) throw Error('Expected text object ' + c.id)
        if (a.text) c.text = a.text
        if (a.style) c.style = { ...c.style, ...a.style }
        if (a.range) {
          shift(p, c, snap(p, a.range.start) - c.start)
          c.duration = snap(p, a.range.end) - c.start
          c.sourceRange.end =
            c.sourceRange.start + c.duration * (typeof c.rate === 'number' ? c.rate : 1)
        }
      }
      return []
    }
  }
  const c = object(p, a.id)
  switch (a.op) {
    case 'split':
      return [split(p, c, atTime(p, c.track, a.at), a.rightId).id]
    case 'move': {
      const track = a.track ?? c.track
      let at = atTime(p, track, a.at ?? c.start)
      if (a.ripple) {
        if (track === c.track && at > c.start && at < endOf(c)) throw Error('Cannot move into self')
        const oldTrack = c.track
        c.track = 'moving'
        downstream(p, oldTrack, endOf(c), -c.duration, c)
        if (track === oldTrack && at >= endOf(c)) at -= c.duration
        makeRoom(p, track, at, c.duration)
      }
      shift(p, c, at - c.start)
      c.track = track
      if (a.followId !== undefined || a.followRate !== undefined)
        bind(p, c, a.followId === undefined ? c.followId : a.followId, a.followRate ?? c.followRate)
      return []
    }
    case 'duplicate': {
      const track = a.track ?? c.track,
        at = atTime(p, track, a.at)
      if (a.ripple) makeRoom(p, track, at, c.duration)
      return [duplicate(p, c, at, track, c.followId, a.newId).id]
    }
    case 'trim': {
      if (
        !c.path ||
        c.freezeAt !== undefined ||
        c.kind === 'image' ||
        a.sourceRange.end > c.mediaDuration! + eps
      )
        throw Error('Invalid trim')
      changeTiming(
        p,
        c,
        () => {
          if (Array.isArray(c.rate))
            c.rate = cropRate(
              c.rate,
              a.sourceRange.start - c.sourceRange.start,
              a.sourceRange.end - c.sourceRange.start
            )
          c.sourceRange = a.sourceRange
          c.duration = atTime(p, c.track, playTime(c.rate, a.sourceRange.end - a.sourceRange.start))
        },
        a.ripple
      )
      return []
    }
    case 'replace': {
      if (!c.path) throw Error('Replacement requires media')
      const start = a.sourceRange?.start ?? c.sourceRange.start
      const sourceRange = { start, end: start + c.sourceRange.end - c.sourceRange.start }
      if (a.sourceRange && a.sourceRange.end < sourceRange.end - eps)
        throw Error('Replacement range too short')
      const { clip } = await importMedia(
        {
          path: path.resolve(dir, a.path),
          ...(c.kind === 'image' ? { duration: c.duration } : { sourceRange }),
          includeAudio: c.includeAudio,
          audioStream: c.audioStream
        },
        c.track,
        c.start,
        signal,
        cache
      )
      if (c.freezeAt !== undefined) c.freezeAt += start - c.sourceRange.start
      Object.assign(c, {
        path: clip.path,
        kind: clip.kind,
        fingerprint: clip.fingerprint,
        mediaDuration: clip.mediaDuration,
        sourceRange: clip.sourceRange,
        hasAudio: clip.hasAudio
      })
      return []
    }
    case 'edit_time':
      return editTime(p, c, a)
    case 'transform': {
      if (!c.track.startsWith('V')) throw Error('Expected visual object')
      const fields = transformSchema.strip().parse(a)
      if (fields.mask && 'path' in fields.mask)
        fields.mask.path = path.resolve(dir, fields.mask.path)
      for (const k of ['keyframes', 'rotation', 'opacity'] as const) {
        const keys = fields[k]
        if (Array.isArray(keys)) for (const key of keys) key.at += c.animationOffset ?? 0
      }
      c.transform = { ...c.transform, ...fields }
      return []
    }
    case 'detach_audio': {
      if (!c.hasAudio || c.kind !== 'video' || c.freezeAt !== undefined || c.includeAudio === false)
        throw Error('No attached audio')
      const copy: Clip = {
        ...structuredClone(c),
        kind: 'audio',
        id: a.audioId ?? id(),
        lineage: id(),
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
    case 'sync':
      return sync(p, c, a)
  }
}
