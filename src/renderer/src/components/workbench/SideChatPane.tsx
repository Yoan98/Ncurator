import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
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
  PartnerRunSnapshot,
  PartnerSnapshotResponse
} from '../../../../shared/types'
import { hasChatSubmissionContent } from '../../../../shared/chatContent'
import { isTaskReceipt } from '../../../../shared/workbench/backgroundTasks'
import { t } from '../../i18n'
import type { AssistantTurnViewModel, WorkbenchContextUsage } from './types'
import type { ComposerDraftValue } from './composer/types'
import WorkbenchComposer, { type WorkbenchComposerProps } from './WorkbenchComposer'
import HumanInteractionCard from './HumanInteractionCard'
import ApprovalInteractionCard from './ApprovalInteractionCard'
import AssistantTurnCard from './AssistantTurnCard'
import { ConversationTaskReceipt } from './AssistantActivity'
import UserMessageBody from './UserMessageBody'
import { ChatSelectionToolbar, QuoteGroup, QuoteNavigation } from './ChatQuotes'
import { useViewedCompletion } from './useViewedCompletion'
import { readContextUsage } from '../../services/contextUsage'
import { indexTerminalTasks } from './conversationProcesses'
import { useBackgroundTasks } from './useBackgroundTasks'
import { useConversationProcesses } from './useConversationProcesses'

export type SideDraft = {
  draft: ComposerDraftValue
  version: number
  sent: boolean
  busy: boolean
  submitting: boolean
}

type Props = {
  id: string
  state: SideDraft
  unread: boolean
  selectedManagedWindow?: number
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
    | 'contextUsage'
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
  selectedManagedWindow,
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
  const turnsByMessage = useMemo(
    () => Object.fromEntries(Object.values(turns).map((turn) => [turn.messageId, turn])),
    [turns]
  )
  const tasks = useBackgroundTasks(id)
  const tasksById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks])
  const terminalsByRun = useMemo(() => indexTerminalTasks(tasks), [tasks])
  const processes = useConversationProcesses(snapshot.messages, turnsByMessage, tasksById)
  const [cancelling, setCancelling] = useState(false)
  const [contextUsage, setContextUsage] = useState<WorkbenchContextUsage | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const pauseFollow = useCallback(() => {
    follow.current = false
  }, [])
  const refresh = useRef<() => void>(() => {})
  const update = useRef(onChange)
  update.current = onChange
  const activeId = snapshot.activeRuns[0]?.run.id
  const question = snapshot.pendingQuestions?.[0]
  const approval = snapshot.pendingApprovals?.[0]
  const last = snapshot.messages.at(-1)
  const modelConfigId = composer.modelSelection.mainModel?.configId
  const modelName = composer.modelSelection.mainModel?.modelName
  useEffect(() => {
    let revision = 0
    const refreshUsage = async () => {
      const requestId = ++revision
      try {
        const usage = await readContextUsage({
          partnerId: id,
          mainModel: modelConfigId && modelName ? { configId: modelConfigId, modelName } : null
        })
        if (requestId === revision) setContextUsage(usage)
      } catch (error) {
        if (requestId === revision) console.warn('Failed to refresh side chat context usage', error)
      }
    }
    const unsubscribe = window.api.onAiRunEvent((event) => {
      if (event.sideChatId !== id || event.internal) return
      if (
        event.type === 'context_budget_evaluated' ||
        event.type === 'context_compaction_completed' ||
        event.type === 'run_completed' ||
        event.type === 'run_cancelled' ||
        event.type === 'run_failed'
      ) {
        void refreshUsage()
      }
    })
    void refreshUsage()
    return () => {
      revision++
      unsubscribe()
    }
  }, [id, modelConfigId, modelName, selectedManagedWindow])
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
  const { draft } = state
  const hasContent = hasChatSubmissionContent(
    draft.contentNodes,
    draft.attachments,
    activeId ? 'append' : 'start',
    draft.quotes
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
        quotes: draft.quotes?.length ? draft.quotes : undefined,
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
  const renderInput = (item: ChatMessage) => {
    if (isTaskReceipt(item)) {
      return processes.isReceiptVisible(item) ? (
        <ConversationTaskReceipt key={item.id} message={item} tasksById={tasksById} />
      ) : null
    }
    return (
      <div
        key={item.id}
        data-message-id={item.id}
        data-message-pending={item.pending ? 'true' : undefined}
        className={`group/user-message flex min-w-0 flex-col items-end ${item.pending ? 'opacity-60' : ''}`}
      >
        <QuoteGroup quotes={item.quotes ?? []} />
        {renderAttachments(item)}
        <UserMessageBody
          onOpenFile={onOpenFile}
          onToggle={pauseFollow}
          messageId={item.id}
          contentNodes={item.contentNodes ?? [{ kind: 'text', text: item.content }]}
        />
      </div>
    )
  }
  const pane = (
    <section className="nc-side-chat" data-testid="side-chat">
      <ChatSelectionToolbar
        viewport={scroll}
        onAdd={(parts) =>
          onChange({ draft: { ...draft, quotes: [...(draft.quotes ?? []), ...parts] } })
        }
      />
      <div
        className="nc-document-scroll [--nc-composer-overlap:0px]"
        ref={scroll}
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 52
        }}
      >
        {!last ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-[var(--notion-text-soft)]">
            <LuMessageCirclePlus size={28} />
            <strong className="mt-1 text-base font-medium text-[var(--notion-text)]">
              {t(($) => $.workbench.sideTitle)}
            </strong>
            <span className="text-[13px]">{t(($) => $.workbench.sideHint)}</span>
          </div>
        ) : (
          <div className="nc-document">
            {snapshot.messages.map((item) => {
              if (item.role === 'system' || processes.anchored.has(item.id)) return null
              if (item.role === 'user') return renderInput(item)
              const turn = turnsByMessage[item.id]
              const runId = turn?.runId || item.runId || item.id
              return (
                <div key={item.id} data-message-id={item.id} className="w-full">
                  <AssistantTurnCard
                    messageId={item.id}
                    partnerAvatar={composer.partnerAvatar}
                    turn={turn}
                    process={processes.forMessage(item, renderInput)}
                    isStreaming={activeId === runId}
                    isLatestMessage={item.id === last.id}
                    tasksById={tasksById}
                    terminalTasks={terminalsByRun.get(runId)}
                    onPreviewImage={composer.onPreviewImage}
                    onOpenReference={onOpenReference}
                  />
                </div>
              )
            })}
          </div>
        )}
      </div>
      <div className="nc-side-compose">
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
            contextUsage={contextUsage}
            submitDisabledReason={hasContent ? composer.submitDisabledReason : null}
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
        <p className="mt-2 text-center text-xs leading-4 text-[var(--notion-text-soft)]">
          {t(($) => $.workbench.aiContentNotice)}
        </p>
      </div>
    </section>
  )
  return (
    <QuoteNavigation partnerId={id} viewport={scroll} pauseFollow={pauseFollow}>
      {pane}
    </QuoteNavigation>
  )
}
