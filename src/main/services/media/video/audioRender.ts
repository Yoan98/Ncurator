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
type Mix = Pick<Clip, 'mix' | 'mixOffset' | 'fadeDuration'>
function gain(c: Mix) {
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
  async function source(c: Clip, stemIndex: number) {
    const cycle = playTime(c.rate, c.sourceRange.end - c.sourceRange.start)
    const duration = c.mix?.loop ? cycle : c.duration
    const unmappedLoop = { ...c, mix: { ...c.mix, loop: false } }
    if (!c.reverse && c.rate === 1 && !c.mix?.loop)
      return { file: c.path!, at: c.sourceRange.start, stream: c.audioStream ?? 0 }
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
          '[0:a:' + (c.audioStream ?? 0) + ']aresample=48000',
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
    return { file: cycleFile, at: 0, stream: 0 }
  }

  const graph: string[] = [],
    inputs: string[] = []
  const label = () => '[out' + graph.length + ']'
  function apply(input: string, filter: string) {
    const dest = label()
    graph.push(input + filter + dest)
    return dest
  }
  function sum(labels: string[]) {
    if (labels.length === 1) return labels[0]
    return apply(labels.join(''), 'amix=inputs=' + labels.length + ':normalize=0')
  }
  function volume(c: Mix, duration: number) {
    const m = c.mix
    const filters = [m?.mute ? 'volume=0' : gain(c)]
    const offset = c.mixOffset ?? 0,
      end = c.fadeDuration ?? duration
    if (m?.fadeIn || m?.fadeOut) {
      const up = m.fadeIn ? 'clip((t+' + offset + ')/' + m.fadeIn + ',0,1)' : '1'
      const down = m.fadeOut ? 'clip((' + end + '-t-' + offset + ')/' + m.fadeOut + ',0,1)' : '1'
      filters.push("volume='" + up + '*' + down + "':eval=frame")
    }
    if (m?.pan)
      filters.push(
        'pan=stereo|c0=' + Math.min(1, 1 - m.pan) + '*c0|c1=' + Math.min(1, 1 + m.pan) + '*c1'
      )
    return filters.join(',')
  }
  const groups = new Map<string, Clip[]>()
  const dry = new Map<string, string>()
  for (const [i, c] of clips.entries()) {
    const { file, at, stream } = await source(c, i)
    inputs.push(...(c.mix?.loop ? ['-stream_loop', '-1'] : []), '-ss', String(at), '-i', file)
    const chain = ['aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo']
    if (c.mix?.loop && c.loopOffset)
      chain.push('atrim=start_sample=' + Math.round(c.loopOffset * 48000), 'asetpts=PTS-STARTPTS')
    chain.push(
      'apad',
      'atrim=end_sample=' + Math.round(c.duration * 48000),
      volume(c, c.duration),
      'adelay=' + Math.round(c.start * 48000) + 'S:all=1',
      'apad',
      'atrim=duration=' + length
    )
    dry.set(c.id, apply('[' + i + ':a:' + stream + ']', chain.join(',')))
    if (!groups.has(c.track)) groups.set(c.track, [])
    groups.get(c.track)!.push(c)
  }
  // Split only the streams actually needed as sidechains, keeping the whole
  // track mix in a single graph rather than writing a full-length WAV per clip.
  const remaining = new Map<string, number>()
  const effects = (key: string) =>
    groups.has(key)
      ? project.tracks?.[key]?.audioEffects
      : clips.find((c) => c.id === key)?.audioEffects
  for (const key of [...groups.keys(), ...dry.keys()])
    for (const { effect } of effects(key) ?? []) {
      if (effect.type === 'duck')
        remaining.set(effect.sidechainId, (remaining.get(effect.sidechainId) ?? 0) + 1)
    }
  const saved = new Map<string, string>(),
    active = new Set<string>()
  function split(input: string) {
    const a = '[a' + graph.length + ']',
      b = '[b' + graph.length + ']'
    graph.push(input + 'asplit=2' + a + b)
    return [a, b]
  }
  function stream(key: string): string {
    if (active.has(key)) throw Error('Circular audio sidechain ' + key)
    active.add(key)
    let result = saved.get(key)
    if (!result) {
      const members = groups.get(key)
      const clip = clips.find((c) => c.id === key)
      result = members
        ? apply(
            sum(members.map((c) => stream(c.id))),
            volume({ mix: project.tracks?.[key]?.mix }, length)
          )
        : dry.get(key)
      if (!result) throw Error('Missing audible sidechain ' + key)
      for (const { effect: e, range } of effects(key) ?? []) {
        let filter: string
        switch (e.type) {
          case 'denoise':
            filter = 'afftdn=nr=' + Math.max(0.01, e.reductionDb)
            break
          case 'limiter':
            filter = 'alimiter=level=0:latency=1:limit=' + 10 ** (e.ceilingDb / 20)
            break
          case 'eq':
            filter = 'equalizer=f=' + e.frequencyHz + ':t=q:w=' + (e.q ?? 1) + ':g=' + e.gainDb
            break
          case 'duck':
          case 'compressor':
            filter =
              (e.type === 'duck' ? stream(e.sidechainId) + 'sidechaincompress' : 'acompressor') +
              '=threshold=' +
              10 ** (e.thresholdDb / 20) +
              ':ratio=' +
              e.ratio +
              ':attack=' +
              (e.attackMs ?? 20) +
              ':release=' +
              (e.releaseMs ?? 250)
            break
        }
        if (range) {
          const [plain, processed] = split(result)
          const t = clip?.start ?? 0
          const gate = 'gte(t,' + (t + range.start) + ')*lt(t,' + (t + range.end) + ')'
          result = sum([
            apply(plain, "volume='1-" + gate + "':eval=frame"),
            apply(processed, filter + ",volume='" + gate + "':eval=frame")
          ])
        } else result = apply(result, filter)
      }
    }
    active.delete(key)
    const left = remaining.get(key) ?? 0
    if (!left) return result
    const [use, rest] = split(result)
    saved.set(key, rest)
    remaining.set(key, left - 1)
    return use
  }
  const master = project.master
  const mix = clips.length
    ? sum([...groups.keys()].map(stream))
    : apply('', 'anullsrc=r=48000:cl=stereo,atrim=duration=' + length)
  const chain = [volume({ mix: master }, length)]
  if (master?.targetLufs != null)
    chain.push('loudnorm=I=' + master.targetLufs + ':TP=' + (master.ceilingDbtp ?? -1) + ':LRA=11')
  if (master?.ceilingDbtp != null)
    chain.push(
      'aresample=192000',
      'aformat=sample_fmts=dbl:channel_layouts=stereo',
      'alimiter=latency=1:level=0:limit=' + 10 ** (master.ceilingDbtp / 20)
    )
  chain.push('aresample=48000', 'apad', 'atrim=end_sample=' + Math.round(length * 48000))
  const dest = apply(mix, chain.join(','))
  const script = path.join(dir, 'mix.ffgraph')
  await fs.writeFile(script, graph.join(';\n'))
  await ffmpeg(
    [...inputs, '-filter_complex_script', script, '-map', dest, '-c:a', 'pcm_f32le', '-y', out],
    signal
  )
}
