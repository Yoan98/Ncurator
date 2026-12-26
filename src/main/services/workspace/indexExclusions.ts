import path from 'node:path'
import type { WorkspaceSource } from '../../../shared/types'

export function containsPath(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}

export function indexExclusions(roots: WorkspaceSource[], paths: string[]) {
  const byRoot = new Map<string, string[]>()
  for (const input of paths) {
    if (!input.trim() || !path.isAbsolute(input.trim()) || input.includes('\0'))
      throw new Error('请输入完整路径')
    const absolute = path.resolve(input.trim())
    const owner = roots.find((root) => containsPath(root.root_path, absolute))
    if (!owner) throw new Error('路径须在工作地址内')
    const saved = byRoot.get(owner.id) ?? []
    if (saved.some((parent) => containsPath(parent, absolute))) continue
    byRoot.set(owner.id, [...saved.filter((item) => !containsPath(absolute, item)), absolute])
  }
  return byRoot
}
