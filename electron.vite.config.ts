import { mediaBrowserAssets } from './scripts/build/runtime/media-assets.mjs'
import { resolve } from 'path'
import { execFileSync } from 'node:child_process'
import { defineConfig, type UserConfig } from 'electron-vite'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { createKnowledgeCacheIdentity } from './scripts/build/runtime/knowledge-cache-identity.mjs'

export default defineConfig(async (): Promise<UserConfig> => {
  execFileSync(process.execPath, [resolve('scripts/build/vditor-assets.mjs')], { stdio: 'inherit' })
  execFileSync(process.execPath, [resolve('scripts/build/superdoc-assets.mjs')], {
    stdio: 'inherit'
  })
  const knowledgeIdentity = await createKnowledgeCacheIdentity()

  return {
    main: {
      plugins: [
        mediaBrowserAssets(),
        {
          name: 'knowledge-cache-identity',
          generateBundle() {
            this.emitFile({
              type: 'asset',
              fileName: 'knowledge-cache-identity.json',
              source: JSON.stringify(knowledgeIdentity)
            })
          }
        }
      ],
      define: {
        __NCURATOR_KNOWLEDGE_IDENTITY__: JSON.stringify(knowledgeIdentity)
      },
      build: {
        minify: 'esbuild',
        sourcemap: false,
        externalizeDeps: {
          exclude: ['pptx-kit']
        },
        rollupOptions: {
          input: {
            index: resolve('src/main/index.ts'),
            windowsPtyHost: resolve('src/main/services/ai/human/tools/terminal/platform/windowsPtyHost.ts'),
            drawingCli: resolve('src/main/services/media/engine/cli.ts'),
            videoCli: resolve('src/main/services/media/video/cli.ts'),
            workspacePrepareWorker: resolve(
              'src/main/services/workspace/worker/workspacePrepareWorker.ts'
            ),
            coverProcess: resolve('src/main/services/attachments/coverProcess.ts'),
            pdfWorker: resolve('src/main/services/pdf/worker/pdfWorker.ts'),
            embeddingRuntimeProcess: resolve(
              'src/main/services/vector/runtime/embeddingRuntimeProcess.ts'
            )
          }
        }
      }
    },
    preload: {
      build: {
        minify: 'esbuild',
        sourcemap: false
      }
    },
    renderer: {
      server: {
        host: '127.0.0.1'
      },
      resolve: {
        alias: {
          '@renderer': resolve('src/renderer/src'),
          'monaco-local': resolve('node_modules/monaco-editor/esm/vs')
        }
      },
      plugins: [react(), tailwindcss()],
      build: {
        minify: 'esbuild',
        sourcemap: false
      },
      css: {
        preprocessorOptions: {
          less: {
            math: 'strict',
            javascriptEnabled: true
          }
        }
      }
    }
  }
})
