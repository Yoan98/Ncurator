import { describe, expect, it } from 'vitest'
import { z } from 'zod/v4'
import { ALL_TOOL_SPECS } from '../../../../src/main/services/ai/human/tools/registry'
import { renderToolInputSchemaForPrompt } from '../../../../src/main/services/ai/human/tools/schemaPromptRenderer'

describe('ai unit tool input schema renderer', () => {
  it('renders every registered Human tool as plain TypeScript-like types', () => {
    ALL_TOOL_SPECS.forEach((spec) => {
      const rendered = renderToolInputSchemaForPrompt(spec.inputSchema, { compact: true })
      expect(rendered).not.toMatch(/__schema\d+/)
      expect(rendered).not.toMatch(
        /minLength|maxLength|minimum|maximum|exclusiveMinimum|exclusiveMaximum|multipleOf|minItems|maxItems|minProperties|maxProperties|pattern|constraint=|integer/
      )
      expect(rendered.length).toBeGreaterThanOrEqual(2)
      expect(rendered.length).toBeLessThan(50_000)
    })
  })

  it('hides runtime constraints while preserving TypeScript shapes', () => {
    const rendered = renderToolInputSchemaForPrompt(
      z
        .object({
          name: z
            .string()
            .min(2)
            .max(8)
            .regex(/^[a-z]+$/),
          count: z.number().min(1).max(9).multipleOf(2),
          values: z.array(z.string()).min(1).max(3),
          code: z
            .string()
            .refine((value) => value !== 'reserved')
            .meta({ 'x-constraint': 'code cannot be reserved' })
        })
        .strict(),
      { compact: true }
    )

    expect(rendered).toBe('{ name: string, count: number, values: string[], code: string }')
  })

  it('renders referenced definitions once without runtime constraints', () => {
    const style = z.object({name:z.string().min(1)}).meta({id:'TextStyle'})
    const rendered=renderToolInputSchemaForPrompt(z.object({title:style,body:style}),{compact:true})
    expect(rendered).not.toMatch(/constraint=|minLength/)
    expect(rendered.match(/type TextStyle =/g)).toHaveLength(1)
  })
})
