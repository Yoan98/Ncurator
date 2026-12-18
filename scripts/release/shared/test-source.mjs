import { execFileSync } from 'node:child_process'

const git = (root, ...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
const diff = (root, from, to) =>
  git(root, 'diff', '--name-only', '--no-renames', '-z', from, to, '--').split('\0').filter(Boolean)

export function resolveTestCommit(root, releaseCommit, ref) {
  if (!ref || ref === releaseCommit) return releaseCommit
  const commit = git(root, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim()
  git(root, 'merge-base', '--is-ancestor', releaseCommit, commit)
  const blocked = diff(root, releaseCommit, commit).filter(
    (file) => !/^(?:tests\/(?:case|fixtures|harness)\/|doc\/|README[^/]*\.md$)/u.test(file)
  )
  if (blocked.length) throw new Error('Candidate rebuild required: ' + blocked.join(', '))
  return commit
}

export function checkTestSources(root, releaseCommit, tests, current = '') {
  const changes = new Map()
  const retest = new Set()
  for (const test of tests) {
    for (const item of test.cases || []) {
      const source = item.testCommit ?? releaseCommit
      if (!changes.has(source)) {
        if (
          source !== releaseCommit &&
          (!/^[a-f0-9]{40}$/u.test(source) ||
            resolveTestCommit(root, releaseCommit, source) !== source)
        )
          throw new Error('Invalid test commit')
        changes.set(source, current && current !== source ? diff(root, source, current) : [])
      }
      const paths = changes.get(source)
      if (!paths.length || item.status !== 'passed') continue
      // Shared helpers may affect any selected case. The scope review decides
      // which other tests to include. A changed case file always needs new evidence.
      if (
        paths.some(
          (path) => path.startsWith('tests/harness/') || path.startsWith('tests/fixtures/')
        )
      )
        retest.add(test.file)
      if (paths.includes(test.file.replaceAll('\\', '/'))) {
        item.status = 'stale'
        test.status = 'stale'
      }
    }
  }
  return retest
}
