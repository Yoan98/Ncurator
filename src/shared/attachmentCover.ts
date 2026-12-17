// These limits apply only to decorative previews, never to attaching or opening a file.
export const COVER_FILE_LIMIT = 20 * 1024 * 1024
export const supportsDocumentCover = (path: string): boolean =>
  /\.(?:pdf|docx?|pptx?|xls[xm]?|xlt[xm])$/i.test(path)

export const supportsPictureCover = (path: string): boolean =>
  /\.(?:png|jpe?g|webp|gif|bmp|tiff?|avif)$/i.test(path)
