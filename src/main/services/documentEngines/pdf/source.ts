import type { PDFDocument, PDFObject } from 'mupdf'
import { DocumentError } from '../runtime/file'
import { embed, glyphs, number, replaceStream, streams } from './native'

type Encoding = {
  unicode: Map<number, string>
  ids: Map<string, number>
  widths: Map<number, number>
  defaultWidth: number
  digits: number
}
function decodeUtf16(hex: string) {
  if (!hex.length || hex.length % 4) return ''
  return Buffer.from(hex, 'hex').swap16().toString('utf16le')
}
function encoding(font: PDFObject): Encoding | undefined {
  const unicode = new Map<number, string>(),
    widths = new Map<number, number>()
  const desc = font.get('DescendantFonts', 0)
  const composite = font.get('Encoding').asName() === 'Identity-H'
  if (
    !composite &&
    (!['Type1', 'TrueType'].includes(font.get('Subtype').asName()) ||
      !['WinAnsiEncoding', 'StandardEncoding', ''].includes(font.get('Encoding').asName()))
  )
    return
  const map = font.get('ToUnicode')
  if (map.isStream()) {
    const src = map.readStream().asString()
    for (const part of src.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
      for (const [, from, to] of part[1].matchAll(/<([a-f0-9]+)>\s*<([a-f0-9]+)>/gi))
        unicode.set(parseInt(from, 16), decodeUtf16(to))
    }
    for (const part of src.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
      for (const [, a, b, c, arr] of part[1].matchAll(
        /<([a-f0-9]+)>\s*<([a-f0-9]+)>\s*(?:<([a-f0-9]+)>|\[([^\]]*)\])/gi
      )) {
        const lo = parseInt(a, 16),
          hi = parseInt(b, 16)
        if (hi > 65535 || hi < lo) return
        if (c && c.length === 4)
          for (let j = lo; j <= hi; j++)
            unicode.set(j, String.fromCharCode(parseInt(c, 16) + j - lo))
        else if (arr)
          for (const [j, m] of [...arr.matchAll(/<([0-9a-f]+)>/gi)].entries())
            unicode.set(lo + j, decodeUtf16(m[1]))
      }
    }
  } else if (!composite && font.get('Encoding', 'Differences').isNull()) {
    for (let i = 32; i < 127; i++) unicode.set(i, String.fromCharCode(i))
  }
  if (!unicode.size) return
  const w = composite ? desc.get('W') : font.get('Widths')
  if (composite) {
    for (let i = 0; i < w.length; ) {
      const start = w.get(i++).asNumber()
      const next = w.get(i++)
      if (next.isArray())
        for (let j = 0; j < next.length; j++) widths.set(start + j, next.get(j).asNumber())
      else {
        const end = next.asNumber()
        if (start < 0 || end > 65535 || end < start) return
        const width = w.get(i++).asNumber()
        for (let j = start; j <= end; j++) widths.set(j, width)
      }
    }
  } else
    for (let i = 0; i < w.length; i++)
      widths.set(font.get('FirstChar').asNumber() + i, w.get(i).asNumber())
  // A subset may retain a complete ToUnicode map even after most outlines
  // have been removed. Only reuse codes actually painted by this resource.
  const subset = [font, desc].some((node) => /^[A-Z]{6}\+/u.test(node.get('BaseFont').asName()))
  const ids = subset
    ? new Map<string, number>()
    : new Map([...unicode].map(([id, char]) => [char, id]))
  return {
    unicode,
    ids,
    widths,
    defaultWidth: composite ? desc.get('DW').asNumber() || 1000 : 0,
    digits: composite ? 4 : 2
  }
}

type Token = { start: number; end: number; value: string }
function* tokens(source: string): Generator<Token> {
  let i = 0
  while (i < source.length) {
    const start = i,
      first = source[i++]
    if (/\s/.test(first)) continue
    if (first === '%') {
      while (i < source.length && !/[\r\n]/.test(source[i])) i++
      continue
    }
    if (first === '(') {
      let depth = 1
      while (i < source.length && depth) {
        const c = source[i++]
        if (c === '\\') i++
        else if (c === '(') depth++
        else if (c === ')') depth--
      }
      if (depth) return
    } else if (first === '<' && source[i] !== '<') {
      const end = source.indexOf('>', i)
      if (end === -1) return
      i = end + 1
    } else if ((first === '<' || first === '>') && source[i] === first) i++
    else if (!/[[\]<>(){}]/.test(first))
      while (i < source.length && !/[\s%[\]<>(){}/]/.test(source[i])) i++
    const value = source.slice(start, i)
    if (value === 'BI') return
    yield { start, end: i, value }
  }
}
function rawBytes(token: string) {
  if (token.startsWith('<') && !token.startsWith('<<')) {
    const hex = token
      .slice(1, -1)
      .replace(/[\0\t\n\f\r ]/g, '')
      .toLowerCase()
    return /^[a-f0-9]*$/u.test(hex) ? hex : undefined
  }
  if (token.startsWith('(') && !/[\\\r\n]/.test(token))
    return Buffer.from(token.slice(1, -1), 'latin1').toString('hex')
  return undefined
}

// Strings in a TJ array are decoded independently. Only combine complete
// character codes when the array contains no positioning adjustments.
function textOperand(operator: 'Tj' | 'TJ', operands: Token[], digits: number) {
  if (operator === 'Tj') return operands.length === 1 ? rawBytes(operands[0].value) : undefined
  if (operands[0]?.value !== '[' || operands.at(-1)?.value !== ']') return
  const parts: string[] = []
  for (let i = 1; i < operands.length - 1; i++) {
    const token = operands[i].value
    if (/^[+-]?(?:0+(?:\.0*)?|\.0+)$/u.test(token)) continue
    const hex = rawBytes(token)
    if (hex === undefined || hex.length % digits !== 0) return
    parts.push(hex)
  }
  return parts.join('')
}
export type Hit = {
  stream: number
  start: number
  end: number
  raw: string
  font: string
  size: number
  enc: Encoding
  prefix: string
  codes: number[]
  suffix: string
  context: string
  offset: number
}
function streamSource(o: PDFObject) {
  const bytes = o.readStream()
  try {
    return Buffer.from(bytes.asUint8Array()).toString('latin1')
  } finally {
    bytes.destroy()
  }
}
// MuPDF emits unembedded CJK fallback fonts in newly generated field appearances.
// Replace only their Tf/Tj runs, preserving layout, clipping and other fonts.
export function embedFieldText(doc: PDFDocument, widget: PDFObject) {
  const appearance = widget.get('AP', 'N')
  if (!appearance.isStream()) return
  const fonts = appearance.get('Resources', 'Font')
  const source = streamSource(appearance)
  const items = [...tokens(source)]
  const runs: { start: number; end: number; size: string; text: string }[] = []
  for (let i = 2; i + 2 < items.length; i++) {
    if (items[i].value !== 'Tf' || items[i + 2].value !== 'Tj') continue
    const font = fonts.get(items[i - 2].value.slice(1))
    if (!/^Uni(?:JIS|GB|CNS|KS)-UTF16-H$/u.test(font.get('Encoding').asName())) continue
    const descriptor = font.get('DescendantFonts', 0, 'FontDescriptor')
    if (['FontFile', 'FontFile2', 'FontFile3'].some((key) => descriptor.get(key).isStream()))
      continue
    const text = decodeUtf16(rawBytes(items[i + 1].value) ?? '')
    if (text)
      runs.push({
        start: items[i - 2].start,
        end: items[i + 1].end,
        size: items[i - 1].value,
        text
      })
  }
  if (!runs.length) return
  const key = embed(doc, appearance, glyphs(runs.map((run) => run.text).join('')))
  let offset = 0
  let updated = ''
  for (const run of runs) {
    updated +=
      source.slice(offset, run.start) + `/${key} ${run.size} Tf\n${glyphs(run.text).encoded}`
    offset = run.end
  }
  appearance.writeStream(Buffer.from(updated + source.slice(offset), 'latin1'))
}

// Keep instruction boundaries, text state and stream ownership intact.
export function findInstructions(page: PDFObject, query?: string): Hit[] {
  if (query !== undefined && (typeof query !== 'string' || !query))
    throw new DocumentError('INVALID_QUERY')
  const found: Hit[] = []
  const resources = page.getInheritable('Resources').get('Font')
  const fonts = new Map<string, Encoding | undefined>()
  for (const [stream, o] of streams(page).entries()) {
    const src = streamSource(o)
    let font = '',
      size = 0,
      inText = false
    const stack: { font: string; size: number }[] = []
    const operands: Token[] = []
    for (const t of tokens(src)) {
      const v = t.value
      if (v === 'BT') inText = true
      else if (v === 'ET') inText = false
      else if (v === 'q') stack.push({ font, size })
      else if (v === 'Q') {
        const state = stack.pop()
        font = state?.font ?? ''
        size = state?.size ?? 0
      } else if (v === 'Tf') {
        font = operands.at(-2)?.value.slice(1) ?? ''
        size = Number(operands.at(-1)?.value)
      } else if (inText && (v === 'TJ' || v === 'Tj') && font && size > 0) {
        if (!fonts.has(font)) fonts.set(font, encoding(resources.get(font)))
        const enc = fonts.get(font)
        const str = enc && textOperand(v, operands, enc.digits)
        if (str && enc && str.length % enc.digits === 0) {
          const codes: number[] = [],
            chars: string[] = []
          for (let n = 0; n < str.length; n += enc.digits) {
            const id = parseInt(str.slice(n, n + enc.digits), 16)
            const char = enc.unicode.get(id)
            if (char) enc.ids.set(char, id)
            codes.push(id)
            chars.push(char || '\ufffd')
          }
          const context = chars.join('')
          const needle = query ?? context
          if (!needle || chars.some((c) => c.length !== 1) || needle.includes('\ufffd')) {
            operands.length = 0
            continue
          }
          for (
            let offset = context.indexOf(needle);
            offset >= 0;
            offset = context.indexOf(needle, offset + needle.length)
          ) {
            const start = operands[0].start
            found.push({
              stream,
              start,
              end: t.end,
              raw: src.slice(start, t.end),
              font,
              size,
              enc,
              context,
              offset,
              prefix: str.slice(0, offset * enc.digits),
              codes: codes.slice(offset, offset + needle.length),
              suffix: str.slice((offset + needle.length) * enc.digits)
            })
          }
        }
      } else if (/^(?:[-+.\d/[<(]|]$)/.test(v)) {
        operands.push(t)
        continue
      }
      operands.length = 0
    }
  }
  return found
}
export function replaceInstruction(doc: PDFDocument, page: PDFObject, hit: Hit, text: string) {
  const { enc, size, font } = hit
  const original = hit.context.slice(hit.offset, hit.offset + hit.codes.length)
  if (typeof text !== 'string' || /[\n\r\0]/.test(text)) throw new DocumentError('INVALID_TEXT')
  if (original === text) return { fontChanged: false, font, delta: 0 }
  let first = 0,
    last = 0
  while (first < original.length && original[first] === text[first]) first++
  while (
    first + last < Math.min(original.length, text.length) &&
    original.at(-1 - last) === text.at(-1 - last)
  )
    last++
  const encode = (ids: number[]) =>
    ids.map((i) => i.toString(16).padStart(enc.digits, '0')).join('')
  const prefix = hit.prefix + encode(hit.codes.slice(0, first))
  const suffix = encode(hit.codes.slice(hit.codes.length - last)) + hit.suffix
  const codes = hit.codes.slice(first, hit.codes.length - last)
  text = text.slice(first, text.length - last)
  const src = streamSource(streams(page)[hit.stream])
  if (src.slice(hit.start, hit.end) !== hit.raw) throw new DocumentError('STALE_RANGE')
  const width = (id: number) => enc.widths.get(id) ?? enc.defaultWidth
  const old = codes.reduce((v, id) => v + width(id), 0)
  if (old <= 0) throw new DocumentError('TEXT_NOT_REPLACEABLE')
  const chars = Array.from(text)
  const ids = chars.map((c) => enc.ids.get(c))
  const change = ids.some((id) => id === undefined)
  const run = change ? glyphs(text) : undefined
  const written = run ? run.width * 1000 : ids.reduce<number>((sum, id) => sum + width(id!), 0)
  if (written > old + Math.max(2, 500 / size)) throw new DocumentError('TEXT_DOES_NOT_FIT')
  const name = run ? embed(doc, page, run) : font
  const literal =
    run?.encoded ?? '<' + ids.map((id) => id!.toString(16).padStart(enc.digits, '0')).join('') + '>'
  const commands = [
    prefix && '<' + prefix + '> Tj',
    change && '/' + name + ' ' + number(size) + ' Tf',
    '[' + literal + ' ' + number(written - old) + '] TJ',
    change && '/' + font + ' ' + number(size) + ' Tf',
    suffix && '<' + suffix + '> Tj'
  ]
    .filter(Boolean)
    .join('\n')
  replaceStream(
    doc,
    page,
    hit.stream,
    Buffer.from(src.slice(0, hit.start) + commands + src.slice(hit.end), 'latin1')
  )
  return {
    fontChanged: change,
    font: run?.face.getName() ?? font,
    delta: commands.length - hit.raw.length
  }
}
