import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { HiChevronDown } from 'react-icons/hi2'
import type { ChatMessageContentNode } from '../../../../shared/types'
import { hasMessageBody } from '../../../../shared/chatContent'
import { t } from '../../i18n'
import { workbenchSelectors } from '../../testing/selectors'
import { videoFeedback } from '../../../../shared/videoFeedback'
import ChatContent from './composer/ChatContent'
import VideoFeedbackGroups from './composer/VideoFeedbackGroups'

/** 折叠上限：正文 7 行 × 24px。气泡再加 10px 上下内边距，折叠后总高 188px。 */
const USER_MESSAGE_TEXT_MAX_HEIGHT = 168

type UserMessageBodyProps = {
  messageId: string
  contentNodes: ChatMessageContentNode[]
  onOpenFile: (path: string, name: string) => void
  actions?: React.ReactNode
  onToggle?: () => void
}

const UserMessageBody: React.FC<UserMessageBodyProps> = ({
  messageId,
  contentNodes,
  onOpenFile,
  actions,
  onToggle
}) => {
  const videos = videoFeedback(contentNodes)
  const body = contentNodes.filter((node) => node.kind !== 'video_feedback')
  const hasBody = hasMessageBody(body)
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  const textId = `user-message-text-${messageId}`

  const measureOverflow = useCallback(() => {
    const element = contentRef.current
    if (!element) return
    const next = element.scrollHeight > USER_MESSAGE_TEXT_MAX_HEIGHT + 1
    setOverflowing((current) => (current === next ? current : next))
  }, [])

  // 先测量再绘制，避免长消息先完整展开一帧再收起
  useLayoutEffect(() => {
    measureOverflow()
  }, [measureOverflow])

  useEffect(() => {
    const element = contentRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measureOverflow())
    observer.observe(element)
    return () => observer.disconnect()
  }, [measureOverflow])

  const handleToggle = (): void => {
    setExpanded((current) => !current)
    onToggle?.()
  }

  return (
    <div className="flex w-full min-w-0 flex-col items-end">
      {videos.length > 0 || hasBody ? (
        <div
          className={`relative box-border min-w-0 rounded-[22px] bg-[var(--notion-surface)] px-4 text-[14px] leading-6 text-[var(--notion-text)] [overflow-wrap:anywhere] ${
            videos.length ? 'w-[454px] max-w-full py-3.5' : 'w-fit max-w-[66%] py-[10px]'
          }`}
        >
          {videos.length > 0 && (
            <div
              data-find-chat="user"
              className={hasBody ? 'mb-2.5 border-b border-[var(--notion-line-strong)] pb-2.5' : ''}
            >
              <VideoFeedbackGroups nodes={videos} onToggle={onToggle} />
            </div>
          )}
          {hasBody && (
            <div
              data-find-chat="user"
              ref={contentRef}
              id={textId}
              className={`min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${
                expanded ? '' : 'max-h-[168px] overflow-hidden'
              }`}
              data-testid={workbenchSelectors.userMessageReferences}
            >
              <ChatContent nodes={body} onOpenFile={onOpenFile} />
            </div>
          )}
          {overflowing && !expanded ? (
            <div className="nc-user-message-fade" aria-hidden="true" />
          ) : null}
        </div>
      ) : null}
      <div className="mt-1 flex h-6 items-center justify-end gap-1.5 text-[12px] leading-none text-[var(--notion-text-faint)]">
        {actions ? (
          <span
            className="flex items-center gap-1.5 opacity-0 transition-opacity duration-150 group-hover/user-message:opacity-100"
            data-testid={`${workbenchSelectors.userMessageActionsPrefix}-${messageId}`}
          >
            {actions}
          </span>
        ) : null}
        {overflowing ? (
          <button
            type="button"
            className="inline-flex h-6 items-center gap-0.5 rounded-[6px] px-1 text-[var(--notion-text-soft)] outline-none transition-colors hover:bg-[var(--notion-surface)] hover:text-[var(--notion-text)] focus-visible:ring-2 focus-visible:ring-[var(--notion-accent-blue)]"
            aria-expanded={expanded}
            aria-controls={textId}
            data-testid={`${workbenchSelectors.userMessageFoldTogglePrefix}-${messageId}`}
            onClick={handleToggle}
          >
            {expanded ? t(($) => $.workbench.collapseMessage) : t(($) => $.workbench.expandMessage)}
            <HiChevronDown
              className={`h-3 w-3 transition-transform duration-150 ${expanded ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>
        ) : null}
      </div>
    </div>
  )
}

export default UserMessageBody
