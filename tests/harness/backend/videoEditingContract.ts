import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import type { AiRunContext } from '../../../src/main/services/ai/types'
import { randomUUID } from 'node:crypto'
import { openMediaCommands } from '../../../src/main/services/ai/human/tools/terminal/commandRuntime'
import { getPartnerRuntimeDir } from '../../../src/main/services/assets/WorkspaceAssetService'
import { validateVideoFeedback } from '../../../src/main/services/sourceScope/videoFeedback'
import type { VideoFeedbackNode } from '../../../src/shared/types'
import {
  readVideoExportSource,
  loadVideoRecipe
} from '../../../src/main/services/media/video/projectIO'
import type { Operation } from '../../../src/main/services/media/video/schema'
import { terminalSessionManager } from '../../../src/main/services/ai/human/tools/terminal/TerminalSessionManager'
import { endOf } from '../../../src/main/services/media/video/recipe'
import { ffmpeg, probe } from '../../../src/main/services/media/video/mediaInfo'
import {
  hashMediaFile,
  mediaBinaries,
  runMediaProcess
} from '../../../src/main/services/media/MediaProcess'
import { getUserDataPath } from '../../../src/main/utils/userDataPath'
import { loadImage, createCanvas } from '@napi-rs/canvas'

export async function verifyVideoEditing(ctx: AiRunContext, dir: string) {
  const at = (name: string) => path.join(dir, name),
    editPath = at('cut.json')
  const source = at('source-a.mp4'),
    other = at('source-b.mp4')
  const original = await hashMediaFile(source)

  const bridge = await openMediaCommands(ctx)
  assert.deepEqual(Object.keys(bridge.environment), ['PATH'])
  const environment = {
    ...process.env,
    ...bridge.environment,
    NCURATOR_VIDEO_REQUEST: bridge.videoEndpoint,
    ELECTRON_RUN_AS_NODE: '1'
  }
  const invoke = (...args: string[]) =>
    runMediaProcess(
      process.execPath,
      [bridge.videoCli, ...args],
      ctx.abortSignal,
      environment,
      dir
    )
  const apply = async (file: string, ...operations: Operation[]) => {
    const batch = at(randomUUID() + '.json')
    await fs.writeFile(batch, JSON.stringify(operations))
    return JSON.parse(await invoke('apply', file, '--file', batch)) as {
      duration: number
      createdIds?: string[]
    }
  }
  const edit = (...ops: Operation[]) => apply(editPath, ...ops)
  const frames = async (file: string, times: string, out: string) =>
    JSON.parse(await invoke('frames', '--source', file, '--times', times, '--out', at(out))) as {
      frames: { path: string; timeSeconds: number }[]
    }
  const render = (file: string, out: string, ...args: string[]) =>
    invoke('export', file, '--out', out, ...args)
  const a = 'first-clip',
    b = 'second-clip'
  const canvas = { op: 'canvas', width: 320, height: 180, fps: '10' } as const
  try {
    const help = await terminalSessionManager.run({
      chatSessionId: ctx.partnerId,
      runId: ctx.runId,
      platform: ctx.platform,
      workspaceId: '',
      workspaceRootPath: dir,
      environment: bridge.environment,
      command: 'ncurator-video --help',
      maxWaitSeconds: 30
    })
    assert.match(help.output, /apply/)
    assert.match(await invoke('apply', '--help', 'insert'), /sourceRange/)
    assert.ok(JSON.parse(await invoke('probe', source, '--audio')).duration)
    const swap = at('swap.json')
    await apply(
      swap,
      canvas,
      {
        op: 'insert',
        track: 'V2',
        items: [
          { id: 'old', text: '旧字幕', at: 0, duration: 1 },
          { id: 'new', text: '新字幕', at: 1, duration: 1 }
        ]
      },
      { op: 'move', id: 'old', at: 1 },
      { op: 'move', id: 'new', at: 0 }
    )
    assert.equal(JSON.parse(await invoke('timeline', swap, '--id', 'old')).start, 1)
    const beforeSwap = await fs.readFile(swap)
    await assert.rejects(
      apply(swap, { op: 'move', id: 'old', at: 0 }, { op: 'text_update', id: 'new', text: '修改' }),
      /"index":0/
    )
    assert.deepEqual(await fs.readFile(swap), beforeSwap)
    const initialOps = await edit(
      canvas,
      {
        op: 'insert',
        track: 'V1',
        items: [
          { id: a, path: 'source-a.mp4', sourceRange: { start: 0.5, end: 2.5 } },
          { id: b, path: other, sourceRange: { start: 0, end: 1.5 } }
        ]
      },
      {
        op: 'insert',
        track: 'V3',
        items: [
          { id: 'first', text: '月面', duration: 2, at: 0, followId: a },
          { id: 'second', text: '飞行', at: 2, duration: 1.5, followId: b }
        ]
      },
      { op: 'edit_time', id: a, edits: [{ type: 'speed', rate: 2 }], ripple: true }
    )
    assert.equal(initialOps.duration, 2.5)
    assert.ok(initialOps.createdIds?.includes(a))
    let project = await loadVideoRecipe(editPath)
    assert.equal(project.clips.find((c) => c.id === 'second')?.start, 1)
    assert.equal(JSON.parse(await invoke('timeline', editPath, '--id', 'second')).start, 1)
    assert.equal(
      JSON.parse(await invoke('timeline', editPath, '--track', 'V1', '--range', '1,2')).total,
      1
    )
    const initial = await fs.readFile(editPath)
    await assert.rejects(
      edit({ op: 'mix', master: true, gainDb: -4 }, { op: 'move', id: b, at: 0.5 }),
      /"index":1/
    )
    assert.deepEqual(await fs.readFile(editPath), initial)
    await edit(
      {
        op: 'insert',
        track: 'V2',
        items: [
          {
            id: 'overlay',
            path: other,
            at: 0.1,
            sourceRange: { start: 0.1, end: 0.7 },
            includeAudio: false
          }
        ]
      },
      { op: 'edit_time', id: 'overlay', edits: [{ type: 'freeze', sourceAt: 0.3, duration: 0.6 }] },
      {
        op: 'transform',
        id: 'overlay',
        placement: { x: 0, y: 0, width: 0.4, height: 0.4 },
        mask: { shape: 'rounded' }
      },
      { op: 'effect', id: 'overlay', effect: { type: 'mosaic', blockSize: 4 } },
      {
        op: 'text_update',
        id: 'first',
        range: { start: 0, end: 0.8 },
        style: { color: '#ff8000' }
      },
      { op: 'transition', fromId: a, toId: b, type: 'dissolve', duration: 0.2, ripple: true },
      { op: 'detach_audio', id: b, track: 'A1', audioId: 'sound' },
      {
        op: 'sync',
        id: 'sound',
        anchors: [
          { timelineAt: 0.9, sourceAt: 0.2 },
          { timelineAt: 1.7, sourceAt: 1 }
        ]
      },
      {
        op: 'insert',
        track: 'A2',
        items: [{ id: 'music', path: other, sourceRange: { start: 0, end: 0.5 } }]
      },
      {
        op: 'mix',
        id: 'music',
        loop: true,
        duration: 2.3,
        gainDb: -20,
        fadeIn: 0.05,
        fadeOut: 0.3
      },
      { op: 'effect', id: 'music', effect: { type: 'eq', frequencyHz: 500, gainDb: -2 } },
      {
        op: 'effect',
        id: 'music',
        effect: { type: 'duck', sidechainId: 'sound', ratio: 4, thresholdDb: -30 }
      }
    )
    const preview = at('preview.mp4')
    await render(editPath, preview, '--quality', 'preview', '--size', '1920x1080')
    const stream = (await probe(preview)).streams.find((s) => s.codec_type === 'video')
    assert.deepEqual([stream?.width, stream?.height], [canvas.width, canvas.height])
    const cache = path.join(getUserDataPath(), 'preview-cache', 'video-edit')
    const pictureCache = async () =>
      Promise.all(
        (await fs.readdir(cache))
          .filter((f) => f.endsWith('.mp4'))
          .sort()
          .map(async (f) => [f, (await fs.stat(path.join(cache, f))).mtimeMs])
      )
    const previous = await pictureCache()

    await edit({ op: 'mix', master: true, gainDb: -4, ceilingDbtp: -1 })
    const final = at('final.mp4')
    await render(editPath, final)
    assert.deepEqual(await pictureCache(), previous)
    await assert.rejects(render(editPath, final), /exists/i)
    const wav = at('mix.wav'),
      srt = at('subtitle.srt')
    await render(editPath, wav, '--range', '0.2,1')
    await render(editPath, srt, '--track', 'V3', '--range', '0.3,1.3')
    assert.match(await fs.readFile(srt, 'utf8'), /00:00:00,000 --> 00:00:00,500/)

    const output = await frames(editPath, '0.5,0.2', 'checks')
    const raw = await frames(source, '0.53', 'media')
    assert.ok(raw.frames[0].timeSeconds <= 0.53)
    async function sample(file: string) {
      const canvas = createCanvas(320, 180),
        g = canvas.getContext('2d')
      g.drawImage(await loadImage(await fs.readFile(file)), 0, 0)
      return g.getImageData(0, 0, 320, 180).data
    }
    const [f1, f2] = await Promise.all(output.frames!.map((f) => sample(f.path)))
    function difference(x1: number, y1: number, x2: number, y2: number) {
      let diff = 0,
        n = 0
      for (let y = y1; y < y2; y++)
        for (let x = x1; x < x2; x++)
          for (let k = 0; k < 3; k++) {
            const index = (y * 320 + x) * 4 + k
            diff += Math.abs(f1[index] - f2[index])
            n++
          }
      return diff / n
    }
    assert.ok(difference(10, 8, 110, 64) < 2, 'Only the overlay should be frozen')
    assert.ok(difference(135, 10, 309, 130) > 2, 'The underlying footage should continue moving')

    const transition = await frames(final, '0.8,0.9,1', 'transition')
    const blue = await Promise.all(
      transition.frames!.map(async (frame) => {
        const pixels = await sample(frame.path)
        let total = 0
        for (let y = 80; y < 130; y++)
          for (let x = 180; x < 280; x++) total += pixels[(320 * y + x) * 4 + 2]
        return total / 5000
      })
    )
    assert.ok(
      blue[0] - blue[1] > 20 && blue[1] - blue[2] > 20,
      'Dissolve midpoint must contain contributions from both shots'
    )
    const marks = await runMediaProcess(mediaBinaries().ffmpeg, [
      '-v',
      'error',
      '-i',
      wav,
      '-af',
      'astats=metadata=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-',
      '-f',
      'null',
      '-'
    ])
    assert.match(marks, /RMS_level=-?\d/)
    assert.ok((await probe(final)).streams.some((s) => s.width === 320 && s.height === 180))

    const old = await loadVideoRecipe(editPath)
    assert.deepEqual(await readVideoExportSource(final, ctx.partnerId), {
      projectPath: editPath,
      start: 0
    })
    const relocated = at('relocated.mp4')
    await fs.copyFile(final, relocated)
    await assert.rejects(fs.stat(final + '.origin.json'), { code: 'ENOENT' })
    assert.equal(await readVideoExportSource(final, 'other-partner'), undefined)
    assert.equal(await readVideoExportSource(relocated, ctx.partnerId), undefined)
    const dup = 'independent'
    await edit(
      { op: 'split', id: b, at: 1.6 },
      { op: 'duplicate', id: a, track: 'V1', at: 3, newId: dup }
    )
    assert.ok((await loadVideoRecipe(editPath)).clips.some((clip) => clip.id === dup))
    await edit(
      { op: 'remove', ids: [dup] },
      { op: 'replace', id: a, path: other, sourceRange: { start: 0, end: 2 } }
    )
    project = await loadVideoRecipe(editPath)
    const clip = project.clips.find((c) => c.id === a)!
    assert.equal(clip.rate, 2)
    assert.equal(clip.path, other)
    assert.equal(old.clips[0].path, source)
    assert.equal(original, await hashMediaFile(source))
    assert.equal(endOf(clip), 1)
    const rgba = createCanvas(64, 64),
      paint = rgba.getContext('2d')
    paint.fillStyle = '#00ff00'
    paint.fillRect(16, 16, 32, 32)
    const stamp = at('stamp.png'),
      alpha = at('alpha.webm')
    await fs.writeFile(stamp, rgba.toBuffer('image/png'))
    await ffmpeg([
      '-loop',
      '1',
      '-framerate',
      '10',
      '-i',
      stamp,
      '-t',
      '0.5',
      '-c:v',
      'libvpx-vp9',
      '-pix_fmt',
      'yuva420p',
      '-auto-alt-ref',
      '0',
      alpha
    ])
    const layers = at('layers.json')

    await apply(layers, canvas, {
      op: 'insert',
      track: 'V1',
      items: [{ path: source, sourceRange: { start: 0, end: 1 }, includeAudio: false }]
    })
    const baseline = await frames(layers, '0,0.5', 'plain')
    const placement = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }
    await apply(
      layers,
      {
        op: 'insert',
        track: 'V2',
        items: [
          { id: 'logo', path: stamp, at: 0, duration: 0.5 },
          { id: 'alpha', path: alpha, at: 0.5, sourceRange: { start: 0, end: 0.5 } }
        ]
      },
      { op: 'transform', id: 'logo', placement },
      { op: 'transform', id: 'alpha', placement }
    )
    const actual = await frames(layers, '0,0.5', 'alpha-check')
    for (const [i, f] of actual.frames!.entries()) {
      const image = await sample(f.path),
        background = await sample(baseline.frames![i].path)
      const center = (90 * 320 + 160) * 4,
        corner = (51 * 320 + 125) * 4
      assert.ok(image[center + 1] > 210 && image[center] < 40, 'Opaque content on alpha layer')
      for (let k = 0; k < 3; k++)
        assert.ok(
          Math.abs(image[corner + k] - background[corner + k]) < 18,
          'Transparent area must reveal source'
        )
    }
    const webm = at('silent.webm')

    await render(layers, webm, '--range', '.2,.7')
    assert.deepEqual(await readVideoExportSource(webm, ctx.partnerId), {
      projectPath: layers,
      start: 0.2
    })
    const streams = (await probe(webm)).streams
    assert.ok(
      streams.some((s) => s.codec_name === 'vp9') && !streams.some((s) => s.codec_type === 'audio')
    )
    const audioProject = at('studio.json')
    const tone = at('tone.wav'),
      voice = at('voice.wav')
    await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=48000', tone])
    await ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'aevalsrc=0.55*sin(2*PI*1200*t)*between(t\\,0.2\\,0.8):s=48000:d=1',
      voice
    ])

    await apply(
      audioProject,
      { op: 'canvas', width: 160, height: 90, fps: '30000/1001' },
      { op: 'insert', track: 'A1', items: [{ id: 'music', path: tone }] },
      { op: 'insert', track: 'A2', items: [{ id: 'voice', path: voice }] },
      {
        op: 'sync',
        id: 'voice',
        anchors: [
          { timelineAt: 0.7, sourceAt: 0.2 },
          { timelineAt: 1.3, sourceAt: 0.8 }
        ]
      },
      { op: 'mix', id: 'music', fadeIn: 0.2, fadeOut: 0.2 },
      {
        op: 'effect',
        id: 'music',
        effect: {
          type: 'duck',
          sidechainId: 'A2',
          thresholdDb: -32,
          ratio: 10,
          attackMs: 2,
          releaseMs: 35
        }
      }
    )
    const wave = at('studio.wav')
    await render(audioProject, wave)
    const pcm = at('signals.raw')
    await ffmpeg(['-i', wave, '-ac', '1', '-ar', '48000', '-f', 'f32le', pcm])
    const samples = await fs.readFile(pcm)
    function amplitude(at: number, hz: number) {
      let re = 0,
        im = 0
      const count = 1440,
        offset = Math.round(at * 48000)
      for (let i = 0; i < count; i++) {
        const v = samples.readFloatLE((offset + i) * 4),
          angle = (2 * Math.PI * hz * i) / 48000
        re += v * Math.cos(angle)
        im += v * Math.sin(angle)
      }
      return (2 * Math.hypot(re, im)) / count
    }
    assert.ok(
      amplitude(0.35, 440) > 4 * amplitude(0.9, 440),
      'Voice must actually duck background music'
    )
    assert.ok(
      amplitude(0.9, 1200) > 10 * amplitude(0.56, 1200),
      'Source cue must be aligned to timeline'
    )
    assert.ok(
      amplitude(0.34, 440) > 2 * amplitude(0.012, 440) &&
        amplitude(1.7, 440) > 2 * amplitude(1.96, 440),
      'Fades must be audible on decoded PCM'
    )

    await apply(audioProject, { op: 'mix', master: true, targetLufs: -20, ceilingDbtp: -2 })
    const normalized = at('master.wav')
    await render(audioProject, normalized)
    const levels = await runMediaProcess(mediaBinaries().ffmpeg, [
      '-v',
      'error',
      '-i',
      normalized,
      '-af',
      'ebur128=metadata=1:peak=true,ametadata=print:file=-',
      '-f',
      'null',
      '-'
    ])
    const lufs = Number([...levels.matchAll(/lavfi\.r128\.I=([-\d.]+)/g)].at(-1)?.[1]),
      peak = Number([...levels.matchAll(/lavfi\.r128\.true_peak=([\d.]+)/g)].at(-1)?.[1])
    assert.ok(
      Math.abs(lufs + 20) < 1.2 && peak > 0 && 20 * Math.log10(peak) <= -2,
      'Integrated loudness and true peak: ' + lufs + ', ' + peak
    )
    // 突然切入的声音容易在限幅后经重采样、压缩再次过峰。最后 50ms 也要计入。
    const loud = at('transient.wav')
    const limited = at('limited.json')
    await ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'aevalsrc=0.95*sin(2*PI*1200*t)*gte(t\\,0.96):s=48000:d=1',
      loud
    ])
    await apply(
      limited,
      canvas,
      { op: 'insert', track: 'V1', items: [{ path: stamp, duration: 1 }] },
      { op: 'insert', track: 'A1', items: [{ path: loud }] },
      { op: 'mix', master: true, ceilingDbtp: -6 }
    )
    const quiet = at('limited-quiet.wav')
    await render(limited, quiet, '--range', '0,0.2')
    const quietInfo = JSON.parse(await invoke('probe', quiet, '--audio'))
    assert.equal(quietInfo.analysis.peakDbtp, undefined)
    assert.equal(quietInfo.analysis.silenceCount, 0, '峰值检测补帧不能延长原本不足 250ms 的静音')
    for (const ext of ['mp4', 'webm', 'wav', 'm4a']) {
      const file = at('limited.' + ext)
      const range = ext === 'wav' ? '0.95,1' : '0.2,1'
      await render(limited, file, '--range', range)
      const decoded = await ffmpeg([
        '-i',
        file,
        '-map',
        '0:a:0',
        '-af',
        'apad=pad_dur=0.3,ebur128=metadata=1:peak=true,ametadata=print:file=-',
        '-f',
        'null',
        '-'
      ])
      const db =
        20 *
        Math.log10(Number([...decoded.matchAll(/lavfi\.r128\.true_peak=([\d.]+)/g)].at(-1)?.[1]))
      assert.ok(db <= -6 && db > -9, ext + ' decoded peak: ' + db)
      const info = JSON.parse(await invoke('probe', file, '--audio'))
      assert.ok(Math.abs(info.analysis.peakDbtp - db) < 0.01)
      if (ext === 'mp4' || ext === 'webm') {
        assert.ok(info.video && Math.abs(info.duration - 0.8) < 0.03)
      }
    }
    const variable = at('variable.mp4')
    await ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=160x90:r=10:d=1',
      '-vf',
      "select='eq(n,0)+eq(n,3)+eq(n,4)+eq(n,8)'",
      '-vsync',
      'vfr',
      '-c:v',
      'libx264',
      variable
    ])

    const vfr = await frames(variable, '0.29,0.39,0.75', 'vfr')
    assert.deepEqual(
      vfr.frames.map((f) => f.timeSeconds),
      [0, 0.3, 0.4]
    )
    const rotated = at('rotated.mp4'),
      rotatedProject = at('rotated.json')
    await ffmpeg(['-display_rotation:v:0', '90', '-i', source, '-c', 'copy', rotated])
    const rotatedVideo = (await probe(rotated)).streams.find((s) => s.codec_type === 'video')
    assert.ok(rotatedVideo?.side_data_list?.some((data) => data.rotation === 90))

    await apply(rotatedProject, { op: 'insert', track: 'V1', items: [{ path: rotated }] })
    const rotation = (await loadVideoRecipe(rotatedProject)).canvas
    assert.equal(rotation.width, 180)
    assert.equal(rotation.height, 320)
    // Luma encodes the original frame number. These expectations are independent
    // of the production speed, split, reverse and freeze calculations.
    const numbered = at('帧序 40.mp4'),
      sequence = at('剪辑 时间.json'),
      cut = at('组合片段.mp4')
    await ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'nullsrc=size=160x90:rate=10:d=4,geq=lum=16+5*N:cb=128:cr=128',
      '-c:v',
      'libx264',
      '-crf',
      '0',
      numbered
    ])
    await apply(
      sequence,
      { op: 'insert', track: 'V1', items: [{ path: numbered, id: 'sequence' }] },
      {
        op: 'edit_time',
        id: 'sequence',
        ripple: true,
        edits: [
          { type: 'remove', range: { start: 0.4, end: 0.8 } },
          { type: 'speed', range: { start: 1.2, end: 2 }, rate: 2 },
          { type: 'freeze', at: 2.4, duration: 0.3 },
          { type: 'reverse', range: { start: 3, end: 4 } }
        ]
      }
    )
    await render(sequence, cut)
    const luma = at('luma.raw')
    await ffmpeg(['-i', cut, '-vf', 'extractplanes=y,scale=1:1', '-f', 'rawvideo', luma])
    const decoded = Array.from(await fs.readFile(luma), (n) => Math.round((n - 16) / 5))
    assert.deepEqual(
      decoded,
      [
        0, 1, 2, 3, 8, 9, 10, 11, 12, 14, 16, 18, 20, 21, 22, 23, 24, 24, 24, 24, 25, 26, 27, 28,
        29, 39, 38, 37, 36, 35, 34, 33, 32, 31, 30
      ]
    )
    const partial = at('区间.mp4')
    await render(sequence, partial, '--range', '.8,1.2')
    const runtime = getPartnerRuntimeDir(ctx.partnerId)
    const screenshotPath = path.join(runtime, 'assets', 'feedback.png')
    await fs.copyFile(output.frames[0].path, screenshotPath)
    const partialNode: VideoFeedbackNode = {
      kind: 'video_feedback',
      id: randomUUID(),
      filePath: partial,
      timeSeconds: 0.2,
      frameText: '缩短这一帧的停留。',
      annotations: [],
      geometry: [],
      screenshotPath,
      screenshotSize: { width: 320, height: 180, sizeBytes: (await fs.stat(screenshotPath)).size }
    }
    await validateVideoFeedback(partialNode, ctx.partnerId)
    assert.deepEqual(partialNode.exportSource, { projectPath: sequence, start: 0.8 })
    assert.equal(partialNode.geometry, undefined)
    await fs.appendFile(partial, Buffer.from([0]))
    await validateVideoFeedback(partialNode, ctx.partnerId)
    assert.equal(partialNode.exportSource, undefined)
    const multi = at('双语.mkv')
    await ffmpeg([
      '-i',
      numbered,
      '-i',
      tone,
      '-f',
      'lavfi',
      '-i',
      'aevalsrc=if(between(t\\,0.5\\,1.5)\\,sin(440*t*2*PI)\\,0):s=48000:d=2',
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-map',
      '2:a',
      '-c',
      'copy',
      multi
    ])
    const multiInfo = JSON.parse(await invoke('probe', multi))
    assert.equal(multiInfo.audio.length, 2)
    assert.ok(!multiInfo.analysis)
    const multiProject = at('多音轨.json'),
      multiOutput = at('二轨.wav')
    await apply(multiProject, canvas, {
      op: 'insert',
      track: 'A1',
      items: [{ path: multi, audioStream: 1, sourceRange: { start: 0, end: 2 } }]
    })
    await render(multiProject, multiOutput)
    const analysis = JSON.parse(await invoke('probe', multiOutput, '--audio')).analysis
    assert.equal(analysis.silence.length, 2)
    assert.ok(
      Math.abs(analysis.silence[0].end - 0.5) < 0.03 &&
        Math.abs(analysis.silence[1].start - 1.5) < 0.03 &&
        Number.isFinite(analysis.lufs) &&
        Number.isFinite(analysis.peakDbtp)
    )
    const cancelled = at('cancelled.mp4')
    const controller = new AbortController()
    const oldProject = await fs.readFile(editPath)

    const cancelling = await openMediaCommands({ ...ctx, abortSignal: controller.signal })
    const running = runMediaProcess(
      process.execPath,
      [
        cancelling.videoCli,
        'export',
        editPath,
        '--out',
        cancelled,
        '--fps',
        '60'
      ],
      undefined,
      { ...environment, NCURATOR_VIDEO_REQUEST: cancelling.videoEndpoint },
      dir
    )
    const timer = setTimeout(() => controller.abort(), 320)
    try {
      await assert.rejects(running, /abort|cancel/i)
    } finally {
      clearTimeout(timer)
      cancelling.close()
    }
    assert.deepEqual(await fs.readFile(editPath), oldProject)
    await assert.rejects(fs.stat(cancelled), { code: 'ENOENT' })

    await Promise.all([
      edit({ op: 'mix', master: true, gainDb: -3 }),
      edit({ op: 'transform', id: a, fit: 'cover' })
    ])
    const committed = await loadVideoRecipe(editPath)
    assert.equal(committed.master?.gainDb, -3)
    assert.equal(committed.clips.find((c) => c.id === a)?.transform?.fit, 'cover')
    await fs.rename(editPath, at('renamed-project.json'))

    assert.equal(await readVideoExportSource(preview, ctx.partnerId), undefined)
    await fs.rename(at('renamed-project.json'), editPath)
    const videoRecords = (await ctx.listFileChangeRecords({ runId: ctx.ownerRunId })).filter(
      (record) => record.capability === 'video'
    )
    assert.ok(videoRecords.some((record) => record.path === final && record.afterChecksum))
    assert.ok(videoRecords.every((record) => !record.afterSnapshotPath && !record.afterObjectHash))
    const files = await fs.readdir(runtime, { recursive: true })
    assert.ok(!files.some((name) => /video-reference-|video-snapshots/.test(name)))
    assert.ok(
      !files.some((name) => name.startsWith('file-changes') && /\.(mp4|webm|wav|m4a)$/i.test(name))
    )
    const origins = files.filter((name) =>
      name.startsWith(path.join('assets', 'video-exports') + path.sep)
    )
    assert.ok(origins.length)
    for (const name of origins) {
      const source = JSON.parse(await fs.readFile(path.join(runtime, name), 'utf8'))
      assert.deepEqual(Object.keys(source).sort(), ['projectPath', 'start'])
    }
    return {
      outputs: [editPath, preview, final, wav, srt, ...output.frames!.map((f) => f.path)],
      checks: {
        decodedFrameOrder: true,
        multiStreamAudio: true,
        rangeFeedback: true,
        timeline: true,
        transaction: true,
        cancellation: true,
        concurrentWrites: true,
        cacheReuse: true,
        realEncoding: true,
        transparency: true,
        transitionMidpoint: true,
        localizedFreeze: true,
        noVideoCopies: true,
        exportSourceIsolation: true,
        audio: true,
        encodedPeakLimit: true,
        originals: true
      }
    }
  } finally {
    bridge.close()
    await terminalSessionManager.closeByChatSession(ctx.partnerId)
  }
}
