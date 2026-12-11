import { describe, expect, it } from 'vitest'
import {
  hasEffectiveImageContextInMessageLog,
  resolveMessageLogHistoryFloorSeq
} from '../../../../src/shared/messageLogVisionContext'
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
      compactBlockId: `block-${seq}`,
      throughSeq,
      sourceMessageCount: throughSeq,
      summary: 'summary'
    }
  }
})

describe('messageLogVisionContext', () => {
  it('resolves history floor from latest compaction checkpoint', () => {
    expect(resolveMessageLogHistoryFloorSeq([toolWithImages(1), compaction(2, 1)])).toBe(1)
    expect(resolveMessageLogHistoryFloorSeq([toolWithImages(1)])).toBe(-1)
  })

  it('detects images only in post-compaction effective context', () => {
    expect(hasEffectiveImageContextInMessageLog([toolWithImages(1), toolPlain(2)])).toBe(true)
    expect(
      hasEffectiveImageContextInMessageLog([toolWithImages(1), compaction(2, 1), toolPlain(3)])
    ).toBe(false)
    expect(
      hasEffectiveImageContextInMessageLog([toolWithImages(1), compaction(2, 1), toolWithImages(3)])
    ).toBe(true)
  })
})
