import { z } from 'zod/v4'
import {
  canvasSchema,
  transformSchema,
  styleSchema,
  visualEffect,
  audioEffect,
  masterSchema,
  rateSchema,
  rangeSchema,
  mixSchema,
  transitionType
} from '../../ai/human/tools/videoEditing/toolSchemas'
export { sourceTime, localTime, cropRate, playTime, rateAt } from './timeMap'

export const clipSchema = z.strictObject({
  id: z.string().min(1),
  lineage: z.string().min(1),
  kind: z.enum(['video', 'image', 'audio', 'caption', 'title']),
  track: z.string().regex(/^[VA][1-9]\d*$/),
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
  text: z.string().optional(),
  style: styleSchema.optional(),
  transform: transformSchema.optional(),
  visualEffects: z.array(visualEffect).optional(),
  mix: mixSchema.optional(),
  audioEffects: z.array(audioEffect).optional(),
  animationOffset: z.number().nonnegative().optional(),
  loopOffset: z.number().nonnegative().optional(),
  mixOffset: z.number().nonnegative().optional(),
  fadeDuration: z.number().positive().optional(),
  transition: z
    .strictObject({ fromId: z.string(), type: transitionType, duration: z.number().positive() })
    .optional()
})
export const projectSchema = z.strictObject({
  version: z.literal(2),
  canvas: canvasSchema,
  clips: z.array(clipSchema),
  master: masterSchema.optional()
})
export type Clip = z.infer<typeof clipSchema>
export type Project = z.infer<typeof projectSchema>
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
