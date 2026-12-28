import { documentApiAssets, documentInputs } from './scripts/build/runtime/document-api.mjs'
import { mediaBrowserAssets, mediaFontAssets } from './scripts/build/runtime/media-assets.mjs'
import { resolve } from 'path'
import { execFileSync } from 'node:child_process'
import { defineConfig, type UserConfig } from 'electron-vite'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { createKnowledgeCacheIdentity } from './scripts/build/runtime/knowledge-cache-identity.mjs'

export default defineConfig(async (): Promise<UserConfig> => {
  const knowledgeIdentity = await createKnowledgeCacheIdentity()

  return {
    main: {
      plugins: [
        mediaFontAssets(),
        mediaBrowserAssets(),
        documentApiAssets(),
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
          // Electron can require the native DOCX and PPTX ES modules. Keep the
          // published code intact, particularly the hot paths in DOCX validation.
          exclude: ['@office-kit/pptx-preview', '@office-kit/xlsx']
        },
        rollupOptions: {
          input: {
            index: resolve('src/main/index.ts'),
            windowsPtyHost: resolve('src/main/services/ai/human/tools/terminal/platform/windowsPtyHost.ts'),
            ...documentInputs,
            browserCli: resolve('src/main/services/browser/engine/cli.ts'),
            drawingCli: resolve('src/main/services/media/engine/cli.ts'),
            videoCli: resolve('src/main/services/media/video/cli.ts'),
            workspacePrepareWorker: resolve(
              'src/main/services/workspace/worker/workspacePrepareWorker.ts'
            ),
            coverProcess: resolve('src/main/services/attachments/coverProcess.ts'),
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
      plugins: [
        {
          name: 'editor-assets',
          // Static analysis also loads this file. Only a renderer needs to write public assets.
          config() {
            for (const script of ['vditor-assets', 'superdoc-assets']) {
              execFileSync(process.execPath, [resolve(`scripts/build/${script}.mjs`)], {
                stdio: 'inherit'
              })
            }
          }
        },
        react(),
        tailwindcss()
      ],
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
