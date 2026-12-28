import { z } from 'zod'

// Stagehand resolves element IDs against the page only for URL-typed fields.
export const extractionSchema = z.object({
  text: z.string(),
  links: z.array(z.object({ label: z.string(), url: z.url() }))
})

export function renderExtraction({ text, links }: z.infer<typeof extractionSchema>) {
  // IDs missing from the snapshot's URL map are returned as empty strings.
  const resolved = links.filter(({ url }) => url)
  return resolved.length ? JSON.stringify({ text, links: resolved }) : text
}
