import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { build, transformWithEsbuild } from 'vite'

export const mediaBrowserAssets = () => ({
  name: 'media-browser-assets',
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
    const sdk = path.resolve('src/main/services/media/engine/browserSdk.ts')
    const compiled = await transformWithEsbuild(await readFile(sdk, 'utf8'), sdk, {
      loader: 'ts',
      format: 'esm',
      target: 'es2022'
    })
    this.emitFile({ type: 'asset', fileName: 'drawing-sdk.mjs', source: compiled.code })
    const built = await build({
      configFile: false,
      logLevel: 'error',
      build: {
        write: false,
        minify: false,
        target: 'es2022',
        lib: {
          entry: path.resolve('src/main/services/media/video/browserScene.ts'),
          formats: ['es']
        }
      }
    })
    const chunk = (Array.isArray(built) ? built[0] : built).output.find(
      (item) => item.type === 'chunk' && item.isEntry
    )
    this.emitFile({ type: 'asset', fileName: 'video-scene.mjs', source: chunk.code })
  }
})
