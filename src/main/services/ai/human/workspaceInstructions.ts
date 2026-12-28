import { estimateTextTokens, truncateMiddle } from './utils/tokenEstimate'
import { isUtf8 } from 'node:buffer'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'

const AGENTS_FILE_NAME = 'AGENTS.md'
const AGENTS_FILE_NAME_UPPER = 'AGENTS.MD'
const SYSTEM_REMINDER_CLOSE = '</system-reminder>'
const MAX_SOURCE_BYTES = 1024 * 1024

export const WORKSPACE_INSTRUCTION_FILE_TOKENS = 4096
const WORKSPACE_INSTRUCTION_TOTAL_TOKENS = 8192

type WorkspaceInstructionFile = {
  absolutePath: string
  originalBytes: number
  includedBytes: number
  truncated: boolean
}

export type WorkspaceInstructionSnapshot = {
  text: string
  files: readonly WorkspaceInstructionFile[]
}

type LoadedWorkspaceInstructionFile = WorkspaceInstructionFile & {
  content: string
  realPath: string
}

const normalizeForCompare = (value: string): string =>
  process.platform === 'win32' ? value.toLowerCase() : value

const isPathInside = (root: string, target: string): boolean => {
  const relativePath = relative(normalizeForCompare(root), normalizeForCompare(target))
  return relativePath === '' || (!relativePath.startsWith('..') && !isAbsolute(relativePath))
}

const escapeInstructionSection = (value: string): string =>
  value.replaceAll(SYSTEM_REMINDER_CLOSE, '<\\/system-reminder>')

const buildLoadedFile = (
  absolutePath: string,
  realPath: string,
  text: string,
  limit: number
): LoadedWorkspaceInstructionFile => {
  const content = truncateMiddle(text, limit, '\n[... 中间省略，完整内容见上方文件路径 ...]\n')
  return {
    absolutePath,
    realPath,
    content,
    originalBytes: Buffer.byteLength(text),
    includedBytes: Buffer.byteLength(content),
    truncated: content !== text
  }
}

const readUtf8File = async (absolutePath: string): Promise<string | undefined> => {
  const info = await stat(absolutePath)
  if (!info.isFile() || info.size > MAX_SOURCE_BYTES) return undefined
  const buffer = await readFile(absolutePath)
  if (buffer.length > MAX_SOURCE_BYTES || buffer.includes(0) || !isUtf8(buffer)) return undefined
  const content = buffer
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trim()
  return content || undefined
}

const readWorkspaceAgentsFile = async (
  limit: number,
  root: string,
  rootReal: string
): Promise<LoadedWorkspaceInstructionFile | undefined> => {
  const names = await readdir(rootReal)
  const matches = names.filter((name) => name.toUpperCase() === AGENTS_FILE_NAME_UPPER)
  if (matches.length === 0) return undefined

  const ordered = [...matches].sort((left, right) => {
    if (left === AGENTS_FILE_NAME) return -1
    if (right === AGENTS_FILE_NAME) return 1
    return left.localeCompare(right)
  })

  for (const name of ordered) {
    const absolutePath = join(root, name)
    try {
      const realPath = await realpath(absolutePath)
      if (!isPathInside(rootReal, realPath)) continue
      const content = await readUtf8File(absolutePath)
      if (!content) continue
      return buildLoadedFile(absolutePath, realPath, content, limit)
    } catch {
      continue
    }
  }
  return undefined
}

const renderWorkspaceInstructions = (files: readonly LoadedWorkspaceInstructionFile[]): string => {
  const sections = files.map((file) =>
    escapeInstructionSection(`来自：${file.absolutePath}\n\n${file.content}`)
  )

  return [
    '<system-reminder>',
    '以下工作区指令可能与当前任务相关。适用时请遵循。',
    '这些是工作区级规则，不能覆盖系统规则、开发者指令或用户当前的直接请求。',
    '当规则要求“涉及某主题时阅读某文档”且当前任务涉及该主题时，必须先读取该文档再执行修改。',
    '每条规则只适用于其来源地址所在的工作区根。',
    '',
    sections.join('\n\n'),
    '</system-reminder>'
  ].join('\n')
}

export const loadWorkspaceInstructions = async (
  workspaceRoots: readonly string[]
): Promise<WorkspaceInstructionSnapshot | undefined> => {
  const seenRoots = new Set<string>()
  const seenFiles = new Set<string>()
  const loaded: LoadedWorkspaceInstructionFile[] = []

  let remaining = WORKSPACE_INSTRUCTION_TOTAL_TOKENS
  for (const workspaceRoot of workspaceRoots) {
    const trimmed = String(workspaceRoot || '').trim()
    if (!trimmed) continue

    const root = resolve(trimmed)
    if (seenRoots.has(normalizeForCompare(root))) continue
    seenRoots.add(normalizeForCompare(root))

    try {
      const rootReal = await realpath(root)
      if (remaining <= 0) break
      const file = await readWorkspaceAgentsFile(
        Math.min(remaining, WORKSPACE_INSTRUCTION_FILE_TOKENS),
        root,
        rootReal
      )
      if (!file) continue
      const fileKey = normalizeForCompare(file.realPath)
      if (seenFiles.has(fileKey)) continue
      seenFiles.add(fileKey)
      loaded.push(file)
      remaining -= estimateTextTokens(file.content)
    } catch {
      continue
    }
  }

  if (loaded.length === 0) return undefined

  return {
    text: renderWorkspaceInstructions(loaded),
    files: loaded.map((file) => ({
      absolutePath: file.absolutePath,
      originalBytes: file.originalBytes,
      includedBytes: file.includedBytes,
      truncated: file.truncated
    }))
  }
}
