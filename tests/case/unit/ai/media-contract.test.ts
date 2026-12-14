import { describe, it, expect } from 'vitest'
import {
  playTime,
  sourceTime,
  localTime,
  cropRate,
  type Project,
  type Clip
} from '../../../../src/main/services/media/video/recipe'
import {
  editClips,
  editVisual,
  editAudio,
  validateProject
} from '../../../../src/main/services/media/video/editProject'
import { snapVideoTime } from '../../../../src/shared/videoFeedback'
import { drawingHelp } from '../../../../src/main/services/media/engine/help'
import { parseDrawingArgs } from '../../../../src/main/services/media/engine/protocol'
import { resolve } from 'node:path'
import {
  videoAudioEditSchema,
  videoClipEditSchema,
  videoExportSchema,
  videoVisualEditSchema
} from '../../../../src/main/services/ai/human/tools/videoEditing/toolSchemas'
import { isToolAllowed } from '../../../../src/main/services/ai/run/toolPolicy'
import { buildBrainSystemPrompt } from '../../../../src/main/services/ai/human/prompts/brain'
import { videoFeedbackUserMessage } from '../../../../src/main/services/ai/human/memory/videoFeedback'
import type { AiRunContext } from '../../../../src/main/services/ai/types'
import type { VideoFeedbackNode } from '../../../../src/shared/types'

describe('media timeline and context invariants', () => {
  it('requires a setting for partial edits and accepts zero, false and null as edits', () => {
    const editPath = '/film.json'
    const transform = { operation: 'transform', editPath, id: 'v1' }
    const mix = { operation: 'mix', editPath, id: 'a1' }
    const master = { operation: 'master', editPath }

    expect(() => videoVisualEditSchema.parse(transform)).toThrow(/crop|placement/)
    expect(() => videoAudioEditSchema.parse(mix)).toThrow(/gainDb|mute/)
    expect(() => videoAudioEditSchema.parse(master)).toThrow(/targetLufs/)
    expect(() =>
      videoVisualEditSchema.parse({ operation: 'text_update', editPath, items: [{ id: 'title' }] })
    ).toThrow(/text、range 或 style/)

    expect(videoVisualEditSchema.safeParse({ ...transform, mask: null }).success).toBe(true)
    expect(videoAudioEditSchema.safeParse({ ...mix, mute: false }).success).toBe(true)
    expect(videoAudioEditSchema.safeParse({ ...mix, gainDb: 0 }).success).toBe(true)
    expect(videoAudioEditSchema.safeParse({ ...master, targetLufs: null }).success).toBe(true)
  })

  it('rejects an empty speed curve and requires exactly one input for frame export', () => {
    const editPath = '/film.json'
    const sourcePath = '/source.mp4'
    expect(
      videoClipEditSchema.safeParse({ operation: 'speed', editPath, id: 'v1', rate: [] }).success
    ).toBe(false)

    const frames = { kind: 'frames', times: [0], outputDir: '/frames' }
    expect(videoExportSchema.safeParse(frames).success).toBe(false)
    expect(videoExportSchema.safeParse({ ...frames, editPath, sourcePath }).success).toBe(false)
    expect(videoExportSchema.safeParse({ ...frames, editPath }).success).toBe(true)
    expect(videoExportSchema.safeParse({ ...frames, sourcePath }).success).toBe(true)
  })

  it('snaps only within both limits and releases immediately or with Alt', () => {
    expect(snapVideoTime(10.5, [10], 100, 1000)).toBe(10)
    expect(snapVideoTime(11, [10], 100, 1000)).toBe(11)
    expect(snapVideoTime(12.1, [10], 1000, 100)).toBe(12.1)
    expect(snapVideoTime(10.5, [10], 100, 1000, true)).toBe(10.5)
  })
  it('preserves both ends of linear source speed ramps when split and reversed', () => {
    const rate = [
      { sourceOffset: 0, rate: 0.5 },
      { sourceOffset: 3, rate: 2 }
    ]
    const duration = playTime(rate, 4)
    const clip: Clip = {
      id: 'c',
      lineage: 'c',
      kind: 'video',
      track: 'V1',
      start: 0,
      duration,
      sourceRange: { start: 2, end: 6 },
      rate
    }
    for (const reverse of [false, true]) {
      clip.reverse = reverse
      for (const t of [0, 0.5, 1.4, duration])
        expect(localTime(clip, sourceTime(clip, t))).toBeCloseTo(t, 7)
    }
    expect(playTime(cropRate(rate, 1, 4), 3)).toBeCloseTo(duration - playTime(rate, 1), 8)
  })
  it('reorders and trims linked captions, retaining split keyframes and external sound timing', async () => {
    const base: Clip = {
      id: 'v',
      lineage: 'v',
      kind: 'video',
      track: 'V1',
      path: '/v.mp4',
      fingerprint: 'sha',
      hasAudio: true,
      mediaDuration: 8,
      start: 0,
      duration: 4,
      sourceRange: { start: 0, end: 4 },
      rate: 1
    }
    const p: Project = { version: 2, canvas: { width: 320, height: 180, fps: '10' }, clips: [base] }
    const editPath = '/test.json'
    const [caption] = await editVisual(p, {
      editPath,
      operation: 'text_add',
      items: [{ kind: 'caption', text: '字幕', track: 'V2', range: { start: 0.5, end: 3 } }]
    })
    await editClips(p, { editPath, operation: 'bind', id: caption, followId: 'v' })
    await editVisual(p, {
      editPath,
      operation: 'transform',
      id: 'v',
      opacity: [
        { at: 0, value: 0 },
        { at: 4, value: 1 }
      ]
    })
    const sound = editAudio(p, { editPath, operation: 'detach', id: 'v', track: 'A1' })[0]
    const [right] = await editClips(p, { editPath, operation: 'split', id: 'v', at: 2.05 })
    const r = p.clips.find((c) => c.id === right)!
    expect(r.start).toBe(2.1)
    expect(p.clips.filter((c) => c.kind === 'caption').map((c) => c.followId)).toEqual(['v', right])
    expect(r.animationOffset).toBe(2.1)
    await editVisual(p, {
      editPath,
      operation: 'transform',
      id: right,
      rotation: [
        { at: 0, value: 10 },
        { at: 0.5, value: 20 }
      ]
    })
    expect(r.transform?.rotation).toEqual([
      { at: 2.1, value: 10 },
      { at: 2.6, value: 20 }
    ])
    await editClips(p, {
      editPath,
      operation: 'trim',
      id: right,
      sourceRange: { start: 2.2, end: 3.5 }
    })
    await editClips(p, { editPath, operation: 'move', id: right, at: 5 })
    validateProject(p)
    expect(p.clips.find((c) => c.followId === right)!.start).toBe(5)
    expect(p.clips.find((c) => c.id === sound)!.start).toBe(0)
    await editClips(p, { editPath, operation: 'remove', ids: ['v', caption] })
    expect(p.clips.some((c) => c.id === caption)).toBe(false)
  })
  it('preserves the loop phase and rejects sidechain cycles and invalid clock anchors', async () => {
    const editPath = '/test.json'
    const a: Clip = {
      id: 'sound',
      lineage: 'sound',
      kind: 'audio',
      track: 'A1',
      start: 0,
      duration: 3.25,
      hasAudio: true,
      path: '/audio.wav',
      fingerprint: 'sha',
      sourceRange: { start: 0.1, end: 1.1 },
      mediaDuration: 2,
      rate: 1,
      mix: { loop: true }
    }
    const p: Project = {
      version: 2,
      canvas: { width: 320, height: 180, fps: '30000/1001' },
      clips: [a]
    }
    const [id] = await editClips(p, { editPath, operation: 'split', id: 'sound', at: 1.25 })
    const right = p.clips.find((c) => c.id === id)!
    expect(sourceTime(right, 0)).toBeCloseTo(0.35)
    await editClips(p, {
      editPath,
      operation: 'canvas',
      canvas: { width: 180, height: 320, fps: '24' }
    })
    expect(right.start).toBe(1.25)
    expect(() =>
      editAudio(p, {
        editPath,
        operation: 'sync',
        id,
        anchors: [
          { sourceAt: 0.2, timelineAt: 1 },
          { sourceAt: 3, timelineAt: 4 }
        ]
      })
    ).toThrow(/anchors/)
    editAudio(p, {
      editPath,
      operation: 'effects',
      id,
      effects: [{ type: 'duck', sidechainId: id, thresholdDb: -24, ratio: 3 }]
    })
    expect(() => validateProject(p)).toThrow(/Circular audio/)
  })
  it('keeps one drawing CLI hint through rebuilt System prompts', () => {
    const ctx = {
      platform: 'macos',
      partnerId: 'p',
      partnerName: '测试',
      workspaceRoots: [],
      preference: 'default',
      executionPermission: 'review',
      referenceScope: { selectedReferences: [], attachments: [] }
    } as AiRunContext
    const initial = buildBrainSystemPrompt({ ctx }),
      rebuilt = buildBrainSystemPrompt({ ctx: { ...ctx, runId: 'resume' } })
    expect(initial.split('ncurator-drawing --help')).toHaveLength(2)
    expect(initial).not.toContain('renderAt(')
    expect(rebuilt).toBe(initial)
  })
  it('projects screenshot references into the actual user multimodal message', () => {
    const node = {
      kind: 'video_feedback',
      id: 'frame',
      filePath: '/video.mp4',
      version: 'v1',
      timeSeconds: 1,
      screenshotPath: '/frame.png',
      screenshotSize: { width: 320, height: 180, sizeBytes: 500 },
      annotations: [{ number: 1, kind: 'rectangle', text: '提亮' }],
      geometry: [{ number: 1, kind: 'rectangle', x1: 0, y1: 0, x2: 1, y2: 1 }]
    } satisfies VideoFeedbackNode
    const message = videoFeedbackUserMessage('修改画面', [node, node])
    expect(Array.isArray(message.content)).toBe(true)
    expect(message.content).toHaveLength(2)
    expect(JSON.stringify(message.content)).not.toContain('x1')
  })
  it('documents the CLI, validates the operation and infers format from the file name', () => {
    const help = drawingHelp()
    for (const word of [
      '--source',
      '--times',
      '--at',
      'canvas.width: integer',
      'initialize(context)',
      'renderAt(seconds',
      'loadImage',
      'seekVideo'
    ])
      expect(help).toContain(word)
    const args = ['--source', resolve('scene.json'), '--out', resolve('art.jpg')]
    expect(parseDrawingArgs(['render', ...args]).format).toBe('jpeg')
    expect(() => parseDrawingArgs(['frames', ...args])).toThrow('--times')
    expect(() => parseDrawingArgs(['render', ...args, '--format', 'png'])).toThrow()
    expect(() => parseDrawingArgs(['render', ...args, '--times', '1'])).toThrow()
    expect(() =>
      parseDrawingArgs(['render', ...args.slice(0, -1), resolve('out.mp4'), '--at', '1'])
    ).toThrow()
    expect(isToolAllowed({ isSubagent: true }, 'video_export')).toBe(true)
  })
})
