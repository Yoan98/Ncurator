import { constants, copyFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { snapshotFixtureInputs } from '../../../scripts/test/knowledge-seed-store.mjs'
import { workspaceSources } from './workspaceSources'

export const WORKSPACE_FIXTURE = 'tests/fixtures/workspace'
export type FixtureBinding = {
  sourcePath: string
  workspacePath: string
  sha256: string
}

// Use the same verified, sorted file list as knowledge seed preparation.
export async function prepareWorkspace(
  rootPath: string,
  fixtures: readonly string[]
): Promise<FixtureBinding[]> {
  await mkdir(rootPath, { recursive: true })
  const { files } = await snapshotFixtureInputs(fixtures)
  const bindings: FixtureBinding[] = []
  for (const { source, relativePath, sha256 } of files) {
    // Installation packages and database snapshots have their own consumers.
    if (/^tests\/fixtures\/(?:skills|sqlite)\//u.test(relativePath)) continue
    const relative = relativePath.startsWith(WORKSPACE_FIXTURE + '/')
      ? relativePath.slice(WORKSPACE_FIXTURE.length + 1)
      : relativePath.replace(/^tests\/fixtures\/settings\/[^/]+\//u, '')
    if (!relative || relative === relativePath)
      throw new Error('Invalid workspace input: ' + relativePath)
    const sample = workspaceSources.find((item) => item.path === relative)
    if (sample && sample.sha256 !== sha256) throw new Error('Checksum mismatch for ' + relative)
    const workspacePath = path.join(rootPath, relative)
    await mkdir(path.dirname(workspacePath), { recursive: true })
    await copyFile(source, workspacePath, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    bindings.push({ sourcePath: source, workspacePath, sha256 })
  }
  return bindings
}
