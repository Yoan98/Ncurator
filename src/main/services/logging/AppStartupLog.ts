import fs from 'node:fs'
import path from 'node:path'
import { release } from 'node:os'

const MAX_BYTES = 256 * 1024

/** Only pass lifecycle labels, numeric IDs and system status codes. */
export class AppStartupLog {
  private readonly filePath: string
  private readonly startedAt = performance.now()

  constructor(userData: string, version: string) {
    this.filePath = path.join(userData, 'logs', 'startup.log')
    this.write(`start version=${version} os=${process.platform}-${release()} arch=${process.arch}`)
  }

  write(event: string): void {
    const elapsed = Math.round(performance.now() - this.startedAt)
    const line = `${new Date().toISOString()} pid=${process.pid} +${elapsed}ms ${event}\n`
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      fs.appendFileSync(this.filePath, line)
      const size = fs.statSync(this.filePath).size
      if (size <= MAX_BYTES) return
      const fd = fs.openSync(this.filePath, 'r')
      try {
        const buffer = Buffer.alloc(MAX_BYTES / 2)
        const n = fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length)
        const tail = buffer.subarray(0, n)
        fs.writeFileSync(this.filePath, tail.subarray(tail.indexOf(10) + 1))
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      // A locked or unwritable log directory must not prevent startup or shutdown.
    }
  }
}
