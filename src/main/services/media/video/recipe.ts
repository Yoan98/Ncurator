import { z } from 'zod/v4'
import {
  canvasSchema,
  transformSchema,
  styleSchema,
  visualEffect,
  audioEffect,
  richTextSchema,
  trackMixSchema,
  trackSchema,
  masterSchema,
  rateSchema,
  rangeSchema,
  mixSchema,
  transitionType
} from './schema'
export { sourceTime, localTime, cropRate, playTime, rateAt } from './timeMap'

const effectFields = { effectId: z.string(), range: rangeSchema.optional() }
const effects = {
  visualEffects: z.array(z.strictObject({ ...effectFields, effect: visualEffect })).optional(),
  audioEffects: z.array(z.strictObject({ ...effectFields, effect: audioEffect })).optional()
}
export const clipSchema = z.strictObject({
  id: z.string().min(1),
  // Existing project files may contain lineage. New clips only need an id.
  lineage: z.string().min(1).optional(),
  kind: z.enum(['video', 'image', 'audio', 'caption', 'title']),
  track: trackSchema,
  start: z.number().nonnegative(),
  duration: z.number().positive(),
  path: z.string().optional(),
  fingerprint: z.string().optional(),
  mediaDuration: z.number().nonnegative().optional(),
  hasAudio: z.boolean().optional(),
  sourceRange: rangeSchema,
  rate: rateSchema,
  reverse: z.boolean().optional(),
  freezeAt: z.number().nonnegative().optional(),
  preservePitch: z.boolean().optional(),
  includeAudio: z.boolean().optional(),
  followId: z.string().optional(),
  followRate: z.boolean().optional(),
  text: richTextSchema.optional(),
  audioStream: z.number().int().nonnegative().optional(),
  style: styleSchema.optional(),
  transform: transformSchema.optional(),
  ...effects,
  mix: mixSchema.optional(),
  animationOffset: z.number().nonnegative().optional(),
  loopOffset: z.number().nonnegative().optional(),
  mixOffset: z.number().nonnegative().optional(),
  fadeDuration: z.number().positive().optional(),
  transition: z
    .strictObject({
      fromId: z.string(),
      type: transitionType,
      duration: z.number().positive(),
      ripple: z.boolean().optional()
    })
    .optional()
})
export const projectSchema = z.strictObject({
  version: z.literal(3),
  tracks: z
    .record(
      trackSchema,
      z.strictObject({ ...effects, style: styleSchema.optional(), mix: trackMixSchema.optional() })
    )
    .optional(),
  canvas: canvasSchema,
  clips: z.array(clipSchema),
  master: masterSchema.extend(trackMixSchema.shape).optional()
})
export type Clip = z.infer<typeof clipSchema>
export type Project = z.infer<typeof projectSchema>
export const plainText = (c: Clip) =>
  Array.isArray(c.text) ? c.text.map((r) => r.text).join('') : c.text
export const endOf = (c: Clip) => c.start + c.duration
export const recipeDuration = (p: Project) => p.clips.reduce((end, c) => Math.max(end, endOf(c)), 0)
export const fpsNumber = (fps: string) => {
  const [a, b = 1] = fps.split('/').map(Number)
  return a / b
}
export const snap = (p: Project, t: number) =>
  Math.round(t * fpsNumber(p.canvas.fps)) / fpsNumber(p.canvas.fps)

export function subtitleCues(input: string) {
  const time = (s: string) =>
    s
      .replace(',', '.')
      .split(':')
      .reduce((t, v) => t * 60 + Number(v), 0)
  const cues: { text: string; range: { start: number; end: number } }[] = []
  for (const block of input
    .trim()
    .replaceAll('\r', '')
    .split(/\n\s*\n/u)) {
    const lines = block.split('\n'),
      i = lines.findIndex((l) => l.includes('-->'))
    if (i === -1) continue
    const match = /^([\d:.,]+)\s*-->\s*([\d:.,]+)/u.exec(lines[i])
    if (!match) throw Error('Invalid subtitle timestamp')
    const text = lines
      .slice(i + 1)
      .join('\n')
      .trim()
    if (text)
      cues.push({ text, range: rangeSchema.parse({ start: time(match[1]), end: time(match[2]) }) })
  }
  if (!cues.length) throw Error('No subtitle cues')
  return cues
}
