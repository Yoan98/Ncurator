import fs from 'node:fs'
import path from 'node:path'

const MAX_BYTES = 256 * 1024

export function appendDiagnosticLine(filePath: string, line: string, maxBytes = MAX_BYTES): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.appendFileSync(filePath, line)
    const size = fs.statSync(filePath).size
    if (size <= maxBytes) return
    const fd = fs.openSync(filePath, 'r')
    try {
      const buffer = Buffer.alloc(maxBytes / 2)
      const n = fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length)
      const tail = buffer.subarray(0, n)
      fs.writeFileSync(filePath, tail.subarray(tail.indexOf(10) + 1))
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    // A locked or unwritable log directory must not affect application behavior.
  }
}
