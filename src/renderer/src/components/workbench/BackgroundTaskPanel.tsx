import { Dropdown, Tooltip, App } from 'antd'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { TerminalTaskIcon } from './TerminalTaskIcon'
import { LuChevronDown, LuKeyboard } from 'react-icons/lu'
import { HiStop } from 'react-icons/hi2'
import { t } from '../../i18n'
import AssistantTurnCard from './AssistantTurnCard'
import { projectBackgroundTurn } from './assistantTurn'
import type { OpenableMarkdownReference } from '../markdownReference'
import type { ImageLightboxImage } from './ImageLightbox'
import type { AiArtifactRef } from '../../../../shared/types'
import {
  isBackgroundTaskActive,
  type BackgroundTask,
  type BackgroundTaskKind
} from '../../../../shared/workbench/backgroundTasks'
import { SubagentAvatar } from './PartnerAvatar'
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
    <SubagentAvatar
      {...getSubagentAvatar(task.avatarSeed || task.id)}
      size={size}
      waiting={task.status === 'waiting_approval'}
      completed={task.status === 'completed'}
      running={animated && task.status === 'running'}
    />
  )

const labelForKind = (kind: BackgroundTaskKind) => t(($) => $.workbench.backgroundTasks[kind])

export const TerminalInputIcon = () => (
  <Tooltip title={t(($) => $.workbench.backgroundTasks.canInput)}>
    <span
      className="inline-flex shrink-0 text-[var(--notion-text-soft)]"
      role="img"
      aria-label={t(($) => $.workbench.backgroundTasks.canInput)}
    >
      <LuKeyboard size={15} aria-hidden />
    </span>
  </Tooltip>
)

function elapsed(task: BackgroundTask, now: number) {
  const duration = Math.max(
    0,
    Math.floor(((task.finishedAt || now) - (task.startedAt || task.createdAt)) / 1000)
  )
  return [Math.floor(duration / 60), duration % 60].map((n) => String(n).padStart(2, '0')).join(':')
}

const TerminalMenuRow = ({ task }: { task: BackgroundTask }) => {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const command = task.messages[0]?.text || task.name
  const description =
    task.description?.trim() === command.trim() ? undefined : task.description?.trim()
  const keyboard = task.tty && task.status === 'running' && <TerminalInputIcon />
  return (
    <div
      className="flex h-12 min-w-0 items-center gap-3 text-[13px]"
      data-testid="workbench-terminal-menu-row"
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          {description ? (
            <span className="truncate">{description}</span>
          ) : (
            <code className="truncate text-xs" title={command}>
              {command}
            </code>
          )}
          {keyboard}
        </div>
        {description && (
          <code className="block truncate text-xs text-[var(--notion-text-soft)]" title={command}>
            {command}
          </code>
        )}
      </div>
      <span className="flex items-center gap-1.5 text-xs tabular-nums text-[var(--notion-text-soft)]">
        <span className="nc-task-signal text-[var(--notion-accent-blue)]" aria-hidden />
        {elapsed(task, now)}
      </span>
    </div>
  )
}

const TerminalButtons = ({ tasks, onOpen }: TaskButtonsProps) => {
  const [now, setNow] = useState(Date.now)
  const active: BackgroundTask[] = []
  let next = Infinity
  for (const task of tasks) {
    if (task.kind !== 'terminal' || !isBackgroundTaskActive(task.status)) continue
    const visibleAt = task.createdAt + 1000
    if (visibleAt <= now) active.push(task)
    else next = Math.min(next, visibleAt)
  }
  // Wake once at the next visibility threshold, without persisting UI state.
  useEffect(() => {
    if (!Number.isFinite(next)) return
    const timer = window.setTimeout(
      () => setNow(Math.max(next, Date.now())),
      Math.max(0, next - Date.now())
    )
    return () => window.clearTimeout(timer)
  }, [next])
  active.sort((a, b) => a.createdAt - b.createdAt)
  if (!active.length) return null
  const first = active[0]!
  const multiple = active.length > 1
  const label = t(($) => $.workbench.backgroundTasks.open, {
    value1: labelForKind('terminal'),
    count: active.length
  })
  const button = (
    <button
      type="button"
      aria-label={label}
      data-testid="workbench-background-terminal"
      className="inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-1.5 text-[13px] tabular-nums hover:bg-[var(--notion-surface-hover)]"
      onClick={multiple ? undefined : () => onOpen(first)}
    >
      <BackgroundTaskIcon task={first} animated size={18} />
      {multiple && (
        <>
          {active.length}
          <LuChevronDown size={12} aria-hidden />
        </>
      )}
    </button>
  )
  if (!multiple)
    return (
      <Tooltip
        title={first.description?.trim() || first.messages[0]?.text || label}
        placement="bottom"
      >
        {button}
      </Tooltip>
    )
  return (
    <Dropdown
      trigger={['click']}
      placement="bottomLeft"
      menu={{
        style: {
          width: 'min(368px, calc(100vw - 24px))',
          maxHeight: 'min(540px, 80vh)',
          overflowY: 'auto'
        },
        items: [
          {
            type: 'group',
            label: (
              <div className="flex items-center justify-between border-b border-[var(--notion-line)] pb-2">
                <strong className="text-[13px] text-[var(--notion-text)]">
                  {t(($) => $.workbench.backgroundTasks.activeTerminals)}
                </strong>
                <span className="text-xs">
                  {t(($) => $.workbench.backgroundTasks.count, { count: active.length })}
                </span>
              </div>
            ),
            children: active.map((task) => ({
              key: task.id,
              label: <TerminalMenuRow task={task} />
            }))
          }
        ],
        onClick: ({ key }) => {
          const task = active.find((item) => item.id === key)
          if (task) onOpen(task)
        }
      }}
    >
      {button}
    </Dropdown>
  )
}

type TaskButtonsProps = { tasks: BackgroundTask[]; onOpen: (task: BackgroundTask) => void }
export const BackgroundTaskButtons = ({ tasks, onOpen }: TaskButtonsProps) => {
  const children = tasks
    .filter((task) => task.kind === 'subagent' && isBackgroundTaskActive(task.status))
    .sort((a, b) => b.createdAt - a.createdAt)
  const first = children.find((task) => task.status === 'running') || children[0]
  const label = t(($) => $.workbench.backgroundTasks.open, {
    value1: labelForKind('subagent'),
    count: children.length
  })
  const button = first && (
    <button
      type="button"
      aria-label={label}
      data-testid="workbench-background-subagent"
      className="inline-flex size-8 items-center justify-center rounded-md text-[var(--notion-text-soft)] hover:bg-[var(--notion-surface-hover)]"
      onClick={children.length === 1 ? () => onOpen(first) : undefined}
    >
      <BackgroundTaskIcon task={first} animated size={23} />
    </button>
  )
  return (
    <div className="workbench-no-drag flex shrink-0 items-center gap-0.5">
      <TerminalButtons tasks={tasks} onOpen={onOpen} />
      {button && (
        <Tooltip title={label} placement="bottom">
          {children.length === 1 ? (
            button
          ) : (
            <Dropdown
              trigger={['click']}
              menu={{
                style: { maxHeight: 'min(540px, 80vh)', overflowY: 'auto' },
                items: children.map((task) => ({
                  key: task.id,
                  label:
                    task.status === 'queued'
                      ? `${task.name} · ${t(($) => $.workbench.backgroundTasks.queued)}`
                      : task.name
                })),
                onClick: ({ key }) => {
                  const task = children.find((item) => item.id === key)
                  if (task) onOpen(task)
                }
              }}
            >
              {button}
            </Dropdown>
          )}
        </Tooltip>
      )}
    </div>
  )
}

const BackgroundTaskControls = ({ task, tabTitle }: { task: BackgroundTask; tabTitle: string }) => {
  const { message } = App.useApp()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const closeButton = useRef<HTMLButtonElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (confirming) cancelButton.current?.focus()
  }, [confirming])
  const [now, setNow] = useState(Date.now)
  const active = isBackgroundTaskActive(task.status)
  const terminal = task.kind === 'terminal'
  const started = terminal || task.startedAt !== undefined
  useEffect(() => {
    if (!active || !started) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active, started, task.id])
  const title = terminal
    ? t(($) => $.workbench.backgroundTasks.close)
    : t(($) => $.workbench.backgroundTasks.terminate, { value1: task.name })
  const perform = async (action: 'interrupt' | 'close') => {
    if (busy) return
    setBusy(true)
    try {
      const ok = await window.api.backgroundTaskTerminate({
        partnerId: task.partnerId,
        taskId: task.id,
        action
      })
      if (!ok) message.warning(t(($) => $.workbench.backgroundTasks.detailsUnavailable))
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
      setConfirming(false)
    }
  }
  if (terminal && confirming && task.status === 'running') {
    const cancel = () => {
      if (busy) return
      setConfirming(false)
      requestAnimationFrame(() => closeButton.current?.focus())
    }
    const question = t(($) => $.workbench.backgroundTasks.confirmClose, { value1: tabTitle })
    return (
      <div
        className="nc-task-controls"
        data-status={task.status}
        role="group"
        aria-label={question}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            cancel()
          }
        }}
      >
        <span className="min-w-0 truncate" title={question}>
          {question}
        </span>
        <button
          type="button"
          ref={cancelButton}
          disabled={busy}
          className="ml-auto h-7 shrink-0 rounded-md px-2 hover:bg-[var(--notion-surface)]"
          onClick={cancel}
        >
          {t(($) => $.common.cancel)}
        </button>
        <button
          type="button"
          disabled={busy}
          data-testid="terminal-confirm-close"
          className="h-7 shrink-0 rounded-md px-2 text-[var(--notion-red)] hover:bg-[var(--notion-red-bg)]"
          onClick={() => void perform('close')}
        >
          {t(($) => $.workbench.backgroundTasks.confirmCloseLabel)}
        </button>
      </div>
    )
  }
  return (
    <div className="nc-task-controls" data-status={task.status}>
      <span className="nc-task-signal" aria-hidden />
      <span data-testid="workbench-background-task-status">
        {t(($) => $.workbench.backgroundTasks[task.status])}
      </span>
      {started && <span>{elapsed(task, now)}</span>}
      {active && (
        <div className="ml-auto flex shrink-0 gap-1.5">
          {terminal && task.tty && (
            <Tooltip title={t(($) => $.workbench.backgroundTasks.interrupt)}>
              <button
                type="button"
                className="h-7 rounded-md px-2 hover:bg-[var(--notion-surface)] hover:text-[var(--notion-text)]"
                disabled={busy || task.status !== 'running'}
                onClick={() => void perform('interrupt')}
                data-testid="workbench-background-task-interrupt"
              >
                {t(($) => $.workbench.backgroundTasks.interruptLabel)}
              </button>
            </Tooltip>
          )}
          <Tooltip title={title}>
            <button
              type="button"
              aria-label={title}
              ref={closeButton}
              disabled={busy || task.status === 'terminating'}
              data-testid="workbench-background-task-terminate"
              onClick={() => (terminal ? setConfirming(true) : void perform('close'))}
              className="nc-task-terminate"
            >
              <HiStop className="size-3.5" aria-hidden />
            </button>
          </Tooltip>
        </div>
      )}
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
            <span className="text-[var(--notion-accent-blue-on-dark)]">$ </span>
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
  title: string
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
        {task.status !== 'queued' && (
          <AssistantTurnCard
            compact
            messageId={task.id}
            turn={turn}
            isStreaming={task.status === 'running'}
            onOpenReference={onOpenReference}
            onPreviewImage={onPreviewImage}
          />
        )}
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
      <TerminalOutput key={props.task.id} task={props.task} />
    ) : (
      <TaskConversation {...props} />
    )}
    <BackgroundTaskControls key={props.task.id} task={props.task} tabTitle={props.title} />
  </div>
)
