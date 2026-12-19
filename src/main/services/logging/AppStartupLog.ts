import path from 'node:path'
import { release } from 'node:os'
import { appendDiagnosticLine } from './appendDiagnosticLine'

// Only the first diagnostic line belongs in the shareable startup log.
function sanitizeStartupMessage(message: string): string {
  return message
    .split(/[\r\n]/, 1)[0]
    .replace(/(?:https?|ncurator|file):\/\/\S+/gi, '<url>')
    .replace(
      /(?:api[_ -]?key|authorization|bearer|token|password|secret|cookie)\b["']?\s*[:= ]+.*/gi,
      '<redacted>'
    )
    .replace(/(?:[A-Za-z]:[\\/]|\\\\|\/)[^'"\r\n]*/g, '<path>')
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]+/g, '<email>')
    .replace(/\b(?:sk-[\w-]+|[\w-]{40,})\b/g, '<redacted>')
    .slice(0, 400)
    .trim()
}

export class AppStartupLog {
  readonly filePath: string
  private readonly startedAt = performance.now()

  constructor(userData: string, version: string) {
    this.filePath = path.join(userData, 'logs', 'startup.log')
    this.write(`start version=${version} os=${process.platform}-${release()} arch=${process.arch}`)
  }

  failure(stage: string, error: Error): string {
    const code =
      'code' in error && typeof error.code === 'string' && /^[A-Z][A-Z_0-9]{1,48}$/.test(error.code)
        ? error.code
        : ''
    const detail = sanitizeStartupMessage(error.message)
    this.write(`failure stage=${stage} ${code} ${detail}`)
    return code && !detail.includes(code) ? `${code} ${detail}` : detail
  }

  write(event: string): void {
    const elapsed = Math.round(performance.now() - this.startedAt)
    const line = `${new Date().toISOString()} pid=${process.pid} +${elapsed}ms ${event}\n`
    appendDiagnosticLine(this.filePath, line)
  }
}
