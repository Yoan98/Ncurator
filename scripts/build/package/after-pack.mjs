import fs from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

export default async ({ electronPlatformName, appOutDir, packager }) => {
  const mac = electronPlatformName === 'darwin'
  const contents = mac
    ? path.join(appOutDir, packager.appInfo.productFilename + '.app', 'Contents')
    : appOutDir
  // electron-builder skips nested node_modules even when copied as extraResources.
  // Keep the provider's own dependency tree separate from app.asar before signing.
  await fs.cp(
    path.resolve('release-stage/app/resources/computer-use/node_modules'),
    path.join(contents, mac ? 'Resources' : 'resources', 'computer-use/node_modules'),
    { recursive: true }
  )
  if (!mac) return
  // Remove local symbols from the unpacked ONNX library before the release signer runs.
  const onnx = path.join(
    contents,
    'Resources/app.asar.unpacked/node_modules/onnxruntime-node/bin/napi-v3/darwin/arm64'
  )
  for (const file of await fs.readdir(onnx)) {
    if (/^libonnxruntime\..*dylib$/.test(file))
      execFileSync('/usr/bin/strip', ['-x', path.join(onnx, file)])
  }
  // Chromium keeps its translations inside the framework, outside the outer Resources filter.
  const resources = path.join(
    contents,
    'Frameworks/Electron Framework.framework/Versions/A/Resources'
  )
  const locales = (await fs.readdir(resources)).filter((file) => file.endsWith('.lproj'))
  if (!locales.includes('en.lproj') || !locales.includes('zh_CN.lproj'))
    throw new Error('Missing supported Chromium locales')
  for (const locale of locales) {
    if (!/^(?:en|zh)(?:_|\.)/.test(locale))
      await fs.rm(path.join(resources, locale), { recursive: true })
  }
}
