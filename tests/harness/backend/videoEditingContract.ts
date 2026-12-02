import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import type { AiRunContext } from '../../../src/main/services/ai/types'
import {
  executeVideoEdit,
  loadVideoRecipe
} from '../../../src/main/services/media/video/VideoEditingService'
import { feedbackLocation } from '../../../src/main/services/media/video/projectIO'
import { endOf, recipeDuration } from '../../../src/main/services/media/video/recipe'
import { ffmpeg, probe } from '../../../src/main/services/media/video/mediaInfo'
import {
  hashMediaFile,
  mediaBinaries,
  runMediaProcess
} from '../../../src/main/services/media/MediaProcess'
import { getUserDataPath } from '../../../src/main/utils/userDataPath'
import type { JsonObject } from '../../../src/shared/types'
import { loadImage, createCanvas } from '@napi-rs/canvas'

export async function verifyVideoEditing(ctx: AiRunContext, dir: string) {
  const at = (name: string) => path.join(dir, name),
    editPath = at('cut.json')
  const edit = (kind: Parameters<typeof executeVideoEdit>[1], args: JsonObject) =>
    executeVideoEdit(ctx, kind, { editPath, ...args })
  const source = at('source-a.mp4'),
    other = at('source-b.mp4')
  const original = await hashMediaFile(source)
  const { createdIds: clips } = await edit('clip', {
    operation: 'create',
    canvas: { width: 320, height: 180, fps: '10' },
    clips: [
      { path: source, sourceRange: { start: 0.5, end: 2.5 } },
      { path: other, sourceRange: { start: 0, end: 1.5 } }
    ]
  })
  const [a, b] = clips!
  const { createdIds: text } = await edit('visual', {
    operation: 'text_add',
    items: [
      { kind: 'caption', text: '出发', track: 'V3', range: { start: 0, end: 2 }, followId: a },
      { kind: 'caption', text: '到达', track: 'V3', range: { start: 2, end: 3.5 }, followId: b }
    ]
  })
  await edit('clip', { operation: 'speed', id: a, rate: 2, ripple: true })
  let project = await loadVideoRecipe(editPath)
  assert.equal(recipeDuration(project), 2.5)
  assert.equal(project.clips.find((c) => c.id === text![1])!.start, 1)
  const initial = await fs.readFile(editPath)
  await assert.rejects(edit('clip', { operation: 'move', id: b, at: 0.5 }), /collision/i)
  assert.deepEqual(await fs.readFile(editPath), initial)
  const { createdIds: overlay } = await edit('clip', {
    operation: 'insert',
    items: [
      {
        path: other,
        sourceRange: { start: 0.1, end: 0.7 },
        at: 0.1,
        track: 'V2',
        includeAudio: false
      }
    ]
  })
  await edit('clip', { operation: 'freeze', id: overlay![0], sourceAt: 0.3, duration: 0.6 })
  await edit('visual', {
    operation: 'transform',
    id: overlay![0],
    placement: { x: 0, y: 0, width: 0.4, height: 0.4 },
    mask: { shape: 'rounded' }
  })
  await edit('visual', {
    operation: 'effects',
    id: overlay![0],
    effects: [{ type: 'mosaic', blockSize: 4 }]
  })
  await edit('visual', {
    operation: 'text_update',
    items: [{ id: text![0], range: { start: 0, end: 0.8 }, style: { color: '#ff8000' } }]
  })
  await edit('visual', {
    operation: 'transition',
    fromId: a,
    toId: b,
    type: 'dissolve',
    duration: 0.2
  })
  await edit('audio', { operation: 'detach', id: b, track: 'A1' })
  const sound = (await loadVideoRecipe(editPath)).clips.find((c) => c.track === 'A1')!
  await edit('audio', {
    operation: 'sync',
    id: sound.id,
    anchors: [
      { timelineAt: 0.9, sourceAt: 0.2 },
      { timelineAt: 1.7, sourceAt: 1 }
    ]
  })
  const mix = (
    await edit('clip', {
      operation: 'insert',
      items: [{ track: 'A2', at: 0, path: other, sourceRange: { start: 0, end: 0.5 } }]
    })
  ).createdIds![0]
  await edit('audio', {
    operation: 'mix',
    id: mix,
    loop: true,
    gainDb: -20,
    fadeIn: 0.05,
    fadeOut: 0.3
  })
  await edit('audio', { operation: 'duration', id: mix, duration: 2.3 })
  await edit('audio', {
    operation: 'effects',
    id: mix,
    effects: [
      { type: 'eq', frequencyHz: 500, gainDb: -2 },
      { type: 'duck', sidechainId: sound.id, ratio: 4, thresholdDb: -30 }
    ]
  })
  const preview = at('preview.mp4')
  await edit('export', { kind: 'video', outputPath: preview, quality: 'preview' })
  const cache = path.join(getUserDataPath(), 'preview-cache', 'video-edit')
  const pictureCache = async () =>
    Promise.all(
      (await fs.readdir(cache))
        .filter((f) => f.endsWith('.mp4'))
        .sort()
        .map(async (f) => [f, (await fs.stat(path.join(cache, f))).mtimeMs])
    )
  const previous = await pictureCache()
  await edit('audio', { operation: 'master', gainDb: -4, ceilingDbtp: -1 })
  const final = at('final.mp4')
  await edit('export', { kind: 'video', outputPath: final })
  assert.deepEqual(await pictureCache(), previous)
  await assert.rejects(edit('export', { kind: 'video', outputPath: final }), /exists/)
  const wav = at('mix.wav'),
    srt = at('cut.srt')
  await edit('export', { kind: 'audio', outputPath: wav, range: { start: 0.2, end: 1 } })
  await edit('export', {
    kind: 'subtitles',
    track: 'V3',
    outputPath: srt,
    range: { start: 0.3, end: 1.3 }
  })
  assert.match(await fs.readFile(srt, 'utf8'), /00:00:00,000 --> 00:00:00,500/)
  const output = await edit('export', {
    kind: 'frames',
    times: [0.5, 0.2],
    outputDir: at('preview-frames')
  })
  const raw = await executeVideoEdit(ctx, 'export', {
    kind: 'frames',
    sourcePath: source,
    times: [0.53],
    outputDir: at('source-frames')
  })
  assert.ok(raw.frames![0].time <= 0.53)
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
  const transition = await executeVideoEdit(ctx, 'export', {
    kind: 'frames',
    sourcePath: final,
    times: [0.8, 0.9, 1],
    outputDir: at('transition')
  })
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
  const old = await loadVideoRecipe(preview)
  const relocated = at('relocated.mp4')
  await fs.copyFile(final, relocated)
  const stale = JSON.parse(await fs.readFile(preview + '.origin.json', 'utf8'))
  await fs.writeFile(
    relocated + '.origin.json',
    JSON.stringify({ ...stale, outputPath: relocated })
  )
  await assert.rejects(loadVideoRecipe(relocated), /No matching editable snapshot/)
  assert.deepEqual(await loadVideoRecipe(relocated, ctx.partnerId), await loadVideoRecipe(final))
  await assert.rejects(
    loadVideoRecipe(relocated, 'unrelated-partner'),
    /No matching editable snapshot/
  )
  await fs.appendFile(relocated, Buffer.from([0]))
  await assert.rejects(loadVideoRecipe(relocated, ctx.partnerId), /No matching editable snapshot/)
  await edit('clip', { operation: 'split', id: b, at: 1.6 })
  const dup = (await edit('clip', { operation: 'duplicate', id: a, track: 'V1', at: 3 }))
    .createdIds![0]
  const feedback = feedbackLocation({
    kind: 'video_feedback',
    id: 'old',
    filePath: preview,
    version: await hashMediaFile(preview),
    timeSeconds: 0.1,
    frameText: '',
    annotations: [],
    screenshotPath: output.frames![0].path,
    screenshotSize: { width: 320, height: 180, sizeBytes: 100 }
  })
  assert.ok(
    feedback?.objects.some(
      (o) => o.matches.some((c) => c.id === dup) && o.matches.some((c) => c.id === a)
    ),
    'Repeated source must return both candidates'
  )
  await edit('clip', { operation: 'remove', ids: [dup] })
  await edit('clip', {
    operation: 'replace',
    id: a,
    path: other,
    sourceRange: { start: 0, end: 2 }
  })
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
  const layer = (kind: Parameters<typeof executeVideoEdit>[1], args: JsonObject) =>
    executeVideoEdit(ctx, kind, { editPath: layers, ...args })
  await layer('clip', {
    operation: 'create',
    clips: [{ path: source, sourceRange: { start: 0, end: 1 }, includeAudio: false }],
    canvas: { width: 320, height: 180, fps: '10' }
  })
  const baseline = await layer('export', {
    kind: 'frames',
    times: [0, 0.5],
    outputDir: at('plain')
  })
  const ids = (
    await layer('clip', {
      operation: 'insert',
      items: [
        { path: stamp, duration: 0.5, track: 'V2', at: 0 },
        { path: alpha, track: 'V2', at: 0.5 }
      ]
    })
  ).createdIds!
  for (const id of ids)
    await layer('visual', {
      operation: 'transform',
      id,
      placement: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }
    })
  const actual = await layer('export', {
    kind: 'frames',
    times: [0, 0.5],
    outputDir: at('alpha-check')
  })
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
  await layer('export', { kind: 'video', outputPath: webm, range: { start: 0.2, end: 0.7 } })
  const movedWebm = at('moved.webm')
  await fs.copyFile(webm, movedWebm)
  assert.deepEqual(await loadVideoRecipe(movedWebm, ctx.partnerId), await loadVideoRecipe(webm))
  const streams = (await probe(webm)).streams
  assert.ok(
    streams.some((s) => s.codec_name === 'vp9') && !streams.some((s) => s.codec_type === 'audio')
  )
  const audioProject = at('studio.json')
  const studio = (kind: Parameters<typeof executeVideoEdit>[1], args: JsonObject) =>
    executeVideoEdit(ctx, kind, { editPath: audioProject, ...args })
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
  await studio('clip', {
    operation: 'create',
    canvas: { width: 160, height: 90, fps: '30000/1001' }
  })
  const [music, narration] = (
    await studio('clip', {
      operation: 'insert',
      items: [
        { path: tone, track: 'A1', at: 0 },
        { path: voice, track: 'A2', at: 0 }
      ]
    })
  ).createdIds!
  await studio('audio', {
    operation: 'sync',
    id: narration,
    anchors: [
      { timelineAt: 0.7, sourceAt: 0.2 },
      { timelineAt: 1.3, sourceAt: 0.8 }
    ]
  })
  await studio('audio', { operation: 'mix', id: music, fadeIn: 0.2, fadeOut: 0.2 })
  await studio('audio', {
    operation: 'effects',
    id: music,
    effects: [
      {
        type: 'duck',
        sidechainId: narration,
        thresholdDb: -32,
        ratio: 10,
        attackMs: 2,
        releaseMs: 35
      }
    ]
  })
  const wave = at('studio.wav')
  await studio('export', { kind: 'audio', outputPath: wave })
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
  await studio('audio', { operation: 'master', targetLufs: -20, ceilingDbtp: -2 })
  const normalized = at('master.wav')
  await studio('export', { kind: 'audio', outputPath: normalized })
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
    Math.abs(lufs + 20) < 1.2 && peak > 0 && 20 * Math.log10(peak) < -1.8,
    'Integrated loudness and true peak: ' + lufs + ', ' + peak
  )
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
  const vfr = await executeVideoEdit(ctx, 'export', {
    kind: 'frames',
    sourcePath: variable,
    times: [0.29, 0.39, 0.75],
    outputDir: at('vfr')
  })
  assert.deepEqual(
    vfr.frames!.map((f) => f.time),
    [0, 0.3, 0.4]
  )
  const rotated = at('rotated.mp4'),
    rotatedProject = at('rotated.json')
  await ffmpeg(['-i', source, '-c', 'copy', '-metadata:s:v:0', 'rotate=90', rotated])
  await executeVideoEdit(ctx, 'clip', {
    editPath: rotatedProject,
    operation: 'create',
    clips: [{ path: rotated }]
  })
  const rotation = (await loadVideoRecipe(rotatedProject)).canvas
  assert.equal(rotation.width, 180)
  assert.equal(rotation.height, 320)
  const cancelled = at('cancelled.mp4')
  const controller = new AbortController()
  const oldProject = await fs.readFile(editPath)
  const running = executeVideoEdit({ ...ctx, abortSignal: controller.signal }, 'export', {
    kind: 'video',
    editPath,
    outputPath: cancelled,
    size: { width: 640, height: 360 }
  })
  const timer = setTimeout(() => controller.abort(), 30)
  try {
    await assert.rejects(running, /cancel|abort/i)
  } finally {
    clearTimeout(timer)
  }
  assert.deepEqual(await fs.readFile(editPath), oldProject)
  await assert.rejects(fs.stat(cancelled), { code: 'ENOENT' })
  await Promise.all([
    edit('audio', { operation: 'master', gainDb: -3 }),
    edit('visual', { operation: 'transform', id: a, fit: 'cover' })
  ])
  const committed = await loadVideoRecipe(editPath)
  assert.equal(committed.master?.gainDb, -3)
  assert.equal(committed.clips.find((c) => c.id === a)?.transform?.fit, 'cover')
  await fs.rename(editPath, at('renamed-project.json'))
  const missingProject = feedbackLocation({
    kind: 'video_feedback',
    id: 'moved',
    filePath: preview,
    version: await hashMediaFile(preview),
    timeSeconds: 0.1,
    frameText: '',
    annotations: [],
    screenshotPath: output.frames![0].path,
    screenshotSize: { width: 320, height: 180, sizeBytes: 100 }
  })
  assert.ok(missingProject?.snapshotPath && missingProject.objects.length)
  await fs.rename(at('renamed-project.json'), editPath)
  return {
    outputs: [editPath, preview, final, wav, srt, ...output.frames!.map((f) => f.path)],
    checks: {
      timeline: true,
      transaction: true,
      cancellation: true,
      concurrentWrites: true,
      cacheReuse: true,
      realEncoding: true,
      transparency: true,
      transitionMidpoint: true,
      localizedFreeze: true,
      history: true,
      movedExportAndMissingProject: true,
      audio: true,
      originals: true
    }
  }
}
