import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import JSZip from 'jszip'
import { DOMParser } from '@xmldom/xmldom'
import type { BackendTestRuntime } from '../test-types'
import { createAiServiceTestRunner } from '../aiServiceHarness'
import { assertRunFileReviews } from '../fileReviewAssertions'
import { buildSelectedDocxFixtureReferences } from '../aiLiveTestData'

export const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
export const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
export const hashDocx = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex')
export async function runDocxLiveRound(
  runtime: BackendTestRuntime,
  fixture: string,
  round: number,
  userInput: string
) {
  const sourcePath = runtime.getFixtureWorkspacePath(fixture)
  const runner = await createAiServiceTestRunner(runtime, {
    partnerId: 'docx-live-partner',
    runId: runtime.runId + '-round-' + round,
    selectedReferences: buildSelectedDocxFixtureReferences(runtime, [fixture]),
    userInput
  })
  const output = await runner.run()
  runtime.assertThat(output.status === 'completed', {
    name: 'docx-live-round-' + round + '-completed',
    message: '本轮真实模型任务完成。',
    data: { status: output.status, delivery: output.finalDeliveryMarkdown ?? null }
  })
  await assertRunFileReviews(runtime, output)
  const bytes = await fs.readFile(sourcePath)
  const folder = path.join(runtime.workspaceRoot, 'evidence')
  await fs.mkdir(folder, { recursive: true })
  await fs.writeFile(path.join(folder, 'round-' + round + '.docx'), bytes)
  return { bytes, events: runner.events, output }
}

export async function nativeDocx(bytes: Buffer) {
  const zip = await JSZip.loadAsync(bytes)
  const xml = async (name: string) => {
    const part = zip.file(name)
    if (!part) throw new Error('Missing DOCX part ' + name)
    return part.async('string')
  }
  const dom = async (name: string) =>
    new DOMParser().parseFromString(await xml(name), 'application/xml')
  return { zip, xml, dom, document: await dom('word/document.xml') }
}
export const wordElements = (node: Element | Document, name: string) =>
  Array.from(node.getElementsByTagNameNS(WORD_NS, name))
export const wordAttr = (node: Element | undefined, name: string) =>
  node?.getAttributeNS(WORD_NS, name) ?? ''
export const wordText = (node: Element | Document) =>
  wordElements(node, 't')
    .map((t) => t.textContent ?? '')
    .join('')
