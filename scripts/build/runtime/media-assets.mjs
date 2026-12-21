import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { transformWithEsbuild } from 'vite'

export const mediaFontAssets = () => ({
  name: 'media-font-assets',
  async generateBundle() {
    for (const [fileName, source] of [
      ['scene-sans.otf', 'SceneSans.otf'],
      ['media-font-OFL.txt', 'OFL.txt']
    ])
      this.emitFile({
        type: 'asset',
        fileName,
        source: await readFile(path.resolve('resources/media/fonts', source))
      })
  }
})

export const mediaBrowserAssets = () => ({
  name: 'media-browser-assets',
  async generateBundle() {
    const sdk = path.resolve('src/main/services/media/engine/browserSdk.ts')
    const compiled = await transformWithEsbuild(await readFile(sdk, 'utf8'), sdk, {
      loader: 'ts',
      format: 'esm',
      target: 'es2022'
    })
    this.emitFile({ type: 'asset', fileName: 'drawing-sdk.mjs', source: compiled.code })
  }
})
