import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode
} from 'react'
import { App } from 'antd'
import { LuMessageCirclePlus } from 'react-icons/lu'
import type {
  AiRunEvent,
  ChatMessage,
  ChatQuote,
  PartnerRunSnapshot,
  PartnerSnapshotResponse
} from '../../../../shared/types'
import { hasChatSubmissionContent } from '../../../../shared/chatContent'
import { t } from '../../i18n'
import type { AssistantTurnViewModel } from './types'
import type { ComposerDraftValue } from './composer/types'
import WorkbenchComposer, { type WorkbenchComposerProps } from './WorkbenchComposer'
import HumanInteractionCard from './HumanInteractionCard'
import ApprovalInteractionCard from './ApprovalInteractionCard'
import AssistantTurnCard from './AssistantTurnCard'
import UserMessageBody from './UserMessageBody'
import { QuoteGroup } from './ChatQuotes'
import { useViewedCompletion } from './useViewedCompletion'

export type SideDraft = {
  draft: ComposerDraftValue
  quotes: ChatQuote[]
  version: number
  sent: boolean
  busy: boolean
  submitting: boolean
}

type Props = {
  id: string
  state: SideDraft
  unread: boolean
  onChange: (change: Partial<SideDraft>, title?: string) => void
  onViewed: () => void
  renderAttachments: (item: ChatMessage) => ReactNode
  composer: Omit<
    WorkbenchComposerProps,
    | 'onDraftChange'
    | 'onCancel'
    | 'onSubmit'
    | 'loading'
    | 'canSubmit'
    | 'showCancel'
    | 'draftValue'
    | 'draftKey'
    | 'requestAttachmentTarget'
  >
  fromSnapshot: (run: PartnerRunSnapshot) => AssistantTurnViewModel
  reduce: (turn: AssistantTurnViewModel, event: AiRunEvent) => AssistantTurnViewModel
  onOpenReference: ComponentProps<typeof AssistantTurnCard>['onOpenReference']
  onOpenFile: ComponentProps<typeof UserMessageBody>['onOpenFile']
}
export default function SideChatPane({
  id,
  state,
  unread,
  onChange,
  onViewed,
  composer,
  fromSnapshot,
  reduce,
  onOpenReference,
  onOpenFile,
  renderAttachments
}: Props) {
  const { message } = App.useApp()
  const [snapshot, setSnapshot] = useState<PartnerSnapshotResponse>({
    messages: [],
    activeRuns: []
  })
  const [turns, setTurns] = useState<Record<string, AssistantTurnViewModel>>({})
  const [cancelling, setCancelling] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLDivElement>(null)
  const previousQuoteCount = useRef(0)
  useEffect(() => {
    if (state.quotes.length > previousQuoteCount.current)
      input.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus()
    previousQuoteCount.current = state.quotes.length
  }, [state.quotes.length])
  const follow = useRef(true)
  const refresh = useRef<() => void>(() => {})
  const update = useRef(onChange)
  update.current = onChange
  const activeId = snapshot.activeRuns[0]?.run.id
  const question = snapshot.pendingQuestions?.[0]
  const approval = snapshot.pendingApprovals?.[0]
  const last = snapshot.messages.at(-1)
  useViewedCompletion(id, unread && !activeId, scroll, last?.id, onViewed)
  useLayoutEffect(() => {
    if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [snapshot, turns])
  useEffect(() => {
    let revision = 0,
      disposed = false
    const load = async () => {
      const own = ++revision
      const data = await window.api.partnerSnapshotGet({ partnerId: id })
      if (disposed || revision !== own) return
      setSnapshot(data)
      setTurns(
        Object.fromEntries((data.runs ?? data.activeRuns).map((s) => [s.run.id, fromSnapshot(s)]))
      )
      update.current({ busy: Boolean(data.activeRuns.length), sent: Boolean(data.messages.length) })
    }
    refresh.current = () => {
      void load().catch((e) => {
        if (!disposed) void message.error(String(e))
      })
    }
    const unsubscribe = window.api.onAiRunEvent((event) => {
      if (event.sideChatId !== id || event.internal || event.type === 'llm_stream_delta') return
      if (
        event.type.startsWith('run_') ||
        event.type.startsWith('human_interaction_') ||
        event.type.startsWith('approval_batch_')
      ) {
        refresh.current()
        return
      }
      setTurns((prev) => {
        const current = prev[event.runId]
        return current ? { ...prev, [event.runId]: reduce(current, event) } : prev
      })
    })
    refresh.current()
    return () => {
      disposed = true
      unsubscribe()
      refresh.current = () => {}
    }
  }, [id, message, fromSnapshot, reduce])
  const { draft, quotes } = state
  const hasContent = hasChatSubmissionContent(
    draft.contentNodes,
    draft.attachments,
    activeId ? 'append' : 'start'
  )
  const canSubmit =
    !state.submitting &&
    !composer.submitDisabledReason &&
    Boolean(composer.modelSelection.mainModel) &&
    hasContent
  const submit = async () => {
    if (!canSubmit) return
    onChange({ submitting: true })
    try {
      const result = await window.api.chatSubmit({
        partnerId: id,
        contentNodes: draft.contentNodes,
        attachments: draft.attachments,
        quotes: quotes.length ? quotes : undefined,
        preference: composer.aiPreference,
        executionPermission: composer.executionPermission,
        mainModel: composer.modelSelection.mainModel ?? undefined
      })
      if (!result.success) throw new Error(result.error)
      follow.current = true
      onChange(
        {
          draft: {
            input: '',
            contentNodes: [],
            selectedReferences: [],
            attachments: [],
            assetBucketId: null
          },
          quotes: [],
          version: state.version + 1,
          sent: true,
          busy: true
        },
        !state.sent ? draft.input.trim().slice(0, 38) || draft.attachments?.[0]?.name : undefined
      )
      refresh.current()
    } catch (error) {
      void message.error(String(error))
    } finally {
      onChange({ submitting: false })
    }
  }
  const cancel = async () => {
    const runId = question?.runId ?? approval?.runId ?? activeId
    if (!runId) return
    setCancelling(true)
    try {
      const childId = approval?.source?.childRunId
      if (childId) await window.api.backgroundTaskTerminate({ partnerId: id, taskId: childId })
      else await window.api.aiRunCancel(runId)
      refresh.current()
    } catch (error) {
      void message.error(String(error))
    } finally {
      setCancelling(false)
    }
  }
  return (
    <section className="nc-side-chat" data-testid="side-chat">
      <div
        className="nc-side-feed"
        ref={scroll}
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 52
        }}
      >
        {!last && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-[var(--notion-text-soft)]">
            <LuMessageCirclePlus size={28} />
            <strong className="mt-1 text-base font-medium text-[var(--notion-text)]">
              {t(($) => $.workbench.sideTitle)}
            </strong>
            <span className="text-[13px]">{t(($) => $.workbench.sideHint)}</span>
          </div>
        )}
        {snapshot.messages.map((item) => {
          if (item.role === 'system') return null
          const turn = item.runId
            ? turns[item.runId]
            : Object.values(turns).find((entry) => entry.messageId === item.id)
          return (
            <div key={item.id} data-message-id={item.id} className="my-5">
              {item.role === 'user' ? (
                <div className="flex min-w-0 flex-col items-end">
                  <QuoteGroup quotes={item.quotes ?? []} />
                  {renderAttachments(item)}
                  <UserMessageBody
                    onOpenFile={onOpenFile}
                    messageId={item.id}
                    contentNodes={item.contentNodes ?? [{ kind: 'text', text: item.content }]}
                  />
                </div>
              ) : (
                <AssistantTurnCard
                  messageId={item.id}
                  turn={turn}
                  isStreaming={Boolean(activeId && activeId === turn?.runId)}
                  isLatestMessage={item.id === last?.id}
                  onPreviewImage={composer.onPreviewImage}
                  onOpenReference={onOpenReference}
                />
              )}
            </div>
          )
        })}
      </div>
      <div ref={input} className="nc-side-compose">
        {question ? (
          <HumanInteractionCard
            key={question.interaction.interactionId}
            interaction={question.interaction}
            cancelling={cancelling}
            onCancel={() => void cancel()}
            onSubmit={async (answers) => {
              const result = await window.api.aiRunHumanInteractionSubmit({
                runId: question.runId,
                interactionId: question.interaction.interactionId,
                answers
              })
              if (!result.success)
                throw new Error(result.error || t(($) => $.workbench.couldNotSubmitAnswers))
              refresh.current()
            }}
          />
        ) : approval ? (
          <ApprovalInteractionCard
            key={approval.batchId}
            items={approval.items}
            source={approval.source}
            partnerName={composer.partnerName}
            cancelling={cancelling}
            onCancel={() => void cancel()}
            onSubmit={async (decisions) => {
              const result = await window.api.aiRunApprovalBatchDecide({
                runId: approval.runId,
                batchId: approval.batchId,
                decisions
              })
              if (!result.success)
                throw new Error(result.error || t(($) => $.workbench.couldNotSubmitTheReview))
              refresh.current()
            }}
          />
        ) : (
          <WorkbenchComposer
            {...composer}
            submitDisabledReason={hasContent ? composer.submitDisabledReason : null}
            quotesSlot={<QuoteGroup quotes={quotes} onChange={(quotes) => onChange({ quotes })} />}
            draftKey={id + '-' + state.version}
            draftValue={draft}
            onDraftChange={(draft) => onChange({ draft })}
            canSubmit={canSubmit}
            loading={Boolean(activeId)}
            cancelling={cancelling}
            showCancel={Boolean(activeId)}
            onSubmit={() => void submit()}
            onCancel={() => void cancel()}
            requestAttachmentTarget={async () => ({
              partnerId: id,
              assetBucketId: draft.assetBucketId || crypto.randomUUID()
            })}
          />
        )}
      </div>
    </section>
  )
}
