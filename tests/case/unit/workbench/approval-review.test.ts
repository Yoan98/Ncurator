import { describe, expect, it } from 'vitest'
import {
  findApprovalReviewForProcessItem,
  formatApprovalReviewRevealText,
  projectApprovalReviews,
  type AssistantApprovalReview
} from '../../../../src/shared/workbench/approvalReview'

describe('approval review projection', () => {
  const reviews: AssistantApprovalReview[] = [
    {
      toolCallId: 'call-approve',
      toolName: 'terminal_run',
      command: 'mkdir demo',
      commandExplanation: '创建演示目录',
      action: 'approve'
    },
    {
      toolCallId: 'call-reject',
      toolName: 'terminal_run',
      command: 'rm -rf /tmp/x',
      commandExplanation: '删除临时目录',
      action: 'reject'
    },
    {
      toolCallId: 'call-guide',
      toolName: 'terminal_run',
      command: 'npm install',
      commandExplanation: '安装依赖',
      action: 'guide',
      message: '先检查 package.json'
    },
    {
      toolCallId: 'call-browser',
      toolName: 'browser_use',
      command: '打开网页：https://example.com',
      action: 'approve'
    }
  ]

  it('does not repeat one desktop grant on every desktop operation', () => {
    const desktop: AssistantApprovalReview = {
      toolCallId: 'consent',
      toolName: 'cua_run_code',
      command: '',
      action: 'approve'
    }
    expect(
      findApprovalReviewForProcessItem({
        itemId: 'next-call',
        toolName: desktop.toolName,
        reviews: [desktop]
      })
    ).toBeUndefined()
  })

  it('formats reveal text for three decision actions', () => {
    expect(formatApprovalReviewRevealText(reviews[0])).toBe('创建演示目录')
    expect(formatApprovalReviewRevealText(reviews[1])).toBe('删除临时目录')
    expect(formatApprovalReviewRevealText(reviews[2])).toBe(
      '安装依赖 · 已反馈：先检查 package.json'
    )
    expect(formatApprovalReviewRevealText(reviews[3])).toBe('打开网页：https://example.com')
  })

  it('matches process items by toolCallId or terminal command', () => {
    expect(
      findApprovalReviewForProcessItem({
        itemId: 'call-approve',
        toolName: 'terminal_run',
        itemInput: { command: 'mkdir demo' },
        reviews
      })?.action
    ).toBe('approve')

    expect(
      findApprovalReviewForProcessItem({
        itemId: 'live-random-id',
        toolName: 'terminal_run',
        itemInput: { command: 'rm -rf /tmp/x' },
        reviews
      })?.action
    ).toBe('reject')
  })

  it('ignores browser_use operations for approval reviews', () => {
    expect(
      findApprovalReviewForProcessItem({
        itemId: 'call-browser',
        toolName: 'browser_use',
        itemInput: { action: 'navigate', url: 'https://example.com' },
        reviews
      })
    ).toBeUndefined()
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
