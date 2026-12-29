import { readTestCaseIds } from '../../../../scripts/test/case-ids.mjs'
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  hasRegressionSelectionArgs,
  readRegressionSelection,
  RELEASE_CACHE_CASES,
  validateReleaseArgs
} from '../../../../scripts/release/regression.mjs'
import {
  SERIAL_PACKAGE_ACCOUNT_CASES,
  mergeE2ETestResults,
  passedPackageTest,
  runE2EGates
} from '../../../../scripts/test/e2e-results.mjs'
import {
  findTestFiles,
  includeReleaseGateSelection,
  partitionBackendTestFiles
} from '../../../../scripts/test/workflow.mjs'

import {
  resolveTestCommit,
  checkTestSources
} from '../../../../scripts/release/shared/test-source.mjs'
import { dependencyKey } from '../../../../scripts/release/workspace.mjs'

const providerMatrixFile = path.resolve(
  'tests/case/e2e/workbench/conversation/provider-matrix/live-preset-provider-smoke.e2e.test.ts'
)

const defaultScope = {
  domain: '',
  suite: '',
  groups: [] as string[],
  excludeGroups: [] as string[],
  caseIds: [] as string[],
  type: 'e2e',
  target: 'source'
}

describe('release regression selection', () => {
  it('expands all cases once and preserves the selected requirements for release review', () => {
    const args = ['--test-only', '--requirement', 'SET-GENERAL-004']
    const selection = readRegressionSelection([...args, ...args.slice(1)])
    expect(selection.workflowArgs).toEqual([
      '--case',
      'partner-cache-cleanup',
      '--case',
      'partner-cache-draft'
    ])
    expect(selection.state.requirements).toEqual(['SET-GENERAL-004'])
    expect(() => readRegressionSelection([...args, '--case', 'other'])).toThrow(/cannot be mixed/)
    expect(() => readRegressionSelection([...args, '--gates-only'])).toThrow(/cannot be mixed/)
  }, 30000)
  it('refuses unknown requirements and keeps computer control opt-in', () => {
    const select = (id: string) => readRegressionSelection(['--test-only', '--requirement', id])
    expect(() => select('WB-UNKNOWN-999')).toThrow(/未知/)
    expect(() => select('WB-BLOCKER-004')).toThrow(/--case computer-use-/)
  }, 30000)

  it('limits alternate commits to test inputs and invalidates matching evidence only', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'regression-'))
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim()
    const change = async (file: string, text: string) => {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true })
      await writeFile(path.join(root, file), text)
      git('add', '.')
      git('commit', '-m', 'fixture')
      return git('rev-parse', 'HEAD')
    }
    try {
      git('init')
      git('config', 'user.email', 'fixture@example.test')
      git('config', 'user.name', 'Fixture')
      const file = 'tests/case/e2e/workbench/first.e2e.test.ts'
      const release = await change(file, 'original')
      const docs = await change('doc/test.md', 'documentation')
      const fixed = await change(file, 'new assertion')
      expect(resolveTestCommit(root, release, 'HEAD')).toBe(fixed)
      const previous = [
        file.replaceAll('/', '\\'),
        'tests/case/e2e/workbench/other.e2e.test.ts'
      ].map((file) => ({ file, status: 'passed', cases: [{ status: 'passed' }] }))
      checkTestSources(root, release, previous, docs)
      expect(previous[0].status).toBe('passed')
      checkTestSources(root, release, previous, fixed)
      expect(previous.map((test) => test.status)).toEqual(['stale', 'passed'])
      const shared = await change('tests/harness/e2e/helper.ts', 'helper')
      const retest = checkTestSources(root, release, previous, shared)
      expect(retest.has(previous[1].file)).toBe(true)
      expect(previous[1].status).toBe('passed')
      const executed = {
        file,
        targetId: 'windows-x64',
        cases: [{ caseId: 'first', runId: 'actual', status: 'passed' }]
      }
      const [result] = mergeE2ETestResults([], [executed], fixed)
      expect(result.cases[0].testCommit).toBe(fixed)
      const [reused] = mergeE2ETestResults([], [{ ...result, reused: true }], shared)
      expect(reused.cases[0].testCommit).toBe(fixed)
      const product = await change('src/main/index.ts', 'product')
      expect(() => resolveTestCommit(root, release, product)).toThrow(/rebuild required/)
      expect(() =>
        checkTestSources(root, release, [{ file, cases: [{ testCommit: product }] }])
      ).toThrow(/rebuild required/)
      expect(() => validateReleaseArgs(['--publish-only', '--test-commit', 'HEAD'])).toThrow(
        /--test-only/
      )
      expect(() => validateReleaseArgs(['--test-only', '--test-commit', 'HEAD'])).not.toThrow()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it('keeps a version bump warm but invalidates changes to install inputs', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'release-key-'))
    const key = () => dependencyKey(root, '9.12.2', {})
    try {
      const manifest = path.join(root, 'package.json')
      await writeFile(manifest, JSON.stringify({ version: '1.0.0' }))
      const first = await key()
      await writeFile(manifest, JSON.stringify({ version: '1.0.1' }))
      expect(await key()).toBe(first)
      expect(await dependencyKey(root, '10.0.0', {})).not.toBe(first)
      expect(await dependencyKey(root, '9.12.2', { NODE_ENV: 'production' })).not.toBe(first)
      await writeFile(path.join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9')
      expect(await key()).not.toBe(first)
      await writeFile(
        manifest,
        JSON.stringify({ pnpm: { patchedDependencies: { lib: 'lib.patch' } } })
      )
      const before = await key()
      await writeFile(path.join(root, 'lib.patch'), 'patch')
      expect(await key()).not.toBe(before)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it.each([
    {
      type: 'integration',
      domain: 'ai',
      suite: 'human',
      group: 'live',
      id: 'human-computer-use-wechat-delivery-live'
    },
    {
      type: 'e2e',
      domain: 'workbench',
      suite: 'run',
      group: 'computer-use',
      id: 'computer-use-approval'
    }
  ])(
    'keeps real desktop operations out of batch and partial selections in $domain',
    async ({ type, domain, suite, group, id }) => {
      const scope = { ...defaultScope, type, domain, suite, groups: [group] }
      const file = path.resolve(
        'tests/case',
        type,
        domain,
        suite,
        group,
        ...(type === 'integration' ? ['computer-use'] : []),
        id + (type === 'e2e' ? '.e2e' : '') + '.test.ts'
      )
      expect(await findTestFiles({ ...defaultScope, type })).not.toContain(file)
      expect(await findTestFiles(scope)).not.toContain(file)
      expect(await findTestFiles({ ...scope, caseIds: [id.slice(0, -2)] })).not.toContain(file)
      expect(await findTestFiles({ ...scope, caseIds: [id] })).toEqual([file])
    }
  )

  it('selects only regular office tasks unless a holdout group or exact case is requested', async () => {
    const scope = {
      ...defaultScope,
      type: 'integration',
      domain: 'ai',
      suite: 'human',
      groups: ['live', 'office']
    }
    const holdout = await findTestFiles({ ...scope, groups: [...scope.groups, 'holdout'] })
    expect(holdout.map((file) => path.basename(file))).toEqual([
      'office-filing-live.test.ts',
      'office-training-live.test.ts'
    ])
    expect(await findTestFiles(scope)).toHaveLength(8)
    for (const file of holdout) {
      const id = path.basename(file, '.test.ts')
      expect(await findTestFiles({ ...scope, groups: ['live'] })).not.toContain(file)
      expect(await findTestFiles({ ...scope, caseIds: [id.slice(0, -2)] })).not.toContain(file)
      expect(await findTestFiles({ ...scope, caseIds: [id] })).toEqual([file])
    }
  })
  it('rejects integration evidence for narrowed or E2E selections before execution', () => {
    for (const args of [
      ['--type', 'e2e'],
      ['--type', 'integration', '--exclude-group', 'live', '--domain', 'unit'],
      ['--type', 'integration', '--exclude-group', 'live', '--case', 'docx-diff'],
      ['--type', 'integration', '--exclude-group', 'live', '--runs', '2'],
      ['--type', 'integration']
    ]) {
      expect(() =>
        execFileSync(
          process.execPath,
          ['scripts/test/workflow.mjs', ...args, '--integration-evidence', '/not-read.json'],
          { encoding: 'utf8', stdio: 'pipe' }
        )
      ).toThrow(/Command failed/)
    }
  })
  it('isolates only the exact DOCX performance file from ordinary backend workers', async () => {
    const performanceFile = path.resolve('tests/case/unit/ai/docx-diff.test.ts')
    const ordinaryFile = path.resolve('tests/case/unit/ai/document-engines.test.ts')
    const groups = await partitionBackendTestFiles([ordinaryFile, performanceFile])
    expect(groups.performanceFiles).toEqual([performanceFile])
    expect(groups.nonLiveFiles).toEqual([ordinaryFile])
    expect(groups.liveFiles).toEqual([])
    expect((await partitionBackendTestFiles([ordinaryFile])).performanceFiles).toEqual([])
  })

  it.each([
    { name: 'full workflow', scope: { type: '' } },
    { name: 'source E2E', scope: {} },
    { name: 'package E2E', scope: { target: 'package' } },
    { name: 'Workbench', scope: { domain: 'workbench' } },
    { name: 'conversation suite', scope: { domain: 'workbench', suite: 'conversation' } }
  ])('excludes the provider matrix from $name discovery', async ({ scope }) => {
    const files = await findTestFiles({ ...defaultScope, ...scope })
    expect(files.length).toBeGreaterThan(0)
    expect(files).not.toContain(providerMatrixFile)
  })

  it('requires explicit rationale for gates-only', () => {
    expect(() => readRegressionSelection(['--gates-only'])).toThrow('requires --impact-reason')
    expect(() =>
      readRegressionSelection(['--gates-only', '--impact-reason', 'review', '--case', 'x'])
    ).toThrow('cannot be mixed')
    expect(
      readRegressionSelection(['--gates-only', '--impact-reason', 'review']).workflowArgs
    ).toEqual(RELEASE_CACHE_CASES.flatMap((caseId) => ['--case', caseId]))
  })

  it('keeps opt-in account/model cases out of default package selection and individually runnable', async () => {
    const packageFiles = await findTestFiles({ ...defaultScope, target: 'package' })
    for (const caseId of SERIAL_PACKAGE_ACCOUNT_CASES) {
      expect(packageFiles.some((file) => path.basename(file) === caseId + '.e2e.test.ts')).toBe(false)
      const explicit = await findTestFiles({
        ...defaultScope,
        target: 'package',
        caseIds: [caseId]
      })
      expect(explicit.some((file) => path.basename(file) === caseId + '.e2e.test.ts')).toBe(true)
    }
  })

  it.each([
    ['integration', 'ai', 'human-queued-message-safe-boundary'],
    ['unit', 'unit', 'docx-diff'],
    ['e2e', 'settings', 'workspace-prepare-cancel'],
    ['e2e', 'workbench', 'prefix-cache-retain-live']
  ])('selects only the exact %s case in %s for %s', async (type, domain, id) => {
    const scope = { ...defaultScope, type, domain, caseIds: [id] }
    const files = await findTestFiles(scope)
    const suffix = type === 'e2e' ? '.e2e.test.ts' : '.test.ts'
    expect(files.map((file) => path.basename(file))).toEqual([id + suffix])
    await expect(
      includeReleaseGateSelection({ ...scope, caseIds: [id, 'missing-case'] }, files)
    ).rejects.toThrow('cases match --case missing-case')
  })

  it('rejects a typo mixed with a valid case before adding fixed gates', async () => {
    const selected = {
      ...defaultScope,
      target: 'package',
      caseIds: ['wps-sync-dispatch-on-write-and-revert', 'prefix-cache-retain-liev'],
      gateCaseIds: RELEASE_CACHE_CASES
    }
    const files = await findTestFiles(selected)
    expect(files).toHaveLength(1)
    await expect(includeReleaseGateSelection(selected, files)).rejects.toThrow(
      'no E2E cases match --case prefix-cache-retain-liev'
    )
  })

  it('adds the exact fixed gates even to narrowed package test selections', async () => {
    const selected = {
      ...defaultScope,
      target: 'package',
      domain: 'workbench',
      suite: 'result',
      groups: ['apply'],
      excludeGroups: ['prefix-cache', 'subagent'],
      caseIds: ['wps-sync-dispatch-on-write-and-revert'],
      gateCaseIds: RELEASE_CACHE_CASES
    }
    const result = await includeReleaseGateSelection(selected, await findTestFiles(selected))
    expect(result.input.caseIds).toEqual([...selected.caseIds, ...RELEASE_CACHE_CASES])
    expect(result.testFiles.map((file) => path.basename(file))).toEqual(
      [...RELEASE_CACHE_CASES, ...selected.caseIds].map((id) => id + '.e2e.test.ts')
    )
  })

  it('does not enable the provider matrix through a group filter', async () => {
    expect(
      await findTestFiles({
        ...defaultScope,
        domain: 'workbench',
        suite: 'conversation',
        groups: ['provider-matrix']
      })
    ).toEqual([])
  })

  it.each(['source', 'package'])(
    'enables the provider matrix by exact case for %s',
    async (target) => {
      expect(
        await findTestFiles({
          ...defaultScope,
          target,
          caseIds: ['live-preset-provider-smoke']
        })
      ).toEqual([providerMatrixFile])
      expect(await findTestFiles({ ...defaultScope, target, caseIds: ['live-preset'] })).toEqual([])
    }
  )

  it('keeps other explicitly selected cases alongside the provider matrix', async () => {
    const caseIds = ['live-preset-provider-smoke', 'model-selector-and-provider-error']
    const selection = readRegressionSelection([
      '--test-only',
      '--case',
      caseIds[0],
      '--case',
      caseIds[1]
    ])
    const files = await findTestFiles({ ...defaultScope, caseIds: selection.state.cases })
    expect(files).toEqual(
      [
        providerMatrixFile,
        path.resolve(
          'tests/case/e2e/workbench/conversation/composer/model-selector-and-provider-error.e2e.test.ts'
        )
      ].sort()
    )
    expect(
      await findTestFiles({
        ...defaultScope,
        domain: 'workbench',
        suite: 'conversation',
        excludeGroups: ['provider-matrix'],
        caseIds: [caseIds[0]]
      })
    ).toEqual([])
  })

  it('executes CLI entry points through a directory alias instead of silently exiting', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ncurator-release-entry-'))
    const alias = path.join(root, 'repository')
    try {
      await symlink(process.cwd(), alias, process.platform === 'win32' ? 'junction' : 'dir')
      const help = execFileSync(
        process.execPath,
        [path.join(alias, 'scripts/test/workflow.mjs'), '--help'],
        { encoding: 'utf8' }
      )
      expect(help).toContain('--target <source|package>')
      try {
        execFileSync(process.execPath, [path.join(alias, 'scripts/release/regression.mjs')], {
          stdio: 'pipe'
        })
        throw new Error('release regression entry point was not executed')
      } catch (error) {
        expect(String((error as { stderr?: Buffer }).stderr)).toContain(
          'requires bundle and result paths'
        )
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it('stops after a failed cache gate without starting later work', async () => {
    const executed: string[] = []
    const failure = await runE2EGates(
      ['parent-cache', 'child-cache', 'other-regression'],
      async (task: string) => {
        executed.push(task)
        return { code: task === 'child-cache' ? 1 : 0 }
      }
    )
    expect(executed).toEqual(['parent-cache', 'child-cache'])
    expect(failure).toEqual({ task: 'child-cache', code: 1 })
  })

  it('retains completed cases across partial retests and rejects source, skipped or mismatched evidence', () => {
    const app = { target: 'package', isPackaged: true, artifactSha256: 'a'.repeat(64) }
    const previous = {
      file: 'case.e2e.test.ts',
      targetId: 'macos-arm64',
      status: 'failed',
      exitCode: 1,
      cases: [
        { caseId: 'first', status: 'passed', app },
        { caseId: 'second', status: 'failed', app }
      ]
    }
    const current = {
      ...previous,
      status: 'passed',
      exitCode: 0,
      cases: [{ caseId: 'second', status: 'passed', app }]
    }
    const merged = mergeE2ETestResults([previous], [current])[0]
    expect(merged.cases.map((item: { caseId: string }) => item.caseId)).toEqual(['first', 'second'])
    expect(passedPackageTest(merged, app.artifactSha256)).toBe(true)
    expect(passedPackageTest(merged, 'b'.repeat(64))).toBe(false)
    expect(
      passedPackageTest(
        { ...merged, cases: [{ caseId: 'first', status: 'skipped', app }] },
        app.artifactSha256
      )
    ).toBe(false)
    expect(
      passedPackageTest(
        {
          ...merged,
          cases: [{ caseId: 'first', status: 'passed', app: { ...app, target: 'source' } }]
        },
        app.artifactSha256
      )
    ).toBe(false)
    expect(passedPackageTest({ ...merged, cases: [] }, app.artifactSha256)).toBe(false)
    expect(
      readTestCaseIds(
        'case.e2e.test.ts',
        "const CASE_ID = 'first'\nrunE2ECase({caseId: CASE_ID})\nrunE2ECase({caseId: 'second'})"
      )
    ).toEqual(['first', 'second'])
  })
  it('uses the full package E2E scope when no filters are provided', () => {
    expect(readRegressionSelection(['--test-only'])).toEqual({
      workflowArgs: [],
      state: { mode: 'full' }
    })
  })

  it('forwards a selected package E2E scope and records it', () => {
    expect(
      readRegressionSelection([
        '--test-only',
        '--domain',
        'workbench',
        '--suite',
        'result',
        '--group',
        'apply',
        '--case',
        'WB-RESULT-001',
        '--fresh-knowledge-cache'
      ])
    ).toEqual({
      workflowArgs: [
        '--domain',
        'workbench',
        '--suite',
        'result',
        '--group',
        'apply',
        '--case',
        'WB-RESULT-001',
        '--fresh-knowledge-cache'
      ],
      state: {
        mode: 'selected',
        domain: 'workbench',
        suite: 'result',
        groups: ['apply'],
        cases: ['WB-RESULT-001'],
        freshKnowledgeCache: true
      }
    })
    expect(hasRegressionSelectionArgs(['--test-only', '--domain', 'workbench'])).toBe(true)
  })

  it('forwards multiple cases across domains and records them', () => {
    expect(
      readRegressionSelection([
        '--test-only',
        '--case',
        'web-read-direct-url',
        '--case',
        'workspace-interrupted-jobs-recovery'
      ])
    ).toEqual({
      workflowArgs: [
        '--case',
        'web-read-direct-url',
        '--case',
        'workspace-interrupted-jobs-recovery'
      ],
      state: {
        mode: 'selected',
        cases: ['web-read-direct-url', 'workspace-interrupted-jobs-recovery']
      }
    })
  })

  it('preserves group filters without opting in to the provider matrix', () => {
    expect(
      readRegressionSelection([
        '--test-only',
        '--domain',
        'workbench',
        '--suite',
        'conversation',
        '--group',
        'provider-matrix'
      ]).state
    ).toMatchObject({
      mode: 'selected',
      domain: 'workbench',
      suite: 'conversation',
      groups: ['provider-matrix']
    })
    expect(
      readRegressionSelection([
        '--test-only',
        '--domain',
        'workbench',
        '--suite',
        'result',
        '--group',
        'wps-office'
      ]).state
    ).toMatchObject({
      mode: 'selected',
      domain: 'workbench',
      suite: 'result',
      groups: ['wps-office']
    })
  })

  it('rejects an incomplete hierarchy', () => {
    expect(() => readRegressionSelection(['--suite', 'result'])).toThrow(
      '--suite requires --domain'
    )
    expect(() => readRegressionSelection(['--domain', 'workbench', '--group', 'apply'])).toThrow(
      '--group requires --domain and --suite'
    )
  })

  it('rejects unknown release arguments and missing values', () => {
    expect(() => validateReleaseArgs(['--test-only', '--unknown'])).toThrow(
      'unknown argument: --unknown'
    )
    expect(() => validateReleaseArgs(['--test-only', '--case'])).toThrow('--case requires a value')
  })
})
