import { Dropdown, Tooltip, App } from 'antd'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import TaskProcessRow from './TaskProcessRow'
import { TerminalTaskIcon } from './TerminalTaskIcon'
import { HiStop } from 'react-icons/hi2'
import { t } from '../../i18n'
import AssistantTurnCard from './AssistantTurnCard'
import { projectBackgroundTurn } from './assistantTurn'
import type { OpenableMarkdownReference } from '../markdownReference'
import type { ImageLightboxImage } from './ImageLightbox'
import type { AiArtifactRef, ChatMessage } from '../../../../shared/types'
import { workbenchSelectors } from '../../testing/selectors'
import {
  isBackgroundTaskActive,
  type BackgroundTask,
  type BackgroundTaskKind
} from '../../../../shared/workbench/backgroundTasks'
import PartnerAvatar from './PartnerAvatar'
import { getSubagentAvatar } from './utils'
import ImageAttachmentPreview from './composer/AttachmentFileIcon'

export const BackgroundTaskIcon = ({
  task,
  animated,
  size
}: {
  task: Pick<BackgroundTask, 'id' | 'avatarSeed' | 'kind' | 'status'>
  animated?: boolean
  size: number
}) =>
  task.kind === 'terminal' ? (
    <TerminalTaskIcon running={Boolean(animated) && task.status === 'running'} />
  ) : (
    <PartnerAvatar
      {...getSubagentAvatar(task.avatarSeed || task.id)}
      size={size}
      activity={animated ? 'run' : undefined}
      animated={animated && task.status === 'running'}
    />
  )

const labelForKind = (kind: BackgroundTaskKind) => t(($) => $.workbench.backgroundTasks[kind])

export const BackgroundTaskReceipt = ({
  message,
  task,
  onOpen
}: {
  message: ChatMessage
  task?: BackgroundTask
  onOpen: (task: BackgroundTask) => void
}) => {
  const terminal = task?.kind === 'terminal'
  const label = terminal
    ? task.messages[0]?.text.trim().replace(/\s+/gu, ' ') || labelForKind('terminal')
    : task?.name
  const status = message.inputSource === 'termination' ? 'cancelled' : task?.status
  const state = status
    ? t(($) => $.workbench.backgroundTasks[status])
    : t(($) => $.workbench.backgroundTasks.detailsUnavailable)
  return (
    <div
      className="w-full min-w-0 [container-type:inline-size]"
      data-message-id={message.id}
      data-testid={workbenchSelectors.taskReceipt}
      data-task-id={message.inputTaskId}
      data-status={status}
    >
      <TaskProcessRow
        label={label}
        terminal={terminal}
        avatarSeed={!terminal && task ? task.avatarSeed || task.id : undefined}
        state={state}
        showStatus
        failed={status === 'failed'}
        detail={status === 'failed' ? task?.messages.findLast((entry) => entry.kind === 'result')?.text : undefined}
        onClick={task ? () => onOpen(task) : undefined}
      />
    </div>
  )
}

export const BackgroundTaskButtons = ({
  tasks,
  onOpen
}: {
  tasks: BackgroundTask[]
  onOpen: (task: BackgroundTask) => void
}) => (
  <div className="workbench-no-drag flex shrink-0 items-center gap-0.5">
    {(['terminal', 'subagent'] as const).map((kind) => {
      const active = tasks
        .filter((task) => task.kind === kind && isBackgroundTaskActive(task.status))
        .sort((left, right) => right.createdAt - left.createdAt)
      if (active.length === 0) return null
      const representative = active.find((task) => task.status === 'running') || active[0]!
      const label = t(($) => $.workbench.backgroundTasks.open, {
        value1: labelForKind(kind),
        count: active.length
      })
      const button = (onClick?: () => void) => (
        <button
          type="button"
          aria-label={label}
          data-testid={`workbench-background-${kind}`}
          className="inline-flex size-8 items-center justify-center rounded-md text-[var(--notion-text-soft)] hover:bg-[var(--notion-surface-hover)]"
          onClick={onClick}
        >
          <BackgroundTaskIcon task={representative} animated size={kind === 'terminal' ? 18 : 23} />
        </button>
      )
      return (
        <Tooltip key={kind} title={label} placement="bottom">
          {active.length === 1 ? (
            button(() => onOpen(representative))
          ) : (
            <Dropdown
              trigger={['click']}
              menu={{
                items: active.map((task) => ({
                  key: task.id,
                  label: task.kind === 'terminal' ? task.messages[0]?.text || task.name : task.name
                })),
                onClick: ({ key }) => {
                  const task = active.find((item) => item.id === key)
                  if (task) onOpen(task)
                }
              }}
            >
              {button()}
            </Dropdown>
          )}
        </Tooltip>
      )
    })}
  </div>
)

const BackgroundTaskControls = ({ task }: { task: BackgroundTask }) => {
  const { message } = App.useApp()
  const [now, setNow] = useState(Date.now)
  const active = isBackgroundTaskActive(task.status)
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active, task.id])
  const duration = Math.max(
    0,
    Math.floor(((task.finishedAt || now) - (task.startedAt || task.createdAt)) / 1000)
  )
  const title = t(($) => $.workbench.backgroundTasks.terminate, {
    value1: task.kind === 'terminal' ? labelForKind(task.kind) : task.name
  })
  return (
    <div className="nc-task-controls" data-status={task.status}>
      <span className="nc-task-signal" aria-hidden />
      <span data-testid="workbench-background-task-status">
        {t(($) => $.workbench.backgroundTasks[task.status])}
      </span>
      <span>
        {Math.floor(duration / 60)}:{String(duration % 60).padStart(2, '0')}
      </span>
      {active ? (
        <Tooltip title={title}>
          <button
            type="button"
            aria-label={title}
            disabled={task.status === 'terminating'}
            data-testid="workbench-background-task-terminate"
            className="nc-task-terminate"
            onClick={() =>
              void window.api
                .backgroundTaskTerminate({ partnerId: task.partnerId, taskId: task.id })
                .catch((error) =>
                  message.error(error instanceof Error ? error.message : String(error))
                )
            }
          >
            <HiStop className="size-3.5" aria-hidden />
          </button>
        </Tooltip>
      ) : null}
    </div>
  )
}

const TerminalOutput = ({ task }: { task: BackgroundTask }) => {
  const [output, setOutput] = useState('')
  const [failed, setFailed] = useState(false)
  const viewport = useRef<HTMLPreElement>(null)
  const offset = useRef(0)
  const active = isBackgroundTaskActive(task.status)
  useEffect(() => {
    let disposed = false
    let timer: number | undefined
    const read = async () => {
      try {
        const page = await window.api.backgroundTaskOutput({
          partnerId: task.partnerId,
          taskId: task.id,
          offset: offset.current
        })
        if (disposed) return
        offset.current = page.nextOffset
        const view = viewport.current
        const follow = Boolean(view && view.scrollHeight - view.scrollTop - view.clientHeight < 24)
        if (page.output) {
          setOutput((previous) => previous + page.output)
          if (follow)
            window.requestAnimationFrame(() => {
              if (viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight
            })
        }
        if (page.hasMore || active) {
          timer = window.setTimeout(() => void read(), page.hasMore ? 16 : 350)
        }
      } catch {
        if (!disposed) setFailed(true)
      }
    }
    void read()
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [task.id, task.partnerId, active])
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#101112]">
      <pre
        ref={viewport}
        tabIndex={0}
        aria-label={t(($) => $.workbench.backgroundTasks.output)}
        data-testid="workbench-background-terminal-output"
        className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all px-[18px] py-4 font-mono text-[12.5px] leading-[23px] text-[#d6d7d9]"
      >
        {task.messages[0]?.text ? (
          <>
            <span className="text-[#7fdb9c]">$ </span>
            {task.messages[0].text}
            {'\n'}
          </>
        ) : null}
        {output}
        {task.status === 'running' ? <span className="nc-terminal-caret" aria-hidden /> : null}
      </pre>
      {failed || task.outputUnavailable ? (
        <p className="text-xs text-[var(--notion-text-soft)]">
          {t(($) => $.workbench.backgroundTasks.outputUnavailable)}
        </p>
      ) : null}
    </div>
  )
}

const TaskArtifact = ({ file, onOpen }: { file: AiArtifactRef; onOpen: () => void }) => {
  const [preview, setPreview] = useState<string>()
  useEffect(() => {
    if (file.capability !== 'image') return
    let url: string | undefined
    let disposed = false
    void window.api
      .readFile(file.path)
      .then((bytes) => {
        if (disposed) return
        url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)]))
        setPreview(url)
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [file.capability, file.path])
  return (
    <button
      type="button"
      onClick={onOpen}
      className="inline-flex max-w-full flex-col items-start gap-2 self-start break-all rounded-md px-2 py-1.5 text-left text-[var(--notion-accent-blue)] hover:bg-[var(--notion-surface-hover)]"
    >
      {preview ? (
        <img src={preview} alt="" className="max-h-48 max-w-full rounded object-contain" />
      ) : null}
      <span className="flex items-center gap-1.5">
        <ImageAttachmentPreview fileName={file.fileName} />
        {file.fileName}
      </span>
    </button>
  )
}

export type BackgroundPreviewProps = {
  onOpenReference: (reference: OpenableMarkdownReference) => void
  onPreviewImage: (image: ImageLightboxImage) => void
  onOpenFile: (filePath: string, fileName: string) => void
  task: BackgroundTask
}

const TaskConversation = ({
  task,
  onOpenFile,
  onOpenReference,
  onPreviewImage
}: BackgroundPreviewProps) => {
  const viewport = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const { id, status, messages, processEvents, stream } = task
  const snapshot = useMemo(
    () => projectBackgroundTurn({ id, status, messages, processEvents }),
    [id, status, messages, processEvents]
  )
  const turn =
    stream && status === 'running'
      ? { ...snapshot, streamingMarkdown: stream.text, streamingRole: stream.role }
      : snapshot
  useLayoutEffect(() => {
    const element = viewport.current
    if (!element) return
    const scroll = () => {
      if (follow.current) element.scrollTop = element.scrollHeight
    }
    scroll()
    const observer = new ResizeObserver(scroll)
    observer.observe(element.firstElementChild!)
    return () => observer.disconnect()
  }, [])

  return (
    <div
      className="min-h-0 flex-1 overflow-auto text-sm"
      data-testid="workbench-background-conversation"
      ref={viewport}
      onScroll={({ currentTarget: view }) => {
        follow.current = view.scrollHeight - view.scrollTop - view.clientHeight < 24
      }}
    >
      <div className="flex flex-col gap-4 px-5 py-4">
        <div className="max-w-[88%] self-end whitespace-pre-wrap break-words rounded-xl bg-[var(--notion-surface)] px-3 py-2 leading-6">
          {task.messages[0]?.text}
        </div>
        {!task.processEvents &&
          task.messages
            .filter((item) => item.kind === 'progress')
            .map((item) => (
              <div
                key={item.id}
                className="whitespace-pre-wrap break-words text-[var(--notion-text-soft)]"
              >
                {item.text}
              </div>
            ))}
        <AssistantTurnCard
          compact
          messageId={task.id}
          turn={turn}
          isStreaming={task.status === 'running'}
          onOpenReference={onOpenReference}
          onPreviewImage={onPreviewImage}
        />
        {task.artifacts?.map((file) => (
          <TaskArtifact
            key={file.path}
            file={file}
            onOpen={() => onOpenFile(file.path, file.fileName)}
          />
        ))}
      </div>
    </div>
  )
}

export const BackgroundTaskPanel = (props: BackgroundPreviewProps) => (
  <div className="nc-task-panel" data-kind={props.task.kind}>
    {props.task.kind === 'terminal' ? (
      <TerminalOutput task={props.task} />
    ) : (
      <TaskConversation {...props} />
    )}
    <BackgroundTaskControls task={props.task} />
  </div>
)
