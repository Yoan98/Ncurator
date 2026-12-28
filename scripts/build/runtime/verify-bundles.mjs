import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { documentApi, documentInputs } from './document-api.mjs'
import { readBundleGraph } from './bundle-graph.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const mainOutDir = path.join(root, 'out', 'main')

const assertNoImports = (label, graph, forbidden) => {
  const found = forbidden.filter((name) => graph.externalImports.has(name))
  if (found.length > 0) {
    throw new Error(`${label} must not import ${found.join(', ')}`)
  }
}

const mainGraph = readBundleGraph(path.join(mainOutDir, 'index.js'))
const prepareWorkerGraph = readBundleGraph(path.join(mainOutDir, 'workspacePrepareWorker.js'))
const embeddingRuntimeGraph = readBundleGraph(path.join(mainOutDir, 'embeddingRuntimeProcess.js'))

assertNoImports('Electron main process', mainGraph, [
  '@huggingface/transformers',
  'onnxruntime-node'
])
assertNoImports('Workspace prepare worker', prepareWorkerGraph, [
  'electron',
  '@huggingface/transformers',
  'onnxruntime-node'
])
assertNoImports('Attachment cover', readBundleGraph(path.join(mainOutDir, 'coverProcess.js')), [
  'electron',
  '@huggingface/transformers',
  'onnxruntime-node'
])
assertNoImports('Browser CLI', readBundleGraph(path.join(mainOutDir, 'browserCli.js')), [
  'electron'
])
assertNoImports('Video CLI', readBundleGraph(path.join(mainOutDir, 'videoCli.js')), ['electron'])
assertNoImports('Windows PTY host', readBundleGraph(path.join(mainOutDir, 'windowsPtyHost.js')), ['electron'])
for (const engine of ['word', 'excel', 'ppt', 'pdf']) {
  const entry = 'document-' + engine
  assertNoImports(entry, readBundleGraph(path.join(mainOutDir, entry + '.js')), ['electron'])
  const api = JSON.parse(fs.readFileSync(path.join(mainOutDir, entry + '.json'), 'utf8'))
  if (
    !api.objects[api.root]?.open ||
    !api.objects[api.root]?.create ||
    !isDeepStrictEqual(
      api,
      JSON.parse(JSON.stringify(documentApi(documentInputs[entry], api.root)))
    )
  )
    throw new Error('Invalid SDK index: ' + engine)
}
for (const name of ['editor.js.br', 'style.css']) {
  if (!fs.statSync(path.join(root, 'out/renderer/superdoc', name)).size)
    throw Error('Missing Word renderer: ' + name)
}
assertNoImports('Document CLI', readBundleGraph(path.join(mainOutDir, 'documentCli.js')), [
  'electron'
])
const drawingGraph = readBundleGraph(path.join(mainOutDir, 'drawingCli.js'))
assertNoImports('Drawing CLI', drawingGraph, ['electron'])
for (const asset of ['drawing-sdk.mjs', 'scene-sans.otf', 'media-font-OFL.txt']) {
  if (!fs.statSync(path.join(mainOutDir, asset)).isFile())
    throw new Error(`Missing media runtime asset: ${asset}`)
}

assertNoImports('Embedding utility process', embeddingRuntimeGraph, ['electron'])

if (!embeddingRuntimeGraph.externalImports.has('@huggingface/transformers')) {
  throw new Error('embedding utility process must own the Transformers runtime')
}

console.log('[build] runtime bundle boundaries verified')
