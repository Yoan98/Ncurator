import * as ppt from '@office-kit/pptx'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'

const app = 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties'
const vt = 'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes'
type SlideTitles = ReadonlyMap<ppt.SlideData, string | null>

// Heading names are localized. Match a single group against the original title
// placeholders so themes and other entries in the same vector stay intact.
function updateTitles(doc: Document, initial: SlideTitles, slides: readonly ppt.SlideData[]) {
  const vector = (name: string) =>
    doc.getElementsByTagNameNS(app, name)[0]?.getElementsByTagNameNS(vt, 'vector')[0]
  const headings = vector('HeadingPairs')
  const titles = vector('TitlesOfParts')
  if (!headings || !titles || !initial.size) return false
  const counts = Array.from(headings.getElementsByTagNameNS(vt, 'i4'))
  const entries = Array.from(titles.getElementsByTagNameNS(vt, 'lpstr'))
  if (
    counts.length * 2 !== Number(headings.getAttribute('size')) ||
    entries.length !== Number(titles.getAttribute('size')) ||
    entries.some((entry) => entry.parentNode !== titles)
  )
    return false

  const originals = [...initial.values()]
  if (!originals.some((title) => title?.trim())) return false
  let offset = 0
  let match: { count: Element; start: number } | undefined
  for (const count of counts) {
    const size = Number(count.textContent)
    if (!Number.isSafeInteger(size) || size < 0) return false
    if (
      size === initial.size &&
      originals.every(
        (title, i) => !title || entries[offset + i]?.textContent?.trim() === title.trim()
      )
    ) {
      if (match) return false
      match = { count, start: offset }
    }
    offset += size
  }
  if (!match || offset !== entries.length) return false

  const { count, start } = match
  const originalEntries = entries.slice(start, start + initial.size)
  const labels = new Map(
    [...initial.keys()].map((slide, i) => [slide, originalEntries[i].textContent])
  )
  const next = slides.map((slide) => {
    const title = ppt.getSlideTitle(slide)
    return (initial.get(slide) === title ? labels.get(slide) : title) ?? ''
  })
  if (
    next.length === initial.size &&
    next.every((title, i) => title === originalEntries[i].textContent)
  )
    return false
  for (const title of next) {
    const node = originalEntries[0].cloneNode(false)
    node.textContent = title
    titles.insertBefore(node, originalEntries[0])
  }
  for (const entry of originalEntries) titles.removeChild(entry)
  titles.setAttribute('size', String(entries.length + slides.length - initial.size))
  count.textContent = String(slides.length)
  return true
}

// office-kit preserves app.xml but its public property setters omit derived
// fields. Use the original part for every save, including retries.
export async function savePresentation(file: ppt.PresentationData, initial: SlideTitles) {
  const pkg = ppt._internalPackageOf(file)
  const part = pkg.parts.find(
    (item) =>
      item.contentType === 'application/vnd.openxmlformats-officedocument.extended-properties+xml'
  )
  if (!part) return ppt.savePresentation(file)
  const bytes = part.data
  let malformed = false
  const doc = new DOMParser({
    errorHandler: () => {
      malformed = true
    }
  }).parseFromString(Buffer.from(bytes).toString('utf8'), 'application/xml')
  if (malformed || doc.documentElement?.namespaceURI !== app) return ppt.savePresentation(file)

  const slides = ppt.getSlides(file)
  let changed = updateTitles(doc, initial, slides)
  function update(name: string, value: number) {
    const element = doc.getElementsByTagNameNS(app, name)[0]
    if (!element || Number(element.textContent) === value) return
    element.textContent = String(value)
    changed = true
  }
  update('Slides', slides.length)
  update('HiddenSlides', ppt.getHiddenSlides(file).length)
  // A slide can have a blank notes page. Removed slides may leave orphan parts.
  const active = new Set(slides.map(ppt.getSlidePartName))
  const notes = pkg.parts.filter(
    ({ name }) =>
      active.has(name) && pkg.getRels(name)?.items.some((rel) => rel.type.endsWith('/notesSlide'))
  )
  update('Notes', notes.length)
  if (!changed) return ppt.savePresentation(file)
  part.data = Buffer.from(new XMLSerializer().serializeToString(doc))
  try {
    return await ppt.savePresentation(file)
  } finally {
    part.data = bytes
  }
}
