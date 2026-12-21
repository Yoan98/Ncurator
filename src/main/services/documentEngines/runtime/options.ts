import { z } from 'zod'
import { DocumentError } from './file'

// Use one representation at the boundary with each native writer. Do not
// treat a color with an alpha channel as an opaque RGB color.
const rgbPattern = /^#?[0-9a-f]{6}$/i
export const rgb = z
  .string()
  .regex(rgbPattern)
  .transform((s) => '#' + s.slice(-6))

export function parseColor(value: string) {
  const result = rgb.safeParse(value)
  if (!result.success)
    throw new DocumentError('INVALID_COLOR', { parameter: 'color', expected: 'RRGGBB | #RRGGBB' })
  return result.data
}

export function invalidOptions(code: string, relatedApi: string, error?: z.ZodError) {
  const issues = error?.issues.slice(0, 8).map((issue) => {
    const parameter = issue.path.join('.') || 'options'
    if (issue.code === 'unrecognized_keys')
      return { parameter, unsupported: issue.keys.slice(0, 8) }
    if (issue.code === 'invalid_value')
      return { parameter, expected: issue.values.map(String).join(' | ') }
    if (issue.code === 'invalid_type') return { parameter, expected: issue.expected }
    if (
      issue.code === 'invalid_format' &&
      issue.format === 'regex' &&
      issue.pattern === rgbPattern.toString()
    )
      return { parameter, expected: 'RRGGBB | #RRGGBB' }
    return { parameter, reason: issue.code }
  }) ?? [{ parameter: 'options', reason: 'empty' }]
  return new DocumentError(code, { relatedApi, issues })
}
