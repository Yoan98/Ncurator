import { readFileSync, writeFileSync } from 'node:fs'

export const change = (file, replacements) => {
  let source = readFileSync(file, 'utf8')
  for (const [original, value] of Object.entries(replacements)) {
    if (!source.includes(original))
      throw new Error('Review computer use branding in ' + file + ': ' + original)
    source = source.replaceAll(original, value)
  }
  writeFileSync(file, source)
}
