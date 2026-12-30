import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import JSZip from 'jszip'
import { WorkspaceFileService } from '../../../../../src/main/services/workspace/WorkspaceFileService'
import { WorkspaceSourceService } from '../../../../../src/main/services/workspace/WorkspaceSourceService'

describe('workspace root containment and file operations', () => {
  it('classifies candidate roots and keeps file create, rename and trash inside the workspace', async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), 'workspace-root-parent-'))
    const sibling = await mkdtemp(path.join(os.tmpdir(), 'workspace-root-sibling-'))
    const child = path.join(parent, 'docs')
    await mkdir(child, { recursive: true })
    try {
      const sourceService = new WorkspaceSourceService()
      const parentReal = await realpath(parent)
      const nested = await sourceService.classifyCandidateRoot(child, [parent])
      const exists = await sourceService.classifyCandidateRoot(parentReal, [parent])
      const contains = await sourceService.classifyCandidateRoot(parent, [child])
      const independent = await sourceService.classifyCandidateRoot(sibling, [parent])

      expect(nested.nestedUnderExisting).toBe(true)
      expect(nested.sameAsExisting).toBe(false)
      expect(nested.containedExistingRootPaths).toHaveLength(0)
      expect(nested.nestedUnderExistingRootPaths).toContain(parentReal)
      expect(exists.sameAsExisting).toBe(true)
      expect(exists.nestedUnderExisting).toBe(false)
      expect(contains.nestedUnderExisting).toBe(false)
      expect(contains.containedExistingRootPaths).toHaveLength(1)
      expect(independent.nestedUnderExisting).toBe(false)
      expect(independent.containedExistingRootPaths).toHaveLength(0)
      expect(independent.sameAsExisting).toBe(false)

      const files = new WorkspaceFileService()
      const fileInput = {
        workspaceId: 'file-contract',
        rootPath: parent,
        parentRelativePath: 'docs'
      }
      const docx = await files.createFile({ ...fileInput, fileName: '空白文档.docx' })
      const xlsx = await files.createFile({ ...fileInput, fileName: '空白工作簿.xlsx' })
      const pptx = await files.createFile({ ...fileInput, fileName: '空白演示.pptx' })
      const other = await files.createFile({ ...fileInput, fileName: '自定义.md' })
      const beforeBytes = await readFile(docx.absolute_path)
      const docxZip = await JSZip.loadAsync(beforeBytes)
      const xlsxZip = await JSZip.loadAsync(await readFile(xlsx.absolute_path))
      const pptxZip = await JSZip.loadAsync(await readFile(pptx.absolute_path))
      const workbookXml = await xlsxZip.file('xl/workbook.xml')?.async('string')
      expect(Boolean(docxZip.file('word/document.xml'))).toBe(true)
      expect(workbookXml?.includes('name="Sheet1"')).toBe(true)
      expect(
        Object.keys(pptxZip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/u.test(name))
      ).toHaveLength(1)
      expect((await readFile(other.absolute_path)).length).toBe(0)
      expect(docx.relative_path).toBe('docs/空白文档.docx')

      const duplicate = await files
        .createFile({ ...fileInput, fileName: docx.name })
        .then(
          () => false,
          () => true
        )
      expect(duplicate).toBe(true)
      expect(beforeBytes.equals(await readFile(docx.absolute_path))).toBe(true)

      const concurrent = await Promise.allSettled([
        files.createFile({ ...fileInput, fileName: '并发.txt' }),
        files.createFile({ ...fileInput, fileName: '并发.txt' })
      ])
      expect(concurrent.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      expect(concurrent.filter((result) => result.status === 'rejected')).toHaveLength(1)

      const invalidNames = await Promise.all(
        ['../逃逸.txt', 'bad:name.txt', '.hidden.txt', 'CON.txt'].map((fileName) =>
          files.createFile({ ...fileInput, fileName }).then(
            () => false,
            () => true
          )
        )
      )
      expect(invalidNames.every(Boolean)).toBe(true)

      const outside = await files
        .createFile({ ...fileInput, parentRelativePath: sibling, fileName: 'outside.txt' })
        .then(
          () => false,
          () => true
        )
      await symlink(
        sibling,
        path.join(parent, 'escape'),
        process.platform === 'win32' ? 'junction' : 'dir'
      )
      const symlinkEscape = await files
        .createFile({ ...fileInput, parentRelativePath: 'escape', fileName: 'outside.txt' })
        .then(
          () => false,
          () => true
        )
      expect(outside && symlinkEscape).toBe(true)

      let trashCalls = 0
      const trashed: string[] = []
      await files.trashFile({ rootPath: parent, relativePath: 'docs' }, async (target) => {
        trashed.push(target)
      })
      expect(trashed).toEqual([path.join(await realpath(parent), 'docs')])

      const protectedTargets = await Promise.all(
        ['.', 'escape', '../'].map((relativePath) =>
          files
            .trashFile({ rootPath: parent, relativePath }, async (target) => {
              trashed.push(target)
            })
            .then(
              () => false,
              () => true
            )
        )
      )
      expect(protectedTargets.every(Boolean)).toBe(true)
      const trashFailed = await files
        .trashFile({ rootPath: parent, relativePath: docx.relative_path }, async () => {
          trashCalls += 1
          throw new Error('回收站不可用')
        })
        .then(
          () => false,
          () => true
        )
      expect(trashFailed && trashCalls === 1).toBe(true)
      expect(beforeBytes.equals(await readFile(docx.absolute_path))).toBe(true)

      const renameSource = await files.createFile({ ...fileInput, fileName: '原名称.txt' })
      await writeFile(renameSource.absolute_path, '保留内容与格式\r\n')
      const renameInput = {
        workspaceId: fileInput.workspaceId,
        rootPath: parent,
        relativePath: renameSource.relative_path
      }
      const renameFailures = await Promise.all(
        ['并发.txt', '../escape.txt', 'bad:name.txt', 'CON.txt', '更换后缀.md'].map((fileName) =>
          files.renameFile({ ...renameInput, fileName }).then(
            () => false,
            () => true
          )
        )
      )
      expect(renameFailures.every(Boolean)).toBe(true)
      expect((await readFile(renameSource.absolute_path, 'utf8')) === '保留内容与格式\r\n').toBe(true)

      const renamed = await files.renameFile({ ...renameInput, fileName: '重命名.txt' })
      expect(renamed.name).toBe('重命名.txt')
      expect(renamed.relative_path).toBe('docs/重命名.txt')
      expect((await readFile(renamed.absolute_path, 'utf8')) === '保留内容与格式\r\n').toBe(true)
      expect(
        await stat(renameSource.absolute_path).then(
          () => true,
          () => false
        )
      ).toBe(false)

      const renameOutside = await files
        .renameFile({
          ...renameInput,
          relativePath: path.join(sibling, 'outside.txt'),
          fileName: 'renamed.txt'
        })
        .then(
          () => false,
          () => true
        )
      expect(renameOutside).toBe(true)

      const renameDirectory = await files
        .renameFile({
          ...renameInput,
          relativePath: 'docs',
          fileName: 'folder'
        })
        .then(
          () => false,
          () => true
        )
      expect(renameDirectory).toBe(true)

      const renameSymlinkEscape = await files
        .renameFile({
          ...renameInput,
          relativePath: 'escape/outside.txt',
          fileName: 'renamed.txt'
        })
        .then(
          () => false,
          () => true
        )
      expect(renameSymlinkEscape).toBe(true)

      const competingSource = await files.createFile({
        ...fileInput,
        fileName: '并发重命名.txt'
      })
      const competingRenames = await Promise.allSettled(
        [1, 2].map(() =>
          files.renameFile({
            ...renameInput,
            relativePath: competingSource.relative_path,
            fileName: '并发目标.txt'
          })
        )
      )
      expect(competingRenames.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    } finally {
      await rm(parent, { recursive: true, force: true })
      await rm(sibling, { recursive: true, force: true })
    }
  })
})
