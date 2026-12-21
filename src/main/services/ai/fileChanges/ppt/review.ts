import { pptSlideIdentities, writeReviewIndex } from '../reviewNavigationIndex'
import type { ReviewRegion } from '../../../../../shared/fileReview'
import type { FileChangeIdentity } from '../FileChangeSession'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {getShapeBoundsResolved, getGroupChildren, getShapeDescription, getShapeEffects, getShapeFillColor, getShapeChartSpec, getShapeImageBrightness, getShapeImageBytes, getShapeImageContrast, getShapeImageCrop, getShapeImageOpacity, getShapeId, getShapeKind, getShapePreset, getShapeRotation, getShapeRunFormat, getShapeStrokeColor, getShapeStrokeWidth, getShapeText, getShapeTextAnchor, getShapeParagraphCount, getShapeRunCount, getShapeRunFormatEffective, getParagraphAlignment, hasShapeText, getShapeTextAutoFit, getShapeTextMargins, getShapeTextWrap, getShapeZIndex, getSlideBackground, getSlideBackgroundImageBytes, getSlideNotes, getSlidePartName, getSlideShapes, getSlideText, getSlides, getTableCells, getTableCellText, getTableCellParagraphs, getTableColumnWidths, getTableRowHeights, isChartShape, isTableShape, loadPresentation, type PresentationData, type SlideData, type SlideShapeData} from '@office-kit/pptx'
import { renderPptSlideSvg } from '../../../documentEngines/ppt/layout'
import type { JsonObject,JsonValue } from '../../../../../shared/types'
import {buildPptDiffManifest} from './diff'
import type {PptDiffFrame,PptDiffSlideSnapshot} from './types'
const hashBytes = (bytes: Uint8Array | string): string =>
  createHash('sha256').update(bytes).digest('hex')

const slideIdOf = (slide: SlideData): string => getSlidePartName(slide)
const elementIdOf = (slide: SlideData, shape: SlideShapeData): string =>
  `${slideIdOf(slide)}#${getShapeId(shape)}`

const definedObject = (input: Record<string, unknown>): JsonObject =>
  Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as JsonObject

const readShapeStyle = (shape: SlideShapeData): JsonObject | undefined => {
  let runFormat: ReturnType<typeof getShapeRunFormat> | undefined
  try {
    if (getShapeText(shape)) runFormat = getShapeRunFormat(shape, 0, 0) || undefined
  } catch {
    runFormat = undefined
  }
  const style = definedObject({
    fill: getShapeFillColor(shape) || undefined,
    stroke: getShapeStrokeColor(shape) || undefined,
    strokeWidth: getShapeStrokeWidth(shape)
      ? Math.round((Number(getShapeStrokeWidth(shape)) / 12_700) * 100) / 100
      : undefined,
    color: runFormat?.color || undefined,
    fontFamily: runFormat?.font || undefined,
    fontSize: runFormat?.size,
    bold: runFormat?.bold,
    italic: runFormat?.italic,
    underline: Boolean(runFormat?.underline) || undefined,
    verticalAlign:
      getShapeTextAnchor(shape) === 'center' ? 'middle' : getShapeTextAnchor(shape) || undefined,
    rotation: getShapeRotation(shape) || undefined
  })
  return Object.keys(style).length > 0 ? style : undefined
}

const readShapeDetails = (shape: SlideShapeData, slide: SlideData): JsonObject | undefined => {
  if (getShapeKind(shape) === 'group') {
    return { childElementIds: getGroupChildren(shape).map((child) => elementIdOf(slide, child)) }
  }
  if (isTableShape(shape)) {
    return {
      rows: getTableCells(shape).map((row) => row.map((cell) => getTableCellText(cell))),
      columnWidths: getTableColumnWidths(shape).map((width) => Number(width) / 12700),
      rowHeights: getTableRowHeights(shape).map((height) => Number(height) / 12700),
      paragraphs: JSON.parse(
        JSON.stringify(
          getTableCells(shape).map((row) => row.map((cell) => getTableCellParagraphs(cell)))
        )
      ) as JsonValue
    }
  }
  if (isChartShape(shape)) {
    const spec = getShapeChartSpec(shape)
    return spec
      ? definedObject({
          chartType: spec.kind,
          categories: [...spec.categories],
          series: spec.series.map((series) => ({
            name: series.name,
            values: [...series.values]
          })),
          title: spec.title
        })
      : undefined
  }
  const preset = getShapePreset(shape)
  return preset ? { shape: preset } : undefined
}

const readShapeType = (shape: SlideShapeData): string => {
  const description = getShapeDescription(shape) || ''
  if (description.startsWith('ppt-latex:')) return 'formula'
  if (isTableShape(shape)) return 'table'
  if (isChartShape(shape)) return 'chart'
  return getShapeKind(shape)
}

const canonicalize = (value: unknown): unknown => {
  if (value === undefined) return null
  if (value instanceof Uint8Array) return hashBytes(value)
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalize(entry)])
    )
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value)
  return value
}

const fingerprint = (value: unknown): string => hashBytes(JSON.stringify(canonicalize(value)))

const createPptDiffSlideSnapshots = (presentation: PresentationData): PptDiffSlideSnapshot[] =>
  getSlides(presentation).map((slide, index) => ({
    slideId: slideIdOf(slide),
    index: index + 1,
    pageFingerprint: fingerprint({
      background: getSlideBackground(slide),
      backgroundImage: getSlideBackgroundImageBytes(slide),
      notes: getSlideNotes(slide) || ''
    }),
    elements: getSlideShapes(slide).map((shape) => ({
      elementId: elementIdOf(slide, shape),
      fingerprint: fingerprint({
        type: readShapeType(shape),
        text: getShapeText(shape),
        description: getShapeDescription(shape),
        bounds: getShapeBoundsResolved(presentation, shape),
        style: readShapeStyle(shape),
        details: readShapeDetails(shape, slide),
        effects: getShapeEffects(presentation, shape),
        textMargins: getShapeTextMargins(shape),
        textWrap: getShapeTextWrap(shape),
        textAutoFit: getShapeTextAutoFit(shape),
        textAnchor: getShapeTextAnchor(shape),
        paragraphs: hasShapeText(shape)
          ? Array.from({ length: getShapeParagraphCount(shape) }, (_, paragraphIndex) => ({
              alignment: getParagraphAlignment(shape, paragraphIndex),
              formats: Array.from(
                { length: getShapeRunCount(shape, paragraphIndex) },
                (_, runIndex) =>
                  getShapeRunFormatEffective(presentation, shape, paragraphIndex, runIndex)
              )
            }))
          : [],
        image: getShapeImageBytes(shape),
        imageCrop: getShapeImageCrop(shape),
        imageOpacity: getShapeImageOpacity(shape),
        imageBrightness: getShapeImageBrightness(shape),
        imageContrast: getShapeImageContrast(shape)
      }),
      zIndex: getShapeZIndex(shape)
    }))
  }))

const renderPresentationSlides = async (input: {
  presentation: PresentationData
  slideIds: string[]
  previewDir: string
  prefix: string
}): Promise<Map<string, PptDiffFrame & { hash: string }>> => {
  await fs.mkdir(input.previewDir, { recursive: true })
  const slides = getSlides(input.presentation)
  const output = new Map<string, PptDiffFrame & { hash: string }>()
  for (const slideId of input.slideIds) {
    const index = slides.findIndex((slide) => slideIdOf(slide) === slideId)
    if (index < 0) continue
    const svg = renderPptSlideSvg(input.presentation, slides[index]!,true)
    const hash = hashBytes(svg)
    const svgPath = path.join(input.previewDir, `${input.prefix}-${hash.slice(0, 20)}.svg`)
    await fs.writeFile(svgPath, svg, 'utf8')
    output.set(slideId, { index: index + 1, svg: svgPath, hash })
  }
  return output
}

export const materializePptReview = async (input: {
  before?: Buffer
  after: Buffer
  identity?: FileChangeIdentity
  reviewDir: string
}) => {
  const before = input.before ? await loadPresentation(input.before) : null
  const after = await loadPresentation(input.after)
  const identity = input.identity?.kind === 'ppt' ? input.identity : undefined
  const beforeSlides = before ? createPptDiffSlideSnapshots(before) : []
  const afterSlides = createPptDiffSlideSnapshots(after)
  const beforeDir = path.join(input.reviewDir, 'before'),
    afterDir = path.join(input.reviewDir, 'after')
  await fs.mkdir(beforeDir, { recursive: true })
  await fs.mkdir(afterDir, { recursive: true })
  const beforeFrames = before
    ? await renderPresentationSlides({
        presentation: before,
        slideIds: getSlides(before).map(slideIdOf),
        previewDir: beforeDir,
        prefix: 'before'
      })
    : new Map<string, PptDiffFrame & { hash: string }>()
  const afterFrames = await renderPresentationSlides({
    presentation: after,
    slideIds: getSlides(after).map(slideIdOf),
    previewDir: afterDir,
    prefix: 'after'
  })
  const manifest = buildPptDiffManifest({
    beforeSlides,
    afterSlides,
    beforeFrames,
    afterFrames,
    operation: input.before ? 'updated' : 'created',
    movedCandidates: new Set(identity?.movedSlides),
    replacedSlideIds: new Set(identity?.replacedSlides),
    movedElementCandidates: new Set(identity?.movedElements),
    elementLineage: new Map(identity?.elementLineage)
  })
  const identities = await pptSlideIdentities(input.after)
  const regions: ReviewRegion[] = []
  for (const slide of manifest.slides.filter((s) => s.changed)) {
    const slideId = identities.get(slide.slideId.replace(/^\//, ''))
    const currentSlide = getSlides(after).find((item) => slideIdOf(item) === slide.slideId)
    const target = slideId
      ? {
          kind: 'ppt' as const,
          slideId,
          text: currentSlide ? getSlideText(currentSlide) : '',
          container: false
        }
      : null
    const oldPage = beforeSlides.find((item) => item.slideId === slide.slideId)
    const newPage = afterSlides.find((item) => item.slideId === slide.slideId)
    if (
      !slide.elementChanges.length ||
      slide.changes.some((kind) => kind !== 'modified') ||
      oldPage?.pageFingerprint !== newPage?.pageFingerprint
    )
      regions.push({
        id: `ppt-${regions.length + 1}`,
        surface: slide.slideId,
        key: 'slide',
        target
      })
    for (const change of slide.elementChanges) {
      const shape = change.afterElementId?.split('#').at(-1)
      regions.push({
        id: `ppt-${regions.length + 1}`,
        surface: slide.slideId,
        key: (change.afterElementId || change.beforeElementId || '').split('#').at(-1) || '',
        target: target
          ? {
              ...target,
              shapeId: shape ? Number(shape) : undefined,
              text:
                shape && currentSlide
                  ? getShapeText(
                      getSlideShapes(currentSlide).find(
                        (item) => String(getShapeId(item)) === shape
                      )!
                    ) || ''
                  : target.text,
              container: !shape
            }
          : null
      })
    }
  }
  for (const slide of manifest.slides) {
    for (const change of slide.elementChanges) {
      if (
        !change.beforeElementId ||
        !change.afterElementId ||
        change.beforeElementId === change.afterElementId
      )
        continue
      const source = regions.find(
        (region) =>
          region.surface === slide.slideId &&
          region.key === change.afterElementId!.split('#').at(-1)
      )
      if (source)
        regions.push({
          ...source,
          id: `ppt-${regions.length + 1}`,
          key: change.beforeElementId.split('#').at(-1)!
        })
    }
  }
  await writeReviewIndex(input.reviewDir, input.after, regions)
  const previewPath = path.join(input.reviewDir, 'manifest.json')
  await fs.writeFile(previewPath, JSON.stringify(manifest))
  return {
    changed: manifest.positiveCount + manifest.negativeCount > 0,
    previewPath,
    changeCount: manifest.positiveCount + manifest.negativeCount,
    insertCount: manifest.positiveCount,
    deleteCount: manifest.negativeCount
  }
}
