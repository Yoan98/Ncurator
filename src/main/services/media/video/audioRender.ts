import path from 'node:path'
import fs from 'node:fs/promises'
import { ffmpeg } from './mediaInfo'
import { playTime, recipeDuration, sourceTime, type Clip, type Project } from './recipe'

function tempo(rate: number, preserve: boolean) {
  if (!Number.isFinite(rate) || rate <= 0) throw Error('Audio rate must be positive')
  if (!preserve) return 'asetrate=' + Math.round(48000 * rate) + ',aresample=48000'
  const filters: string[] = []
  while (rate > 2) {
    filters.push('atempo=2')
    rate /= 2
  }
  while (rate < 0.5) {
    filters.push('atempo=0.5')
    rate *= 2
  }
  filters.push('atempo=' + rate)
  return filters.join(',')
}
function gain(c: Clip) {
  const level = c.mix?.gainDb ?? 0
  if (typeof level === 'number') return 'volume=' + level + 'dB'
  const clock = '(t+' + (c.mixOffset ?? 0) + ')'
  let expr = String(level[level.length - 1].value)
  for (let i = level.length - 2; i >= 0; i--) {
    const a = level[i],
      b = level[i + 1],
      u = 'clip((' + clock + '-' + a.at + ')/' + (b.at - a.at) + ',0,1)'
    const smooth =
      a.ease === 'hold'
        ? '0'
        : a.ease === 'ease-in'
          ? u + '^2'
          : a.ease === 'ease-out'
            ? '1-(1-' + u + ')^2'
            : a.ease === 'ease-in-out'
              ? u + '^2*(3-2*' + u + ')'
              : u
    expr =
      'if(lt(' +
      clock +
      ',' +
      b.at +
      '),' +
      a.value +
      '+(' +
      String(b.value - a.value) +
      ')*(' +
      smooth +
      '),' +
      expr +
      ')'
  }
  return "volume='pow(10,(" + expr + ")/20)':eval=frame"
}
export async function renderAudio(
  project: Project,
  out: string,
  dir: string,
  signal?: AbortSignal
) {
  const length = recipeDuration(project),
    clips = project.clips.filter(
      (c) => c.hasAudio && c.includeAudio !== false && c.freezeAt === undefined
    )
  const rendered = new Map<string, string>(),
    pending = new Set<string>()
  async function stem(c: Clip): Promise<string> {
    const old = rendered.get(c.id)
    if (old) return old
    if (pending.has(c.id)) throw Error('Circular audio sidechain ' + c.id)
    pending.add(c.id)
    const stemIndex = project.clips.indexOf(c)
    const graph: string[] = []
    const cycle = playTime(c.rate, c.sourceRange.end - c.sourceRange.start)
    const duration = c.mix?.loop ? cycle : c.duration
    const unmappedLoop = { ...c, mix: { ...c.mix, loop: false } }
    const sections =
      typeof c.rate === 'number'
        ? c.reverse
          ? Math.max(1, Math.ceil(duration / 6))
          : 1
        : Math.max(1, Math.ceil(duration / 0.15))
    const parts: string[] = []
    // Keep long ramps below Windows' command-line limit and bound reverse decoding.
    const batchSize = c.reverse && typeof c.rate === 'number' ? 1 : 24
    for (let first = 0; first < sections; first += batchSize) {
      const stop = Math.min(sections, first + batchSize)
      const t = (i: number) => (duration * i) / sections
      const origin = Math.min(sourceTime(unmappedLoop, t(first)), sourceTime(unmappedLoop, t(stop)))
      const filters: string[] = [],
        labels: string[] = []
      for (let i = first; i < stop; i++) {
        const lo = t(i),
          hi = t(i + 1)
        const from = sourceTime(unmappedLoop, lo),
          to = sourceTime(unmappedLoop, hi)
        const rate = typeof c.rate === 'number' ? c.rate : Math.abs(to - from) / (hi - lo)
        const chain = [
          '[0:a:0]aresample=48000',
          'aformat=sample_fmts=fltp:channel_layouts=stereo',
          'atrim=start=' +
            Math.max(0, Math.min(from, to) - origin) +
            ':end=' +
            Math.max(0, Math.max(from, to) - origin),
          'asetpts=PTS-STARTPTS'
        ]
        if (c.reverse) chain.push('areverse', 'asetpts=PTS-STARTPTS')
        if (Math.abs(rate - 1) > 0.00001) chain.push(tempo(rate, c.preservePitch !== false))
        chain.push(
          'apad',
          'atrim=end_sample=' + Math.max(1, Math.round(hi * 48000) - Math.round(lo * 48000))
        )
        const label = '[p' + i + ']'
        filters.push(chain.join(',') + label)
        labels.push(label)
      }
      filters.push(labels.join('') + 'concat=n=' + labels.length + ':v=0:a=1[part]')
      const part = path.join(dir, 'sound-' + stemIndex + '-' + first + '.wav')
      await ffmpeg(
        [
          '-ss',
          String(origin),
          '-i',
          c.path!,
          '-filter_complex',
          filters.join(';'),
          '-map',
          '[part]',
          '-c:a',
          'pcm_f32le',
          '-y',
          part
        ],
        signal
      )
      parts.push(part)
    }
    let cycleFile = parts[0]
    if (parts.length > 1) {
      const list = path.join(dir, 'sound-' + stemIndex + '.txt')
      await fs.writeFile(list, parts.map((f) => "file '" + path.basename(f) + "'").join('\n'))
      cycleFile = path.join(dir, 'cycle-' + stemIndex + '.wav')
      await ffmpeg(
        ['-f', 'concat', '-safe', '1', '-i', list, '-c:a', 'copy', '-y', cycleFile],
        signal
      )
    }
    const inputs = [...(c.mix?.loop ? ['-stream_loop', '-1'] : []), '-i', cycleFile]
    const chain = ['[0:a]anull']
    if (c.mix?.loop && c.loopOffset)
      chain.push('atrim=start_sample=' + Math.round(c.loopOffset * 48000), 'asetpts=PTS-STARTPTS')
    chain.push(
      'apad',
      'atrim=end_sample=' + Math.round(c.duration * 48000),
      c.mix?.mute ? 'volume=0' : gain(c)
    )
    const offset = c.mixOffset ?? 0,
      end = c.fadeDuration ?? c.duration,
      fadeIn = c.mix?.fadeIn ?? 0,
      fadeOut = c.mix?.fadeOut ?? 0
    if (fadeIn || fadeOut)
      chain.push(
        "volume='" +
          (fadeIn ? 'clip((t+' + offset + ')/' + fadeIn + ',0,1)' : '1') +
          '*' +
          (fadeOut ? 'clip((' + end + '-t-' + offset + ')/' + fadeOut + ',0,1)' : '1') +
          "':eval=frame"
      )
    const pan = c.mix?.pan
    if (pan)
      chain.push('pan=stereo|c0=' + Math.min(1, 1 - pan) + '*c0|c1=' + Math.min(1, 1 + pan) + '*c1')
    chain.push(
      'adelay=' + Math.round(c.start * 48000) + 'S:all=1',
      'apad',
      'atrim=duration=' + length
    )
    graph.push(chain.join(',') + '[base]')
    let previous = '[base]',
      count = 0
    for (const effect of c.audioEffects ?? []) {
      const next = '[effect' + count++ + ']'
      let filter: string
      switch (effect.type) {
        case 'denoise':
          filter = 'afftdn=nr=' + Math.max(0.01, effect.reductionDb)
          break
        case 'eq':
          filter =
            'equalizer=f=' +
            effect.frequencyHz +
            ':t=q:w=' +
            (effect.q ?? 1) +
            ':g=' +
            effect.gainDb
          break
        case 'limiter':
          filter = 'alimiter=level=0:latency=1:limit=' + Math.pow(10, effect.ceilingDb / 20)
          break
        case 'duck': {
          const ref = clips.find((item) => item.id === effect.sidechainId)
          if (!ref) throw Error('Missing audible sidechain ' + effect.sidechainId)
          const index = inputs.filter((s) => s === '-i').length
          inputs.push('-i', await stem(ref))
          filter =
            '[' +
            index +
            ':a]sidechaincompress=threshold=' +
            Math.pow(10, effect.thresholdDb / 20) +
            ':ratio=' +
            effect.ratio +
            ':attack=' +
            (effect.attackMs ?? 20) +
            ':release=' +
            (effect.releaseMs ?? 250)
          break
        }
      }
      graph.push(previous + filter + next)
      previous = next
    }
    const file = path.join(dir, 'stem-' + rendered.size + '.wav')
    await ffmpeg(
      [
        ...inputs,
        '-filter_complex',
        graph.join(';'),
        '-map',
        previous,
        '-c:a',
        'pcm_f32le',
        '-ar',
        '48000',
        '-y',
        file
      ],
      signal
    )
    pending.delete(c.id)
    rendered.set(c.id, file)
    return file
  }
  const inputs: string[] = [],
    labels: string[] = []
  for (const c of clips) {
    labels.push('[' + labels.length + ':a]')
    inputs.push('-i', await stem(c))
  }
  if (!clips.length) inputs.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo')
  const chain = [
    labels.length ? labels.join('') + 'amix=inputs=' + labels.length + ':normalize=0' : '[0:a]anull'
  ]
  const master = project.master
  if (master?.gainDb) chain.push('volume=' + master.gainDb + 'dB')
  if (master?.targetLufs != null)
    chain.push('loudnorm=I=' + master.targetLufs + ':TP=' + (master.ceilingDbtp ?? -1) + ':LRA=11')
  if (master?.ceilingDbtp != null)
    chain.push(
      'aresample=192000',
      'aformat=sample_fmts=dbl:channel_layouts=stereo',
      'alimiter=latency=1:level=0:limit=' + Math.pow(10, master.ceilingDbtp / 20)
    )
  chain.push('aresample=48000', 'apad', 'atrim=end_sample=' + Math.round(length * 48000))
  await ffmpeg(
    [
      ...inputs,
      '-filter_complex',
      chain.join(',') + '[mixed]',
      '-map',
      '[mixed]',
      '-c:a',
      'pcm_f32le',
      '-y',
      out
    ],
    signal
  )
}
