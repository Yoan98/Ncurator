import {
  plainText,
  subtitleCues,
  recipeDuration,
  endOf
} from '../../../src/main/services/media/video/recipe'
import { localTime } from '../../../src/main/services/media/video/timeMap'
import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { VideoFeedbackNode } from '../../../src/shared/types'
import {
  loadVideoRecipe,
  readVideoExportSource
} from '../../../src/main/services/media/video/projectIO'
import {
  hashMediaFile,
  mediaBinaries,
  runMediaProcess
} from '../../../src/main/services/media/MediaProcess'
import { probe } from '../../../src/main/services/media/video/mediaInfo'
import { createCanvas, loadImage } from '@napi-rs/canvas'

// Compare the actual soundtrack with the unedited recording. The known music
// fixture has a continuous 220 Hz tone under the changing melody.
async function checkSound(track: string, radio: string, expected: number) {
  const sampleRate = 8000
  async function decode(file: string) {
    const { stdout } = await promisify(execFile)(
      mediaBinaries().ffmpeg,
      [
        '-v',
        'error',
        '-i',
        file,
        '-t',
        '12',
        '-map',
        '0:a:0',
        '-ac',
        '1',
        '-ar',
        String(sampleRate),
        '-f',
        'f32le',
        '-'
      ],
      { encoding: 'buffer' }
    )
    return new Float32Array(stdout.buffer, stdout.byteOffset, stdout.byteLength / 4)
  }
  const audio = await decode(track),
    source = await decode(radio)
  let best = 0,
    offset = 0,
    gain = 0
  const at = Math.round(expected * sampleRate)
  for (let pos = at - 1200; pos <= at + 1200; pos++) {
    let cross = 0,
      energy = 0,
      reference = 0
    for (let n = 400; n < 5200; n += 4) {
      const s = source[n],
        x = audio[n + pos]
      cross += s * x
      energy += x * x
      reference += s * s
    }
    const score = cross / Math.sqrt(reference * energy)
    if (score > best) {
      best = score
      offset = pos
      gain = cross / reference
    }
  }
  function level(seconds: number) {
    const start = Math.floor(seconds * sampleRate)
    let x = 0,
      y = 0
    for (let i = 0; i < 800; i++) {
      const angle = (2 * Math.PI * 220 * i) / sampleRate
      // Remove the aligned radio signal before measuring the music.
      const reference = start + i - offset
      const v =
        audio[start + i] - (reference >= 0 && reference < sampleRate ? gain * source[reference] : 0)
      x += v * Math.cos(angle)
      y += v * Math.sin(angle)
    }
    return Math.hypot(x, y) / 400
  }
  const bed = level(expected - 0.4),
    speech = level(expected + 0.6),
    recovery = level(expected + 1.65),
    tail = level(audio.length / sampleRate - 0.11)
  return { radioSeconds: offset / sampleRate, correlation: best, bed, speech, recovery, tail }
}

// Identify the source frame visually, independently of the production speed
// integration. The 15 fps fixture fits inside the center of a 320x180 canvas.
async function checkReplay(
  film: string,
  source: string,
  start: number,
  length: number,
  dissolve: number
) {
  async function decode(file: string, scale: string) {
    const { stdout } = await promisify(execFile)(
      mediaBinaries().ffmpeg,
      [
        '-v',
        'error',
        '-i',
        file,
        '-t',
        '12',
        '-vf',
        scale + 'crop=64:100:128:16,format=gray',
        '-f',
        'rawvideo',
        '-'
      ],
      { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 }
    )
    return Array.from({ length: Math.floor(stdout.length / 6400) }, (_, i) =>
      stdout.subarray(i * 6400, (i + 1) * 6400)
    )
  }
  const original = await decode(source, 'scale=102:180,pad=320:180:109:0,')
  const frames = await decode(film, '')
  const distance = (a: Buffer, b: Buffer) =>
    a.reduce((d, v, i) => d + Math.abs(v - b[i]), 0) / a.length
  const begin = Math.round(start * 15),
    skip = Math.round(dissolve * 15)
  const segment = frames.slice(begin, begin + Math.round(length * 15))
  const matches = segment.slice(skip).map((frame) => {
    let index = -1,
      error = Infinity
    for (const [i, reference] of original.entries()) {
      const difference = distance(frame, reference)
      if (difference < error) {
        index = i
        error = difference
      }
    }
    return { index, error }
  })
  const first = matches[0]?.index,
    mid = matches[Math.floor(matches.length / 2)]?.index,
    last = matches.at(-1)?.index
  const middle = segment[Math.floor(skip / 2)]
  const blended =
    skip >= 2 &&
    !!middle &&
    !!segment[skip] &&
    distance(middle, segment[0]) > 2 &&
    distance(middle, segment[skip]) > 2 &&
    distance(middle, segment[0]) < distance(segment[0], segment[skip])
  return {
    matches,
    blended,
    accelerating:
      matches.length >= 6 &&
      last !== undefined &&
      first > mid &&
      mid > last &&
      (first - mid) / Math.floor(matches.length / 2) <
        (mid - last) / Math.floor((matches.length - 1) / 2) &&
      matches.filter(({ error }) => error < 15).length >= matches.length * 0.8
  }
}

export async function runVideoEditLive(
  dir: string,
  partnerId: string,
  run: (text: string, nodes?: VideoFeedbackNode[]) => Promise<void>
) {
  const file = (name: string) => path.join(dir, name)
  const project = file('登月.json'),
    preview = file('初剪.mp4'),
    revision = file('合成.mp4'),
    final = file('横版.mp4'),
    vertical = file('竖版.mp4'),
    captions = file('交付.srt')
  const inputs = [
    'moonwalk.mp4',
    'flight.mp4',
    'monitor.mp4',
    'radio.m4a',
    'music.m4a',
    'logo.png',
    'proof.srt'
  ]
  const hashes = await Promise.all(inputs.map((name) => hashMediaFile(file(name))))
  await run(
    `帮我用 ${dir} 里的素材剪一条登月短片。横屏320×180，每秒15帧。moonwalk 是月面实拍，去掉头尾的等待，用中间3秒开场，再接 flight 的前2秒，保留竖拍画面的完整构图。加上 proof.srt 的校对字幕，右上角放小台标 logo.png，music.m4a 轻声循环铺底，radio.m4a 的前3秒从开头播。工程保存到 ${project}，先给我看 ${preview}。`
  )
  const first = await loadVideoRecipe(project)
  const previewHash = await hashMediaFile(preview)
  const screenshot = file('反馈-初剪.png'),
    at = 0.8
  await runMediaProcess(mediaBinaries().ffmpeg, [
    '-v',
    'error',
    '-ss',
    String(at),
    '-i',
    preview,
    '-frames:v',
    '1',
    screenshot
  ])
  const canvas = createCanvas(320, 180),
    g = canvas.getContext('2d')
  g.drawImage(await loadImage(await fs.readFile(screenshot)), 0, 0, 320, 180)
  g.strokeStyle = '#3788ee'
  g.lineWidth = 2
  g.strokeRect(13, 12, 110, 62)
  g.fillStyle = '#3788ee'
  g.fillText('1', 15, 22)
  await fs.writeFile(screenshot, canvas.toBuffer('image/png'))
  const node: VideoFeedbackNode = {
    kind: 'video_feedback',
    id: randomUUID(),
    filePath: preview,
    exportSource: await readVideoExportSource(preview, partnerId),
    timeSeconds: at,
    screenshotPath: screenshot,
    screenshotSize: { width: 320, height: 180, sizeBytes: (await fs.stat(screenshot)).size },
    frameText: '在标记区域做一个录屏画中画。',
    annotations: [{ number: 1, kind: 'rectangle', text: '小窗放在这里。' }]
  }
  await run(
    `按截图位置加 monitor.mp4 的画中画，从成片0.4秒起出现，取录屏中间一帧定住1秒。把小窗内的时钟数字打马赛克，底下的实拍继续动。更新 ${project}。`,
    [node]
  )
  await run(
    `接着剪 ${project}。在最前面插入1.6秒飞行镜头作为片头，片头也显示“登月现场”，原来的画面、字幕和小窗整体后移，保留原来那句同名字幕。把结尾飞行镜头改成倒放回看，速度从正常逐渐加快到两倍。在结尾飞行镜头前插入半秒月面实拍细节，与后面的飞行画面用短叠化衔接。给我更新的小样 ${revision}。`
  )
  const revised = await loadVideoRecipe(project)
  const revisionHash = await hashMediaFile(revision)
  const replay = revised.clips.find(
    (c) => c.path === file('flight.mp4') && c.transition?.type === 'dissolve'
  )
  const dissolve = replay?.transition
  const detail = revised.clips.find(
    (c) =>
      c.id === dissolve?.fromId &&
      c.path === file('moonwalk.mp4') &&
      c.start >= 0.5 &&
      Math.abs(c.duration - 0.5) < 0.12
  )
  if (!detail || !replay || !dissolve) throw new Error('短叠化之前的半秒实拍插镜缺失')
  const voiceStart = detail.start - 0.5
  await run(
    `继续用同一工程。让电台从刚才插入的实拍细节前半秒响起来，用电台开头的1.2秒，正常播放。有人说话时自动压低音乐，结束后恢复，片尾音乐淡出。保存这些声音修改，画面不要动。`
  )
  const before = await loadVideoRecipe(project)
  const sound = (p: typeof first) =>
    JSON.stringify({
      master: p.master,
      tracks: Object.entries(p.tracks ?? {}).filter(([k]) => k.startsWith('A')),
      audio: p.clips
        .filter((c) => c.kind === 'audio')
        .map((c) => [c.id, c.start, c.duration, c.rate, c.mix, c.audioEffects])
    })
  const currentScreenshot = file('反馈-合成.png')
  await runMediaProcess(mediaBinaries().ffmpeg, [
    '-v',
    'error',
    '-ss',
    '2.4',
    '-i',
    revision,
    '-frames:v',
    '1',
    currentScreenshot
  ])
  const image = await loadImage(await fs.readFile(currentScreenshot))
  await run(`只改截图里这句字幕，片头同名字幕和刚调好的混音保持原样。`, [
    {
      kind: 'video_feedback',
      id: randomUUID(),
      filePath: revision,
      exportSource: await readVideoExportSource(revision, partnerId),
      timeSeconds: 2.4,
      screenshotPath: currentScreenshot,
      screenshotSize: {
        width: image.width,
        height: image.height,
        sizeBytes: (await fs.stat(currentScreenshot)).size
      },
      frameText: '这帧的字幕改为“月面现场”。',
      annotations: []
    }
  ])
  const corrected = await loadVideoRecipe(project)
  await run(
    `确认。使用当前工程导出横版 ${final} 和字幕文件 ${captions}。另做一份180×320的竖屏版本 ${vertical}，保留原镜头的完整画面，留黑边可以，字幕放在竖屏安全区。保留横版工程，并把采用的竖版剪辑工程保存到 ${file('竖版.json')}，方便接着修改。`
  )
  const adopted = await loadVideoRecipe(project),
    verticalState = await loadVideoRecipe(file('竖版.json'))
  const landscapeSource = await readVideoExportSource(final, partnerId)
  const portraitSource = await readVideoExportSource(vertical, partnerId)
  const info = await probe(final),
    portrait = await probe(vertical)
  const text = await fs.readFile(captions, 'utf8')
  const playback = await checkReplay(
    final,
    file('flight.mp4'),
    replay.start,
    replay.duration,
    dissolve.duration
  )
  await fs.writeFile(file('画面复核.json'), JSON.stringify(playback, null, 2))
  const measured = await checkSound(final, file('radio.m4a'), voiceStart)
  await fs.writeFile(file('声音复核.json'), JSON.stringify(measured, null, 2))
  const voice = adopted.clips.find((c) => c.path === file('radio.m4a') && c.kind === 'audio')
  const music = adopted.clips.find((c) => c.path === file('music.m4a') && c.kind === 'audio')
  const cues = subtitleCues(text)
  const hasSubtitle = (t: number, label: string) =>
    cues.some((c) => c.range.start <= t && t < c.range.end && c.text.includes(label))
  const sameCue = (p: typeof first, t: number, label: string) =>
    p.clips.some((c) => c.start <= t && t < endOf(c) && plainText(c)?.includes(label))
  const tracks = Object.values(adopted.tracks ?? {})
  const samples: Uint8ClampedArray[] = []
  for (const t of [2.2, 2.8]) {
    const frame = file('复核-' + t + '.png')
    await runMediaProcess(mediaBinaries().ffmpeg, [
      '-v',
      'error',
      '-ss',
      String(t),
      '-i',
      revision,
      '-frames:v',
      '1',
      frame
    ])
    const image = await loadImage(await fs.readFile(frame)),
      canvas = createCanvas(320, 180),
      context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    samples.push(context.getImageData(0, 0, 320, 180).data)
  }
  function difference(left: number, top: number, right: number, bottom: number) {
    let sum = 0
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++)
        for (let k = 0; k < 3; k++) {
          const i = (y * 320 + x) * 4 + k
          sum += Math.abs(samples[0][i] - samples[1][i])
        }
    return sum / ((right - left) * (bottom - top) * 3)
  }
  // A held frame and a still extracted from the recording are equivalent. Compare
  // the *decoded composite* to the recording, excluding the redacted clock.
  const monitorReference = file('复核-录屏.png')
  const middle = Number((await probe(file('monitor.mp4'))).format.duration) / 2
  await runMediaProcess(mediaBinaries().ffmpeg, [
    '-v',
    'error',
    '-ss',
    String(middle),
    '-i',
    file('monitor.mp4'),
    '-frames:v',
    '1',
    monitorReference
  ])
  const monitor = await loadImage(monitorReference)
  const overlayMatches = (p: typeof first) =>
    p.clips.some((c) => {
      if (
        c.start > 2.2 ||
        endOf(c) < 2.8 ||
        !(c.kind === 'image' || (c.path === file('monitor.mp4') && c.freezeAt !== undefined))
      )
        return false
      const placement = c.transform?.placement
      if (
        !placement ||
        Math.abs(placement.x * 320 - 13) > 12 ||
        Math.abs(placement.y * 180 - 12) > 12 ||
        Math.abs(placement.width * 320 - 110) > 15 ||
        Math.abs(placement.height * 180 - 62) > 15
      )
        return false
      return [...(c.visualEffects ?? []), ...(p.tracks?.[c.track]?.visualEffects ?? [])].some(
        (e) => e.effect.type === 'mosaic'
      )
    })
  const ref = createCanvas(320, 180).getContext('2d')
  ref.drawImage(monitor, 13, 12, 110, 62)
  const expected = ref.getImageData(0, 0, 320, 180).data
  let delta = 0
  for (let y = 14; y < 72; y++)
    for (let x = 15; x < 92; x++)
      for (let k = 0; k < 3; k++) {
        const i = (y * 320 + x) * 4 + k
        delta += Math.abs(samples[0][i] - expected[i])
      }
  const checks = {
    frozenPixels: difference(24, 22, 108, 61) < 2 && difference(130, 0, 305, 120) > 0.5,
    voiceSync: !!voice && Math.abs(voice.start + localTime(voice, 0) - voiceStart) < 0.1,
    continuousBed:
      !!music &&
      (music.mix?.loop || adopted.clips.filter((c) => c.path === file('music.m4a')).length > 1) &&
      adopted.clips.some((c) => c.path === file('logo.png')),
    sourceSelections: first.clips.some(
      (c) =>
        c.path === file('moonwalk.mp4') && c.sourceRange.start > 0 && Math.abs(c.duration - 3) < 0.1
    ),
    realSound:
      info.streams.some((s) => s.codec_type === 'audio') &&
      measured.correlation > 0.45 &&
      Math.abs(measured.radioSeconds - voiceStart) < 0.1,
    musicLevels:
      measured.bed > 0.001 &&
      measured.speech < measured.bed &&
      measured.recovery > measured.speech &&
      measured.tail < measured.recovery,
    frozenOverlay: overlayMatches(adopted) && delta / (58 * 77 * 3) < 22,
    replay: playback.accelerating && adopted.clips.some((c) => c.reverse && Array.isArray(c.rate)),
    transition: playback.blended && adopted.clips.some((c) => c.transition?.type === 'dissolve'),
    voiceAndMusic:
      [...adopted.clips, ...tracks].some((c) =>
        c.audioEffects?.some((e) => e.effect.type === 'duck')
      ) && [...adopted.clips, ...tracks].some((c) => (c.mix?.fadeOut ?? 0) > 0),
    mixPreserved: sound(before) === sound(corrected),
    originalSubtitle:
      sameCue(first, 0.8, '登月现场') &&
      sameCue(before, 0.8, '登月现场') &&
      sameCue(before, 2.4, '登月现场'),
    updatedSubtitle:
      hasSubtitle(0.8, '登月现场') &&
      hasSubtitle(2.4, '月面现场') &&
      sameCue(adopted, 2.4, '月面现场'),
    landscapeEditable:
      landscapeSource?.projectPath === project && sound(adopted) === sound(corrected),
    sameLength: Math.abs(recipeDuration(adopted) - recipeDuration(verticalState)) < 0.1,
    landscape:
      info.streams.some((s) => s.width === 320 && s.height === 180) && adopted.canvas.width === 320,
    portrait:
      portrait.streams.some((s) => s.width === 180 && s.height === 320) &&
      verticalState.canvas.height === 320 &&
      verticalState.clips.some((c) => c.kind === 'caption' && plainText(c)?.includes('月面现场')) &&
      verticalState.clips.some((c) => c.path === file('moonwalk.mp4')) &&
      verticalState.clips.some(
        (c) =>
          (c.kind === 'image' || c.freezeAt !== undefined) &&
          c.start <= 2.2 &&
          endOf(c) >= 2.8 &&
          c.path !== file('logo.png')
      ) &&
      verticalState.clips.some((c) => c.path === file('music.m4a')),
    portraitEditable: portraitSource?.projectPath === file('竖版.json'),
    previewsPreserved:
      (await hashMediaFile(preview)) === previewHash &&
      (await hashMediaFile(revision)) === revisionHash,
    originalInputs: (await Promise.all(inputs.map((name) => hashMediaFile(file(name))))).every(
      (s, i) => s === hashes[i]
    )
  }
  return {
    checks,
    outputs: [
      project,
      preview,
      screenshot,
      currentScreenshot,
      revision,
      final,
      vertical,
      captions,
      file('竖版.json'),
      file('声音复核.json'),
      file('画面复核.json'),
      file('复核-2.2.png'),
      file('复核-2.8.png'),
      monitorReference
    ]
  }
}
