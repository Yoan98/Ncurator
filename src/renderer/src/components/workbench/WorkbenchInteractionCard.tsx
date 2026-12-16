import { t } from '../../i18n'
import React from 'react'
import { Input, Spin } from 'antd'
import {
  HiArrowRight,
  HiArrowUp,
  HiCheck,
  HiChevronLeft,
  HiChevronRight,
  HiOutlinePencil,
  HiOutlineQuestionMarkCircle,
  HiOutlineShieldCheck,
  HiStop
} from 'react-icons/hi2'

const iconButtonClass =
  'inline-flex h-7 shrink-0 items-center justify-center rounded-[6px] text-[var(--notion-text-soft)] transition-colors hover:bg-[var(--notion-surface)] focus-visible:outline-2 focus-visible:outline-[var(--notion-accent-blue)] disabled:cursor-not-allowed disabled:opacity-35'

type CardProps = {
  source?: React.ReactNode
  title: string
  intro?: { icon: React.ReactNode; description: string }
  cancelLabel?: string
  itemLabel: '问题' | '操作确认'
  currentIndex: number
  total: number
  busy: boolean
  cancelling: boolean
  onPrevious: () => void
  onNext: () => void
  onCancel: () => void
  cardTestId: string
  previousTestId: string
  nextTestId: string
  cancelTestId: string
  onPrimaryAction?: () => void
  children?: React.ReactNode
  footer: React.ReactNode
}

export const WorkbenchInteractionCard: React.FC<CardProps> = (props) => (
  <section
    className="nc-timeline-layout-anchor flex max-h-[calc(100vh-120px)] min-w-0 flex-col overflow-hidden rounded-[12px] border border-[var(--notion-line-strong)] bg-[var(--notion-page)] text-[var(--notion-text)] shadow-[0_8px_24px_rgba(15,15,15,0.065)]"
    data-testid={props.cardTestId}
    onKeyDownCapture={(event) => {
      if (
        !props.onPrimaryAction ||
        event.key !== 'Enter' ||
        event.shiftKey ||
        event.altKey ||
        event.nativeEvent.isComposing ||
        event.keyCode === 229
      )
        return
      const button = event.target instanceof HTMLElement ? event.target.closest('button') : null
      // Only choice rows share the input's Enter shortcut. Links and explicit
      // permission buttons must activate their own action when focused.
      if (button && !button.hasAttribute('aria-pressed')) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat && !props.busy && !props.cancelling) props.onPrimaryAction()
    }}
  >
    <header className="flex shrink-0 items-center justify-between gap-2 px-[18px] pt-3">
      <div className="flex min-w-0 items-center gap-[7px] text-xs text-[var(--notion-text-soft)]">
        {props.itemLabel === t(($) => $.workbench.question) ? (
          <HiOutlineQuestionMarkCircle className="h-[15px] w-[15px] shrink-0" />
        ) : (
          <HiOutlineShieldCheck className="h-[15px] w-[15px] shrink-0" />
        )}
        <span className="shrink-0">{props.itemLabel}</span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {props.total > 1 && (
          <>
            <span
              className="mr-[7px] whitespace-nowrap text-xs text-[var(--notion-text-faint)] tabular-nums"
              data-testid={`${props.cardTestId}-position`}
            >
              {props.currentIndex + 1} / {props.total}
            </span>
            <button
              type="button"
              className={`${iconButtonClass} w-7`}
              aria-label={t(($) => $.workbench.previous, { value1: props.itemLabel })}
              disabled={props.currentIndex === 0 || props.busy || props.cancelling}
              onClick={props.onPrevious}
              data-testid={props.previousTestId}
            >
              <HiChevronLeft className="h-[15px] w-[15px]" />
            </button>
            <button
              type="button"
              className={`${iconButtonClass} w-7`}
              aria-label={t(($) => $.workbench.next2, { value1: props.itemLabel })}
              disabled={props.currentIndex >= props.total - 1 || props.busy || props.cancelling}
              onClick={props.onNext}
              data-testid={props.nextTestId}
            >
              <HiChevronRight className="h-[15px] w-[15px]" />
            </button>
          </>
        )}
        <button
          type="button"
          className={`${iconButtonClass} ml-1 ${props.cancelLabel ? 'whitespace-nowrap gap-1 px-2 text-xs' : 'w-7'}`}
          aria-label={
            props.cancelling
              ? t(($) => $.workbench.stoppingThisRun)
              : props.cancelLabel || t(($) => $.workbench.stopThisRun)
          }
          title={t(($) => $.workbench.stopThisRun)}
          disabled={props.cancelling}
          onClick={props.onCancel}
          data-testid={props.cancelTestId}
        >
          {props.cancelling ? <Spin size="small" /> : <HiStop className="h-3 w-3" />}
          {props.cancelLabel}
        </button>
      </div>
    </header>
    <div className="min-h-0 overflow-y-auto">
      {props.source && (
        <div className="mx-5 mt-2 flex min-w-0 items-center gap-2 break-words text-xs text-[var(--notion-text-soft)]">
          {props.source}
        </div>
      )}
      <div className="mx-5 mt-3 mb-[14px] flex items-start gap-[13px]">
        {props.intro?.icon}
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <div
            className="text-[15px] leading-[1.65] font-medium"
            data-testid={`${props.cardTestId}-title`}
          >
            {props.title}
          </div>
          {props.intro && (
            <p className="mt-1.5 text-[13px] leading-[1.65] text-[var(--notion-text-soft)]">
              {props.intro.description}
            </p>
          )}
        </div>
      </div>
      {props.children}
    </div>
    {props.footer}
  </section>
)

type ChoiceProps = {
  selected: boolean
  disabled: boolean
  index: number
  label: string
  description?: string
  recommended?: boolean
  multiple?: boolean
  onClick: () => void
  testId: string
}

export const WorkbenchInteractionChoice: React.FC<ChoiceProps> = (props) => (
  <button
    type="button"
    aria-pressed={props.selected}
    disabled={props.disabled}
    onClick={props.onClick}
    data-testid={props.testId}
    className={`flex min-h-[46px] w-full items-center gap-3 rounded-[8px] p-2.5 text-left text-sm transition-colors outline-none focus-visible:bg-[var(--notion-surface-hover)] disabled:cursor-not-allowed disabled:opacity-45 ${props.selected ? 'bg-[var(--notion-surface)]' : 'hover:bg-[var(--notion-surface-sunken)]'}`}
  >
    <span
      aria-hidden="true"
      className={`inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[5px] border text-xs ${props.selected ? 'border-[var(--notion-accent)] bg-[var(--notion-accent)] text-[var(--notion-accent-contrast)]' : 'border-[var(--notion-line-strong)] bg-[var(--notion-page)] text-[var(--notion-text-soft)]'}`}
    >
      {props.multiple ? props.selected && <HiCheck className="h-3.5 w-3.5" /> : props.index + 1}
    </span>
    <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
      {props.label}
      {props.recommended && (
        <span className="ml-2 inline-flex h-5 items-center rounded-full bg-[var(--notion-blue-bg)] px-2 align-middle text-xs leading-none font-medium whitespace-nowrap text-[var(--notion-blue)]">
          {t(($) => $.common.recommended)}
        </span>
      )}
      {props.description && (
        <span className="block text-xs text-[var(--notion-text-soft)]">{props.description}</span>
      )}
    </span>
  </button>
)

type FooterProps = {
  value: string
  placeholder: string
  submitting: boolean
  inputDisabled: boolean
  disabled: boolean
  label: string
  next: boolean
  expanded?: boolean
  secondaryActions?: React.ReactNode
  hint?: string
  error?: string
  onChange: (value: string) => void
  onSubmit: () => void
  inputTestId: string
  submitTestId: string
}

export const WorkbenchInteractionFooter: React.FC<FooterProps> = (props) => (
  <div
    className={`shrink-0 px-[18px] pb-4 ${props.expanded ? '' : 'mt-[15px] border-t border-[var(--notion-line)] pt-[14px]'}`}
  >
    <div className={`flex items-start gap-2 ${props.expanded ? '' : 'px-[11px]'}`}>
      {!props.expanded && (
        <HiOutlinePencil
          aria-hidden="true"
          className="mt-[10px] h-[15px] w-[15px] shrink-0 text-[var(--notion-text-faint)]"
        />
      )}
      <Input.TextArea
        autoSize={{ minRows: props.expanded ? 3 : 1, maxRows: 6 }}
        aria-label={props.placeholder}
        placeholder={props.placeholder}
        value={props.value}
        disabled={props.inputDisabled || props.submitting}
        onChange={(event) => props.onChange(event.target.value)}
        data-testid={props.inputTestId}
        className={`min-w-0 flex-1 ${props.expanded ? '' : 'nc-workbench-interaction-inline-input'}`}
      />
    </div>
    {props.error && (
      <div role="alert" className="mt-2 break-words text-xs text-[var(--notion-red)]">
        {props.error}
      </div>
    )}
    <div
      className={`flex flex-wrap items-center justify-between pt-2.5 ${props.secondaryActions ? 'gap-2' : 'gap-3'}`}
    >
      {props.secondaryActions ?? (
        <span
          aria-live="polite"
          className="min-w-0 break-words text-xs text-[var(--notion-text-faint)]"
        >
          {props.hint}
        </span>
      )}
      <button
        type="button"
        onClick={props.onSubmit}
        disabled={props.disabled || props.submitting || props.inputDisabled}
        data-testid={props.submitTestId}
        className="ml-auto inline-flex min-h-8 shrink-0 items-center justify-center gap-1.5 rounded-[6px] bg-[var(--notion-accent)] px-3 py-[5px] text-[13px] leading-[22px] font-medium text-[var(--notion-accent-contrast)] focus-visible:outline-2 focus-visible:outline-[var(--notion-accent-blue)] disabled:cursor-not-allowed disabled:bg-[var(--notion-surface)] disabled:text-[var(--notion-text-faint)]"
      >
        {props.label}
        {props.submitting ? (
          <Spin size="small" />
        ) : props.next ? (
          <HiArrowRight className="h-3.5 w-3.5" />
        ) : props.secondaryActions ? null : (
          <HiArrowUp className="h-3.5 w-3.5" />
        )}
      </button>
    </div>
  </div>
)
