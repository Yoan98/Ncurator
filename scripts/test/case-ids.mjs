import path from 'node:path'

export const stringConstants = (source) =>
  new Map(
    [...source.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*['"]([^'"]+)['"]/gu)].map((match) => [
      match[1],
      match[2]
    ])
  )

export const resolveString = (raw, constants) => {
  const value = raw.trim()
  const quoted = value.match(/^['"]([^'"]+)['"]$/u)
  return quoted?.[1] || constants.get(value) || null
}

export const readTestCaseIds = (filePath, source, constants = stringConstants(source)) => {
  const explicit = [...source.matchAll(/\bcaseId\s*:\s*([^,\n}]+)/gu)]
    .map((match) => resolveString(match[1], constants))
    .filter(Boolean)
  if (explicit.length > 0) return [...new Set(explicit)]
  return [path.basename(filePath).replace(/\.e2e\.test\.ts$|\.test\.ts$/u, '')]
}
