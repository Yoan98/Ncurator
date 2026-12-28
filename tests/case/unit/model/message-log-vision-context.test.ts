import { describe, expect, it } from 'vitest'
import { projectMessageLogRecords } from '../../../../src/main/services/ai/human/memory/transcript'
import type { ChatMessageLogRecord } from '../../../../src/shared/types'

const imageRef = {
  path: '/tmp/a.webp',
  mimeType: 'image/webp',
  sizeBytes: 12,
  width: 10,
  height: 10
}

const toolWithImages = (seq: number): ChatMessageLogRecord => ({
  id: `tool-${seq}`,
  partnerId: 'p1',
  runId: 'r1',
  seq,
  createdAt: seq,
  entry: {
    kind: 'tool',
    toolCallId: `call-${seq}`,
    toolName: 'read_image',
    ok: true,
    content: 'ok',
    images: [imageRef]
  }
})

const toolPlain = (seq: number): ChatMessageLogRecord => ({
  id: `tool-${seq}`,
  partnerId: 'p1',
  runId: 'r1',
  seq,
  createdAt: seq,
  entry: {
    kind: 'tool',
    toolCallId: `call-${seq}`,
    toolName: 'read_file',
    ok: true,
    content: 'ok'
  }
})

const compaction = (seq: number, throughSeq: number): ChatMessageLogRecord => ({
  id: `compact-${seq}`,
  partnerId: 'p1',
  runId: 'r1',
  seq,
  createdAt: seq,
  entry: {
    kind: 'annotation',
    eventType: 'compaction_checkpoint',
    payload: {
      retainedUserMessages: [],
      compactBlockId: `block-${seq}`,
      throughSeq,
      sourceMessageCount: throughSeq,
      summary: 'summary'
    }
  }
})

describe('image messages in the effective transcript', () => {
  it('resolves history floor from latest compaction checkpoint', () => {
    const records = [toolWithImages(1), compaction(4, 3), compaction(2, 1), toolPlain(3)]
    expect(projectMessageLogRecords(records).historyFloorSeq).toBe(3)
    expect(projectMessageLogRecords([toolWithImages(1)]).historyFloorSeq).toBe(-1)
  })

  it('projects only images after the compaction boundary', () => {
    const images = (records: ChatMessageLogRecord[]) =>
      projectMessageLogRecords(records).messages.flatMap(({ content }) =>
        Array.isArray(content) ? content.filter((block) => block.type === 'image_url') : []
      )
    expect(images([toolWithImages(1), toolPlain(2)])).toHaveLength(1)
    expect(images([toolWithImages(1), compaction(2, 1), toolPlain(3)])).toHaveLength(0)
    expect(images([toolWithImages(1), compaction(2, 1), toolWithImages(3)])).toHaveLength(1)
  })
})
