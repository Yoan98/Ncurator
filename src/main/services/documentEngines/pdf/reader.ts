import { createRequire } from 'node:module'
import path from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { DocumentInitParameters } from 'pdfjs-dist/types/src/display/api'

// PDFs using predefined CJK encodings need the local maps for both text and pixels.
const root = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
type ReaderOptions = Pick<
  DocumentInitParameters,
  'stopAtErrors' | 'maxImageSize' | 'canvasMaxAreaInBytes'
>

export function openPdfReader(data: Uint8Array, options?: ReaderOptions) {
  return getDocument({
    data,
    // PDF.js requires a trailing forward slash even for local Windows paths.
    cMapUrl: `${root}/cmaps/`,
    cMapPacked: true,
    isEvalSupported: false,
    verbosity: 0,
    ...options
  })
}
