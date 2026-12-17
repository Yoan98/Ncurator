import { describe, expect, it } from 'vitest'
import {
  reviewsForCall,
  projectApprovalReviews,
  type AssistantApprovalReview
} from '../../../../src/shared/workbench/approvalReview'

describe('approval review projection', () => {
  it('keeps decisions scoped to one invocation, including identical commands and multiple grants', () => {
    const run: AssistantApprovalReview = {
      toolCallId: 'a',
      toolName: 'terminal_run',
      command: 'mkdir demo',
      action: 'approve'
    }
    const grant = { ...run, toolName: 'cua_run_code', command: '' }
    const reviews: AssistantApprovalReview[] = [
      run,
      { ...run, toolCallId: 'b', action: 'reject' },
      grant,
      { ...grant, action: 'guide', message: '请暂停' }
    ]
    expect(reviewsForCall(reviews, 'a', 'terminal_run')).toEqual([run])
    expect(reviewsForCall(reviews, 'b', 'terminal_run').map((r) => r.action)).toEqual(['reject'])
    expect(reviewsForCall(reviews, 'other', 'terminal_run')).toEqual([])
    expect(reviewsForCall(reviews, 'a', 'browser_use')).toEqual([])
    expect(reviewsForCall(reviews, 'a', 'cua_run_code').map((r) => r.action)).toEqual([
      'approve',
      'guide'
    ])
    expect(reviewsForCall(reviews, 'b', 'cua_run_code')).toEqual([])
  })

  it('associates each computer grant with its originating call across history replay', () => {
    const records = ['first', 'second'].flatMap((id, index) => [
      {
        entry: {
          kind: 'annotation' as const,
          eventType: 'approval_requested' as const,
          payload: {
            batchId: id,
            taskId: 't',
            items: [
              {
                itemId: id,
                originToolCallId: 'computer-' + index,
                toolName: 'cua_run_code',
                computerUse: { kind: 'application' as const, name: 'Preview', canRemember: true },
                command: '',
                commandExplanation: 'Preview',
                order: 0,
                reason: ''
              }
            ]
          }
        }
      },
      {
        entry: {
          kind: 'annotation' as const,
          eventType: 'approval_decided' as const,
          payload: {
            batchId: id,
            taskId: 't',
            decisions: [
              {
                itemId: id,
                action: index === 0 ? ('approve' as const) : ('guide' as const),
                remember: index === 0 ? (true as const) : undefined,
                message: index === 1 ? 'Wait' : undefined
              }
            ]
          }
        }
      }
    ])
    expect(projectApprovalReviews({ records })).toMatchObject([
      {
        toolCallId: 'computer-0',
        action: 'approve',
        remember: true,
        computerUse: { name: 'Preview' }
      },
      { toolCallId: 'computer-1', action: 'guide', message: 'Wait' }
    ])
  })

  it('projects approval_batch_resolved annotations from message log', () => {
    const projected = projectApprovalReviews({
      records: [
        {
          entry: {
            kind: 'annotation',
            eventType: 'approval_batch_resolved',
            payload: {
              batchId: 'batch-1',
              items: [
                {
                  toolCallId: 'call-1',
                  toolName: 'terminal_run',
                  command: 'mkdir a',
                  commandExplanation: '创建目录 a',
                  action: 'approve'
                },
                {
                  toolCallId: 'call-2',
                  toolName: 'terminal_run',
                  command: 'mkdir b',
                  commandExplanation: '创建目录 b',
                  action: 'guide',
                  message: '改到 docs'
                }
              ]
            }
          }
        }
      ]
    })
    expect(projected).toEqual([
      {
        toolCallId: 'call-1',
        toolName: 'terminal_run',
        command: 'mkdir a',
        commandExplanation: '创建目录 a',
        action: 'approve',
        message: undefined
      },
      {
        toolCallId: 'call-2',
        toolName: 'terminal_run',
        command: 'mkdir b',
        commandExplanation: '创建目录 b',
        action: 'guide',
        message: '改到 docs'
      }
    ])
  })
})
