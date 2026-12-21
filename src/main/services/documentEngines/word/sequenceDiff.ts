import { diffArrays } from 'diff'

type SequenceChunk = { value: string[]; count: number; added?: boolean; removed?: boolean }

/** LCS prefix lengths with a bitset row, avoiding a quadratic matrix or edit trace. */
const prefixLengths = (before: string[], after: string[]): Uint32Array => {
  const masks = new Map<string, bigint>()
  after.forEach((key, index) => masks.set(key, (masks.get(key) || 0n) | (1n << BigInt(index))))
  let row = 0n
  for (const key of before) {
    const match = masks.get(key)
    if (!match) continue
    const candidates = row | match
    row = candidates & ~(candidates - ((row << 1n) | 1n))
  }
  const bits = row.toString(2).padStart(after.length, '0')
  const lengths = new Uint32Array(after.length + 1)
  for (let index = 0; index < after.length; index++)
    lengths[index + 1] = lengths[index]! + Number(bits[bits.length - index - 1] === '1')
  return lengths
}

/** Exact, deterministic alignment for large edits; Hirschberg keeps only two bitset rows. */
const largeEditMatches = (before: string[], after: string[]): Array<[number, number]> => {
  const matches: Array<[number, number]> = []
  const align = (oldStart: number, oldEnd: number, newStart: number, newEnd: number): void => {
    while (oldStart < oldEnd && newStart < newEnd && before[oldStart] === after[newStart])
      matches.push([oldStart++, newStart++])
    let suffix = 0
    while (oldStart < oldEnd && newStart < newEnd && before[oldEnd - 1] === after[newEnd - 1]) {
      oldEnd--
      newEnd--
      suffix++
    }
    if (oldEnd - oldStart === 1) {
      const index = after.indexOf(before[oldStart]!, newStart)
      if (index >= newStart && index < newEnd) matches.push([oldStart, index])
    } else if (oldStart < oldEnd && newStart < newEnd) {
      const middle = Math.floor((oldStart + oldEnd) / 2)
      const forward = prefixLengths(before.slice(oldStart, middle), after.slice(newStart, newEnd))
      const backward = prefixLengths(
        before.slice(middle, oldEnd).reverse(),
        after.slice(newStart, newEnd).reverse()
      )
      let split = 0,
        best = 0
      for (let index = 0; index <= newEnd - newStart; index++) {
        const score = forward[index]! + backward[newEnd - newStart - index]!
        if (score > best) {
          best = score
          split = index
        }
      }
      if (best) {
        align(oldStart, middle, newStart, newStart + split)
        align(middle, oldEnd, newStart + split, newEnd)
      }
    }
    for (let index = 0; index < suffix; index++) matches.push([oldEnd + index, newEnd + index])
  }
  align(0, before.length, 0, after.length)
  return matches
}

export const sequenceDiff = (before: string[], after: string[]): SequenceChunk[] => {
  const quick = diffArrays(before, after, { maxEditLength: 2048 })
  if (quick) return quick
  const chunks: SequenceChunk[] = []
  const append = (value: string[], kind?: 'added' | 'removed'): void => {
    if (!value.length) return
    const previous = chunks.at(-1)
    if (
      previous &&
      !!previous.added === (kind === 'added') &&
      !!previous.removed === (kind === 'removed')
    ) {
      for (const key of value) previous.value.push(key)
      previous.count += value.length
    } else chunks.push({ value, count: value.length, ...(kind ? { [kind]: true } : {}) })
  }
  let oldIndex = 0,
    newIndex = 0
  for (const [old, next] of largeEditMatches(before, after)) {
    append(before.slice(oldIndex, old), 'removed')
    append(after.slice(newIndex, next), 'added')
    append([before[old]!])
    oldIndex = old + 1
    newIndex = next + 1
  }
  append(before.slice(oldIndex), 'removed')
  append(after.slice(newIndex), 'added')
  return chunks
}

export const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' })
export const graphemes = (text: string): string[] =>
  Array.from(segmenter.segment(text), (s) => s.segment)

/** Prefer retained formatting only when it keeps the same maximal text alignment. */
export const diffTokens = (
  before: { key: string; format: string }[],
  after: { key: string; format: string }[]
): ReturnType<typeof sequenceDiff> => {
  const oldKeys = before.map((token) => token.key),
    newKeys = after.map((token) => token.key)
  const plain = sequenceDiff(oldKeys, newKeys)
  const score = (chunks: ReturnType<typeof sequenceDiff>): { text: number; format: number } => {
    let oldIndex = 0,
      newIndex = 0,
      text = 0,
      format = 0
    for (const chunk of chunks) {
      if (!chunk.added && !chunk.removed)
        for (let index = 0; index < chunk.count; index++) {
          text++
          if (before[oldIndex + index]!.format === after[newIndex + index]!.format) format++
        }
      if (!chunk.added) oldIndex += chunk.count
      if (!chunk.removed) newIndex += chunk.count
    }
    return { text, format }
  }
  const plainScore = score(plain)
  if (plainScore.text === plainScore.format) return plain

  const styled = sequenceDiff(
    before.map((token) => JSON.stringify([token.key, token.format])),
    after.map((token) => JSON.stringify([token.key, token.format]))
  )
  const candidate: ReturnType<typeof sequenceDiff> = []
  let oldIndex = 0,
    newIndex = 0,
    oldStart = 0,
    newStart = 0
  const appendGap = (): void => {
    // Re-align gaps as text so genuine format changes remain format-only changes.
    for (const chunk of sequenceDiff(
      oldKeys.slice(oldStart, oldIndex),
      newKeys.slice(newStart, newIndex)
    ))
      candidate.push(chunk)
  }
  for (const chunk of styled) {
    if (!chunk.added && !chunk.removed) {
      appendGap()
      candidate.push({ value: newKeys.slice(newIndex, newIndex + chunk.count), count: chunk.count })
      oldStart = oldIndex + chunk.count
      newStart = newIndex + chunk.count
    }
    if (!chunk.added) oldIndex += chunk.count
    if (!chunk.removed) newIndex += chunk.count
  }
  appendGap()
  const candidateScore = score(candidate)
  return candidateScore.text === plainScore.text && candidateScore.format > plainScore.format
    ? candidate
    : plain
}

// Comparison in a script has live node identities. Historical reviews instead
// match two independent files. Once paired, both should agree about movement.
export function alignOrder(before: number, after: number, matches: ReadonlyMap<number, number>) {
  const reverse = new Map([...matches].map(([i, j]) => [j, i]))
  const chunks = sequenceDiff(
    Array.from({ length: before }, (_, i) => String(i)),
    Array.from({ length: after }, (_, j) => String(reverse.get(j) ?? -1 - j))
  )
  const moved = new Set<number>()
  for (const chunk of chunks) {
    if (!chunk.removed) continue
    for (const key of chunk.value) {
      const i = Number(key)
      if (matches.has(i)) moved.add(i)
    }
  }
  return { chunks, moved }
}
