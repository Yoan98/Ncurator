import { z } from 'zod'

// Coordinates refer to the visible, rotated page, independent of render scale.
const coordinate = z.number().min(0).max(1)
export const pdfBox = z.object({
  x: coordinate,
  y: coordinate,
  width: coordinate,
  height: coordinate
})
export type PdfBox = z.infer<typeof pdfBox>
const side = z.object({
  page: z.number().int().positive(),
  width: z.number().positive(),
  height: z.number().positive(),
  image: z.string().regex(/^[a-f0-9]{64}\.png$/)
})
const region = z.object({
  kind: z.enum([
    'text',
    'visual',
    'field',
    'link',
    'annotation',
    'page',
    'property',
    'bookmark',
    'attachment'
  ]),
  name: z.string().optional(),
  before: pdfBox.optional(),
  after: pdfBox.optional(),
  from: z.string().optional(),
  to: z.string().optional()
})
const pair = z
  .object({
    before: side.optional(),
    after: side.optional(),
    moved: z.boolean(),
    regions: z.array(region)
  })
  .refine((value) => !!(value.before || value.after))
export const pdfReviewSchema = z.object({
  version: z.literal(1),
  afterChecksum: z.string().length(64),
  created: z.boolean(),
  pages: z.array(pair).nonempty(),
  properties: z.array(region)
})
export type PdfReview = z.infer<typeof pdfReviewSchema>
export type PdfReviewSide = z.infer<typeof side>
export type PdfReviewPair = z.infer<typeof pair>
export type PdfReviewRegion = z.infer<typeof region>
