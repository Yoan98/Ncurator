import { posix } from 'node:path'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import * as ppt from '@office-kit/pptx'
import { DocumentError } from '../runtime/file'

type Package = ReturnType<typeof ppt._internalPackageOf>
type PartName = Package['parts'][number]['name']
type Slide = { file: ppt.PresentationData; slide: ppt.SlideData }
export type ChartSource = Slide & { shape: ppt.SlideShapeData }
export const chartNS = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
const relNS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const presentationNS = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const target = (source: string, path: string) =>
  posix.resolve(posix.dirname(source), path) as PartName

function parse(xml: string) {
  const fail = () => {
    throw new DocumentError('UNSUPPORTED_CHART')
  }
  return new DOMParser({ errorHandler: fail }).parseFromString(xml, 'application/xml')
}

function chartLinks(slide: ppt.SlideData) {
  const doc = parse(ppt.getSlideXmlString(slide))
  return Array.from(doc.getElementsByTagNameNS(chartNS, 'chart'), (node) => {
    const frame = node.parentNode?.parentNode?.parentNode as Element | undefined
    const property = frame?.getElementsByTagNameNS(presentationNS, 'cNvPr')[0]
    return { shape: Number(property?.getAttribute('id')), id: node.getAttributeNS(relNS, 'id') }
  })
}

// Resolve the frame by its slide-local id, never by chart number or XML order.
export function editChart(source: ChartSource, edit: (chart: Element) => void) {
  const pkg = ppt._internalPackageOf(source.file)
  const slide = ppt.getSlidePartName(source.slide) as PartName
  const link = chartLinks(source.slide).find((ref) => ref.shape === ppt.getShapeId(source.shape))
  const rel = pkg.getRels(slide)?.items.find((r) => r.id === link?.id && r.type.endsWith('/chart'))
  const part = rel && rel.targetMode !== 'External' && pkg.getPart(target(slide, rel.target))
  if (!part) throw new DocumentError('UNSUPPORTED_CHART')
  const doc = parse(Buffer.from(part.data).toString('utf8'))
  const chart = doc.getElementsByTagNameNS(chartNS, 'chart')[0]
  if (!chart) throw new DocumentError('UNSUPPORTED_CHART')
  edit(chart)
  part.data = Buffer.from(new XMLSerializer().serializeToString(doc))
}

// Only follow resources owned by the removed charts. Other slides and charts
// may still reference any of them, even through different relationship ids.
function prune(pkg: Package, roots: PartName[]) {
  const candidates = new Set(roots)
  const dependencies = new Map<PartName, PartName[]>()
  function links(name: PartName) {
    const rels = name === '/' ? pkg.rootRels() : pkg.getRels(name)
    return (rels?.items ?? []).flatMap((rel) => {
      if (rel.targetMode === 'External') return []
      const part = pkg.getPart(target(name, rel.target))
      return part ? [part.name] : []
    })
  }
  for (const name of candidates) {
    const children = links(name)
    dependencies.set(name, children)
    for (const child of children) candidates.add(child)
  }
  function protect(name: PartName) {
    if (!candidates.delete(name)) return
    for (const child of dependencies.get(name) ?? []) protect(child)
  }
  links('/' as PartName).forEach(protect)
  for (const { name } of pkg.parts) {
    if (!candidates.has(name) && !name.endsWith('.rels')) links(name).forEach(protect)
  }
  for (const name of candidates) {
    pkg.removePart(
      posix.join(posix.dirname(name), '_rels', posix.basename(name) + '.rels') as PartName
    )
    pkg.removePart(name)
  }
}

export function removeWithCharts({ file, slide }: Slide, shape?: ppt.SlideShapeData) {
  const pkg = ppt._internalPackageOf(file)
  const name = ppt.getSlidePartName(slide) as PartName
  const rels = pkg.getRels(name)
  const ids = new Set(chartLinks(slide).map((link) => link.id))
  if (shape) ppt.removeShape(shape)
  else ppt.removeSlide(file, slide)
  if (!rels || !ids.size) return
  if (shape) for (const link of chartLinks(slide)) ids.delete(link.id)
  const removed = rels.items.filter((r) => ids.has(r.id) && r.type.endsWith('/chart'))
  if (!removed.length) return
  if (shape) pkg.setRels(name, { items: rels.items.filter((r) => !removed.includes(r)) })
  const roots = removed.flatMap((r) => {
    const part = r.targetMode !== 'External' && pkg.getPart(target(name, r.target))
    return part ? [part.name] : []
  })
  if (roots.length) prune(pkg, roots)
}
