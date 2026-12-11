import { Dropdown, Tooltip, App } from 'antd'
import { useEffect, useRef, useState } from 'react'
import { LuTerminal } from 'react-icons/lu'
import { HiStop } from 'react-icons/hi2'
import { t } from '../../i18n'
import MarkdownRenderer from '../MarkdownRenderer'
import type { AiArtifactRef } from '../../../../shared/types'
import {
  isBackgroundTaskActive,
  type BackgroundTask,
  type BackgroundTaskKind
} from '../../../../shared/workbench/backgroundTasks'
import PartnerAvatar from './PartnerAvatar'
import { getSubagentAvatar } from './utils'
import ImageAttachmentPreview from './composer/AttachmentFileIcon'

export const useBackgroundTasks = (partnerId: string | null) => {
  const [snapshot, setSnapshot] = useState<{ partnerId: string; tasks: BackgroundTask[] }>()
  useEffect(() => {
    if (!partnerId) return
    let disposed = false
    const received = new Set<string>()
    const unsubscribe = window.api.onAiRunEvent((event) => {
      if (event.type !== 'background_task_updated' || event.task.partnerId !== partnerId) return
      received.add(event.task.id)
      setSnapshot((previous) => ({
        partnerId,
        tasks: [
          ...(previous?.partnerId === partnerId
            ? previous.tasks.filter((task) => task.id !== event.task.id)
            : []),
          event.task
        ]
      }))
    })
    void window.api
      .backgroundTaskList(partnerId)
      .then((tasks) => {
        if (disposed) return
        setSnapshot((previous) => ({
          partnerId,
          tasks: [
            ...tasks.filter((task) => !received.has(task.id)),
            ...(previous?.partnerId === partnerId
              ? previous.tasks.filter((task) => received.has(task.id))
              : [])
          ]
        }))
      })
      .catch((error) => console.error('[BACKGROUND-TASKS]', error))
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [partnerId])
  return snapshot?.partnerId === partnerId ? snapshot?.tasks || [] : []
}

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
    <LuTerminal aria-hidden className="shrink-0" size={size} />
  ) : (
    <PartnerAvatar
      {...(task.kind === 'drawing'
        ? { shape: 'cloud', color: 'orange' }
        : getSubagentAvatar(task.avatarSeed || task.id))}
      size={size}
      activity={animated ? (task.kind === 'drawing' ? 'paint' : 'run') : undefined}
      animated={animated && task.status === 'running'}
    />
  )

const labelForKind = (kind: BackgroundTaskKind) => t(($) => $.workbench.backgroundTasks[kind])

export const BackgroundTaskButtons = ({
  tasks,
  onOpen
}: {
  tasks: BackgroundTask[]
  onOpen: (task: BackgroundTask) => void
}) => (
  <div className="workbench-no-drag flex shrink-0 items-center gap-0.5">
    {(['terminal', 'subagent', 'drawing'] as const).map((kind) => {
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

export const BackgroundTaskControls = ({ task }: { task: BackgroundTask }) => {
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
  const title = t(($) => $.workbench.backgroundTasks.terminate, { value1: task.name })
  return (
    <div className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs tabular-nums text-[var(--notion-text-soft)]">
      <span data-testid="workbench-background-task-status">
        {t(($) => $.workbench.backgroundTasks[task.status])}
      </span>
      <span aria-hidden>·</span>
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
            className="inline-flex size-7 items-center justify-center rounded-md hover:bg-[var(--notion-red-bg)] hover:text-[var(--notion-red)] disabled:opacity-50"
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
  const latest = useRef(task)
  latest.current = task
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
        if (page.hasMore || isBackgroundTaskActive(latest.current.status)) {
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
  }, [task.id, task.partnerId])
  return (
    <div className="flex h-full min-h-0 flex-col gap-2 p-3">
      <pre
        ref={viewport}
        tabIndex={0}
        aria-label={t(($) => $.workbench.backgroundTasks.output)}
        data-testid="workbench-background-terminal-output"
        className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all rounded-md bg-[#101010] p-3 font-mono text-xs leading-6 text-[#d5d5d5]"
      >
        {task.messages[0]?.text ? (
          <>
            <span className="text-[#7fdb9c]">$ </span>
            {task.messages[0].text}
            {'\n'}
          </>
        ) : null}
        {output}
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

export const BackgroundTaskPanel = ({
  task,
  onOpenFile
}: {
  task: BackgroundTask
  onOpenFile: (filePath: string, fileName: string) => void
}) =>
  task.kind === 'terminal' ? (
    <TerminalOutput key={task.id} task={task} />
  ) : (
    <div
      className="flex h-full flex-col gap-3 overflow-auto px-4 py-3 text-sm"
      data-testid="workbench-background-conversation"
    >
      {task.messages.map((item) => (
        <div
          key={item.id}
          className={
            item.kind === 'request'
              ? 'max-w-[92%] self-end whitespace-pre-wrap break-words rounded-xl bg-[var(--notion-surface)] px-3 py-2'
              : 'whitespace-pre-wrap break-words'
          }
        >
          {item.kind === 'result' ? (
            <MarkdownRenderer
              content={item.text}
              variant="thought"
              onOpenReference={(reference) => {
                const file = task.artifacts?.find((artifact) => artifact.path === reference.path)
                if (file) onOpenFile(file.path, file.fileName)
              }}
            />
          ) : (
            item.text
          )}
        </div>
      ))}
      {task.artifacts?.map((file) => (
        <TaskArtifact
          key={file.path}
          file={file}
          onOpen={() => onOpenFile(file.path, file.fileName)}
        />
      ))}
    </div>
  )
