import { expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { clearBrowserPasswords } from '../../../../src/main/services/browser/BrowserPasswords'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('../../../../src/main/utils/paths', () => ({ getUserDataPath: () => state.root }))
vi.mock('../../../../src/main/services/app/i18n', () => ({ mainText: () => '' }))
vi.mock('electron', () => ({ Menu: {}, safeStorage: {} }))

it('clears only the saved browser vault, even if the file is already absent', async () => {
  state.root = await fs.mkdtemp(path.join(os.tmpdir(), 'browser-clear-test-'))
  try {
    await fs.writeFile(path.join(state.root, 'browser-passwords.enc'), 'fixture')
    await fs.writeFile(path.join(state.root, 'unrelated.txt'), 'keep')
    await clearBrowserPasswords()
    await clearBrowserPasswords()
    expect(await fs.readdir(state.root)).toEqual(['unrelated.txt'])
  } finally {
    await fs.rm(state.root, { force: true, recursive: true })
  }
})
