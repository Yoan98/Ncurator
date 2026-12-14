import { Tooltip } from 'antd'
import { useState } from 'react'
import { BsTerminalX } from 'react-icons/bs'
import { t } from '../../i18n'
import PartnerAvatar from './PartnerAvatar'
import { getSubagentAvatar } from './utils'

type Props = {
  label?: string
  avatarSeed?: string
  terminal?: boolean
  running?: boolean
  failed?: boolean
  state: string
  detail?: string
  showStatus?: boolean
  onClick?: () => void
}

/** The parent is an inline-size container so only the label shrinks in narrow conversations. */
export default function TaskProcessRow({
  label,
  avatarSeed,
  terminal,
  running,
  failed,
  state,
  detail,
  showStatus,
  onClick,
  ...attributes
}: Props) {
  const [open, setOpen] = useState(false)
  const terminalNotice = terminal
    ? t(($) => $.workbench.backgroundTasks.manuallyTerminated)
    : undefined
  const action = onClick ? t(($) => $.workbench.backgroundTasks.viewDetails) : undefined
  return (
    <Tooltip
      trigger={['hover', 'focus']}
      open={open}
      onOpenChange={setOpen}
      title={
        <div
          data-testid="task-process-tooltip"
          className="max-h-[50vh] overflow-y-auto [overflow-wrap:anywhere]"
        >
          <div>{terminalNotice ?? [label, state].filter(Boolean).join(' · ')}</div>
          {!terminal && detail && <div>{detail}</div>}
        </div>
      }
    >
      <button
        {...attributes}
        type="button"
        aria-label={[action, label, terminalNotice ?? state].filter(Boolean).join(' · ')}
        aria-disabled={!onClick}
        onClick={
          onClick &&
          (() => {
            setOpen(false)
            onClick()
          })
        }
        className={`group/task flex min-h-[22px] w-fit min-w-0 max-w-full items-center gap-[5px] rounded-sm text-left text-[13px] outline-none leading-[22px] text-[var(--notion-text-soft)] focus-visible:ring-1 focus-visible:ring-[var(--notion-text-faint)] ${onClick ? 'cursor-pointer' : 'cursor-default'}`}
      >
        {terminal ? (
          <BsTerminalX
            aria-hidden="true"
            data-process-icon-kind="terminal-terminated"
            className="h-4 w-4 shrink-0 p-px"
          />
        ) : avatarSeed ? (
          <PartnerAvatar
            {...getSubagentAvatar(avatarSeed)}
            size={16}
            activity="run"
            animated={!!running}
          />
        ) : null}
        {label && (
          <span
            className={`min-w-0 truncate group-hover/task:text-[var(--notion-text)] group-focus-visible/task:text-[var(--notion-text)] ${terminal ? 'max-w-[min(204px,52cqi)]' : 'max-w-[min(8em,36cqi)]'} ${showStatus && onClick ? 'decoration-[var(--notion-text-faint)] underline-offset-[3px] group-hover/task:underline group-focus-visible/task:underline' : ''}`}
          >
            {label}
          </span>
        )}
        {showStatus && (
          <span
            className={`shrink-0 whitespace-nowrap ${failed ? 'text-[var(--notion-red)]' : 'text-[var(--notion-text-faint)]'}`}
          >
            {label && '· '}
            {state}
          </span>
        )}
      </button>
    </Tooltip>
  )
}
