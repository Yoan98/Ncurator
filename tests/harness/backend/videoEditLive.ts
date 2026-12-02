import { localTime } from '../../../src/main/services/media/video/timeMap'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { VideoFeedbackNode } from '../../../src/shared/types'
import { loadVideoRecipe } from '../../../src/main/services/media/video/projectIO'
import {
  hashMediaFile,
  mediaBinaries,
  runMediaProcess
} from '../../../src/main/services/media/MediaProcess'
import { probe } from '../../../src/main/services/media/video/mediaInfo'
import { createCanvas, loadImage } from '@napi-rs/canvas'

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
  const first = await loadVideoRecipe(preview, partnerId)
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
    version: await hashMediaFile(preview),
    timeSeconds: at,
    screenshotPath: screenshot,
    screenshotSize: { width: 320, height: 180, sizeBytes: (await fs.stat(screenshot)).size },
    frameText: '在标记区域做一个录屏画中画。',
    annotations: [{ number: 1, kind: 'rectangle', text: '小窗放在这里。' }],
    geometry: [
      { number: 1, kind: 'rectangle', x1: 13 / 320, y1: 12 / 180, x2: 123 / 320, y2: 74 / 180 }
    ]
  }
  await run(
    `按截图位置加 monitor.mp4 的画中画，从成片0.4秒起出现，取录屏中间一帧定住1秒。把小窗内的时钟数字打马赛克，底下的实拍继续动。更新 ${project}。`,
    [node]
  )
  await run(
    `接着剪 ${project}。把结尾飞行镜头改成倒放回看，速度从正常逐渐加快到两倍。中间插入半秒月面实拍细节，与后面的飞行画面用短叠化衔接。给我更新的小样 ${revision}。`
  )
  const revised = await loadVideoRecipe(revision, partnerId)
  const dissolve = revised.clips.find(
    (c) => c.path === file('flight.mp4') && c.transition?.type === 'dissolve'
  )?.transition
  const detail = revised.clips.find(
    (c) =>
      c.id === dissolve?.fromId &&
      c.path === file('moonwalk.mp4') &&
      c.start >= 0.5 &&
      Math.abs(c.duration - 0.5) < 0.12
  )
  if (!detail) throw new Error('短叠化之前的半秒实拍插镜缺失')
  const voiceStart = detail.start - 0.5
  const anchors = [0.2, 1.7].map((time) => Number((voiceStart + time).toFixed(3)))
  await run(
    `继续用同一工程。我看的是成片${Number(detail.start.toFixed(3))}秒切入的实拍细节，让电台提前半秒响起来。电台原声0.2秒和1.7秒分别对齐成片${anchors[0]}秒和${anchors[1]}秒。有说话的时候自动压低音乐，片尾音乐淡出。请保存这些声音修改。`
  )
  const before = await loadVideoRecipe(project)
  const sound = (p: typeof first) =>
    JSON.stringify(
      p.clips
        .filter((c) => c.kind === 'audio')
        .map((c) => [c.id, c.start, c.duration, c.rate, c.mix, c.audioEffects])
    )
  await run(
    `回看的是第一版截图。只把这句“登月现场”改为“月面现场”，继续改现在的工程，保留刚调好的混音。`,
    [
      {
        ...node,
        id: randomUUID(),
        frameText: '这帧的字幕改为“月面现场”。',
        annotations: [],
        geometry: []
      }
    ]
  )
  const corrected = await loadVideoRecipe(project)
  await run(
    `确认。使用当前工程导出横版 ${final} 和字幕文件 ${captions}。另做一份180×320的竖屏版本 ${vertical}，保留原镜头的完整画面，留黑边可以，字幕放在竖屏安全区。保留横版工程，并把采用的竖版剪辑工程保存到 ${file('竖版.json')}，方便接着修改。`
  )
  const adopted = await loadVideoRecipe(final, partnerId),
    verticalState = await loadVideoRecipe(vertical, partnerId)
  const info = await probe(final),
    portrait = await probe(vertical)
  const text = await fs.readFile(captions, 'utf8')
  const mixed = await runMediaProcess(mediaBinaries().ffmpeg, [
    '-v',
    'error',
    '-i',
    final,
    '-map',
    '0:a',
    '-af',
    'astats=metadata=1:reset=0,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-',
    '-f',
    'null',
    '-'
  ])
  const voice = adopted.clips.find((c) => c.path === file('radio.m4a') && c.kind === 'audio')
  const music = adopted.clips.find((c) => c.path === file('music.m4a') && c.kind === 'audio')
  const samples = []
  for (const t of [0.6, 1.2]) {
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
  const checks = {
    frozenPixels: difference(24, 22, 108, 61) < 2 && difference(130, 0, 305, 120) > 0.5,
    voiceSync:
      !!voice &&
      [0.2, 1.7].every((t, i) => Math.abs(voice.start + localTime(voice, t) - anchors[i]) < 0.07),
    continuousBed:
      !!music &&
      (music.mix?.loop || adopted.clips.filter((c) => c.path === file('music.m4a')).length > 1) &&
      adopted.clips.some((c) => c.path === file('logo.png')),
    sourceSelections: first.clips.some(
      (c) =>
        c.path === file('moonwalk.mp4') && c.sourceRange.start > 0 && Math.abs(c.duration - 3) < 0.1
    ),
    realSound: info.streams.some((s) => s.codec_type === 'audio') && /RMS_level=-?\d/.test(mixed),
    frozenOverlay: adopted.clips.some(
      (c) =>
        c.path === file('monitor.mp4') &&
        c.freezeAt !== undefined &&
        c.visualEffects?.some((e) => e.type === 'mosaic')
    ),
    replay: adopted.clips.some((c) => c.reverse && Array.isArray(c.rate)),
    transition: adopted.clips.some((c) => c.transition?.type === 'dissolve'),
    voiceAndMusic:
      adopted.clips.some((c) => c.audioEffects?.some((e) => e.type === 'duck')) &&
      adopted.clips.some((c) => (c.mix?.fadeOut ?? 0) > 0),
    mixPreserved: sound(before) === sound(corrected),
    originalSubtitle: first.clips.some((c) => c.text === '登月现场'),
    updatedSubtitle: text.includes('月面现场') && !text.includes('登月现场'),
    landscape:
      info.streams.some((s) => s.width === 320 && s.height === 180) && adopted.canvas.width === 320,
    portrait:
      portrait.streams.some((s) => s.width === 180 && s.height === 320) &&
      verticalState.canvas.height === 320 &&
      verticalState.clips.some((c) => c.kind === 'caption' && c.text === '月面现场') &&
      verticalState.clips.some((c) => c.path === file('moonwalk.mp4')) &&
      verticalState.clips.some((c) => c.path === file('monitor.mp4') && c.freezeAt !== undefined) &&
      verticalState.clips.some((c) => c.path === file('music.m4a')),
    portraitEditable:
      JSON.stringify(verticalState) === JSON.stringify(await loadVideoRecipe(file('竖版.json'))),
    originalVersions: (await hashMediaFile(preview)) === node.version,
    originalInputs: (await Promise.all(inputs.map((name) => hashMediaFile(file(name))))).every(
      (s, i) => s === hashes[i]
    )
  }
  return { checks, outputs: [project, preview, screenshot, revision, final, vertical, captions] }
}
