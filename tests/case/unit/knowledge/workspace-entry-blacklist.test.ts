import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  isHiddenWorkspacePath,
  WorkspaceEntryFilter
} from '../../../../src/main/services/workspace/workspaceEntryBlacklist'

describe('workspace entry blacklist', () => {
  let root = ''

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-entry-blacklist-'))
  })

  afterEach(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true })
  })

  it('ignores any hidden path segment without treating lookalike names as hidden', () => {
    expect(isHiddenWorkspacePath('.env')).toBe(true)
    expect(isHiddenWorkspacePath('工作/.drafts/隐藏.md')).toBe(true)
    expect(isHiddenWorkspacePath('.git/config')).toBe(true)
    expect(isHiddenWorkspacePath('node_modules_backup/guide.md')).toBe(false)
    expect(isHiddenWorkspacePath('coverage.txt')).toBe(false)
    expect(isHiddenWorkspacePath('工作/普通.md')).toBe(false)
  })

  it('matches blacklisted directory names exactly and skips their whole subtree', async () => {
    const filter = new WorkspaceEntryFilter(root)
    for (const directory of [
      'node_modules',
      'bower_components',
      '__pycache__',
      '__pypackages__',
      'venv',
      'coverage',
      'htmlcov',
      'playwright-report',
      '__MACOSX'
    ]) {
      await fs.mkdir(path.join(root, directory), { recursive: true })
      await fs.writeFile(path.join(root, directory, 'sample.md'), 'noise')
      expect(await filter.isIgnored(directory, 'directory')).toBe(true)
      expect(await filter.isIgnored(path.join(directory, 'sample.md'), 'file')).toBe(true)
    }
    // Lookalikes, ordinary build and delivery directories stay visible.
    for (const directory of [
      'node_modules_backup',
      'python-env',
      'ordinary-env',
      'build',
      'dist',
      'out',
      'target',
      'vendor',
      'bin',
      'obj'
    ]) {
      await fs.mkdir(path.join(root, directory), { recursive: true })
      await fs.writeFile(path.join(root, directory, 'sample.md'), 'content')
      expect(await filter.isIgnored(directory, 'directory')).toBe(false)
      expect(await filter.isIgnored(path.join(directory, 'sample.md'), 'file')).toBe(false)
    }
    // Nested blacklisted directories are skipped too.
    await fs.mkdir(path.join(root, 'visible', 'deep', 'node_modules'), { recursive: true })
    expect(await filter.isIgnored('visible/deep/node_modules', 'directory')).toBe(true)
    expect(await filter.isIgnored('visible/deep/node_modules/a.md', 'file')).toBe(true)
    expect(await filter.isIgnored('visible/deep/leaf.txt', 'file')).toBe(false)
  })

  it('treats a directory holding pyvenv.cfg as a virtual environment and rechecks after removal', async () => {
    const filter = new WorkspaceEntryFilter(root)
    await fs.mkdir(path.join(root, 'python-env'), { recursive: true })
    await fs.writeFile(path.join(root, 'python-env', 'pyvenv.cfg'), 'home = python\n')
    await fs.writeFile(path.join(root, 'python-env', 'guide.md'), 'content')
    expect(await filter.isIgnored('python-env', 'directory')).toBe(true)
    expect(await filter.isIgnored('python-env/guide.md', 'file')).toBe(true)

    // A directory merely named pyvenv.cfg is not a marker file.
    await fs.mkdir(path.join(root, 'ordinary-env', 'pyvenv.cfg'), { recursive: true })
    expect(await filter.isIgnored('ordinary-env', 'directory')).toBe(false)

    const recheck = new WorkspaceEntryFilter(root)
    await fs.rm(path.join(root, 'python-env', 'pyvenv.cfg'))
    expect(await recheck.isIgnored('python-env', 'directory')).toBe(false)
    expect(await recheck.isIgnored('python-env/guide.md', 'file')).toBe(false)
  })

  it('ignores a hidden or blacklisted workspace root and files outside the root', async () => {
    const hiddenRoot = path.join(root, '.hidden-root')
    await fs.mkdir(hiddenRoot, { recursive: true })
    expect(await new WorkspaceEntryFilter(hiddenRoot).isIgnored('', 'directory')).toBe(true)

    const nodeModulesRoot = path.join(root, 'node_modules')
    await fs.mkdir(nodeModulesRoot, { recursive: true })
    expect(await new WorkspaceEntryFilter(nodeModulesRoot).isIgnored('guide.md', 'file')).toBe(true)

    await fs.mkdir(path.join(root, 'inner'), { recursive: true })
    const filter = new WorkspaceEntryFilter(path.join(root, 'inner'))
    expect(await filter.isFileIgnored(path.join(root, 'outside.md'))).toBe(false)
  })
})
