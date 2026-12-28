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
  applyOperation,
  validateProject
} from '../../../../src/main/services/media/video/editProject'
import {
  chatContentText,
  hasChatSubmissionContent,
  hasUserText
} from '../../../../src/shared/chatContent'
import { snapVideoTime } from '../../../../src/shared/videoFeedback'
import { renderMessagesForCompaction } from '../../../../src/main/services/ai/human/node/utils/messageTail'
import { drawingHelp } from '../../../../src/main/services/media/engine/help'
import { parseDrawingArgs } from '../../../../src/main/services/media/engine/protocol'
import { resolve } from 'node:path'
import {
  operationSchema,
  operations,
  type Operation
} from '../../../../src/main/services/media/video/schema'
import { parseVideoArgs } from '../../../../src/main/services/media/video/protocol'
import { videoHelp } from '../../../../src/main/services/media/video/help'
import { messagesFromLogEntries } from '../../../../src/main/services/ai/human/memory/conversationLogMessages'
import { projectMessagesForMainModel } from '../../../../src/main/services/ai/human/memory/multimodal'
import {
  buildBrainSystemPrompt,
  buildBrainUserMessageForInput
} from '../../../../src/main/services/ai/human/prompts/brain'
import { videoFeedbackUserMessage } from '../../../../src/main/services/ai/human/memory/videoFeedback'
import type { ChatMessageContentNode, VideoFeedbackNode } from '../../../../src/shared/types'

describe('media timeline and context invariants', () => {
  it('requires a setting for partial edits and accepts zero, false and null as edits', () => {
    const transform = { op: 'transform', id: 'v1' },
      mix = { op: 'mix', id: 'a1' },
      master = { op: 'mix', master: true }
    for (const op of [
      transform,
      mix,
      master,
      { op: 'text_update', id: 'title' },
      { op: 'edit_time', id: 'v1', edits: [{ type: 'speed', rate: [] }] }
    ])
      expect(operationSchema.safeParse(op).success).toBe(false)
    for (const op of [
      { ...transform, mask: null },
      { ...mix, mute: false },
      { ...mix, gainDb: 0 },
      { ...master, targetLufs: null }
    ])
      expect(operationSchema.safeParse(op).success).toBe(true)
  })
  it('exposes the operations and their actual fields through help and validates command options', () => {
    const overview = videoHelp(['apply', '--help'])
    for (const operation of operations) {
      const name = operation.shape.op.value
      expect(overview).toContain(name)
      const help = videoHelp(['apply', '--help', name])
      for (const key of Object.keys(operation.shape)) expect(help).toContain(key)
    }
    const parse = (...args: string[]) => parseVideoArgs(args, resolve('.'))
    expect(() => parse('frames', '--out', 'frames', '--times', '0')).toThrow()
    expect(() =>
      parse('frames', 'input.mp4', '--source', 'film.json', '--out', 'frames', '--times', '0')
    ).toThrow()
    expect(() => parse('export', 'film.json', '--out', 'file.mp4', '--range', '3,2')).toThrow()
    expect(() => parse('timeline', 'film.json', '--audio')).toThrow()
    expect(
      parse('frames', '--source', '素材.mp4', '--out', 'frames', '--times', '0,1')
    ).toMatchObject({ times: [0, 1], file: resolve('素材.mp4') })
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
    const p: Project = { version: 3, canvas: { width: 320, height: 180, fps: '10' }, clips: [base] }
    const edit = (op: Operation) => applyOperation(p, op, '/')
    const [caption] = await edit({
      op: 'insert',
      track: 'V2',
      items: [{ text: '字幕', at: 0.5, duration: 2.5, followId: 'v' }]
    })
    await edit({
      op: 'transform',
      id: 'v',
      opacity: [
        { at: 0, value: 0 },
        { at: 4, value: 1 }
      ]
    })
    const [sound] = await edit({ op: 'detach_audio', id: 'v', track: 'A1' })
    const [right] = await edit({ op: 'split', id: 'v', at: 2.05 })
    const r = p.clips.find((c) => c.id === right)!
    expect(r.start).toBe(2.1)
    expect(p.clips.filter((c) => c.kind === 'caption').map((c) => c.followId)).toEqual(['v', right])
    expect(r.animationOffset).toBe(2.1)
    await edit({
      op: 'transform',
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
    await edit({ op: 'trim', id: right, sourceRange: { start: 2.2, end: 3.5 } })
    await edit({ op: 'move', id: right, at: 5 })
    validateProject(p)
    expect(p.clips.find((c) => c.followId === right)!.start).toBe(5)
    expect(p.clips.find((c) => c.id === sound)!.start).toBe(0)
    await edit({ op: 'remove', ids: ['v', caption] })
    expect(p.clips.some((c) => c.id === caption)).toBe(false)
  })
  it('preserves the loop phase and rejects sidechain cycles and invalid clock anchors', async () => {
    const a: Clip = {
      id: 'sound',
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
      version: 3,
      canvas: { width: 320, height: 180, fps: '30000/1001' },
      clips: [a]
    }
    const edit = (op: Operation) => applyOperation(p, op, '/')
    const [id] = await edit({ op: 'split', id: 'sound', at: 1.25 })
    const right = p.clips.find((c) => c.id === id)!
    expect(sourceTime(right, 0)).toBeCloseTo(0.35)
    await edit({ op: 'canvas', width: 180, height: 320, fps: '24' })
    expect(right.start).toBe(1.25)
    await expect(
      edit({ op: 'sync', id, anchors: [{ sourceAt: 0.2, timelineAt: 1 }] })
    ).rejects.toThrow(/independent audio/)
    await edit({ op: 'mix', id, loop: false, duration: 1 })
    await expect(
      edit({
        op: 'sync',
        id,
        anchors: [
          { sourceAt: 0.2, timelineAt: 1 },
          { sourceAt: 3, timelineAt: 4 }
        ]
      })
    ).rejects.toThrow(/anchor/i)
    await edit({
      op: 'effect',
      id,
      effect: { type: 'duck', sidechainId: id, thresholdDb: -24, ratio: 3 }
    })
    expect(() => validateProject(p)).toThrow(/Circular audio/)
  })
  it('keeps four engine descriptions and a shared help hint when rebuilding the system prompt', () => {
    const ctx: Parameters<typeof buildBrainSystemPrompt>[0]['ctx'] = {
      platform: 'macos',
      partnerId: 'p',
      partnerName: '测试'
    }
    const initial = buildBrainSystemPrompt({ ctx }),
      rebuilt = buildBrainSystemPrompt({ ctx: { ...ctx } })
    const engines = initial.split('\n').filter((line) => line.includes('引擎 ncurator-'))
    expect(engines).toHaveLength(4)
    expect(engines[0]).toMatch(/文档引擎 ncurator-word.*ncurator-excel.*ncurator-ppt.*ncurator-pdf/)
    expect(engines[1]).toContain('浏览器引擎 ncurator-browser')
    expect(engines[2]).toMatch(/绘画引擎 ncurator-drawing.*图片和动画/)
    expect(engines[3]).toMatch(/剪辑引擎 ncurator-video.*剪辑与合成/)
    expect(initial.match(/<命令> --help/g)).toHaveLength(1)
    expect(initial).not.toContain('同一个 JavaScript 脚本')
    expect(initial).not.toContain('renderAt(')
    expect(rebuilt).toBe(initial)
  })
  const frame: VideoFeedbackNode = {
    kind: 'video_feedback',
    id: 'frame',
    filePath: '/video.mp4',
    exportSource: { projectPath: '/edit.json', start: 60 },
    timeSeconds: 0.490386,
    screenshotPath: '/frame.png',
    screenshotSize: { width: 320, height: 180, sizeBytes: 500 },
    frameText: '保留构图',
    annotations: [{ number: 1, kind: 'rectangle', text: '提亮' }],
    geometry: [{ number: 1, kind: 'rectangle', x1: 0, y1: 0, x2: 1, y2: 1 }]
  }
  const buildFeedback = (contentNodes: ChatMessageContentNode[]) =>
    buildBrainUserMessageForInput({
      userInput: chatContentText(contentNodes),
      preference: 'default',
      workspaceRoots: [],
      runStartedAt: 1,
      referenceScope: {
        contentNodes,
        attachments: [],
        selectedReferences: []
      }
    })

  it('groups by video path and pairs each note with its screenshot in current and replayed input', () => {
    const range: VideoFeedbackNode = {
      ...frame,
      id: 'range',
      screenshotPath: '/range.png',
      timeSeconds: 1.125,
      range: { startSeconds: 1, endSeconds: 2.5 },
      frameText: '降低背景音乐',
      annotations: []
    }
    const second: VideoFeedbackNode = {
      ...range,
      id: 'other',
      filePath: '/other/video.mp4',
      exportSource: undefined,
      screenshotPath: '/other.png',
      frameText: '另一个文件'
    }
    const body = '  只描述，先不要改。\n对应截图：/frame.png\n'
    const contentNodes: ChatMessageContentNode[] = [
      frame,
      second,
      { kind: 'text', text: body },
      range
    ]
    const content = buildFeedback(contentNodes)
    const message = videoFeedbackUserMessage(content, contentNodes)
    expect(
      renderMessagesForCompaction([
        {
          kind: 'user',
          content,
          input: body,
          context: { contentNodes, attachments: [], selectedReferences: [] }
        }
      ])
    ).toBe('[user]\n' + JSON.stringify(message.content))
    expect(message.content).toEqual([
      { type: 'text', text: expect.stringContaining('<用户诉求>\n' + body + '\n</用户诉求>') },
      {
        type: 'image_url',
        image_url: expect.objectContaining({ url: 'ncurator-image-ref:%2Fframe.png' })
      },
      { type: 'text', text: '\n\n时间段：[1, 2.5) 秒\n截图时间：1.125 秒\n降低背景音乐\n' },
      {
        type: 'image_url',
        image_url: expect.objectContaining({ url: 'ncurator-image-ref:%2Frange.png' })
      },
      {
        type: 'text',
        text: expect.stringContaining(
          '</视频修改意见>\n\n<视频修改意见>\n视频：/other/video.mp4\n\n时间段：[1, 2.5) 秒'
        )
      },
      {
        type: 'image_url',
        image_url: expect.objectContaining({ url: 'ncurator-image-ref:%2Fother.png' })
      },
      { type: 'text', text: expect.stringContaining('\n</视频修改意见>\n\n<当前时间>') }
    ])
    expect(content).toContain(
      '视频：/video.mp4\n剪辑工程：/edit.json\n视频起点对应工程时间：60 秒\n\n画面：0.490386 秒\n保留构图\n1. 提亮'
    )
    expect(content.match(/保留构图/g)).toHaveLength(1)
    expect(content.match(/剪辑工程：/g)).toHaveLength(1)
    expect(content).not.toMatch(/版本|快照|video-reference-|video-snapshots/)
    expect(content).not.toContain('用户引用的文档')
    expect(content).not.toContain('用户@的资源')
    expect(JSON.stringify(message.content)).not.toMatch(/geometry|x1|对应截图：\/range/)
    const [replay] = messagesFromLogEntries([
      {
        kind: 'user',
        input: chatContentText(contentNodes),
        content,
        context: { contentNodes, attachments: [], selectedReferences: [] }
      }
    ])
    expect(replay.content).toEqual(message.content)
  })

  it('accepts feedback alone and keeps a missing screenshot at its original position', async () => {
    const nodes = [frame, frame]
    expect(hasUserText(nodes)).toBe(true)
    expect(hasChatSubmissionContent([frame], [], 'start')).toBe(true)
    expect(hasChatSubmissionContent([frame], [], 'append')).toBe(true)
    const content = buildFeedback(nodes)
    expect(content).not.toContain('用户诉求')
    expect(content.match(/1\. 提亮/g)).toHaveLength(1)
    const [message] = await projectMessagesForMainModel([videoFeedbackUserMessage(content, nodes)])
    expect(message.content).toEqual([
      { type: 'text', text: expect.stringContaining('1. 提亮') },
      { type: 'text', text: expect.stringContaining('图片运行时文件已不可用') },
      { type: 'text', text: expect.stringContaining('\n</视频修改意见>\n\n<当前时间>') }
    ])
  })

  it('keeps document selection text and references in the body with video feedback', () => {
    const content = buildFeedback([
      frame,
      {
        kind: 'document_selection',
        id: 'selection',
        number: 1,
        filePath: '/script.md',
        selectedText: '第一场',
        contextBefore: '',
        contextAfter: '',
        children: [{ kind: 'text', text: '按剧本修改。' }]
      }
    ])
    expect(content).toContain('<用户诉求>\n[script.md · 1] 按剧本修改。\n</用户诉求>')
    expect(content).toContain('<用户@的资源>\n1. /script.md')
    expect(content.indexOf('</用户@的资源>')).toBeLessThan(content.indexOf('<视频修改意见>'))
    expect(content.indexOf('</视频修改意见>')).toBeLessThan(content.indexOf('<当前时间>'))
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
  })
})
