import fs from 'node:fs'
import path from 'node:path'

export const stripSourceMapReferences = (root) => {
  const textExtensions = new Set(['.js', '.cjs', '.mjs', '.css'])
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        walk(entryPath)
        continue
      }
      if (!entry.isFile() || !textExtensions.has(path.extname(entry.name).toLowerCase())) continue
      const source = fs.readFileSync(entryPath, 'utf8')
      const stripped = source
        // Some loaders construct the directive inside a JS string. Removing the
        // rest of that line would truncate executable code in minified modules.
        .replace(/(?:^|(?<=[;})]))[ \t]*\/\/[#@]\s*sourceMappingURL\s*=.*$/gmu, '')
        .replace(/\/\*[#@]\s*sourceMappingURL\s*=.*?\*\//gsu, '')
        .replace(/(["'\x60](?:\\[rn])*)\/\/(?=[#@]\s*sourceMappingURL\s*=)/gu, '$1/\\/')
      if (stripped !== source) fs.writeFileSync(entryPath, stripped, 'utf8')
    }
  }
  walk(root)
}
