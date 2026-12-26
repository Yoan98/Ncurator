import fs from 'node:fs/promises'
import path from 'node:path'
import { Document, Packer, Paragraph } from 'docx'
import { createWorkbook, addWorksheet } from '@office-kit/xlsx/workbook'
import { workbookToBytes } from '@office-kit/xlsx/io'
import { addBlankSlide, createPresentation, savePresentation } from '@office-kit/pptx'
import type { WorkspaceTreeEntry } from '../../../shared/types'
import { isSupportedLocalFilePath } from '../ingestion/loader'

const assertInsideRoot = (rootPath: string, targetPath: string): void => {
  const relative = path.relative(rootPath, targetPath)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('文件操作必须在当前工作目录内')
  }
}

const normalizeFileName = (value: string): string => {
  const name = value.trim()
  if (!name || name.startsWith('.') || name.endsWith('.')) {
    throw new Error('请输入有效文件名，不能以点开头或结尾')
  }
  if (
    /[<>:"/\\|?*]/u.test(name) ||
    [...name].some((character) => character.charCodeAt(0) < 32) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name)
  ) {
    throw new Error('文件名包含不允许使用的字符或名称')
  }
  return name
}

const createBlankFileBytes = async (extension: string): Promise<Uint8Array> => {
  if (extension === '.docx') {
    return Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('')] }] }))
  }
  if (extension === '.xlsx') {
    const workbook = createWorkbook()
    addWorksheet(workbook, 'Sheet1')
    return workbookToBytes(workbook)
  }
  if (extension === '.pptx') {
    const presentation = createPresentation()
    addBlankSlide(presentation)
    return savePresentation(presentation)
  }
  return new Uint8Array()
}

export class WorkspaceFileService {
  private async describeFile(
    workspaceId: string,
    rootPath: string,
    absolutePath: string
  ): Promise<WorkspaceTreeEntry> {
    const root = await fs.realpath(rootPath)
    const relativePath = path.relative(root, absolutePath).replace(/\\/g, '/')
    const parentPath = path.posix.dirname(relativePath)
    return {
      id: `${workspaceId}:file:${relativePath}`,
      workspace_id: workspaceId,
      parent_id: parentPath === '.' ? undefined : `${workspaceId}:directory:${parentPath}`,
      kind: 'file',
      name: path.basename(absolutePath),
      relative_path: relativePath,
      absolute_path: absolutePath,
      file_ext: path.extname(absolutePath).slice(1).toLowerCase() || undefined,
      supported_for_index: isSupportedLocalFilePath(absolutePath),
      size: (await fs.stat(absolutePath)).size
    }
  }

  private async resolveFile(rootPath: string, relativePath: string): Promise<string> {
    const root = await fs.realpath(rootPath)
    const requestedPath = path.resolve(root, relativePath.replace(/\\/g, '/'))
    assertInsideRoot(root, requestedPath)
    const filePath = await fs.realpath(requestedPath)
    assertInsideRoot(root, filePath)
    if (!(await fs.lstat(requestedPath)).isFile()) throw new Error('只能操作普通文件')
    return filePath
  }

  private async resolveDirectory(rootPath: string, relativePath: string): Promise<string> {
    const root = await fs.realpath(rootPath)
    if (!(await fs.stat(root)).isDirectory()) throw new Error('当前文件地址不是目录')
    const target = path.resolve(root, relativePath.replace(/\\/g, '/'))
    assertInsideRoot(root, target)
    const directory = await fs.realpath(target)
    assertInsideRoot(root, directory)
    if (!(await fs.stat(directory)).isDirectory()) throw new Error('新建位置不是目录')
    return directory
  }

  async createFile(input: {
    workspaceId: string
    rootPath: string
    parentRelativePath: string
    fileName: string
  }): Promise<WorkspaceTreeEntry> {
    const fileName = normalizeFileName(input.fileName)
    const directory = await this.resolveDirectory(input.rootPath, input.parentRelativePath)
    const absolutePath = path.join(directory, fileName)
    const bytes = await createBlankFileBytes(path.extname(fileName).toLowerCase())
    try {
      await fs.writeFile(absolutePath, bytes, { flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error('同名文件或文件夹已存在，请修改名称')
      }
      throw error
    }
    return this.describeFile(input.workspaceId, input.rootPath, absolutePath)
  }

  async renameFile(input: {
    workspaceId: string
    rootPath: string
    relativePath: string
    fileName: string
  }): Promise<WorkspaceTreeEntry> {
    const fileName = normalizeFileName(input.fileName)
    const source = await this.resolveFile(input.rootPath, input.relativePath)
    if (path.extname(fileName) !== path.extname(source)) throw new Error('重命名需保留原文件后缀')
    const destination = path.join(path.dirname(source), fileName)
    if (source === destination) return this.describeFile(input.workspaceId, input.rootPath, source)
    try {
      // Link is exclusive: a concurrently created destination can never be overwritten.
      await fs.link(source, destination)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const sameCaseOnlyPath =
        path.basename(source).toLowerCase() === fileName.toLowerCase() &&
        (await fs.realpath(destination)) === source
      if (!sameCaseOnlyPath) throw new Error('同名文件或文件夹已存在，请修改名称')
      await fs.rename(source, destination)
      return this.describeFile(input.workspaceId, input.rootPath, destination)
    }
    try {
      await fs.unlink(source)
    } catch (error) {
      await fs.unlink(destination)
      throw error
    }
    return this.describeFile(input.workspaceId, input.rootPath, destination)
  }

  async trashFile(
    input: { rootPath: string; relativePath: string },
    moveToTrash: (filePath: string) => Promise<void>
  ): Promise<void> {
    const root = await fs.realpath(input.rootPath)
    if (!input.relativePath || path.isAbsolute(input.relativePath))
      throw new Error('无效的删除路径')
    const target = path.resolve(root, input.relativePath.replace(/\\/g, '/'))
    assertInsideRoot(root, target)
    if (!path.relative(root, target)) throw new Error('不能删除工作地址')
    const stat = await fs.lstat(target)
    if (!stat.isFile() && !stat.isDirectory()) throw new Error('只能删除普通文件或文件夹')
    const actual = await fs.realpath(target)
    assertInsideRoot(root, actual)
    if (path.relative(actual, target)) throw new Error('不能通过链接删除文件')
    await moveToTrash(target)
  }
}
