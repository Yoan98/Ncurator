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
  mergeE2ETestResults,
  passedPackageTest,
  runE2EGates
} from '../../../../scripts/test/e2e-results.mjs'
import {
  assertEvaluationResults,
  resolveSelection,
  findTestFiles,
  includeReleaseGateSelection,
  partitionNodeTestFiles
} from '../../../../scripts/test/workflow.mjs'
import {
  resolveTestCommit,
  checkTestSources
} from '../../../../scripts/release/shared/test-source.mjs'
import { dependencyKey } from '../../../../scripts/release/workspace.mjs'

const providerMatrixFile = path.resolve(
  'tests/case/e2e/workbench/conversation/composer/live-preset-provider-smoke.e2e.test.ts'
)

const defaultScope = {
  caseIds: [] as string[],
  unitAll: false,
  unitCategories: [] as string[],
  target: 'source'
}

describe('release regression selection', () => {
  it('always includes the two fixed cache gates, even with no scope', () => {
    const bare = readRegressionSelection(['--test-only'])
    expect(bare.workflowArgs).toEqual(
      RELEASE_CACHE_CASES.flatMap((caseId) => ['--case', caseId])
    )
    expect(bare.state).toEqual({ mode: 'gates' })
  })

  it('expands selected requirements once and adds them on top of the gates', () => {
    const args = ['--test-only', '--prd', 'SET-GENERAL-004']
    const selection = readRegressionSelection([...args, ...args.slice(1)])
    expect(selection.workflowArgs).toEqual([
      ...RELEASE_CACHE_CASES.flatMap((caseId) => ['--case', caseId]),
      '--case',
      'partner-cache-cleanup',
      '--case',
      'partner-cache-draft'
    ])
    expect(selection.state.prds).toEqual(['SET-GENERAL-004'])
    expect(selection.state.packageCases).toEqual(['partner-cache-cleanup', 'partner-cache-draft'])
    expect(selection.state.mode).toBe('selected')
    expect(() => readRegressionSelection(['--test-only', '--gates-only'])).toThrow(
      'unknown argument'
    )
    expect(() => readRegressionSelection(['--test-only', '--impact-reason', 'x'])).toThrow(
      'unknown argument'
    )
  }, 30000)

  it('requires explicit consent for provider matrix and refuses unknown ids', () => {
    expect(() => readRegressionSelection(['--test-only', '--prd', 'WB-COMPOSER-007'])).toThrow(
      /--consent/
    )
    expect(
      readRegressionSelection(['--test-only', '--prd', 'WB-COMPOSER-007', '--consent']).state
    ).toMatchObject({ prds: ['WB-COMPOSER-007'], consent: true })
    expect(() => readRegressionSelection(['--test-only', '--prd', 'WB-UNKNOWN-999'])).toThrow(
      /未知/
    )
  }, 30000)

  it('restricts package selectors to product cases and deduplicates mandatory gates', () => {
    expect(() => readRegressionSelection(['--case', 'office-review-live'])).toThrow('产品 E2E')
    expect(() => readRegressionSelection(['--case', 'regression-selection'])).toThrow('产品 E2E')
    const gate = RELEASE_CACHE_CASES[0]
    expect(readRegressionSelection(['--case', gate]).workflowArgs.filter((id) => id === gate)).toHaveLength(1)
  }, 30000)

  it('requires exact evidence for every selected evaluation', () => {
    const report = (titles: string[]) => ({
      success: true,
      testResults: [{ assertionResults: titles.map((title) => ({ title, status: 'passed' })) }]
    })
    expect(() => assertEvaluationResults(report(['one']), ['one'])).not.toThrow()
    expect(() => assertEvaluationResults(report(['one', 'two']), ['one'])).toThrow()
    expect(() => assertEvaluationResults(report(['one']), ['one', 'two'])).toThrow()
  })

  it('only permits a single explicitly authorized WeChat case', async () => {
    const id = 'human-computer-use-wechat-delivery-live'
    const args = { ...defaultScope, prdIds: [], evaluationIds: [], caseIds: [id], runs: 1, consent: true }
    for (const overrides of [
      { consent: false }, { runs: 2 }, { unitAll: true }, { caseIds: [id, 'another'] },
      { caseIds: [], evaluationIds: ['EV-AI-HARNESS-008'] }
    ]) {
      await expect(resolveSelection({ ...args, ...overrides })).rejects.toThrow('微信')
    }
    await expect(resolveSelection(args)).resolves.toMatchObject({ caseIds: [id] })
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

  it('isolates only the exact DOCX performance file from ordinary workers', async () => {
    const performanceFile = path.resolve('tests/case/unit/ai/docx-diff.test.ts')
    const ordinaryFile = path.resolve('tests/case/unit/ai/document-engines.test.ts')
    const groups = partitionNodeTestFiles([ordinaryFile, performanceFile])
    expect(groups.performanceFiles).toEqual([performanceFile])
    expect(groups.regularFiles).toEqual([ordinaryFile])
    expect(partitionNodeTestFiles([ordinaryFile]).performanceFiles).toEqual([])
  })

  it.each([
    ['evals', 'office-review-live'],
    ['unit', 'docx-diff'],
    ['e2e', 'workspace-prepare-cancel'],
    ['e2e', 'prefix-cache-retain-live']
  ])('selects only the exact %s case for %s by case id', async (_type, id) => {
    const files = await findTestFiles({ ...defaultScope, caseIds: [id] })
    expect(files).toHaveLength(1)
    expect(path.basename(files[0])).toContain(id)
  })

  it('does not expand an unknown case id to any file', async () => {
    expect(await findTestFiles({ ...defaultScope, caseIds: ['missing-case'] })).toEqual([])
  })

  it('adds the exact fixed gates even to narrowed package selections', async () => {
    const selected = {
      ...defaultScope,
      target: 'package',
      caseIds: ['wps-sync-dispatch-on-write-and-revert'],
      gateCaseIds: RELEASE_CACHE_CASES
    }
    const result = await includeReleaseGateSelection(selected, await findTestFiles(selected))
    expect(result.input.caseIds).toEqual([...selected.caseIds, ...RELEASE_CACHE_CASES])
    expect(result.testFiles.map((file) => path.basename(file))).toEqual(
      [...RELEASE_CACHE_CASES, ...selected.caseIds].map((id) => id + '.e2e.test.ts')
    )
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
    const result = await includeReleaseGateSelection(selected, files)
    expect(result.testFiles.map((file) => path.basename(file))).toContain(
      'prefix-cache-retain-live.e2e.test.ts'
    )
  })

  it.each(['source', 'package'])(
    'selects the provider matrix by exact case for %s',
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

  it('selects multiple explicit cases across domains', async () => {
    const files = await findTestFiles({
      ...defaultScope,
      caseIds: ['live-preset-provider-smoke', 'model-selector-and-provider-error']
    })
    expect(files).toEqual(
      [
        providerMatrixFile,
        path.resolve(
          'tests/case/e2e/workbench/conversation/composer/model-selector-and-provider-error.e2e.test.ts'
        )
      ].sort()
    )
  })

  it('runs unit cases by exact case id and by unit category', async () => {
    const unitCase = await findTestFiles({ ...defaultScope, caseIds: ['docx-diff'] })
    expect(unitCase.map((file) => path.basename(file))).toEqual(['docx-diff.test.ts'])
    const storage = await findTestFiles({ ...defaultScope, unitCategories: ['storage'] })
    expect(storage.length).toBeGreaterThan(0)
    expect(storage.every((file) => file.includes(`${path.sep}unit${path.sep}storage${path.sep}`))).toBe(
      true
    )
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
      expect(help).toContain('--case')
      expect(help).toContain('--unit')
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

  it('records the selected scope without falling back to a full run', () => {
    const selection = readRegressionSelection([
      '--test-only',
      '--prd',
      'SET-GENERAL-004',
      '--fresh-knowledge-cache'
    ])
    expect(selection.state).toMatchObject({
      mode: 'selected',
      prds: ['SET-GENERAL-004'],
      freshKnowledgeCache: true
    })
    expect(hasRegressionSelectionArgs(['--test-only', '--prd', 'SET-GENERAL-004'])).toBe(true)
    expect(hasRegressionSelectionArgs(['--test-only'])).toBe(false)
  })

  it('rejects unknown release arguments and missing values', () => {
    expect(() => validateReleaseArgs(['--test-only', '--unknown'])).toThrow(
      'unknown argument: --unknown'
    )
    expect(() => validateReleaseArgs(['--test-only', '--case'])).toThrow('--case requires a value')
  })
})
