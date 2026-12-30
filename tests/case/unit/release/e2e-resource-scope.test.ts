import fs from 'node:fs/promises'
import path from 'node:path'
import { prepareWorkspace, WORKSPACE_FIXTURE } from '../../../harness/core/workspace'
import { workspaceSources } from '../../../harness/core/workspaceSources'
import {
  copyE2EWorkspaceFixture,
  createEmptyE2EWorkspace
} from '../../../harness/e2e/workspaceFixture'
import { describe, expect, it } from 'vitest'
import {
  E2EResourceScope,
  registerE2EResource,
  runWithE2EResourceScope
} from '../../../harness/e2e/resourceScope'

describe('E2EResourceScope', () => {
  it('gives Backend and Workbench separate copies of the same verified workspace', async () => {
    const scope = new E2EResourceScope([WORKSPACE_FIXTURE])
    const paths: string[] = []
    try {
      await runWithE2EResourceScope(scope, async () => {
        const { rootPath: backend } = await createEmptyE2EWorkspace('backend', 'workbench')
        const { rootPath: ui } = await copyE2EWorkspaceFixture('ui', 'workbench')
        paths.push(backend, ui)
        const files = await prepareWorkspace(backend, scope.fixtures)
        const names = files.map((file) => path.relative(backend, file.workspacePath))
        for (const sample of workspaceSources) expect(names).toContain(path.normalize(sample.path))
        const copy = (await fs.readdir(ui, { withFileTypes: true, recursive: true }))
          .filter((file) => file.isFile())
          .map((file) => path.relative(ui, path.join(file.parentPath, file.name)))
        expect(copy.sort()).toEqual(names.sort())
        const order = path.join('出库管理', '出库.xlsx')
        const source = await fs.readFile(path.join(WORKSPACE_FIXTURE, order))
        await fs.writeFile(path.join(backend, order), 'changed')
        expect((await fs.readFile(path.join(ui, order))).equals(source)).toBe(true)
        expect((await fs.readFile(path.join(WORKSPACE_FIXTURE, order))).equals(source)).toBe(true)
      })
    } finally {
      expect(await scope.dispose('after-app-close')).toEqual([])
    }
    for (const root of paths) await expect(fs.stat(root)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('isolates Settings trees, empty directories and skill packages from ordinary files', async () => {
    for (const [fixtures, names] of [
      [['tests/fixtures/settings/workspace-set-root-path'], ['parent']],
      [[WORKSPACE_FIXTURE + '/采购/quote.xlsx'], ['采购']],
      [['tests/fixtures/skills/weekly-report'], []],
      [[], []]
    ] as const) {
      const scope = new E2EResourceScope(fixtures)
      try {
        await runWithE2EResourceScope(scope, async () => {
          const { rootPath } = await copyE2EWorkspaceFixture('isolated', 'settings')
          expect(await fs.readdir(rootPath)).toEqual(names)
        })
      } finally {
        expect(await scope.dispose('after-app-close')).toEqual([])
      }
    }
  })

  it('disposes each phase once in reverse registration order', async () => {
    const order: string[] = []
    const scope = new E2EResourceScope()
    await runWithE2EResourceScope(scope, async () => {
      registerE2EResource({
        name: 'workspace-a',
        phase: 'after-app-close',
        dispose: async () => void order.push('workspace-a')
      })
      registerE2EResource({
        name: 'server',
        phase: 'before-app-close',
        dispose: async () => void order.push('server')
      })
      registerE2EResource({
        name: 'workspace-b',
        phase: 'after-app-close',
        dispose: async () => void order.push('workspace-b')
      })
    })

    await expect(scope.dispose('before-app-close')).resolves.toEqual([])
    await expect(scope.dispose('after-app-close')).resolves.toEqual([])
    await expect(scope.dispose('after-app-close')).resolves.toEqual([])
    expect(order).toEqual(['server', 'workspace-b', 'workspace-a'])
  })

  it('collects disposal errors without skipping other resources', async () => {
    const scope = new E2EResourceScope()
    let disposed = false
    scope.register({
      name: 'remaining',
      phase: 'after-app-close',
      dispose: async () => {
        disposed = true
      }
    })
    scope.register({
      name: 'broken',
      phase: 'after-app-close',
      dispose: async () => {
        throw new Error('locked')
      }
    })

    const errors = await scope.dispose('after-app-close')

    expect(disposed).toBe(true)
    expect(errors).toHaveLength(1)
    expect(errors[0]?.name).toBe('broken')
    expect(errors[0]?.error.message).toBe('locked')
  })
})
