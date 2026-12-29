import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Use the same checked declarations for local and candidate runs. No separate mapping file.
export function casesForRequirements(ids) {
  const requested = new Set(ids)
  const script = fileURLToPath(new URL('./validate-test-architecture.mjs', import.meta.url))
  const links = execFileSync(process.execPath, [script, '--links'], { encoding: 'utf8' })
  const cases = new Set()
  const missing = new Set(requested)
  const explicit = []
  for (const line of links.split(/\r?\n/u)) {
    const [id, owner, flag] = line.split(' ')
    if (!requested.has(owner)) continue
    if (flag === '--case') explicit.push(id)
    cases.add(id)
    missing.delete(owner)
  }
  if (missing.size) throw new Error('未知或没有用例的需求 ' + [...missing].join(', '))
  if (explicit.length)
    throw new Error(
      '以下场景须明确选取 ' +
        explicit.join(', ') +
        '。核对范围后逐项传入 --case ' +
        [...cases].sort().join(' --case ')
    )
  return [...cases].sort()
}
