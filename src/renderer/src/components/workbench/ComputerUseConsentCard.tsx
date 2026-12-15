import { useState } from 'react'
import { HiArrowTopRightOnSquare } from 'react-icons/hi2'
import type {
  AiApprovalBatchDecision,
  ComputerUseConsent,
  ComputerUsePermissionAction
} from '../../../../shared/types'
import { getRendererRuntime, t } from '../../i18n'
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
  'inline-flex items-center gap-1 text-[13px] text-[var(--notion-accent-blue)] hover:underline'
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
  const [revealed, setRevealed] = useState(false)
  const [failed, setFailed] = useState(false)
  const permissions = consent.kind === 'permissions'
  const title =
    consent.kind === 'application'
      ? t(($) => $.workbench.computerApp, { name: consent.name })
      : permissions
        ? t(($) => $.workbench.computerPermissions, {
            name: getRendererRuntime().distribution === 'international' ? 'NCurator' : '馆长'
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
    if (opened && action === 'reveal') setRevealed(true)
  }
  const blocked = busy || cancelling
  return (
    <WorkbenchInteractionCard
      itemLabel={t(($) => $.workbench.confirmOperation)}
      title={title}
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
            className={button + ' mr-auto'}
            disabled={blocked}
            onClick={() => submit({ itemId, action: 'reject' })}
          >
            {t(($) => $.workbench.computerDeny)}
          </button>
          {consent.kind === 'application' && consent.canRemember && (
            <button
              type="button"
              className={button + ' border border-[var(--notion-line-strong)]'}
              disabled={blocked}
              onClick={() => submit({ itemId, action: 'approve', remember: true })}
            >
              {t(($) => $.workbench.computerAlways)}
            </button>
          )}
          <button
            type="button"
            className="min-h-8 rounded-[7px] bg-[var(--notion-accent-blue)] px-3 text-[13px] font-medium text-white hover:brightness-95 disabled:opacity-50"
            data-testid={chatSelectors.approvalBatchSubmitButton}
            disabled={blocked}
            onClick={() => submit({ itemId, action: 'approve' })}
          >
            {allow}
          </button>
        </div>
      }
    >
      <div className="space-y-3 px-5 pb-4 text-[13px] leading-5 text-[var(--notion-text-soft)]">
        <p>{description}</p>
        {permissions && (
          <>
            <div className="divide-y divide-[var(--notion-line)] rounded-lg border border-[var(--notion-line)] px-3">
              {(['accessibility', 'screenRecording'] as const).map(
                (key) =>
                  consent[key] && (
                    <div
                      key={key}
                      className="flex items-center justify-between py-2 text-[var(--notion-text)]"
                    >
                      {key === 'accessibility'
                        ? t(($) => $.workbench.computerAccessibility)
                        : t(($) => $.workbench.computerRecording)}
                      <button
                        type="button"
                        className={link}
                        disabled={blocked}
                        onClick={() => void open(key)}
                      >
                        {t(($) => $.workbench.computerOpen)}
                        <HiArrowTopRightOnSquare />
                      </button>
                    </div>
                  )
              )}
            </div>
            <button
              type="button"
              className={link}
              disabled={blocked}
              onClick={() => void open('reveal')}
            >
              {revealed
                ? t(($) => $.workbench.computerRevealed)
                : t(($) => $.workbench.computerReveal)}
            </button>
          </>
        )}
      </div>
    </WorkbenchInteractionCard>
  )
}
