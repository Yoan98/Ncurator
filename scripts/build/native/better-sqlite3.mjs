import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { getAbi } from 'node-abi'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const root = process.cwd()
const cacheRoot = path.join(root, 'node_modules', '.native-cache', 'better-sqlite3')
const resourceRoot = path.join(root, 'resources', 'native', 'better-sqlite3')
const manifestPath = path.join(cacheRoot, 'manifest.json')
const resolveFromRoot = (id) => require.resolve(id, { paths: [root] })
const readPackage = (id) => require(resolveFromRoot(`${id}/package.json`))
const getBetterSqliteDir = () => path.dirname(resolveFromRoot('better-sqlite3/package.json'))

const getElectronAbi = () => {
  const electronVersion = readPackage('electron').version
  return {
    electronVersion,
    abi: getAbi(electronVersion, 'electron')
  }
}

const targetInfo = (target) => {
  const platform = process.platform
  const arch = process.arch
  if (target === 'node') {
    // The bundled addon requires Node-API 10. Loading it on older Windows hosts can crash Node.
    if (Number(process.versions.napi) < 10) {
      throw new Error(`better-sqlite3 requires Node-API 10. Update Node ${process.version} to a recent Node 22 release.`)
    }
    return {
      target,
      runtime: 'node',
      runtimeVersion: process.versions.node,
      abi: process.versions.modules,
      platform,
      arch,
      cacheDirName: `node-v${process.versions.modules}-${platform}-${arch}`
    }
  }
  if (target === 'electron') {
    const { electronVersion, abi } = getElectronAbi()
    return {
      target,
      runtime: 'electron',
      runtimeVersion: electronVersion,
      abi,
      platform,
      arch,
      cacheDirName: `electron-v${abi}-${platform}-${arch}`
    }
  }
  throw new Error(`unknown native target: ${target}`)
}

const cacheDir = (info) => path.join(cacheRoot, info.cacheDirName)
const cacheBinaryPath = (info) => path.join(cacheDir(info), 'better_sqlite3.node')
const resourceDir = (info) => path.join(resourceRoot, info.cacheDirName)
const resourceBinaryPath = (info) => path.join(resourceDir(info), 'better_sqlite3.node')

const ensureBinaryExists = (binaryPath, label) => {
  if (!existsSync(binaryPath)) {
    throw new Error(`${label} does not exist: ${binaryPath}`)
  }
}

const writeManifest = (infos) => {
  mkdirSync(cacheRoot, { recursive: true })
  writeFileSync(
    manifestPath,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        targets: infos.map((info) => ({
          ...info,
          cacheDir: path.relative(root, cacheDir(info)),
          cacheBinary: path.relative(root, cacheBinaryPath(info))
        }))
      },
      null,
      2
    )}\n`
  )
}

const ensureCache = async (target, options = {}) => {
  const info = targetInfo(target)
  const source = path.join(getBetterSqliteDir(), 'prebuilds', info.platform + '-' + info.arch + '.node')
  ensureBinaryExists(source, 'better-sqlite3 N-API binary')
  const dest = cacheBinaryPath(info)
  // Preserve the ABI-specific cache layout, but never reuse a binary from a previous driver.
  if (!existsSync(dest) || !readFileSync(dest).equals(readFileSync(source))) {
    mkdirSync(cacheDir(info), { recursive: true })
    copyFileSync(source, dest)
  }
  ensureBinaryExists(cacheBinaryPath(info), `${info.runtime} cached better-sqlite3 binary`)
  writeManifest([info])
  if (!options.silent) {
    console.log(
      `[native] ready ${info.runtime} abi ${info.abi}: ${path.relative(root, cacheBinaryPath(info))}`
    )
  }
  return info
}

const printPath = async (target) => {
  const info = await ensureCache(target, { silent: true })
  process.stdout.write(`${cacheBinaryPath(info)}\n`)
}

const exportElectronResource = async () => {
  const info = await ensureCache('electron')
  mkdirSync(resourceDir(info), { recursive: true })
  copyFileSync(cacheBinaryPath(info), resourceBinaryPath(info))
  console.log(`[native] exported ${path.relative(root, resourceBinaryPath(info))}`)
}

const status = () => {
  if (existsSync(manifestPath)) {
    console.log(readFileSync(manifestPath, 'utf8').trim())
  } else {
    console.log('[native] no manifest')
  }
  for (const target of ['node', 'electron']) {
    const info = targetInfo(target)
    console.log(
      `[native] cache ${target}: ${existsSync(cacheBinaryPath(info)) ? 'ready' : 'missing'} ${path.relative(
        root,
        cacheBinaryPath(info)
      )}`
    )
    console.log(
      `[native] resource ${target}: ${existsSync(resourceBinaryPath(info)) ? 'ready' : 'missing'} ${path.relative(
        root,
        resourceBinaryPath(info)
      )}`
    )
  }
}

const clean = () => {
  rmSync(cacheRoot, { recursive: true, force: true })
  rmSync(resourceRoot, { recursive: true, force: true })
  console.log('[native] cache and resources removed')
}

const main = async () => {
  const command = process.argv[2] || 'status'
  const target = process.argv[3]
  if (command === 'ensure') {
    await ensureCache(target || 'node')
    return
  }
  if (command === 'path') {
    await printPath(target || 'node')
    return
  }
  if (command === 'prepare') {
    await ensureCache('node')
    await ensureCache('electron')
    return
  }
  if (command === 'export-electron-resource') {
    await exportElectronResource()
    return
  }
  if (command === 'status') {
    status()
    return
  }
  if (command === 'clean') {
    clean()
    return
  }
  throw new Error(`unknown command: ${command}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
