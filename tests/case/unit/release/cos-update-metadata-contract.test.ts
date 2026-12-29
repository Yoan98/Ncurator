import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
let temporaryDirectory = ''

afterEach(async () => {
  if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true })
})

describe('COS update metadata', () => {
  it('points latest metadata to immutable versioned assets', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'ncurator-update-metadata-'))
    const inputDirectory = path.join(temporaryDirectory, 'input')
    const outputDirectory = path.join(temporaryDirectory, 'output')
    await import('node:fs/promises').then(({ mkdir }) => mkdir(inputDirectory, { recursive: true }))
    await writeFile(
      path.join(inputDirectory, 'latest.yml'),
      'version: 0.1.1\nfiles:\n  - url: CubeBun-0.1.1-Windows-x64.exe\npath: CubeBun-0.1.1-Windows-x64.exe\n',
      'utf8'
    )
    const fragmentPath = path.join(temporaryDirectory, 'windows-x64.json')
    await writeFile(
      fragmentPath,
      JSON.stringify({
        files: [
          {
            name: 'CubeBun-0.1.1-Windows-x64.exe',
            storageName: 'Ncurator-windows-x64.exe'
          }
        ]
      }),
      'utf8'
    )
    await execFileAsync(
      process.execPath,
      [
        path.resolve('scripts/release/cos/metadata.mjs'),
        inputDirectory,
        outputDirectory,
        'windows-v0.1.1',
        fragmentPath
      ],
      { cwd: process.cwd() }
    )

    const windowsMetadata = await readFile(path.join(outputDirectory, 'latest.yml'), 'utf8')
    expect(windowsMetadata).toContain(
      '../../artifacts/windows/windows-v0.1.1/CubeBun-0.1.1-Windows-x64.exe'
    )
  })


  it('maps on-disk storageName citations to the user-visible public object key', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'ncurator-update-metadata-'))
    const inputDirectory = path.join(temporaryDirectory, 'input')
    const outputDirectory = path.join(temporaryDirectory, 'output')
    await import('node:fs/promises').then(({ mkdir }) => mkdir(inputDirectory, { recursive: true }))
    await writeFile(
      path.join(inputDirectory, 'latest-mac.yml'),
      'version: 0.1.4\nfiles:\n  - url: Ncurator-mac-arm64.dmg\n  - url: Ncurator-mac-arm64.zip\npath: Ncurator-mac-arm64.zip\n',
      'utf8'
    )
    const fragmentPath = path.join(temporaryDirectory, 'macos-arm64.json')
    await writeFile(
      fragmentPath,
      JSON.stringify({
        files: [
          {
            name: 'CubeBun-0.1.4-macos-arm64.dmg',
            storageName: 'Ncurator-mac-arm64.dmg'
          },
          {
            name: 'Ncurator-mac-arm64.zip',
            storageName: 'Ncurator-mac-arm64.zip'
          }
        ]
      }),
      'utf8'
    )
    await execFileAsync(process.execPath, [
      path.resolve('scripts/release/cos/metadata.mjs'),
      inputDirectory,
      outputDirectory,
      'mac-v0.1.4',
      fragmentPath
    ])
    const macMetadata = await readFile(path.join(outputDirectory, 'latest-mac.yml'), 'utf8')
    expect(macMetadata).toContain('../../artifacts/macos/mac-v0.1.4/CubeBun-0.1.4-macos-arm64.dmg')
    expect(macMetadata).toContain('../../artifacts/macos/mac-v0.1.4/Ncurator-mac-arm64.zip')
  })

  it('can prepare only macOS metadata for a platform-only release', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'ncurator-update-metadata-'))
    const inputDirectory = path.join(temporaryDirectory, 'input')
    const outputDirectory = path.join(temporaryDirectory, 'output')
    await import('node:fs/promises').then(({ mkdir }) => mkdir(inputDirectory, { recursive: true }))
    await writeFile(
      path.join(inputDirectory, 'latest-mac.yml'),
      'version: 0.1.4\nfiles:\n  - url: Ncurator-mac-arm64.zip\npath: Ncurator-mac-arm64.zip\n',
      'utf8'
    )

    await execFileAsync(process.execPath, [
      path.resolve('scripts/release/cos/metadata.mjs'),
      inputDirectory,
      outputDirectory,
      'mac-v0.1.4'
    ])

    const macMetadata = await readFile(path.join(outputDirectory, 'latest-mac.yml'), 'utf8')
    expect(macMetadata).toContain('../../artifacts/macos/mac-v0.1.4/Ncurator-mac-arm64.zip')
    await expect(readFile(path.join(outputDirectory, 'latest.yml'), 'utf8')).rejects.toThrow()
  })
})
