export type TextFileReadOutput = {
  content: string
  startLine: number
  endLine: number
  totalLines: number
  nextStartLine?: number
  outputLimit?: number
}

export type TextFileEditOutput = Record<string, never>
