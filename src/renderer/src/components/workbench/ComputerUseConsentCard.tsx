import { useState } from 'react'
import { Tooltip } from 'antd'
import { Trans } from 'react-i18next'
import {
  LuAccessibility,
  LuAppWindow,
  LuArrowUpRight,
  LuFolderOpen,
  LuKeyboard,
  LuScreenShare,
  LuShieldCheck
} from 'react-icons/lu'
import { RiWechatFill } from 'react-icons/ri'
import type {
  AiApprovalBatchDecision,
  ComputerUseConsent,
  ComputerUsePermissionAction
} from '../../../../shared/types'
import { t } from '../../i18n'
import { chatSelectors, workbenchSelectors } from '../../testing/selectors'
import { WorkbenchInteractionCard } from './WorkbenchInteractionCard'

type Props = {
  consent: ComputerUseConsent
  itemId: string
  busy: boolean
  cancelling: boolean
  source?: string
  error?: string
  onCancel: () => void
  submit: (decision: AiApprovalBatchDecision) => void
}
const button =
  'min-h-8 rounded-[7px] px-3 text-[13px] font-medium transition-colors disabled:opacity-50 hover:bg-[var(--notion-surface)] focus-visible:outline-2 focus-visible:outline-[var(--notion-accent-blue)]'
const link =
  'inline-flex min-h-8 items-center gap-1 text-xs text-[var(--notion-accent-blue)] hover:underline'

function ConsentIcon({ consent }: { consent: ComputerUseConsent }) {
  const wechat = consent.kind === 'application' && /^(微信|WeChat|Weixin)$/iu.test(consent.name)
  const Icon = wechat
    ? RiWechatFill
    : consent.kind === 'permissions'
      ? LuShieldCheck
      : consent.kind === 'systemInput'
        ? LuKeyboard
        : LuAppWindow
  return (
    <span
      aria-hidden
      className={`mt-0.5 grid size-[39px] shrink-0 place-items-center rounded-[11px] ${
        wechat ? 'bg-[#10bc61] text-white' : 'bg-[var(--notion-surface)]'
      }`}
    >
      <Icon size={wechat ? 30 : 23} strokeWidth={wechat ? 0 : 1.7} />
    </span>
  )
}

export default function ComputerUseConsentCard({
  consent,
  itemId,
  busy,
  cancelling,
  source,
  error,
  onCancel,
  submit
}: Props) {
  const [failed, setFailed] = useState(false)
  const permissions = consent.kind === 'permissions'
  const title =
    consent.kind === 'application'
      ? t(($) => $.workbench.computerApp, { name: consent.name })
      : permissions
        ? t(($) => $.workbench.computerPermissions, {
            name: consent.name
          })
        : t(($) => $.workbench.computerInput)
  const description =
    consent.kind === 'application'
      ? t(($) => $.workbench.computerAppInfo, { name: consent.name })
      : permissions
        ? t(($) => $.workbench.computerPermissionsInfo)
        : t(($) => $.workbench.computerInputInfo)
  const allow = permissions
    ? t(($) => $.workbench.computerCheck)
    : consent.kind === 'application'
      ? t(($) => $.workbench.computerSession)
      : t(($) => $.workbench.computerInputAllow)
  const open = async (action: ComputerUsePermissionAction) => {
    const opened = await window.api.computerUsePermission(action).catch(() => false)
    setFailed(!opened)
  }
  const blocked = busy || cancelling
  return (
    <WorkbenchInteractionCard
      itemLabel={t(($) => $.workbench.confirmOperation)}
      title={title}
      intro={{ icon: <ConsentIcon consent={consent} />, description }}
      cancelLabel={t(($) => $.workbench.computerStop)}
      currentIndex={0}
      total={1}
      busy={busy}
      cancelling={cancelling}
      onCancel={onCancel}
      source={source}
      onPrevious={() => {}}
      onNext={() => {}}
      cardTestId={chatSelectors.approvalBatchCard}
      previousTestId={chatSelectors.approvalBatchPrevButton}
      nextTestId={chatSelectors.approvalBatchNextButton}
      cancelTestId={workbenchSelectors.sendButton}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--notion-line)] px-4 py-3">
          {(error || failed) && (
            <span role="alert" className="mr-auto text-xs text-red-500">
              {error || t(($) => $.workbench.couldNotSubmitPleaseTryAgain)}
            </span>
          )}
          <button
            type="button"
            className={button + ' mr-auto text-[var(--notion-text-soft)]'}
            disabled={blocked}
            onClick={() => submit({ itemId, action: 'reject' })}
          >
            {t(($) => $.workbench.computerDeny)}
          </button>
          {consent.kind === 'application' && consent.canRemember && (
            <Tooltip title={t(($) => $.workbench.computerAlwaysInfo)}>
              <button
                type="button"
                className={button + ' border border-[var(--notion-line-strong)]'}
                disabled={blocked}
                onClick={() => submit({ itemId, action: 'approve', remember: true })}
              >
                {t(($) => $.workbench.computerAlways)}
              </button>
            </Tooltip>
          )}
          <button
            type="button"
            className="min-h-8 rounded-[7px] bg-[var(--notion-text)] px-3.5 text-[13px] font-medium text-[var(--notion-page)] hover:opacity-85 disabled:opacity-50"
            data-testid={chatSelectors.approvalBatchSubmitButton}
            disabled={blocked}
            onClick={() => submit({ itemId, action: 'approve' })}
          >
            {allow}
          </button>
        </div>
      }
    >
      {permissions && (
        <div className="px-5 pb-3 text-[13px]">
          {(['accessibility', 'screenRecording'] as const).map(
            (key) =>
              consent[key] && (
                <div
                  key={key}
                  className="flex min-h-[41px] items-center justify-between gap-2 border-t border-[var(--notion-line)]"
                >
                  <span className="inline-flex items-center gap-[7px]">
                    {key === 'accessibility' ? (
                      <LuAccessibility size={16} />
                    ) : (
                      <LuScreenShare size={16} />
                    )}
                    {key === 'accessibility'
                      ? t(($) => $.workbench.computerAccessibility)
                      : t(($) => $.workbench.computerRecording)}
                  </span>
                  <button
                    type="button"
                    className={link}
                    disabled={blocked}
                    onClick={() => void open(key)}
                  >
                    {t(($) => $.workbench.computerOpen)}
                    <LuArrowUpRight size={14} />
                  </button>
                </div>
              )
          )}
          <div className="flex items-start gap-[7px] py-1.5 text-xs leading-5 text-[var(--notion-text-soft)]">
            <LuFolderOpen aria-hidden size={16} className="mt-0.5 shrink-0" />
            <p className="min-w-0">
              <Trans
                i18nKey={($) => $.workbench.computerReveal}
                components={{
                  reveal: (
                    <button
                      type="button"
                      className="mx-0.5 -my-1.5 whitespace-nowrap py-1.5 text-[var(--notion-accent-blue)] hover:underline"
                      disabled={blocked}
                      onClick={() => void open('reveal')}
                    />
                  )
                }}
              />
            </p>
          </div>
        </div>
      )}
    </WorkbenchInteractionCard>
  )
}
