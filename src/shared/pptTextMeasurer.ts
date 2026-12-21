import { renderSlideToSvg, type TextMeasurer } from '@office-kit/pptx-preview'
import type { PresentationData, SlideData } from '@office-kit/pptx'

type TextMeasurementContext = {
  font: string
  measureText: (text: string) => { width: number }
}

const FALLBACK_FAMILIES =
  'Arial, Microsoft YaHei, PingFang SC, Hiragino Sans GB, Noto Sans CJK SC, sans-serif'

/** Use the same font and advances as SVG rendering, including CJK fallback. */
export const createPptTextMeasurer =
  (context: TextMeasurementContext): TextMeasurer =>
  (text, spec) => {
    context.font = `${spec.italic ? 'italic ' : ''}${spec.bold ? 'bold ' : ''}${spec.sizePx}px ${JSON.stringify(spec.family)}, ${FALLBACK_FAMILIES}`
    return {
      widthPx:
        context.measureText(text).width + Math.max(0, [...text].length - 1) * spec.letterSpacingPx
    }
  }

// The workbench also reads stored review SVGs with data-nc-shape-id.
export const renderPptSvg = (
  presentation: PresentationData,
  slide: SlideData,
  measureText: TextMeasurer,
  includeShapeIds = false
): string => {
  const svg = renderSlideToSvg(presentation, slide, { textLayout: 'svg', measureText }).replace(
    /font-family="([^"]*)"/gu,
    `font-family="$1, ${FALLBACK_FAMILIES}"`
  )
  return includeShapeIds ? svg.replaceAll(' data-pptx-shape-id="', ' data-nc-shape-id="') : svg
}
