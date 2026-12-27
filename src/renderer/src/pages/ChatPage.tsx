import { NativeOverlay } from '../components/workbench/NativeOverlay'
import { measurePartnerSwitch } from '../services/clientPerformance'
import SideChatPane from '../components/workbench/SideChatPane'
import { useSideDrafts, temporaryPanels } from '../components/workbench/sideSessionState'
import { ChatSelectionToolbar, QuoteGroup, QuoteNavigation } from '../components/workbench/ChatQuotes'
import { useViewedCompletion } from '../components/workbench/useViewedCompletion'
import { LuGripVertical } from 'react-icons/lu'
import {
  VideoFeedbackContext,
  type VideoEditorHandle,
  type VideoFeedbackState
} from '../components/workbench/composer/VideoFeedbackContext'
import { videoFeedback } from '../../../shared/videoFeedback'
import { presentRunFailureText } from '../../../shared/llmFailureText'
import { messageTimeLabel } from '../i18n/systemText'
import { t, getProductName, getContactUrl, getRendererRuntime } from '../i18n'
import { useDesktopAccount } from '../contexts/DesktopAccountContext'
import FileIcon from '../components/FileIcon'
import { isVideoPreviewSource } from '../../../shared/preview'
import { isAudioPreviewSource } from '../../../shared/audioFiles'
import { audioDisplayName } from '../components/media/audioPlayback'
import { AudioPanelContext } from '../components/media/audioPanelContext'
import { decodeMarkdownHref } from '../../../shared/markdownLink'
import {
  flushAllTextFiles,
  flushReferencedTextFiles
} from '../components/fileRenders/pendingTextSaves'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { App as AntdApp, Input, Modal, Tooltip } from 'antd'
import {
  HiOutlineArrowDown,
  HiOutlineClipboardDocument,
  HiOutlineClock,
  HiOutlineBookOpen,
  HiOutlinePencilSquare,
  HiOutlineQuestionMarkCircle,
  HiTrash
} from 'react-icons/hi2'
import { LuPlus } from 'react-icons/lu'
import { BsPinAngle, BsPinAngleFill } from 'react-icons/bs'
import type {
  AiArtifactRef,
  AiFileChangeRecord,
  AiRunEvent,
  AiRunRecord,
  BrowserTabState,
  ChatAttachment,
  ChatMessage,
  ChatQuote,
  ChatMessageContentNode,
  VideoFeedbackNode,
  DocumentSelectionNode,
  Partner,
  PartnerListItem,
  PartnerRunSnapshot,
  PartnerUiPanelState,
  PartnerUiStateV1,
  PartnerAvatarShape,
  PartnerAvatarColor,
  LLMConfig,
  LlmRemoteModel,
  ScheduledTask,
  SelectedReference,
  WorkbenchModelSelection,
  WorkspaceListItem,
  WorkspaceTreeEntry,
  PendingHumanInteraction,
  AskUserQuestionResult,
  AiRunHumanInteractionRequest,
  AiApprovalBatchDecision
} from '../../../shared/types'
import { PARTNER_AVATAR_SHAPES, PARTNER_AVATAR_COLORS } from '../../../shared/types'
import { NO_EFFECTIVE_FILE_CHANGE_MESSAGE } from '../../../shared/constants'
import { findBrowserTabByUrl } from '../../../shared/browserUrl'
import {
  pickFallbackWorkbenchModel,
  resolveSelectedWorkbenchModel
} from '../../../shared/workbenchModelSelection'
import { isFreeModelConfigId, type FreeModelPublicEntry } from '../../../shared/freeModels'
import { isManagedModelConfigId, managedModelConfigId } from '../../../shared/managedModels'
import type { LlmPresetProvider } from '../../../shared/llmPresets'
import MarkdownRenderer from '../components/MarkdownRenderer'
import ChatLinkMenu from '../components/workbench/ChatLinkMenu'
import { NativeConfirmDialog } from '../components/NativeConfirmDialog'
import { useNavigate } from 'react-router-dom'
import { normalizeUserFacingError } from '../utils/userFacingError'
import { shouldAnimateScroll } from '../utils/renderPreferences'
import { nextScrollToLatestVisible } from '../../../shared/scrollToLatest'
import {
  AT_BOTTOM_SCROLL_ANCHOR,
  distanceToScrollBottom,
  isAtScrollBottom,
  pickScrollAnchorMessageId,
  resolveFollowAfterScroll,
  scrollTopForAnchor,
  shouldLoadOlderForAnchor,
  SCROLL_UP_EPSILON,
  type ChatScrollAnchor
} from '../../../shared/workbench/chatScrollAnchor'
import { dismissBootSplash, failBootSplash } from '../utils/bootSplash'
import { HiOutlineCog6Tooth } from 'react-icons/hi2'
import { createAssistantTurn } from '../components/workbench/assistantTurn'
import { bindRemoteTurns } from '../components/workbench/remoteProcess'
import AssistantTurnCard from '../components/workbench/AssistantTurnCard'
import WorkbenchFind from '../components/workbench/WorkbenchFind'
import UserMessageBody from '../components/workbench/UserMessageBody'
import { FullAccessConfirmModal } from '../components/workbench/FullAccessConfirmModal'
import WorkbenchComposer from '../components/workbench/WorkbenchComposer'
import HumanInteractionCard from '../components/workbench/HumanInteractionCard'
import ApprovalInteractionCard from '../components/workbench/ApprovalInteractionCard'
import { MessageTimeline } from '../components/workbench/MessageTimeline'
import { ConversationOutline } from '../components/workbench/ConversationOutline'
import {
  buildConversationOutline,
  resolveConversationQuestion,
  type ConversationOutlineItem
} from '../../../shared/workbench/conversationOutline'
import {
  buildTimelineNodes,
  collectMessageDayStarts,
  measureTimelineJumpSpacerPx,
  measureTimelinePinScrollTop,
  resolveActiveTimelineNodeId,
  startOfLocalDay,
  TIMELINE_PIN_TOLERANCE_PX,
  type TimelineNode,
  DAY_MS
} from '../../../shared/workbench/messageTimeline'
import { collectUserMessageTimeIds } from '../../../shared/workbench/messageTimeLabel'
import WorkbenchContentPanel from '../components/workbench/WorkbenchContentPanel'
import {activityGroup} from '../components/workbench/activityGroup'
import AssistantActivity from '../components/workbench/AssistantActivity'
import { BackgroundTaskButtons } from '../components/workbench/BackgroundTaskPanel'
import { useBackgroundTasks } from '../components/workbench/useBackgroundTasks'
import { isTaskReceipt, isUserAuthoredMessage, type BackgroundTask } from '../../../shared/workbench/backgroundTasks'
import ClearChatIcon from '../components/workbench/ClearChatIcon'
import UserSkillsView from '../components/userSkills/UserSkillsView'
import PartnerSkillPicker from '../components/userSkills/PartnerSkillPicker'
import PartnerMemoryPopover from '../components/partnerMemory/PartnerMemoryPopover'
import PartnerMemoryConfig from '../components/partnerMemory/PartnerMemoryConfig'
import { usePartnerMemoryConfig } from '../components/partnerMemory/usePartnerMemoryConfig'
import { usePartnerSkillDraft } from '../components/userSkills/usePartnerSkillDraft'
import { skillError } from '../components/userSkills/skillErrors'
import ConfigurationDrawer from '../components/workbench/ConfigurationDrawer'
import ConfigurationFieldLabel from '../components/workbench/ConfigurationFieldLabel'
import ScheduledTasksView from '../components/scheduledTasks/ScheduledTasksView'
import ScheduledTaskCountChip from '../components/scheduledTasks/ScheduledTaskCountChip'
import MessageActionCapsule from '../components/workbench/MessageActionCapsule'
import ImageLightbox from '../components/workbench/ImageLightbox'
import AttachmentCover from '../components/workbench/composer/AttachmentCover'
import { acquireLocalImageUrl } from '../utils/localImageObjectUrl'
import ReferenceName from '../components/workbench/composer/ReferenceName'
import AttachmentFileIcon from '../components/workbench/composer/AttachmentFileIcon'
import { isAttachmentDocumentPreviewable } from '../components/workbench/composer/attachmentPresentation'
import type { DroppedAttachmentItem } from '../components/workbench/WorkbenchComposer'
import {
  DocumentSelectionContext,
  type DocumentSelectionState,
  type SelectionLocation
} from '../components/workbench/composer/DocumentSelectionContext'
import {
  chatContentText,
  chatReferences,
  documentSelections,
  hasChatSubmissionContent,
  hasMessageBody,
  persistentChatContent
} from '../../../shared/chatContent'
import type { ImageLightboxImage } from '../components/workbench/ImageLightbox'
import type { ComposerDraftValue } from '../components/workbench/composer/types'
import { renumberComposerSelections } from '../components/workbench/composer/utils'
import {
  WORKBENCH_CONTENT_PANEL_COLLAPSE_WIDTH,
  WORKBENCH_CONTENT_PANEL_DEFAULT_RATIO,
  WORKBENCH_CONTENT_PANEL_MAX_RATIO,
  WORKBENCH_CONTENT_PANEL_MIDDLE_MIN_WIDTH,
  WORKBENCH_CONTENT_PANEL_MIN_WIDTH,
  WORKBENCH_CONTENT_PANEL_RATIO_STORAGE_KEY,
  WORKBENCH_LEFT_TITLEBAR_COLLAPSED_WIDTH,
  WORKBENCH_LEGACY_PREFERENCE_STORAGE_KEYS,
  WORKBENCH_SIDEBAR_DEFAULT_WIDTH,
  WORKBENCH_SIDEBAR_MAX_WIDTH,
  WORKBENCH_SIDEBAR_MIN_WIDTH,
  WORKBENCH_SIDEBAR_STORAGE_KEY,
  WORKBENCH_SIDEBAR_WIDTH_STORAGE_KEY,
  clampWorkbenchContentPanelRatio,
  resolveWorkbenchContentPanelWidth
} from '../components/workbench/constants'
import type {
  AssistantTurnViewModel,
  WorkbenchContextUsage,
  WorkbenchContentPanelState,
  WorkbenchReviewOpenRequest,
  WorkbenchFileRef,
  WorkbenchResourceTab,
  WorkbenchTabWorkspaceState,
  WorkbenchAiPreference,
  WorkbenchExecutionPermission,
  WorkspaceLoadState
} from '../components/workbench/types'
import type { OpenableMarkdownReference } from '../components/markdownReference'
import {
  completeAssistantProcessGroups,
  dedupeFileRefs,
  extractReadableFilesFromToolOutput,
  formatRelativeTime,
  getAssistantAnswerMarkdown,
  applyQuestionInteractionResult,
  reduceAssistantProcessGroups,
  reduceAssistantProcessThoughts
} from '../components/workbench/utils'
import { approvalDecisions } from '../../../shared/workbench/approvalReview'
import { clipPartnerListPreview } from '../../../shared/workbench/conversationProjection'
import {
  projectApprovalReviews,
  projectProcessGroups
} from '../components/workbench/messageLogProjection'
import { resumeAssistantTurnFromLive } from '../components/workbench/partnerLiveTurns'
import {
  conversationProcessState,
  groupConversationChanges,
  indexTerminalTasks,
  projectConversationProcesses
} from '../components/workbench/conversationProcesses'
import ConversationFileChanges from '../components/workbench/ConversationFileChanges'
import {
  filterVisibleFileChangeRecords,
  isInternalRuntimePath
} from '../../../shared/fileChangeVisibility'
import {
  createFileChangeRunScope,
  filterFileChangeRecordsForScope,
  isCurrentFileChangeRunScope,
  type FileChangeRunScope
} from '../../../shared/aiFileChangeScope'
import { userSkillsSelectors, workbenchSelectors } from '../testing/selectors'
import SidebarPanelIcon from '../components/SidebarPanelIcon'
import brandIcon from '../../../../assets/brand/ncurator-logo-small.svg'
import PartnerAvatar, { PARTNER_AVATAR_COLOR_HEX } from '../components/workbench/PartnerAvatar'
import { DesktopAccountMenu } from '../components/account/DesktopAccountMenu'
import SidebarUpdateControl from '../components/update/SidebarUpdateControl'

type ApprovalBatchRequiredEvent = Extract<AiRunEvent, { type: 'approval_batch_required' }>
type WorkbenchE2EWindow = Window &
  typeof globalThis & {
    __NCURATOR_E2E_SET_WORKBENCH_DRAFT__?: (draft: ComposerDraftValue) => void
  }

type ApplyRevertConfirmState = {
  changeId: string
  stage: 'confirm' | 'force'
  content: string
}

/** A wheel/key/touch gesture counts as user intent only briefly before its scroll event arrives. */
const SCROLL_INTENT_WINDOW_MS = 200
/** Upper bound when walking older pages to find the anchored message of a partner. */
const SCROLL_RESTORE_MAX_PAGES = 40

/** Per-partner reading positions kept in renderer memory only; a restart starts fresh. */
const partnerScrollMemory = new Map<string, ChatScrollAnchor>()
/** Below this scroll-viewport width the message column leaves no gutter for the outline rail. */
const CONVERSATION_OUTLINE_MIN_WIDTH = 900

const queryDayJumpMessage = (
  dayStart: number,
  messages: readonly ChatMessage[]
): ChatMessage | null => {
  const dayEnd = dayStart + DAY_MS
  const ofDay = messages.filter((item) => item.timestamp >= dayStart && item.timestamp < dayEnd)
  if (ofDay.length === 0) return null
  // 跳到当天第一条用户消息：它的时间标签就在顶部，读者能对上「这一天」；
  // 只有助手消息（比如跨天收尾的轮次）时才退回当天最早的一条。
  const ofDayUsers = ofDay.filter(isUserAuthoredMessage)
  const pool = ofDayUsers.length > 0 ? ofDayUsers : ofDay
  return pool.reduce((current, item) => (item.timestamp < current.timestamp ? item : current))
}

const queryDayJumpElement = (
  dayStart: number,
  messages: readonly ChatMessage[]
): HTMLElement | null => {
  const target = queryDayJumpMessage(dayStart, messages)
  if (!target) return null
  const element = document.querySelector(`[data-message-id="${target.id}"]`)
  return element instanceof HTMLElement ? element : null
}

/** composer 外壳上移量（px），与 base.css 的 --nc-composer-overlap 保持一致。 */
const COMPOSER_OVERLAP_PX = 20

const WORKBENCH_POSITIONED_PANE_STYLE = {
  position: 'relative'
} as React.CSSProperties

type FileSystemDragItem = DataTransferItem & {
  webkitGetAsEntry?: () => { name: string; isFile: boolean; isDirectory: boolean } | null
}

const getDroppedFiles = (transfer: DataTransfer): DroppedAttachmentItem[] => {
  const remainingFiles = Array.from(transfer.files)
  return Array.from(transfer.items).flatMap((item) => {
    const entry = (item as FileSystemDragItem).webkitGetAsEntry?.()
    let file = item.getAsFile()
    if (file) {
      const fileIndex = remainingFiles.findIndex((candidate) => candidate.name === file?.name)
      if (fileIndex >= 0) remainingFiles.splice(fileIndex, 1)
    } else {
      const fileIndex = remainingFiles.findIndex((candidate) => candidate.name === entry?.name)
      if (fileIndex >= 0) file = remainingFiles.splice(fileIndex, 1)[0]
    }
    if (!file) return []
    return [{ file, kind: entry?.isDirectory ? 'directory' : 'file' }]
  })
}

const detectRendererPlatform = (): string =>
  navigator.platform.toLowerCase().includes('win') ? 'win32' : 'darwin'

const PARTNER_ROW_ACTION_CLASS =
  'flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--notion-text-faint)] transition hover:bg-[var(--notion-page)] hover:text-[var(--notion-text)]'

const clampWorkbenchSidebarWidth = (width: number): number =>
  Math.max(WORKBENCH_SIDEBAR_MIN_WIDTH, Math.min(WORKBENCH_SIDEBAR_MAX_WIDTH, width))

const createEmptyPanel = (): WorkbenchContentPanelState => ({
  kind: 'empty',
  title: '',
  description: ''
})

const browserResourceTab = (
  browser: BrowserTabState,
  title = browser.title || browser.url || t(($) => $.workbench.browser)
): WorkbenchResourceTab => ({
  id: `browser:${browser.id}`,
  kind: 'browser',
  browserTabId: browser.id,
  title,
  state: { kind: 'browser', title, browserTabId: browser.id, sideChatId: browser.sideChatId }
})

const isTemporaryPanel = (state: PartnerUiPanelState) =>
  state.kind === 'side_chat' || (state.kind === 'browser' && Boolean(state.sideChatId))

const createNewResourceTab = (): WorkbenchResourceTab => {
  const title = t(($) => $.workbench.newTab2)
  return {
    id: 'new:' + crypto.randomUUID(),
    kind: 'new_tab',
    title,
    state: { kind: 'new_tab', title }
  }
}

const EMPTY_TAB_WORKSPACE: WorkbenchTabWorkspaceState = {
  tabs: [],
  activeTabId: null,
  panelCollapsed: true
}

const getFileTabId = (filePath: string, platform: string): string => {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '')
  return `file:${platform === 'win32' ? normalized.toLowerCase() : normalized}`
}

const getFileTabTitle = (filePath: string): string => {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '')
  return normalized.split('/').filter(Boolean).pop() || normalized || t(($) => $.common.file)
}

const createThinkingAssistantTurn = (messageId: string): AssistantTurnViewModel => ({
  ...createAssistantTurn(messageId),
  isBrainThinking: true
})

const createSearchAssistantTurn = (messageId: string): AssistantTurnViewModel => ({
  ...createAssistantTurn(messageId),
  status: 'completed',
  runFinished: true
})

const buildSearchTurnFromProjectedMessage = (message: ChatMessage): AssistantTurnViewModel => ({
  ...createSearchAssistantTurn(message.id),
  status: message.error ? 'failed' : 'completed',
  runFinished: true,
  processGroups: completeAssistantProcessGroups(
    createSearchAssistantTurn(message.id).processGroups
  ),
  finalAnswerMarkdown: message.content,
  artifacts: (message.artifacts || []).map((artifact) => ({
    path: artifact.path,
    fileName: artifact.fileName,
    origin: 'artifact' as const,
    applyId: artifact.applyId,
    operation: artifact.operation,
    format:
      artifact.capability === 'docx' ? 'docx' : artifact.capability === 'ppt' ? 'pptx' : undefined
  }))
})

const formatRunFailureTitle = (event: Extract<AiRunEvent, { type: 'run_failed' }>): string =>
  event.providerCode === 'upstream_interrupted' || event.providerCode === 'incomplete'
    ? t(($) => $.workbench.connectionFailed)
    : presentRunFailureText(event.message) || t(($) => $.workbench.theTaskFailedPleaseTryAgain)

const formatRunFailureDetail = (
  event: Extract<AiRunEvent, { type: 'run_failed' }>
): string | undefined => {
  const metadata = [
    event.httpStatus ? `HTTP ${event.httpStatus}` : '',
    event.providerCode || ''
  ].filter(Boolean)
  const raw = presentRunFailureText(event.rawMessage)
  if (metadata.length === 0 && !raw) return undefined
  if (metadata.length === 0) return raw
  if (!raw) return metadata.join(' · ')
  return `${metadata.join(' · ')}\n${raw}`
}

const reduceAssistantTurnByRunEvent = (
  turn: AssistantTurnViewModel,
  event: AiRunEvent
): AssistantTurnViewModel => {
  let next: AssistantTurnViewModel = {
    ...turn,
    processThoughts: reduceAssistantProcessThoughts(turn.processThoughts, event),
    processGroups: applyQuestionInteractionResult(
      reduceAssistantProcessGroups(turn.processGroups, event),
      event
    )
  }

  if (event.type === 'run_started') {
    next = {
      ...next,
      runId: event.runId,
      startedAt: next.startedAt ?? event.createdAt,
      finishedAt: undefined,
      runFinished: false,
      status: 'running'
    }
  }

  if (event.type === 'tool_call_result') {
    const toolOutput = event.result?.data ?? null
    const readFiles = extractReadableFilesFromToolOutput(
      toolOutput,
      event.toolName.includes('search') ? 'search_hit' : 'read'
    )
    if (readFiles.length > 0) {
      next = {
        ...next,
        artifacts: dedupeFileRefs([...next.artifacts, ...readFiles])
      }
    }
  }

  if (event.type === 'file_artifact' && !isInternalRuntimePath(event.path)) {
    next = {
      ...next,
      artifacts: dedupeFileRefs([
        ...next.artifacts,
        {
          path: event.path,
          fileName: event.fileName,
          origin: 'artifact',
          applyId: event.applyId,
          operation: event.operation,
          format:
            event.capability === 'docx' ? 'docx' : event.capability === 'ppt' ? 'pptx' : undefined
        }
      ])
    }
  }

  if (
    event.type === 'assistant_process_group_started' &&
    (event.kind === 'thinking' || event.display?.kind === 'thinking')
  ) {
    const retryRunning = next.processGroups.some(
      (group) => group.kind === 'retry' && group.status === 'running'
    )
    if (!retryRunning) next = { ...next, isBrainThinking: true }
  }

  if (
    event.type === 'assistant_process_group_started' &&
    (event.kind === 'retry' || event.display?.kind === 'retry')
  ) {
    // Retry is a competing wait state; hide「让俺想想」while retry UI is shown.
    next = { ...next, isBrainThinking: false }
  }

  if (
    (event.type === 'assistant_process_group_completed' ||
      event.type === 'assistant_process_group_failed') &&
    (event.groupId.endsWith(':thinking') || event.display?.kind === 'thinking')
  ) {
    next = { ...next, isBrainThinking: false }
  }

  if (event.type === 'tool_call_started') {
    next = { ...next, isBrainThinking: false }
  }

  if (
    event.type === 'terminal_review_started' ||
    event.type === 'terminal_review_resolved' ||
    event.type === 'terminal_review_blocked'
  ) {
    next = { ...next, isBrainThinking: false }
  }

  if (event.type === 'run_warning') {
    // 告警不停跑：仅结束「让俺想想」，不把 turn 标 failed。
    next = { ...next, isBrainThinking: false }
  }

  if (event.type === 'approval_batch_required') {
    if (!event.internal) {
      next = {
        ...next,
        isBrainThinking: false,
        waitingApproval: true,
        pendingApprovalItems: event.items
      }
    }
  }

  if (event.type === 'approval_batch_cancelled') {
    next = { ...next, waitingApproval: false, pendingApprovalItems: [] }
  }

  if (event.type === 'approval_batch_decision') {
    if (!event.internal) {
      const nextReviews = approvalDecisions(next.pendingApprovalItems, event.decisions)
      next = {
        ...next,
        waitingApproval: false,
        pendingApprovalItems: [],
        approvalReviews: event.source
          ? next.approvalReviews
          : [...next.approvalReviews, ...nextReviews]
      }
    }
  }

  if (event.type === 'human_interaction_required' && event.interaction.kind === 'question') {
    next = { ...next, isBrainThinking: false, waitingInteraction: true }
  }

  if (event.type === 'human_interaction_resolved' && event.kind === 'question') {
    next = { ...next, waitingInteraction: false }
  }

  if (event.type === 'assistant_brain_stream_started') {
    const retryRunning = next.processGroups.some(
      (group) => group.kind === 'retry' && group.status === 'running'
    )
    next = {
      ...next,
      isBrainThinking: retryRunning ? false : true,
      streamingRoundId: event.roundId,
      streamingMarkdown: '',
      streamingRole: 'answer'
    }
  }

  if (event.type === 'assistant_brain_stream_delta' && next.streamingRoundId === event.roundId) {
    next = {
      ...next,
      isBrainThinking: false,
      streamingMarkdown: `${next.streamingMarkdown}${event.text}`
    }
  }

  if (event.type === 'assistant_brain_stream_reset' && next.streamingRoundId === event.roundId) {
    next = { ...next, streamingMarkdown: '', streamingRole: 'answer' }
  }

  if (
    event.type === 'assistant_brain_stream_classified' &&
    next.streamingRoundId === event.roundId
  ) {
    next = { ...next, isBrainThinking: false, streamingRole: 'thought' }
  }

  if (
    event.type === 'assistant_brain_stream_completed' &&
    next.streamingRoundId === event.roundId
  ) {
    next =
      event.role === 'answer'
        ? {
            ...next,
            isBrainThinking: false,
            finalAnswerMarkdown: event.text,
            streamingMarkdown: '',
            streamingRole: 'answer'
          }
        : {
            ...next,
            isBrainThinking: false,
            streamingMarkdown: event.text,
            streamingRole: 'thought'
          }
  }

  if (event.type === 'assistant_process_thought') {
    next = { ...next, isBrainThinking: false, streamingMarkdown: '', streamingRole: 'answer' }
  }

  if (event.type === 'assistant_plan_updated') {
    next = { ...next, plan: event.plan }
  }

  if (event.type === 'answer_token') {
    next = {
      ...next,
      isBrainThinking: false,
      finalAnswerMarkdown: `${next.finalAnswerMarkdown}${event.token}`,
      processGroups: completeAssistantProcessGroups(next.processGroups)
    }
  }

  if (event.type === 'answer_completed') {
    next = {
      ...next,
      isBrainThinking: false,
      finalAnswerMarkdown: event.text,
      linkAccess: event.linkAccess || [],
      streamingMarkdown: '',
      processGroups: completeAssistantProcessGroups(next.processGroups)
    }
  }

  if (event.type === 'run_failed') {
    next = {
      ...next,
      isBrainThinking: false,
      status: 'failed',
      runFinished: true,
      waitingApproval: false,
      waitingInteraction: false,
      pendingApprovalItems: [],
      finishedAt: event.finishedAt ?? Date.now(),
      error: formatRunFailureTitle(event),
      errorDetail: formatRunFailureDetail(event)
    }
  }

  if (event.type === 'run_cancelled') {
    next = {
      ...next,
      isBrainThinking: false,
      status: 'cancelled',
      runFinished: true,
      waitingApproval: false,
      waitingInteraction: false,
      pendingApprovalItems: [],
      finishedAt: event.finishedAt ?? Date.now(),
      error: undefined,
      errorDetail: undefined
    }
  }

  if (event.type === 'run_completed') {
    next = {
      ...next,
      isBrainThinking: false,
      runFinished: true,
      continuing: Boolean(event.continuationRunId),
      status: next.status === 'failed' || next.status === 'cancelled' ? next.status : 'completed',
      waitingApproval: false,
      waitingInteraction: false,
      pendingApprovalItems: [],
      finishedAt: event.finishedAt ?? Date.now(),
      plan: []
    }
  }

  return next
}

const applyRunRecordToTurn = (
  turn: AssistantTurnViewModel,
  run: AiRunRecord
): AssistantTurnViewModel => {
  const artifacts = run.artifacts || []
  const runFinished =
    run.status === 'completed' ||
    run.status === 'failed' ||
    run.status === 'cancelled' ||
    run.status === 'continued'
  const status =
    run.status === 'completed' || run.status === 'continued'
      ? 'completed'
      : run.status === 'failed'
        ? 'failed'
        : run.status === 'cancelled'
          ? 'cancelled'
          : 'running'
  return {
    ...turn,
    runId: run.id,
    startedAt: turn.startedAt || run.createdAt,
    finishedAt: runFinished ? (run.finishedAt ?? turn.finishedAt ?? run.updatedAt) : undefined,
    status,
    runFinished,
    isBrainThinking: runFinished ? false : turn.isBrainThinking,
    processGroups: runFinished
      ? completeAssistantProcessGroups(turn.processGroups)
      : turn.processGroups,
    finalAnswerMarkdown:
      (run.status === 'cancelled' ? undefined : run.finalAnswer) ||
      (run.partialAnswerRole !== 'thought' ? run.partialAnswer : '') ||
      turn.finalAnswerMarkdown,
    streamingMarkdown: run.finalAnswer ? '' : run.partialAnswer || turn.streamingMarkdown,
    streamingRole: run.partialAnswerRole || turn.streamingRole,
    artifacts: dedupeFileRefs([
      ...turn.artifacts,
      ...artifacts.map((artifact) => ({
        path: artifact.path,
        fileName: artifact.fileName,
        origin: 'artifact' as const,
        applyId: artifact.applyId,
        operation: artifact.operation,
        format:
          artifact.capability === 'docx'
            ? ('docx' as const)
            : artifact.capability === 'ppt'
              ? ('pptx' as const)
              : undefined
      }))
    ]),
    waitingApproval: !runFinished && Boolean(run.pendingApproval),
    waitingInteraction: !runFinished && Boolean(run.pendingInteraction),
    pendingApprovalItems: runFinished
      ? []
      : (run.pendingApproval?.items ?? turn.pendingApprovalItems),
    error: run.status === 'failed' ? run.error || turn.error : undefined,
    errorDetail: run.status === 'failed' ? run.failureRawMessage || turn.errorDetail : undefined
  }
}

const buildAssistantTurnFromRunSnapshot = (
  snapshot: PartnerRunSnapshot
): AssistantTurnViewModel => {
  const projected = projectProcessGroups({
    runId: snapshot.run.id,
    records: snapshot.messageLogRecords || [],
    runFinished:
      snapshot.run.status === 'completed' ||
      snapshot.run.status === 'failed' ||
      snapshot.run.status === 'cancelled' ||
      snapshot.run.status === 'continued'
  })
  const approvalReviews = projectApprovalReviews({
    records: snapshot.messageLogRecords || []
  })
  const pendingInteraction = snapshot.pendingInteraction || snapshot.run.pendingInteraction
  const processGroups =
    pendingInteraction?.kind === 'question'
      ? reduceAssistantProcessGroups(projected.processGroups, {
          type: 'human_interaction_required',
          runId: snapshot.run.id,
          taskId: snapshot.run.id,
          interaction: pendingInteraction,
          interactionId: pendingInteraction.interactionId,
          createdAt: snapshot.run.updatedAt || snapshot.run.createdAt
        })
      : projected.processGroups
  const base: AssistantTurnViewModel = {
    ...createAssistantTurn(snapshot.run.assistantMessageId),
    runId: snapshot.run.id,
    processThoughts: projected.processThoughts,
    processGroups,
    isBrainThinking: projected.isBrainThinking,
    waitingApproval: Boolean(snapshot.run.pendingApproval),
    waitingInteraction: Boolean(snapshot.run.pendingInteraction),
    pendingApprovalItems: snapshot.run.pendingApproval?.items || [],
    approvalReviews
  }
  for (const record of snapshot.messageLogRecords || []) {
    const entry = record.entry
    if (entry.kind === 'annotation' && entry.eventType === 'plan_updated') {
      base.plan = entry.payload.plan
    } else if (entry.kind === 'annotation' && entry.eventType === 'finalizing_started') {
      base.plan = []
    } else if (
      entry.kind === 'assistant' &&
      entry.toolCalls.length === 0 &&
      entry.linkAccess !== undefined
    ) {
      base.linkAccess = entry.linkAccess
    }
  }
  return applyRunRecordToTurn(base, snapshot.run)
}

const appendArtifactForMessage = (
  store: Record<string, AiArtifactRef[]>,
  messageId: string,
  artifact: AiArtifactRef
): void => {
  const currentArtifacts = store[messageId] || []
  const exists = currentArtifacts.some(
    (item) => item.path === artifact.path && item.applyId === artifact.applyId
  )
  if (!exists) {
    store[messageId] = [...currentArtifacts, artifact]
  }
}

const ACTIVE_FILE_CHANGE_STATUSES = new Set<AiFileChangeRecord['status']>([
  'applied',
  'failed',
  'reverted'
])

const sortFileChangeRecords = (items: AiFileChangeRecord[]): AiFileChangeRecord[] => {
  const latestById = new Map<string, AiFileChangeRecord>()
  items.forEach((item) => {
    const current = latestById.get(item.id)
    if (!current || item.updatedAt > current.updatedAt) {
      latestById.set(item.id, item)
    }
  })
  const priority: Record<AiFileChangeRecord['status'], number> = {
    applied: 0,
    failed: 1,
    reverted: 2
  }
  return [...latestById.values()].sort((left, right) => {
    const updatedAtGap = right.updatedAt - left.updatedAt
    if (updatedAtGap !== 0) return updatedAtGap
    const priorityGap = priority[left.status] - priority[right.status]
    if (priorityGap !== 0) return priorityGap
    return right.createdAt - left.createdAt
  })
}

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })

const appendMessagesDedupe = (
  current: ChatMessage[],
  additions: Array<ChatMessage | undefined>
): ChatMessage[] => {
  const seen = new Set(current.map((message) => message.id))
  const next = [...current]
  for (const message of additions) {
    if (!message || seen.has(message.id)) continue
    seen.add(message.id)
    next.push(message)
  }
  return next.sort((left, right) => left.timestamp - right.timestamp)
}

const createEmptyComposerDraft = (): ComposerDraftValue => ({
  input: '',
  contentNodes: [],
  selectedReferences: [],
  attachments: [],
  assetBucketId: null
})

const toPersistedComposerDraft = (
  draft: ComposerDraftValue
): PartnerUiStateV1['composer']['draft'] => {
  const contentNodes = persistentChatContent(draft.contentNodes)
  return {
    input: chatContentText(contentNodes),
    contentNodes,
    quotes: draft.quotes,
    selectedReferences: chatReferences(contentNodes),
    attachments: draft.attachments,
    assetBucketId: draft.assetBucketId || null,
    formatVersion: 2
  }
}

const createDefaultPartnerUiState = (
  modelSelection: WorkbenchModelSelection = { mainModel: null }
): PartnerUiStateV1 => ({
  version: 1,
  composer: {
    aiPreference: 'default',
    executionPermission: 'review',
    modelSelection,
    draft: toPersistedComposerDraft(createEmptyComposerDraft())
  },
  panel: {
    tabs: [],
    activeTabId: null,
    collapsed: true,
    fallbackState: createEmptyPanel() as PartnerUiPanelState
  }
})

const isComposerDraftEmpty = (draft: ComposerDraftValue): boolean =>
  !draft.input.trim() &&
  draft.contentNodes.length === 0 &&
  draft.selectedReferences.length === 0 &&
  !draft.quotes?.length &&
  draft.attachments.length === 0

const getUserMessageContentNodes = (messageItem: ChatMessage): ChatMessageContentNode[] =>
  messageItem.contentNodes || [{ kind: 'text', text: messageItem.content }]

const getUserMessagePlainText = (messageItem: ChatMessage): string => {
  const nodes = getUserMessageContentNodes(messageItem)
  return hasMessageBody(nodes)
    ? chatContentText(nodes)
    : (messageItem.attachments || []).map((attachment) => attachment.name).join('\n')
}

const getUserAttachmentPaths = (messages: readonly ChatMessage[]): string[] =>
  messages.flatMap((messageItem) =>
    (messageItem.attachments || []).map((attachment) => attachment.path)
  )

const ChatPage: React.FC = () => {
  const { message, modal } = AntdApp.useApp()
  const { snapshot: account, managedCatalog, loadManagedCatalog } = useDesktopAccount()
  const navigate = useNavigate()
  const [partners, setPartners] = useState<PartnerListItem[]>([])
  const [partnersListHydrated, setPartnersListHydrated] = useState(false)
  const [currentPartnerId, setCurrentPartnerId] = useState<string | null>(null)
  const backgroundTasks = useBackgroundTasks(currentPartnerId)
  const [expandedProcesses, setExpandedProcesses] = useState<Record<string, boolean>>({})
  const [currentMessages, setMessageLog] = useState<ChatMessage[]>([])
  const tasksById = useMemo(() => new Map(backgroundTasks.map(task => [task.id, task])), [backgroundTasks])
  const terminalsByRun = useMemo(() => indexTerminalTasks(backgroundTasks), [backgroundTasks])
  const [switchingPartnerId, setSwitchingPartnerId] = useState<string | null>(null)
  const [hasMoreMessagesBefore, setHasMoreMessagesBefore] = useState(false)
  /** 全量历史覆盖的日期（来自主进程），与「已加载到第几页」解耦。 */
  const [historyDayStarts, setHistoryDayStarts] = useState<number[]>([])
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false)
  const [deleteConfirmPartner, setDeleteConfirmPartner] = useState<Partner | null>(null)
  const [clearConfirmPartner, setClearConfirmPartner] = useState<{
    id: string
    name: string
  } | null>(null)
  const [deletingPartnerIds, setDeletingPartnerIds] = useState<Set<string>>(() => new Set())
  const [createPartnerOpen, setCreatePartnerOpen] = useState(false)
  const [editingPartnerId, setEditingPartnerId] = useState<string | null>(null)
  const [createPartnerName, setCreatePartnerName] = useState('')
  const [createPartnerShape, setCreatePartnerShape] = useState<PartnerAvatarShape>('circle')
  const [createPartnerColor, setCreatePartnerColor] = useState<PartnerAvatarColor>('blue')
  const [createPartnerSubmitting, setCreatePartnerSubmitting] = useState(false)
  const partnerSkills = usePartnerSkillDraft(createPartnerOpen, editingPartnerId)
  const partnerMemoryConfig = usePartnerMemoryConfig(createPartnerOpen, editingPartnerId)
  const originalPartnerForm = useRef('')
  const [busyCancelTask, setBusyCancelTask] = useState<ScheduledTask | null>(null)
  const [activeTimelineDayStart, setActiveTimelineDayStart] = useState<number | null>(null)
  const [composerAiPreference, setComposerAiPreference] = useState<WorkbenchAiPreference>('default')
  const [composerExecutionPermission, setComposerExecutionPermission] =
    useState<WorkbenchExecutionPermission>('review')
  const [fullAccessConfirmOpen, setFullAccessConfirmOpen] = useState(false)
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [aiRunId, setAiRunId] = useState<string | null>(null)
  const [cancellingRun, setCancellingRun] = useState(false)
  const [composerQuotes, setComposerQuotes] = useState<ChatQuote[]>()
  const [composerContentNodes, setComposerContentNodes] = useState<ChatMessageContentNode[]>([])
  const [selectedReferences, setSelectedReferences] = useState<SelectedReference[]>([])
  const [attachments, setAttachments] = useState<ChatAttachment[]>([])
  const [assetBucketId, setAssetBucketId] = useState<string | null>(null)
  const [workspaces, setWorkspaces] = useState<WorkspaceListItem[]>([])
  const [workspaceLoadState, setWorkspaceLoadState] = useState<WorkspaceLoadState>('loading')
  const workspaceLoadRequestRef = useRef(0)
  const [modelConfigs, setModelConfigs] = useState<LLMConfig[]>([])
  const [freeModels, setFreeModels] = useState<FreeModelPublicEntry[]>([])
  const [presetProviders, setPresetProviders] = useState<LlmPresetProvider[]>([])
  const [modelCatalogLoaded, setModelCatalogLoaded] = useState(false)
  const [modelListsByConfigId, setModelListsByConfigId] = useState<
    Record<string, LlmRemoteModel[]>
  >({})
  const [modelListErrorsByConfigId, setModelListErrorsByConfigId] = useState<
    Record<string, string>
  >({})
  const [modelListsLoading, setModelListsLoading] = useState(false)
  const [modelSelection, setModelSelection] = useState<WorkbenchModelSelection>({
    mainModel: null
  })
  const [composerDraftKey, setComposerDraftKey] = useState('initial')
  const [contextUsage, setContextUsage] = useState<WorkbenchContextUsage | null>(null)
  const contextUsageRequestRef = useRef(0)
  const [previewImage, setPreviewImage] = useState<ImageLightboxImage | null>(null)
  const [showScrollToLatest, setShowScrollToLatest] = useState(false)
  const [outlineVisible, setOutlineVisible] = useState(false)
  const [activeOutlineMessageId, setActiveOutlineMessageId] = useState<string | null>(null)
  const [assistantTurns, setAssistantTurns] = useState<Record<string, AssistantTurnViewModel>>({})
  const [contentPanel, setContentPanel] = useState<WorkbenchContentPanelState>(createEmptyPanel())
  const [tabWorkspaces, setTabWorkspaces] = useState<Record<string, WorkbenchTabWorkspaceState>>({})
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    const stored = window.localStorage.getItem(WORKBENCH_SIDEBAR_STORAGE_KEY)
    return stored === 'true'
  })
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const stored = window.localStorage.getItem(WORKBENCH_SIDEBAR_WIDTH_STORAGE_KEY)
    return clampWorkbenchSidebarWidth(stored ? Number(stored) : WORKBENCH_SIDEBAR_DEFAULT_WIDTH)
  })
  const [contentPanelRatio, setContentPanelRatio] = useState<number>(() => {
    const stored = window.localStorage.getItem(WORKBENCH_CONTENT_PANEL_RATIO_STORAGE_KEY)
    return clampWorkbenchContentPanelRatio(
      stored ? Number(stored) : WORKBENCH_CONTENT_PANEL_DEFAULT_RATIO
    )
  })
  const [contentPanelCollapsed, setContentPanelCollapsed] = useState(true)
  const [contentPanelShellMounted, setContentPanelShellMounted] = useState(false)
  const [contentPanelShellVisible, setContentPanelShellVisible] = useState(false)
  const [workbenchView, setWorkbenchView] = useState<'chat' | 'scheduledTasks' | 'skills'>('chat')
  const scheduledTasksActive = workbenchView === 'scheduledTasks'
  const [scheduledTaskEnabledCount, setScheduledTaskEnabledCount] = useState(0)
  const [browserPresentationEnabled, setBrowserPresentationEnabled] = useState(false)
  const [browserTransitionImage, setBrowserTransitionImage] = useState<{
    tabId: string
    dataUrl: string
  } | null>(null)
  const restoreContentPanelWithoutAnimationRef = useRef(false)

  const [activeApplyRecord, setActiveApplyRecord] = useState<AiFileChangeRecord | null>(null)
  const [reviewOpenRequest, setReviewOpenRequest] = useState<WorkbenchReviewOpenRequest | null>(
    null
  )
  const reviewOpenSequence = useRef(0)
  const [fileChangeRecords, setFileChangeRecords] = useState<AiFileChangeRecord[]>([])
  const [partnerFileChangeRecords, setPartnerFileChangeRecords] = useState<AiFileChangeRecord[]>([])
  const partnerFileChangeLoadRequestRef = useRef(0)
  const fileChangeRunScopeRef = useRef<FileChangeRunScope | null>(null)
  const [applyLoading, setApplyLoading] = useState(false)
  const [applyReverting, setApplyReverting] = useState(false)
  const [applyRevertConfirm, setApplyRevertConfirm] = useState<ApplyRevertConfirmState | null>(null)

  const [pendingApprovals, setPendingApprovals] = useState<ApprovalBatchRequiredEvent[]>([])
  const pendingApprovalBatch = pendingApprovals.find(approval => !approval.source) || pendingApprovals[0]
  const [notificationQuestionId, setNotificationQuestionId] = useState<string | null>(() =>
    window.sessionStorage.getItem('ncurator.pending-notification-interaction')
  )
  const [pendingQuestions, setPendingQuestions] = useState<Array<{
    runId: string
    interaction: Extract<PendingHumanInteraction, { kind: 'question' }>
  }>>([])
  const pendingQuestion = pendingQuestions.find(question => question.interaction.interactionId === notificationQuestionId) || pendingQuestions[0]

  const hasInteractionCard = Boolean(pendingQuestion || pendingApprovalBatch)
  const activeRunMessageIdsRef = useRef<Record<string, string>>({})
  const activeRunPartnerIdsRef = useRef<Record<string, string>>({})
  const liveAssistantTurnsByPartnerRef = useRef<
    Record<string, Record<string, AssistantTurnViewModel>>
  >({})
  useEffect(() => bindRemoteTurns((runId, messageId) => {
    const partner = activeRunPartnerIdsRef.current[runId]
    return partner ? liveAssistantTurnsByPartnerRef.current[partner]?.[messageId] : undefined
  }), [])
  const assistantArtifactsRef = useRef<Record<string, AiArtifactRef[]>>({})
  const currentPartnerIdRef = useRef<string | null>(null)
  const submitInFlightRef = useRef(false)
  const [submittingPartnerId, setSubmittingPartnerId] = useState<string | null>(null)
  const selectionLocationsRef = useRef(new Map<string, Map<string, SelectionLocation>>())
  const [selectionNavigation, setSelectionNavigation] =
    useState<DocumentSelectionState['navigation']>(null)
  const [videoNavigation, setVideoNavigation] = useState<VideoFeedbackState['navigation']>(null)
  const videoEditorRef = useRef<VideoEditorHandle>(null)
  const lastSubmittedInputRef = useRef('')
  // A selection can be pending while the previous partner is still flushing edits.
  const requestedPartnerIdRef = useRef<string | null>(null)
  const partnerSwitchRequestRef = useRef(0)
  const [restoringPartner, setRestoringPartner] = useState(true)
  const composerDraftByPartnerIdRef = useRef<Record<string, ComposerDraftValue>>({})
  const composerDraftVersionRef = useRef(0)
  const loadApplyRecordRef = useRef<
    (input: {
      applyId: string
      detail?: AiFileChangeRecord | null
      openWorkspace?: boolean
    }) => Promise<void>
  >(async () => {})
  const loadFileChangesForPartnerRef = useRef<
    (
      partnerId: string,
      runId: string,
      options?: {
        preferredApplyId?: string | null
        autoOpen?: boolean
        forceOpenWorkspace?: boolean
        skipApplyRecordReload?: boolean
        notifyNoEffectiveChange?: boolean
      }
    ) => Promise<void>
  >(async () => {})
  const fileChangeLoadRequestRef = useRef(0)
  const sidebarDragStartRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
  } | null>(null)
  const sidebarResizeFrameRef = useRef<number | null>(null)
  const mainSplitRef = useRef<HTMLDivElement>(null)
  const contentPanelShellRef = useRef<HTMLDivElement>(null)
  const contentPanelResizeGuideRef = useRef<HTMLDivElement>(null)
  const contentPanelRatioRef = useRef(contentPanelRatio)
  const contentPanelCommittedRatioRef = useRef(contentPanelRatio)
  const contentPanelWidthPxRef = useRef(0)
  const contentPanelDragStartRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
  } | null>(null)
  const contentPanelDragRestoreTimerRef = useRef<number | null>(null)
  const contentPanelDragSettlingFrameRef = useRef<number | null>(null)
  const contentPanelResizeFrameRef = useRef<number | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  /** 消息内容本体：打字机、图片和字体都会在 store 不更新时继续长高。 */
  const messageListRef = useRef<HTMLDivElement>(null)
  const shouldAutoScrollRef = useRef(true)
  const scrollFrameRef = useRef<number | null>(null)
  const scrollJumpFrameRef = useRef<number | null>(null)
  /**
   * 上一次看到的 scrollHeight 与视口高度。内容真正长高或视口变矮时，即便本轮
   * 没收到 scroll 事件（滚动锚定后的写入可能被浏览器合并），也要再跟一次到底。
   */
  const lastScrollMetricsRef = useRef({ scrollHeight: 0, clientHeight: 0 })
  const notifiedNoEffectiveChangeIdsRef = useRef<Set<string>>(new Set())
  const composerAiPreferenceRef = useRef<WorkbenchAiPreference>(composerAiPreference)
  const composerExecutionPermissionRef = useRef<WorkbenchExecutionPermission>(
    composerExecutionPermission
  )
  const composerFileDropHandlerRef = useRef<((items: DroppedAttachmentItem[]) => void) | null>(null)
  const attachmentDragDepthRef = useRef(0)
  const [isAttachmentDropActive, setIsAttachmentDropActive] = useState(false)
  const modelSelectionRef = useRef<WorkbenchModelSelection>(modelSelection)
  const contentPanelRef = useRef<WorkbenchContentPanelState>(contentPanel)
  const tabWorkspacesRef = useRef<Record<string, WorkbenchTabWorkspaceState>>(tabWorkspaces)
  const contentPanelCollapsedRef = useRef(contentPanelCollapsed)
  const partnerUiStatesRef = useRef<Record<string, PartnerUiStateV1>>({})
  const panelFallbackByKeyRef = useRef<Record<string, WorkbenchContentPanelState>>({})
  const uiStateReadyKeyRef = useRef<string | null>(null)
  const [uiStateReadyKey, setUiStateReadyKey] = useState<string | null>(null)
  const persistTimersRef = useRef<Record<string, number>>({})
  const pendingTimelineJumpDayRef = useRef<number | null>(null)
  const timelinePinSpacerRef = useRef<HTMLDivElement>(null)
  const programmaticScrollRef = useRef(false)
  /** Last scrollTop written by us; lets the scroll handler tell follow from user input. */
  const programmaticScrollTopRef = useRef<number | null>(null)
  /** Timestamp of the latest wheel/key/touch gesture inside the message scroller. */
  const scrollIntentAtRef = useRef(0)
  const scrollbarDragRef = useRef(false)
  const pendingScrollRestoreRef = useRef<{ partnerId: string; anchor: ChatScrollAnchor } | null>(
    null
  )
  const partnerMessagesRef = useRef<ChatMessage[]>([])
  partnerMessagesRef.current = currentMessages
  /** 最近一次观察到的 scrollTop，只用来判断用户是往上还是往下滚。 */
  const lastObservedScrollTopRef = useRef<number | null>(null)
  /** 刚从伙伴内存位置对齐后保留的锚点；用户一旦主动滚/导航即释放。 */
  const restoredAnchorRef = useRef<ChatScrollAnchor | null>(null)
  const restoreFallbackTimerRef = useRef<number | null>(null)
  const backgroundPanelUpdatesRef = useRef<Record<string, Promise<void>>>({})
  const persistQueuesRef = useRef<Record<string, Promise<void>>>({})
  const persistRevisionsRef = useRef<Record<string, number>>({})
  const persistRetryTimersRef = useRef<Record<string, number>>({})
  const persistFailureNotifiedRef = useRef<Set<string>>(new Set())
  const missingAttachmentNotifiedRef = useRef<Set<string>>(new Set())

  const [sideDrafts, setSideDrafts] = useSideDrafts()
  const [closeSide, setCloseSide] = useState<{ running: boolean; close: () => Promise<void> }>()
  const [closingSide, setClosingSide] = useState(false)
  const draggedPartner = useRef<string | null>(null)
  const [dropAt, setDropAt] = useState<{ id: string; after: boolean } | null>(null)
  const tabWorkspaceKey = currentPartnerId || ''
  const tabWorkspace = tabWorkspaces[tabWorkspaceKey] || EMPTY_TAB_WORKSPACE

  const buildUiStateForKey = useCallback((key: string): PartnerUiStateV1 => {
    const workspace = tabWorkspacesRef.current[key] || EMPTY_TAB_WORKSPACE
    const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeTabId)
    const fallback =
      panelFallbackByKeyRef.current[key] ||
      (!activeTab ? contentPanelRef.current : createEmptyPanel())
    return {
      version: 1,
      composer: {
        aiPreference: composerAiPreferenceRef.current,
        executionPermission: composerExecutionPermissionRef.current,
        modelSelection: modelSelectionRef.current,
        draft: toPersistedComposerDraft(composerDraftValueRef.current)
      },
      panel: {
        tabs: workspace.tabs,
        activeTabId: workspace.activeTabId,
        collapsed: contentPanelCollapsedRef.current,
        fallbackState: fallback as PartnerUiPanelState
      }
    }
  }, [])

  const persistUiStateForKey = useCallback(
    (key: string, state: PartnerUiStateV1): Promise<void> => {
      if (!key) return Promise.resolve()
      partnerUiStatesRef.current[key] = state
      if (state.panel.tabs.some((tab) => tab.kind === 'side_chat'))
        temporaryPanels.set(key, state.panel)
      else temporaryPanels.delete(key)
      const revision = (persistRevisionsRef.current[key] || 0) + 1
      persistRevisionsRef.current[key] = revision
      const existingRetry = persistRetryTimersRef.current[key]
      if (existingRetry !== undefined) {
        window.clearTimeout(existingRetry)
        delete persistRetryTimersRef.current[key]
      }

      const enqueue = (): Promise<void> => {
        const previous = persistQueuesRef.current[key] || Promise.resolve()
        const next = previous
          .catch(() => undefined)
          .then(async () => {
            let lastError: unknown = null
            for (let attempt = 0; attempt < 3; attempt += 1) {
              try {
                const tabs = state.panel.tabs.filter((tab) => !isTemporaryPanel(tab.state))
                const active = tabs.some((tab) => tab.id === state.panel.activeTabId)
                const panel = {
                  ...state.panel,
                  tabs,
                  activeTabId: active ? state.panel.activeTabId : (tabs.at(-1)?.id ?? null),
                  fallbackState:
                    isTemporaryPanel(state.panel.fallbackState)
                      ? createEmptyPanel()
                      : state.panel.fallbackState
                }
                const response = await window.api.partnerUiStateSave({
                  partnerId: key,
                  state: { ...state, panel }
                })
                if (!response.success) {
                  throw new Error(
                    response.error || t(($) => $.workbench.couldNotSaveConversationState)
                  )
                }
                persistFailureNotifiedRef.current.delete(key)
                return
              } catch (error) {
                lastError = error
                if (attempt < 2) await delay(attempt === 0 ? 100 : 250)
              }
            }
            throw lastError
          })
          .catch((error) => {
            console.error('Failed to persist workbench UI state', error)
            if (!persistFailureNotifiedRef.current.has(key)) {
              persistFailureNotifiedRef.current.add(key)
              message.warning(t(($) => $.workbench.couldNotSaveTheCurrentConversationState))
            }
            if (persistRevisionsRef.current[key] !== revision) return
            persistRetryTimersRef.current[key] = window.setTimeout(() => {
              delete persistRetryTimersRef.current[key]
              if (persistRevisionsRef.current[key] === revision) void enqueue()
            }, 1_000)
          })
        persistQueuesRef.current[key] = next
        return next
      }

      return enqueue()
    },
    [message]
  )

  const scheduleCurrentUiStatePersist = useCallback((): void => {
    const key = currentPartnerIdRef.current
    if (!key) return
    if (uiStateReadyKeyRef.current !== key) return
    const existing = persistTimersRef.current[key]
    if (existing !== undefined) window.clearTimeout(existing)
    persistTimersRef.current[key] = window.setTimeout(() => {
      delete persistTimersRef.current[key]
      void persistUiStateForKey(key, buildUiStateForKey(key))
    }, 200)
  }, [buildUiStateForKey, persistUiStateForKey])

  const persistCurrentUiStateNow = useCallback(
    async (options?: { requireReady?: boolean }): Promise<void> => {
      const key = currentPartnerIdRef.current
      if (!key) return
      if (options?.requireReady !== false && uiStateReadyKeyRef.current !== key) return
      const timer = persistTimersRef.current[key]
      if (timer !== undefined) {
        window.clearTimeout(timer)
        delete persistTimersRef.current[key]
      }
      await persistUiStateForKey(key, buildUiStateForKey(key))
    },
    [buildUiStateForKey, persistUiStateForKey]
  )

  const flushCurrentUiState = useCallback(async (): Promise<void> => {
    await flushAllTextFiles()
    await persistCurrentUiStateNow({ requireReady: true })
  }, [persistCurrentUiStateNow])

  useEffect(() => window.api.onRemoteSelection?.((change) => {
    if (change.partnerId !== uiStateReadyKeyRef.current) return
    composerAiPreferenceRef.current = change.aiPreference
    composerExecutionPermissionRef.current = change.executionPermission
    modelSelectionRef.current = change.modelSelection
    setComposerAiPreference(change.aiPreference)
    setComposerExecutionPermission(change.executionPermission)
    setModelSelection(change.modelSelection)
  }), [])

  const openSettings = useCallback(
    (section: 'general' | 'model' | 'workspace'): void => {
      void flushCurrentUiState().then(() => navigate(`/settings/${section}`))
    },
    [flushCurrentUiState, navigate]
  )

  useEffect(() => {
    if (uiStateReadyKey !== tabWorkspaceKey) return () => undefined
    let cancelled = false
    void window.api.browserTabList({ ownerId: tabWorkspaceKey }).then((response) => {
      if (cancelled || !response.success || response.tabs.length === 0) return
      setTabWorkspaces((current) => {
        const workspace = current[tabWorkspaceKey] || EMPTY_TAB_WORKSPACE
        const knownIds = new Set(workspace.tabs.map((tab) => tab.id))
        const restoredTabs: WorkbenchResourceTab[] = response.tabs
          .filter((browser) =>
            !knownIds.has(`browser:${browser.id}`) &&
            (!browser.sideChatId || knownIds.has(browser.sideChatId))
          )
          .map((browser) => browserResourceTab(browser))
        if (restoredTabs.length === 0) return current
        return {
          ...current,
          [tabWorkspaceKey]: { ...workspace, tabs: [...workspace.tabs, ...restoredTabs] }
        }
      })
    })
    return () => {
      cancelled = true
    }
  }, [tabWorkspaceKey, uiStateReadyKey])

  const composerDraftValue = useMemo<ComposerDraftValue>(
    () => ({
      input,
      contentNodes: composerContentNodes,
      quotes: composerQuotes,
      selectedReferences,
      attachments,
      assetBucketId
    }),
    [assetBucketId, attachments, composerContentNodes, composerQuotes, input, selectedReferences]
  )
  const composerDraftValueRef = useRef<ComposerDraftValue>(composerDraftValue)

  useEffect(() => {
    currentPartnerIdRef.current = currentPartnerId
  }, [currentPartnerId])

  useEffect(() => {
    composerDraftValueRef.current = composerDraftValue
  }, [composerDraftValue])

  useEffect(() => {
    composerAiPreferenceRef.current = composerAiPreference
    composerExecutionPermissionRef.current = composerExecutionPermission
    modelSelectionRef.current = modelSelection
    contentPanelRef.current = contentPanel
    tabWorkspacesRef.current = tabWorkspaces
    contentPanelCollapsedRef.current = contentPanelCollapsed
    scheduleCurrentUiStatePersist()
  }, [
    composerAiPreference,
    composerExecutionPermission,
    composerDraftValue,
    contentPanel,
    contentPanelCollapsed,
    modelSelection,
    scheduleCurrentUiStatePersist,
    tabWorkspaces
  ])

  useEffect(
    () => () => {
      Object.values(persistTimersRef.current).forEach((timer) => window.clearTimeout(timer))
      Object.values(persistRetryTimersRef.current).forEach((timer) => window.clearTimeout(timer))
      void flushCurrentUiState()
    },
    [flushCurrentUiState]
  )

  useEffect(() => {
    WORKBENCH_LEGACY_PREFERENCE_STORAGE_KEYS.forEach((key) => window.localStorage.removeItem(key))
  }, [])

  useEffect(() => window.api.onWorkbenchUiFlushRequest(flushCurrentUiState), [flushCurrentUiState])

  const saveComposerDraftForPartner = useCallback(
    (partnerId: string | null, draft: ComposerDraftValue): void => {
      if (!partnerId) return
      draft = renumberComposerSelections(draft)
      const selectionIds = new Set(documentSelections(draft.contentNodes).map((node) => node.id))
      const locations = selectionLocationsRef.current.get(partnerId)
      locations?.forEach((_, id) => {
        if (!selectionIds.has(id)) locations.delete(id)
      })
      if (!locations?.size) selectionLocationsRef.current.delete(partnerId)
      if (isComposerDraftEmpty(draft)) {
        delete composerDraftByPartnerIdRef.current[partnerId]
        return
      }
      composerDraftByPartnerIdRef.current[partnerId] = draft
    },
    []
  )

  const applyComposerDraft = useCallback((draft: ComposerDraftValue, reason: string): void => {
    draft = renumberComposerSelections(draft)
    composerDraftValueRef.current = draft
    setInput(draft.input)
    setComposerQuotes(draft.quotes)
    setComposerContentNodes(draft.contentNodes)
    setSelectedReferences(draft.selectedReferences)
    setAttachments(draft.attachments || [])
    setAssetBucketId(draft.assetBucketId || null)
    composerDraftVersionRef.current += 1
    setComposerDraftKey(`${reason}:${composerDraftVersionRef.current}`)
  }, [])

  const applyPartnerUiState = useCallback(
    (key: string, persisted: PartnerUiStateV1 | null): void => {
      const state = persisted || createDefaultPartnerUiState(modelSelectionRef.current)
      const storedDraft = state.composer.draft
      const draft =
        composerDraftByPartnerIdRef.current[key] ||
        (storedDraft.formatVersion === 2 ? storedDraft : createEmptyComposerDraft())
      setSelectionNavigation(null)
      setVideoNavigation(null)
      composerAiPreferenceRef.current = state.composer.aiPreference
      composerExecutionPermissionRef.current =
        state.composer.executionPermission === 'full_access' ? 'full_access' : 'review'
      modelSelectionRef.current = state.composer.modelSelection
      setComposerAiPreference(state.composer.aiPreference)
      setComposerExecutionPermission(composerExecutionPermissionRef.current)
      setModelSelection(state.composer.modelSelection)
      applyComposerDraft(draft, `restore:${key}`)

      const workspace: WorkbenchTabWorkspaceState = {
        tabs: state.panel.tabs as WorkbenchResourceTab[],
        activeTabId: state.panel.activeTabId,
        panelCollapsed: state.panel.collapsed
      }
      if (
        !workspace.panelCollapsed &&
        workspace.tabs.length === 0 &&
        state.panel.fallbackState.kind === 'empty'
      ) {
        const tab = createNewResourceTab()
        workspace.tabs = [tab]
        workspace.activeTabId = tab.id
      }
      tabWorkspacesRef.current = { ...tabWorkspacesRef.current, [key]: workspace }
      setTabWorkspaces(tabWorkspacesRef.current)
      panelFallbackByKeyRef.current[key] = state.panel.fallbackState as WorkbenchContentPanelState
      const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeTabId)
      const nextPanel =
        activeTab?.state || (state.panel.fallbackState as WorkbenchContentPanelState)
      contentPanelRef.current = nextPanel
      contentPanelCollapsedRef.current = state.panel.collapsed
      setContentPanel(nextPanel)
      setContentPanelCollapsed(state.panel.collapsed)
      if (!state.panel.collapsed) {
        restoreContentPanelWithoutAnimationRef.current = true
        setContentPanelShellMounted(true)
        setContentPanelShellVisible(true)
        if (nextPanel.kind === 'browser') {
          setBrowserPresentationEnabled(true)
        }
      }
      uiStateReadyKeyRef.current = key
      setUiStateReadyKey(key)
    },
    [applyComposerDraft]
  )

  const setPartnerRunningState = useCallback((partnerId: string, isRunning: boolean): void => {
    setPartners((items) =>
      items.map((item) => (item.id === partnerId ? { ...item, isRunning } : item))
    )
  }, [])

  const setPartnerQuestionState = useCallback(
    (partnerId: string, needsAssistance: boolean): void => {
      setPartners((items) =>
        items.map((item) => (item.id === partnerId ? { ...item, needsAssistance } : item))
      )
    },
    []
  )

  useEffect(() => {
    const targetWindow = window as WorkbenchE2EWindow
    if (!window.api.isE2EMode()) return

    targetWindow.__NCURATOR_E2E_SET_WORKBENCH_DRAFT__ = (draft: ComposerDraftValue): void => {
      saveComposerDraftForPartner(currentPartnerIdRef.current, draft)
      applyComposerDraft(draft, 'e2e')
    }

    return () => {
      delete targetWindow.__NCURATOR_E2E_SET_WORKBENCH_DRAFT__
    }
  }, [applyComposerDraft, saveComposerDraftForPartner])

  const currentPartner = useMemo(
    () => partners.find((session) => session.id === currentPartnerId) || null,
    [currentPartnerId, partners]
  )
  const resourceTabs = useMemo(() => {
    const side = currentPartner?.sideChats
    if (!side?.length) return tabWorkspace.tabs
    return tabWorkspace.tabs.map((tab) =>
      tab.kind === 'side_chat'
        ? { ...tab, unread: side.find((entry) => entry.id === tab.id)?.unread }
        : tab
    )
  }, [tabWorkspace.tabs, currentPartner?.sideChats])
  const latestUserMessageId = useMemo(
    () => currentMessages.findLast(isUserAuthoredMessage)?.id || null,
    [currentMessages]
  )
  const clearContextVisible = useMemo(
    () =>
      Boolean(currentPartnerId) && currentMessages.length > 0 && !aiRunId && !hasInteractionCard,
    [aiRunId, currentMessages.length, currentPartnerId, hasInteractionCard]
  )
  const userMessageTimeIds = useMemo(
    () => collectUserMessageTimeIds(currentMessages),
    [currentMessages]
  )

  const selectedManagedId =
    modelSelection.mainModel && isManagedModelConfigId(modelSelection.mainModel.configId)
      ? modelSelection.mainModel.configId
      : undefined
  const signedIn = account.status === 'signed_in'
  useEffect(() => {
    if (selectedManagedId && signedIn) void loadManagedCatalog()
  }, [selectedManagedId, signedIn, loadManagedCatalog])

  const hasSendableDraft = hasChatSubmissionContent(
    composerContentNodes,
    attachments,
    aiRunId ? 'append' : 'start',
    composerQuotes
  )
  const composerSubmitDisabledReason = useMemo(() => {
    if (!currentPartnerId) return t(($) => $.workbench.selectAPartnerFirst)
    if (switchingPartnerId) return t(($) => $.workbench.theCurrentPartnerIsNotReady)
    if (!modelSelection.mainModel) return t(($) => $.workbench.selectAMainModelFirst)
    if (selectedManagedId) {
      if (!signedIn) return t(($) => $.workbench.managedModelLoginRequired)
      if (
        managedCatalog?.models &&
        !managedCatalog.models.some((model) => managedModelConfigId(model.id) === selectedManagedId)
      ) {
        return t(($) => $.workbench.managedModelRemoved)
      }
      if (!managedCatalog?.models) {
        return managedCatalog?.status === 'unavailable'
          ? t(($) => $.workbench.managedModelsUnavailable)
          : t(($) => $.workbench.loadingManagedModels)
      }
    }
    return null
  }, [
    currentPartnerId,
    managedCatalog,
    modelSelection.mainModel,
    selectedManagedId,
    signedIn,
    switchingPartnerId
  ])

  const composerCanSubmit = Boolean(
    hasSendableDraft &&
    currentPartnerId &&
    modelSelection.mainModel &&
    !composerSubmitDisabledReason
  )

  const syncLatestDayPinSpacer = useCallback((messages: ChatMessage[]): void => {
    const scroller = scrollRef.current
    const spacer = timelinePinSpacerRef.current
    if (!scroller || !spacer) return
    if (messages.length === 0) {
      spacer.style.height = '0px'
      return
    }
    const latestDayStart = startOfLocalDay(messages[messages.length - 1]!.timestamp)
    const target = queryDayJumpElement(latestDayStart, messages)
    if (!target) return
    const nextSpacerPx = measureTimelineJumpSpacerPx({
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      // 底部被 composer 渐变盖住一段，按可见高度算，否则日跳转会差一段。
      clientHeight: scroller.clientHeight - COMPOSER_OVERLAP_PX,
      targetTop: target.getBoundingClientRect().top,
      scrollerTop: scroller.getBoundingClientRect().top,
      currentSpacerPx: spacer.offsetHeight
    })
    if (Math.abs(nextSpacerPx - spacer.offsetHeight) > 1) {
      spacer.style.height = `${nextSpacerPx}px`
    }
  }, [])

  const cancelScrollWork = useCallback((cancelJump = false): void => {
    if (cancelJump && scrollJumpFrameRef.current !== null) {
      window.cancelAnimationFrame(scrollJumpFrameRef.current)
      scrollJumpFrameRef.current = null
    }
    if (scrollFrameRef.current !== null) {
      window.cancelAnimationFrame(scrollFrameRef.current)
      scrollFrameRef.current = null
    }
  }, [])

  /**
   * 把视口落到底部并记住这次写入。写 scrollTop 之前先同步底部留白并即时读回
   * scrollHeight，避免 spacer 刚改高度、布局还没反映到可滚动范围就写入旧值。
   * 写完若仍有距离（写入被布局夹住），下一个布局帧再补一次。
   */
  const jumpToScrollBottom = useCallback((): void => {
    const scroller = scrollRef.current
    if (!scroller) return
    if (shouldAutoScrollRef.current) syncLatestDayPinSpacer(partnerMessagesRef.current)
    programmaticScrollRef.current = true
    scroller.scrollTop = scroller.scrollHeight
    programmaticScrollTopRef.current = scroller.scrollTop
    programmaticScrollRef.current = false
    lastObservedScrollTopRef.current = scroller.scrollTop
    lastScrollMetricsRef.current = {
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight
    }
    if (shouldAutoScrollRef.current && distanceToScrollBottom(scroller) > 0.5) {
      window.requestAnimationFrame(() => {
        const latest = scrollRef.current
        if (!latest || !shouldAutoScrollRef.current) return
        if (pendingScrollRestoreRef.current) return
        if (distanceToScrollBottom(latest) <= 0.5) return
        programmaticScrollRef.current = true
        latest.scrollTop = latest.scrollHeight
        programmaticScrollTopRef.current = latest.scrollTop
        programmaticScrollRef.current = false
        lastObservedScrollTopRef.current = latest.scrollTop
        lastScrollMetricsRef.current = {
          scrollHeight: latest.scrollHeight,
          clientHeight: latest.clientHeight
        }
      })
    }
  }, [syncLatestDayPinSpacer])

  const clearPendingScrollRestore = useCallback((): void => {
    pendingScrollRestoreRef.current = null
    if (restoreFallbackTimerRef.current !== null) {
      window.clearTimeout(restoreFallbackTimerRef.current)
      restoreFallbackTimerRef.current = null
    }
  }, [])

  /**
   * 把当前伙伴的阅读位置写入内存：真正贴底记底部，否则记视口内第一条消息的
   * 节点与偏移。仅用于切换/卸载前，避免滚动过程中让 React 重新渲染。
   */
  const capturePartnerScrollAnchor = useCallback((partnerId: string): void => {
    const scroller = scrollRef.current
    if (!scroller) return
    const distance = distanceToScrollBottom(scroller)
    if (isAtScrollBottom(distance)) {
      partnerScrollMemory.set(partnerId, AT_BOTTOM_SCROLL_ANCHOR)
      return
    }
    const scrollerTop = scroller.getBoundingClientRect().top
    const messagesById = new Map(partnerMessagesRef.current.map((item) => [item.id, item]))
    const mounted: Array<{ id: string; top: number; bottom: number }> = []
    // 只取消息列直接子节点：过程区折叠/展开时内部节点可能消失，不能作稳定锚点。
    const list = messageListRef.current
    for (const element of scroller.querySelectorAll<HTMLElement>('[data-message-id]')) {
      if (!list || element.parentElement !== list) continue
      const id = element.dataset.messageId
      const message = id ? messagesById.get(id) : undefined
      if (!id || !message) continue
      const rect = element.getBoundingClientRect()
      mounted.push({ id, top: rect.top, bottom: rect.bottom })
    }
    const picked = pickScrollAnchorMessageId({ items: mounted, viewportTop: scrollerTop })
    if (!picked) {
      partnerScrollMemory.set(partnerId, AT_BOTTOM_SCROLL_ANCHOR)
      return
    }
    const timestamp = messagesById.get(picked.id)?.timestamp ?? 0
    partnerScrollMemory.set(partnerId, {
      atBottom: false,
      messageId: picked.id,
      offsetPx: picked.offsetPx,
      timestamp
    })
  }, [])

  /** 把锚点消息重新对齐到记录的视口偏移；返回是否成功找到节点。 */
  const alignToScrollAnchor = useCallback((anchor: ChatScrollAnchor): boolean => {
    const scroller = scrollRef.current
    if (!scroller || anchor.atBottom) return false
    const element = scroller.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(anchor.messageId)}"]`
    )
    if (!element) return false
    const currentOffset = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    const nextTop = scrollTopForAnchor({
      scrollTop: scroller.scrollTop,
      currentOffsetPx: currentOffset,
      anchorOffsetPx: anchor.offsetPx,
      maxScrollTop: scroller.scrollHeight - scroller.clientHeight
    })
    programmaticScrollRef.current = true
    scroller.scrollTop = nextTop
    programmaticScrollTopRef.current = scroller.scrollTop
    programmaticScrollRef.current = false
    return true
  }, [])

  /**
   * 读取该伙伴在内存中的位置：贴底记录则直接落到底部并继续跟随；锚点记录则交给
   * 布局副作用（DOM 提交后）对齐到原偏移并停止跟随，避免流式内容把视口拉走。
   * 锚点更早且不在首批 30 条内时，先沿分页向前取到它所在页（有上限），一次写入。
   */
  const restorePartnerScroll = useCallback(
    async (
      partnerId: string,
      opened: { messages: ChatMessage[]; hasMoreBefore: boolean; messageDayStarts?: number[] }
    ): Promise<void> => {
      const anchor = partnerScrollMemory.get(partnerId)
      cancelScrollWork(true)
      clearPendingScrollRestore()
      restoredAnchorRef.current = null
      if (!anchor || anchor.atBottom) {
        shouldAutoScrollRef.current = true
        return
      }
      // 在翻页的 await 之前就挂起跟随：期间任何内容变化都不允许把视口先拉到底。
      pendingScrollRestoreRef.current = { partnerId, anchor }
      shouldAutoScrollRef.current = false
      setShowScrollToLatest(false)
      const isTarget = (message: ChatMessage): boolean => message.id === anchor.messageId
      let messages = opened.messages
      let hasMoreBefore = opened.hasMoreBefore
      let dayStarts = opened.messageDayStarts
      let pages = 0
      while (
        !messages.some(isTarget) &&
        shouldLoadOlderForAnchor({
          anchorTimestamp: anchor.timestamp,
          earliestLoadedTimestamp: messages[0]?.timestamp ?? 0,
          hasMoreBefore,
          pagesLoaded: pages,
          maxPages: SCROLL_RESTORE_MAX_PAGES
        })
      ) {
        pages += 1
        const page = await window.api.partnerOpen({
          partnerId,
          limit: 30,
          beforeTimestamp: messages[0]?.timestamp ?? 0
        })
        if (currentPartnerIdRef.current !== partnerId) return
        hasMoreBefore = page.hasMoreBefore
        dayStarts = page.messageDayStarts ?? dayStarts
        if (page.messages.length === 0) break
        const merged = appendMessagesDedupe(messages, page.messages)
        if (merged.length === messages.length) break
        messages = merged
      }
      if (currentPartnerIdRef.current !== partnerId) return
      // 锚点消息已被删除、不在历史中或超出翻页上限：回退到底部并跟随，位置仍可用。
      if (!messages.some(isTarget)) {
        pendingScrollRestoreRef.current = null
        shouldAutoScrollRef.current = true
        partnerScrollMemory.delete(partnerId)
        return
      }
      if (pages > 0) {
        setHasMoreMessagesBefore(hasMoreBefore)
        if (dayStarts) setHistoryDayStarts(dayStarts)
        setMessageLog(messages)
      }
      // 兜底：极端情况下锚点节点始终无法渲染，不能让恢复挂起永久阻塞跟随。
      restoreFallbackTimerRef.current = window.setTimeout(() => {
        restoreFallbackTimerRef.current = null
        const pending = pendingScrollRestoreRef.current
        if (!pending || pending.partnerId !== partnerId) return
        if (currentPartnerIdRef.current !== partnerId) return
        pendingScrollRestoreRef.current = null
        restoredAnchorRef.current = null
        partnerScrollMemory.delete(partnerId)
        shouldAutoScrollRef.current = true
        jumpToScrollBottom()
        setShowScrollToLatest(false)
      }, 1000)
    },
    [cancelScrollWork, clearPendingScrollRestore, jumpToScrollBottom]
  )

  const scrollToBottom = useCallback(
    (force = false): void => {
      // 恢复锚点途中（含向前翻页）绝不跟随，否则首批内容先把视口拉到底。
      if (pendingScrollRestoreRef.current) return
      if (!force && !shouldAutoScrollRef.current) return
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current)
        scrollFrameRef.current = null
      }
      // 飞行中的「回到最新」也让位，避免两套动画同时写 scrollTop。
      if (scrollJumpFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollJumpFrameRef.current)
        scrollJumpFrameRef.current = null
      }

      const jumpToBottom = (): void => {
        jumpToScrollBottom()
        setShowScrollToLatest(false)
      }

      if (force) {
        scrollFrameRef.current = window.requestAnimationFrame(() => {
          scrollFrameRef.current = null
          jumpToBottom()
        })
        return
      }

      // Streaming follow: ease towards the bottom so bursty block growth (tables,
      // images, code blocks) does not jump the viewer. A real user gesture stops
      // the loop through shouldAutoScrollRef; scroll events alone never do.
      scrollFrameRef.current = window.requestAnimationFrame(() => {
        scrollFrameRef.current = null
        syncLatestDayPinSpacer(partnerMessagesRef.current)
        const step = (): void => {
          const scrollElement = scrollRef.current
          if (!scrollElement || !shouldAutoScrollRef.current) {
            scrollFrameRef.current = null
            return
          }
          const distance = distanceToScrollBottom(scrollElement)
          if (distance <= 0.5) {
            // 到底后停帧，安静等下一次内容长高或视口变化把循环唤起。
            scrollFrameRef.current = null
            lastScrollMetricsRef.current = {
              scrollHeight: scrollElement.scrollHeight,
              clientHeight: scrollElement.clientHeight
            }
            setShowScrollToLatest(false)
            return
          }
          programmaticScrollRef.current = true
          scrollElement.scrollTop += Math.min(distance, 64, Math.max(2, distance * 0.3))
          programmaticScrollTopRef.current = scrollElement.scrollTop
          programmaticScrollRef.current = false
          if (distance <= 2) setShowScrollToLatest(false)
          scrollFrameRef.current = window.requestAnimationFrame(step)
        }
        step()
      })
    },
    [jumpToScrollBottom, syncLatestDayPinSpacer]
  )

  // Hysteresis keeps the button from flickering around a single threshold.
  const updateScrollToLatestVisibility = useCallback((element: HTMLElement | null): void => {
    // While the jump animation owns the scroll position the button must stay hidden.
    if (!element || scrollJumpFrameRef.current !== null) return
    // 恢复锚点、向前翻页途中视口是半成品，不拿它来判断要不要显示「回到最新」。
    if (pendingScrollRestoreRef.current) {
      setShowScrollToLatest(false)
      return
    }
    const distanceToBottom = element.scrollHeight - element.scrollTop - element.clientHeight
    setShowScrollToLatest((previous) => nextScrollToLatestVisible(previous, distanceToBottom))
  }, [])

  const handleScrollToLatest = useCallback((): void => {
    const element = scrollRef.current
    if (!element) return
    shouldAutoScrollRef.current = true
    restoredAnchorRef.current = null
    clearPendingScrollRestore()
    setShowScrollToLatest(false)
    if (scrollJumpFrameRef.current !== null) {
      window.cancelAnimationFrame(scrollJumpFrameRef.current)
      scrollJumpFrameRef.current = null
    }
    if (scrollFrameRef.current !== null) {
      window.cancelAnimationFrame(scrollFrameRef.current)
      scrollFrameRef.current = null
    }

    if (!shouldAnimateScroll()) {
      scrollToBottom(true)
      return
    }

    const startTop = element.scrollTop
    const startedAt = performance.now()
    const durationMs = 320
    const step = (timestamp: number): void => {
      const node = scrollRef.current
      if (!node || !shouldAutoScrollRef.current) {
        scrollJumpFrameRef.current = null
        return
      }
      const progress = Math.min(1, (timestamp - startedAt) / durationMs)
      const eased = 1 - Math.pow(1 - progress, 3)
      programmaticScrollRef.current = true
      node.scrollTop = startTop + (node.scrollHeight - node.clientHeight - startTop) * eased
      programmaticScrollTopRef.current = node.scrollTop
      programmaticScrollRef.current = false
      if (progress >= 1) {
        scrollJumpFrameRef.current = null
        // 动画结束对齐到真实底部；内容在动画期间继续长高也能补齐。
        jumpToScrollBottom()
        setShowScrollToLatest(false)
        const latest = currentMessages[currentMessages.length - 1]
        if (latest) setActiveTimelineDayStart(startOfLocalDay(latest.timestamp))
        return
      }
      scrollJumpFrameRef.current = window.requestAnimationFrame(step)
    }
    scrollJumpFrameRef.current = window.requestAnimationFrame(step)
  }, [clearPendingScrollRestore, currentMessages, jumpToScrollBottom, scrollToBottom])

  useEffect(
    () => () => {
      if (scrollJumpFrameRef.current !== null)
        window.cancelAnimationFrame(scrollJumpFrameRef.current)
      scrollJumpFrameRef.current = null
      if (activeResolveFrameRef.current !== null) {
        window.cancelAnimationFrame(activeResolveFrameRef.current)
        activeResolveFrameRef.current = null
      }
    },
    []
  )

  const pauseFollowForSearch = useCallback(() => {
    shouldAutoScrollRef.current = false
    restoredAnchorRef.current = null
  }, [])
  const loadOlderMessages = useCallback(async (): Promise<void> => {
    if (
      !currentPartnerId ||
      !hasMoreMessagesBefore ||
      loadingOlderMessages ||
      switchingPartnerId
    ) {
      return
    }
    const beforeTimestamp = currentMessages[0]?.timestamp
    if (!beforeTimestamp) return
    setLoadingOlderMessages(true)
    const requestPartnerId = currentPartnerId
    try {
      const opened = await window.api.partnerOpen({
        partnerId: requestPartnerId,
        limit: 30,
        beforeTimestamp
      })
      if (currentPartnerIdRef.current !== requestPartnerId) return
      setHasMoreMessagesBefore(opened.hasMoreBefore)
      setMessageLog((previous) => appendMessagesDedupe(opened.messages, previous))
    } catch (error) {
      console.error('Failed to load older messages', error)
    } finally {
      if (currentPartnerIdRef.current === requestPartnerId) setLoadingOlderMessages(false)
    }
  }, [
    currentMessages,
    currentPartnerId,
    hasMoreMessagesBefore,
    loadingOlderMessages,
    switchingPartnerId
  ])

  const pinMessageToTop = useCallback((element: HTMLElement): void => {
    const scroller = scrollRef.current
    if (!scroller) return
    const nextTop = measureTimelinePinScrollTop({
      scrollTop: scroller.scrollTop,
      targetTop: element.getBoundingClientRect().top,
      scrollerTop: scroller.getBoundingClientRect().top
    })
    if (Math.abs(scroller.scrollTop - nextTop) < TIMELINE_PIN_TOLERANCE_PX) return
    // 显式跳转（时间轴/大纲）按用户主动导航处理，不再回彈到切伙伴前的锚点。
    restoredAnchorRef.current = null
    programmaticScrollRef.current = true
    scroller.scrollTo({ top: nextTop })
    programmaticScrollTopRef.current = scroller.scrollTop
    programmaticScrollRef.current = false
  }, [])

  const scrollToOldestMessageOfDay = useCallback(
    (dayStart: number, messages: ChatMessage[]): boolean => {
      const target = queryDayJumpMessage(dayStart, messages)
      if (!target) return false
      const element = document.querySelector(`[data-message-id="${target.id}"]`)
      if (!(element instanceof HTMLElement)) return false
      shouldAutoScrollRef.current = false
      pinMessageToTop(element)
      // 一次性把左侧节点和右侧波浪条都对齐到落点，不依赖随后的 scroll 事件。
      setActiveTimelineDayStart(dayStart)
      setActiveOutlineMessageId(target.id)
      return true
    },
    [pinMessageToTop]
  )

  const jumpToTimelineDay = useCallback(
    (dayStart: number): void => {
      setActiveTimelineDayStart(dayStart)
      shouldAutoScrollRef.current = false
      if (scrollToOldestMessageOfDay(dayStart, currentMessages)) return
      if (!hasMoreMessagesBefore || !currentPartnerId) return
      pendingTimelineJumpDayRef.current = dayStart
      void loadOlderMessages()
    },
    [
      currentMessages,
      currentPartnerId,
      hasMoreMessagesBefore,
      loadOlderMessages,
      scrollToOldestMessageOfDay
    ]
  )

  const handleTimelineNodeSelect = useCallback(
    (node: TimelineNode): void => {
      jumpToTimelineDay(node.jumpDayStart)
    },
    [jumpToTimelineDay]
  )

  const handleOutlineSelect = useCallback(
    (item: ConversationOutlineItem): void => {
      const element = document.querySelector(`[data-message-id="${item.id}"]`)
      if (!(element instanceof HTMLElement)) return
      shouldAutoScrollRef.current = false
      pinMessageToTop(element)
      setActiveOutlineMessageId(item.id)
      setActiveTimelineDayStart(startOfLocalDay(item.timestamp))
    },
    [pinMessageToTop]
  )

  const resolveActiveFromScroll = useCallback((): {
    dayStart: number
    messageId: string
  } | null => {
    const scrollElement = scrollRef.current
    if (!scrollElement || currentMessages.length === 0) return null
    const byId = new Map(currentMessages.map((item) => [item.id, item]))
    const containerTop = scrollElement.getBoundingClientRect().top
    let active: ChatMessage | null = null
    // 一次查询取本页全部消息节点并按 DOM 顺序扫，避免按 id 逐个 querySelector。
    for (const element of scrollElement.querySelectorAll<HTMLElement>('[data-message-id]')) {
      const message = byId.get(element.dataset.messageId || '')
      if (!message) continue
      // 已完全滚出视口的上一条消息不能占住高亮；跨过顶部的长消息仍保持选中。
      // 内容下方的阅读留白里则沿用最后一条消息。
      active = message
      if (element.getBoundingClientRect().bottom <= containerTop + 12) continue
      break
    }
    const question = active ? resolveConversationQuestion(currentMessages, active.id) : undefined
    return question
      ? { dayStart: startOfLocalDay(question.timestamp), messageId: question.id }
      : null
  }, [currentMessages])

  /** 滚动高亮按帧节流：一帧最多解析一次，且值没变不写 state。 */
  const activeResolveFrameRef = useRef<number | null>(null)
  const scheduleActiveFromScroll = useCallback((): void => {
    if (activeResolveFrameRef.current !== null) return
    activeResolveFrameRef.current = window.requestAnimationFrame(() => {
      activeResolveFrameRef.current = null
      const active = resolveActiveFromScroll()
      if (!active) return
      setActiveTimelineDayStart((previous) =>
        previous === active.dayStart ? previous : active.dayStart
      )
      setActiveOutlineMessageId((previous) =>
        previous === active.messageId ? previous : active.messageId
      )
    })
  }, [resolveActiveFromScroll])

  /**
   * 内容区在用户没有操作时继续长高（图片加载、过程区回流）时，把刚恢复的锚点重新对齐，
   * 避免视口里的消息整体漂移。用户一旦主动滚动或导航，restoredAnchorRef 已被释放。
   */
  const realignRestoredAnchor = useCallback((): void => {
    const restored = restoredAnchorRef.current
    const scroller = scrollRef.current
    if (!scroller || !restored || restored.atBottom) return
    if (pendingScrollRestoreRef.current) return
    if (!alignToScrollAnchor(restored)) return
    lastObservedScrollTopRef.current = scroller.scrollTop
    scheduleActiveFromScroll()
    updateScrollToLatestVisibility(scroller)
  }, [alignToScrollAnchor, scheduleActiveFromScroll, updateScrollToLatestVisibility])

  useEffect(() => {
    const dayStart = pendingTimelineJumpDayRef.current
    if (dayStart == null) return
    if (scrollToOldestMessageOfDay(dayStart, currentMessages)) {
      pendingTimelineJumpDayRef.current = null
      return
    }
    if (hasMoreMessagesBefore && !loadingOlderMessages) {
      void loadOlderMessages()
      return
    }
    pendingTimelineJumpDayRef.current = null
  }, [
    currentMessages,
    hasMoreMessagesBefore,
    loadOlderMessages,
    loadingOlderMessages,
    scrollToOldestMessageOfDay
  ])

  const handleMessageScroll = (event: React.UIEvent<HTMLDivElement>): void => {
    const scrollElement = event.currentTarget
    const top = scrollElement.scrollTop
    const previousTop = lastObservedScrollTopRef.current
    lastObservedScrollTopRef.current = top
    // 切伙伴恢复锚点/翻页途中不接受用户滚动事件改写跟随状态，对齐后由恢复流程接管。
    if (pendingScrollRestoreRef.current) return
    updateScrollToLatestVisibility(scrollElement)
    if (top <= 80) {
      void loadOlderMessages()
    }
    if (programmaticScrollRef.current) return
    // 只有用户发起的滚动（滚轮、键盘、触摸、拖滚动条）才改变跟随状态。
    // 内容长高、底部留白伸缩、程序写入带来的 scroll 事件一律不改变，
    // 否则贴底时内容一长就会被自己“滚离”底部，或上滚几像素就被拉回。
    const hasUserIntent =
      scrollbarDragRef.current ||
      performance.now() - scrollIntentAtRef.current <= SCROLL_INTENT_WINDOW_MS
    if (hasUserIntent) {
      // 滚轮/触控板的惯性会在一连串滚动事件里延续：每个事件都刷新意图窗口，
      // 否则触控板减速超过 200ms 后的最后一段位移会被误判成布局引起的滚动。
      scrollIntentAtRef.current = performance.now()
    }
    // 程序写入（吸底补齐、按钮动画、锚点对齐）产生的 scroll 事件：其位置与上次写入一致时
    // 不能当作“用户离开底部”。
    const lastProgrammaticTop = programmaticScrollTopRef.current
    if (
      !hasUserIntent &&
      lastProgrammaticTop !== null &&
      Math.abs(top - lastProgrammaticTop) < 1.5
    ) {
      return
    }
    const distanceToBottom = distanceToScrollBottom(scrollElement)
    const movedUp = previousTop !== null && top < previousTop - SCROLL_UP_EPSILON
    // 高度变化引起的布局滚动修饰（滚动锚定/夹取）可能带上旧的意图时间戳，但它
    // 不改变视口阅读方向；只有真的向上位移，或用户主动向下（含拖到底）才算离开/回到。
    if (movedUp || (hasUserIntent && !isAtScrollBottom(distanceToBottom))) {
      if (movedUp) cancelScrollWork(true)
      const following = resolveFollowAfterScroll({
        following: shouldAutoScrollRef.current,
        movedUp,
        distanceToBottom
      })
      restoredAnchorRef.current = null
      shouldAutoScrollRef.current = following
      if (following && distanceToBottom > 0.5) {
        // 用户已滚到真正的底部：补齐亚像素误差后交由内容增长继续跟随。
        scrollToBottom()
      }
    } else if (isAtScrollBottom(distanceToBottom)) {
      restoredAnchorRef.current = null
      shouldAutoScrollRef.current = true
    }
    scheduleActiveFromScroll()
  }

  // 手势：滚轮/键盘/触摸/拖动滚动条。仅记意图与方向，真正的状态变更由 scroll 事件按实际位移判定。
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    const markIntent = (): void => {
      scrollIntentAtRef.current = performance.now()
    }
    const releaseAnchor = (): void => {
      restoredAnchorRef.current = null
      clearPendingScrollRestore()
    }
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY === 0) return
      markIntent()
      releaseAnchor()
      if (event.deltaY < 0) {
        shouldAutoScrollRef.current = false
        cancelScrollWork(true)
      }
    }
    const scrollingKeys = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown'])
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!scrollingKeys.has(event.key)) return
      const active = document.activeElement
      if (!(active instanceof Node) || !scroller.contains(active)) return
      if (
        active instanceof HTMLElement &&
        active.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        return
      }
      markIntent()
      releaseAnchor()
      if (event.key === 'PageUp' || event.key === 'Home' || event.key === 'ArrowUp') {
        shouldAutoScrollRef.current = false
        cancelScrollWork(true)
      }
    }
    const onTouch = (): void => {
      markIntent()
      releaseAnchor()
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 || event.target !== scroller) return
      // 指向滚动容器本身即滚动条区域，不是消息内容或链接。
      scrollbarDragRef.current = true
      markIntent()
      releaseAnchor()
      const endDrag = (): void => {
        scrollbarDragRef.current = false
        markIntent()
        window.removeEventListener('pointerup', endDrag, true)
        window.removeEventListener('pointercancel', endDrag, true)
      }
      window.addEventListener('pointerup', endDrag, true)
      window.addEventListener('pointercancel', endDrag, true)
    }
    scroller.addEventListener('wheel', onWheel, { passive: true })
    scroller.addEventListener('touchstart', onTouch, { passive: true })
    scroller.addEventListener('touchmove', onTouch, { passive: true })
    scroller.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      scroller.removeEventListener('wheel', onWheel)
      scroller.removeEventListener('touchstart', onTouch)
      scroller.removeEventListener('touchmove', onTouch)
      scroller.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      scrollbarDragRef.current = false
    }
  }, [cancelScrollWork, clearPendingScrollRestore])

  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return

    const sync = (): void => {
      setOutlineVisible(scroller.clientWidth >= CONVERSATION_OUTLINE_MIN_WIDTH)
      const previousMetrics = lastScrollMetricsRef.current
      lastScrollMetricsRef.current = {
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight
      }
      programmaticScrollRef.current = true
      syncLatestDayPinSpacer(partnerMessagesRef.current)
      programmaticScrollRef.current = false

      const pending = pendingScrollRestoreRef.current
      if (pending) {
        if (pending.partnerId !== currentPartnerIdRef.current) return
        // 锚点消息还没提交或还没翻到：保持原样等待，绝不提前落底，也不把「回到最新」亮出来。
        updateScrollToLatestVisibility(scroller)
        if (!alignToScrollAnchor(pending.anchor)) return
        clearPendingScrollRestore()
        restoredAnchorRef.current = pending.anchor
        lastObservedScrollTopRef.current = scroller.scrollTop
        scheduleActiveFromScroll()
        updateScrollToLatestVisibility(scroller)
        return
      }

      const restored = restoredAnchorRef.current
      if (restored && !restored.atBottom) {
        // 图片加载、字体回流或上方内容展开后重新对齐到同一阅读位置，保持视口内容不漂移。
        alignToScrollAnchor(restored)
        lastObservedScrollTopRef.current = scroller.scrollTop
        scheduleActiveFromScroll()
        updateScrollToLatestVisibility(scroller)
        return
      }

      if (!shouldAutoScrollRef.current) {
        updateScrollToLatestVisibility(scroller)
        return
      }
      // 贴底跟随：不仅自己滚完就算数，spacer 改高/变矮后还要再补一次，
      // 否则留白刚伸缩、写入的是旧 scrollHeight，视口就停在离底一截的位置。
      jumpToScrollBottom()
      const metricsChanged =
        scroller.scrollHeight !== previousMetrics.scrollHeight ||
        scroller.clientHeight !== previousMetrics.clientHeight
      if (metricsChanged && distanceToScrollBottom(scroller) > 0.5) {
        syncLatestDayPinSpacer(partnerMessagesRef.current)
        jumpToScrollBottom()
      }
      const latest = partnerMessagesRef.current[partnerMessagesRef.current.length - 1]
      if (latest) setActiveTimelineDayStart(startOfLocalDay(latest.timestamp))
    }

    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [
    currentMessages,
    syncLatestDayPinSpacer,
    jumpToScrollBottom,
    alignToScrollAnchor,
    clearPendingScrollRestore,
    scheduleActiveFromScroll,
    updateScrollToLatestVisibility
  ])

  const emitSuccessMessage = useCallback(
    (content: string): void => {
      if (typeof message.success === 'function') {
        message.success(content)
        return
      }
      if (typeof message.open === 'function') {
        message.open({ type: 'success', content })
      }
    },
    [message]
  )

  const emitErrorMessage = useCallback(
    (content: string): void => {
      const normalized = normalizeUserFacingError(content)
      if (typeof message.error === 'function') {
        message.error(normalized)
        return
      }
      if (typeof message.open === 'function') {
        message.open({ type: 'error', content: normalized })
      }
    },
    [message]
  )

  const emitInfoMessage = useCallback(
    (content: string): void => {
      if (typeof message.info === 'function') {
        message.info(content)
        return
      }
      if (typeof message.open === 'function') {
        message.open({ type: 'info', content })
      }
    },
    [message]
  )

  const updateCurrentTabWorkspace = useCallback(
    (updater: (current: WorkbenchTabWorkspaceState) => WorkbenchTabWorkspaceState): void => {
      setTabWorkspaces((current) => ({
        ...current,
        [tabWorkspaceKey]: updater(current[tabWorkspaceKey] || EMPTY_TAB_WORKSPACE)
      }))
    },
    [tabWorkspaceKey]
  )

  const setPanelCollapsedForSession = useCallback(
    (sessionKey: string, collapsed: boolean): void => {
      setTabWorkspaces((current) => ({
        ...current,
        [sessionKey]: {
          ...(current[sessionKey] || EMPTY_TAB_WORKSPACE),
          panelCollapsed: collapsed
        }
      }))
    },
    []
  )

  const captureBrowserTransition = useCallback(async (tabId: string): Promise<string | null> => {
    const response = await Promise.race([
      window.api.browserPanelCapture({ tabId }),
      new Promise<{ success: false }>((resolve) =>
        window.setTimeout(() => resolve({ success: false }), 180)
      )
    ])
    const dataUrl =
      response.success && 'dataUrl' in response && response.dataUrl ? response.dataUrl : null
    setBrowserTransitionImage(dataUrl ? { tabId, dataUrl } : null)
    return dataUrl
  }, [])

  const collapseContentPanel = useCallback(
    (captureBrowser = true): void => {
      const sessionKey = tabWorkspaceKey
      void (async () => {
        // Keep the ref in sync before any await so a concurrent session switch / flush
        // persists the collapsed intent instead of the stale expanded value.
        contentPanelCollapsedRef.current = true
        if (captureBrowser && contentPanel.kind === 'browser') {
          await captureBrowserTransition(contentPanel.browserTabId)
        } else {
          setBrowserTransitionImage(null)
        }
        setPanelCollapsedForSession(sessionKey, true)
        if ((currentPartnerIdRef.current || '') !== sessionKey) {
          setBrowserTransitionImage(null)
          return
        }
        setBrowserPresentationEnabled(false)
        void window.api.browserPanelHide()
        setContentPanelCollapsed(true)
      })()
    },
    [captureBrowserTransition, contentPanel, setPanelCollapsedForSession, tabWorkspaceKey]
  )

  const collapseContentPanelRef = useRef(collapseContentPanel)
  collapseContentPanelRef.current = collapseContentPanel

  const applyContentPanelRatioCss = useCallback((ratio: number): void => {
    const next = clampWorkbenchContentPanelRatio(ratio)
    contentPanelRatioRef.current = next
    mainSplitRef.current?.style.setProperty('--nc-content-panel-ratio', String(next))
  }, [])

  const applyContentPanelWidthPx = useCallback((widthPx: number): void => {
    contentPanelWidthPxRef.current = widthPx
    mainSplitRef.current?.style.setProperty('--nc-content-panel-width', `${Math.max(0, widthPx)}px`)
  }, [])

  const setContentPanelResizeGuide = useCallback((active: boolean, x?: number): void => {
    const guide = contentPanelResizeGuideRef.current
    if (!guide) return
    guide.dataset.active = active ? 'true' : 'false'
    if (typeof x === 'number') {
      guide.style.left = `${Math.round(x)}px`
    }
  }, [])

  const syncContentPanelWidthFromRatio = useCallback((): void => {
    const available = mainSplitRef.current?.clientWidth ?? 0
    const width = resolveWorkbenchContentPanelWidth(available, contentPanelRatioRef.current)
    applyContentPanelWidthPx(width)
    applyContentPanelRatioCss(contentPanelRatioRef.current)
  }, [applyContentPanelRatioCss, applyContentPanelWidthPx])

  const enterContentPanelPixelResize = useCallback((): void => {
    mainSplitRef.current?.setAttribute('data-panel-resize', 'pixel')
  }, [])

  const exitContentPanelPixelResize = useCallback((): void => {
    mainSplitRef.current?.removeAttribute('data-panel-resize')
  }, [])

  const expandContentPanel = useCallback((): void => {
    setPanelCollapsedForSession(tabWorkspaceKey, false)
    setContentPanelCollapsed(false)
  }, [setPanelCollapsedForSession, tabWorkspaceKey])

  const showContentPanel = useCallback(
    (nextState: WorkbenchContentPanelState): void => {
      if (contentPanel.kind === 'browser') {
        void window.api.browserPanelHide()
      }
      setContentPanel(nextState)
      if (nextState.kind === 'empty') {
        panelFallbackByKeyRef.current[tabWorkspaceKey] = nextState
        updateCurrentTabWorkspace((current) => ({ ...current, activeTabId: null }))
      }
      expandContentPanel()
    },
    [contentPanel.kind, expandContentPanel, tabWorkspaceKey, updateCurrentTabWorkspace]
  )

  const openScheduledTasks = useCallback((): void => {
    setWorkbenchView('scheduledTasks')
  }, [])

  const refreshScheduledTaskEnabledCount = useCallback(async (): Promise<void> => {
    try {
      const tasks = await window.api.scheduledTaskList()
      setScheduledTaskEnabledCount(tasks.reduce((count, task) => count + (task.enabled ? 1 : 0), 0))
    } catch (error) {
      console.error('[WORKBENCH] scheduled task count failed:', error)
      setScheduledTaskEnabledCount(0)
    }
  }, [])

  useEffect(() => {
    void refreshScheduledTaskEnabledCount()
  }, [refreshScheduledTaskEnabledCount])

  const openResourceTab = useCallback(
    (tab: WorkbenchResourceTab, replaceId?: string): void => {
      const switchingAwayFromBrowser =
        contentPanel.kind === 'browser' &&
        (tab.kind !== 'browser' || tab.browserTabId !== contentPanel.browserTabId)
      if (switchingAwayFromBrowser) {
        void window.api.browserPanelHide()
      }
      updateCurrentTabWorkspace((current) => {
        const currentTab = current.tabs.find(item => item.id === current.activeTabId)
        const sourceId = replaceId ?? (currentTab?.state.kind === 'file_launcher' &&
          tab.state.kind === 'file_preview' ? currentTab.id : undefined)
        const existing = current.tabs.some(item => item.id === tab.id)
        const tabs = current.tabs.flatMap(item => {
          if (item.id === tab.id) return [tab]
          if (item.id === sourceId) return existing ? [] : [tab]
          return [item]
        })
        if (!existing && !tabs.includes(tab)) tabs.push(tab)
        return { ...current, tabs, activeTabId: tab.id, panelCollapsed: false }
      })
      setContentPanel(tab.state)
      expandContentPanel()
      // 面板已展开时 contentPanelCollapsed 不变，不会重跑呈现动画；切到浏览器时必须显式打开呈现。
      if (tab.kind === 'browser' && !contentPanelCollapsedRef.current) {
        setBrowserPresentationEnabled(true)
      }
    },
    [contentPanel, expandContentPanel, updateCurrentTabWorkspace]
  )

  const openBackgroundTask = useCallback((task: BackgroundTask) => {
    const title = task.kind === 'terminal' ? task.description?.trim() || task.name : task.name
    openResourceTab({
      id: `background:${task.id}`,
      kind: 'background_task',
      title,
      state: { kind: 'background_task', title, taskId: task.id }
    })
  }, [openResourceTab])

  const openBackgroundTaskById = useCallback((taskId: string) => {
    const task = tasksById.get(taskId)
    if (task) openBackgroundTask(task)
  }, [tasksById, openBackgroundTask])

  const openingTabs = useRef(new Set<string>())
  const openBrowserTab = useCallback(
    async ({ existingTabId, sourceId, url, label, reuse }: {
      existingTabId?: string
      sourceId?: string
      url?: string
      label?: string
      reuse?: boolean
    }): Promise<void> => {
      const ownerId = currentPartnerIdRef.current
      if (!ownerId && !existingTabId) {
        emitErrorMessage(t(($) => $.workbench.selectAPartnerFirst))
        return
      }

      let browser: BrowserTabState | undefined
      if (reuse && url && ownerId) {
        const list = await window.api.browserTabList({ ownerId })
        if (currentPartnerIdRef.current !== ownerId) return
        if (list.success) browser = findBrowserTabByUrl(list.tabs.filter((tab) => !tab.sideChatId), url)
      }
      const navigationUrl = browser ? undefined : url
      if (!browser) {
        const response = existingTabId
          ? await window.api.browserPanelStateGet({ tabId: existingTabId })
          : await window.api.browserTabCreate({ ownerId: ownerId as string })
        if (!response.success || !response.state) {
          emitErrorMessage(response.error || t(($) => $.workbench.couldNotCreateABrowserTab))
          return
        }
        browser = response.state
        if (
          currentPartnerIdRef.current !== ownerId ||
          (sourceId && tabWorkspacesRef.current[ownerId || '']?.activeTabId !== sourceId)
        ) {
          if (!existingTabId) await window.api.browserTabClose({ tabId: browser.id })
          return
        }
      }
      const title = browser.title || label || t(($) => $.workbench.browser)
      openResourceTab(browserResourceTab(browser, title), sourceId)
      if (navigationUrl) {
        const result = await window.api.browserTabNavigate({ tabId: browser.id, url: navigationUrl })
        if (!result.success && currentPartnerIdRef.current === ownerId)
          emitErrorMessage(result.error || t($ => $.common.couldNotOpenTheLink2))
      }
    },
    [emitErrorMessage, openResourceTab]
  )

  const updateBackgroundPanelState = useCallback(
    async (
      partnerId: string,
      update: (state: PartnerUiStateV1) => PartnerUiStateV1
    ): Promise<void> => {
      const previous = backgroundPanelUpdatesRef.current[partnerId] || Promise.resolve()
      const next = previous
        .catch(() => undefined)
        .then(async () => {
          try {
            await persistQueuesRef.current[partnerId]
            const storedState =
              partnerUiStatesRef.current[partnerId] ||
              (await window.api.partnerOpen({ partnerId, limit: 1 })).uiState ||
              createDefaultPartnerUiState({ mainModel: null })
            const active =
              currentPartnerIdRef.current === partnerId && uiStateReadyKeyRef.current === partnerId
            const currentState = active
              ? buildUiStateForKey(partnerId)
              : partnerUiStatesRef.current[partnerId] || storedState
            const updated = update(currentState)
            tabWorkspacesRef.current = {
              ...tabWorkspacesRef.current,
              [partnerId]: {
                tabs: updated.panel.tabs as WorkbenchResourceTab[],
                activeTabId: updated.panel.activeTabId,
                panelCollapsed: updated.panel.collapsed
              }
            }
            setTabWorkspaces(tabWorkspacesRef.current)
            await persistUiStateForKey(partnerId, updated)
          } catch (error) {
            console.error('Failed to update background session UI state', error)
          }
        })
      backgroundPanelUpdatesRef.current[partnerId] = next
      await next
    },
    [buildUiStateForKey, persistUiStateForKey]
  )

  const persistBackgroundBrowserTab = useCallback(
    (partnerId: string, browserTabId: string, preserveSelection = false): void => {
      void window.api.browserPanelStateGet({ tabId: browserTabId }).then((response) => {
        if (!response.success || !response.state) return
        const browser = response.state
        void updateBackgroundPanelState(partnerId, (state) => {
          const tab = browserResourceTab(browser)
          const resourceId = tab.id
          const tabs = state.panel.tabs.some((item) => item.id === resourceId)
            ? state.panel.tabs.map((item) => (item.id === resourceId ? tab : item))
            : [...state.panel.tabs, tab]
          return {
            ...state,
            panel: preserveSelection
              ? { ...state.panel, tabs }
              : { ...state.panel, tabs, activeTabId: resourceId, collapsed: false }
          }
        })
      })
    },
    [updateBackgroundPanelState]
  )

  const showApplyWorkspace = useCallback(
    (record: AiFileChangeRecord): void => {
      openResourceTab({
        id: getFileTabId(record.path, detectRendererPlatform()),
        kind: 'file',
        title: record.fileName || getFileTabTitle(record.path),
        filePath: record.path,
        state: {
          kind: 'apply_workspace',
          title: t(($) => $.workbench.changedFiles),
          applyId: record.id
        }
      })
    },
    [openResourceTab]
  )

  const resetApplyWorkspaceState = (): void => {
    setActiveApplyRecord(null)
    setApplyLoading(false)
    setApplyReverting(false)
    setApplyRevertConfirm(null)
  }

  const rememberPartnerTurns = (
    partnerId: string | null,
    turns: Record<string, AssistantTurnViewModel>
  ): void => {
    if (!partnerId) return
    liveAssistantTurnsByPartnerRef.current[partnerId] = turns
  }

  const updateTurnForRun = (
    runId: string,
    updater: (current: AssistantTurnViewModel) => AssistantTurnViewModel,
    eventPartnerId?: string
  ): void => {
    const partnerId = eventPartnerId || activeRunPartnerIdsRef.current[runId] || currentPartnerIdRef.current
    const partnerTurns = partnerId ? liveAssistantTurnsByPartnerRef.current[partnerId] : undefined
    const messageId = activeRunMessageIdsRef.current[runId] ||
      Object.values(partnerTurns || {}).find(turn => turn.runId === runId)?.messageId
    if (!messageId) return
    if (partnerId && partnerId !== currentPartnerIdRef.current) {
      const turns = liveAssistantTurnsByPartnerRef.current[partnerId] || {}
      const current = turns[messageId] || createAssistantTurn(messageId)
      liveAssistantTurnsByPartnerRef.current[partnerId] = {
        ...turns,
        [messageId]: updater(current)
      }
      return
    }
    setAssistantTurns((previous) => {
      const current = previous[messageId] || createAssistantTurn(messageId)
      const next = {
        ...previous,
        [messageId]: updater(current)
      }
      rememberPartnerTurns(currentPartnerIdRef.current, next)
      return next
    })
  }

  const openPathOrNotify = useCallback(
    async (filePath: string): Promise<boolean> => {
      try {
        const result = await window.api.openPath(filePath)
        if (!result.success) emitErrorMessage(result.error || t(($) => $.workbench.couldNotOpen))
        return result.success
      } catch (error) {
        emitErrorMessage(
          error instanceof Error ? error.message : t(($) => $.workbench.couldNotOpen)
        )
        return false
      }
    },
    [emitErrorMessage]
  )

  const revealPathOrNotify = useCallback(
    async (filePath: string): Promise<void> => {
      const result = await window.api.revealPath(filePath)
      if (!result.success)
        emitErrorMessage(result.error || t(($) => $.workbench.couldNotLocateTheContent))
    },
    [emitErrorMessage]
  )

  const loadPartners = useCallback(async (initial = false): Promise<PartnerListItem[]> => {
    try {
      const list = await window.api.partnerList()
      setPartners(list)
      return list
    } catch (error) {
      if (initial) throw error
      console.error('Failed to load partners', error)
      return []
    } finally {
      setPartnersListHydrated(true)
    }
  }, [])

  const hydratePartnerView = (
    partnerId: string,
    messages: ChatMessage[],
    runSnapshots: PartnerRunSnapshot[],
    activeRuns: PartnerRunSnapshot[]
  ): void => {
    assistantArtifactsRef.current = {}
    const runAssistantMessageIds = new Set(
      runSnapshots.map((snapshot) => snapshot.run.assistantMessageId)
    )
    const activeRunIds = new Set(activeRuns.map((item) => item.run.id))
    for (const [runId, mappedPartnerId] of Object.entries(activeRunPartnerIdsRef.current)) {
      if (mappedPartnerId === partnerId && !activeRunIds.has(runId)) {
        delete activeRunMessageIdsRef.current[runId]
      }
    }
    setAssistantTurns(() => {
      const nextTurns: Record<string, AssistantTurnViewModel> = {}
      for (const message of messages) {
        if (message.role === 'assistant' && !runAssistantMessageIds.has(message.id)) {
          nextTurns[message.id] = buildSearchTurnFromProjectedMessage(message)
        }
      }
      const liveTurns = liveAssistantTurnsByPartnerRef.current[partnerId]
      const liveTurnList = liveTurns ? Object.values(liveTurns) : []
      for (const runSnapshot of runSnapshots) {
        activeRunPartnerIdsRef.current[runSnapshot.run.id] = runSnapshot.run.partnerId
        if (activeRunIds.has(runSnapshot.run.id)) {
          activeRunMessageIdsRef.current[runSnapshot.run.id] = runSnapshot.run.assistantMessageId
        }
        const turn = buildAssistantTurnFromRunSnapshot(runSnapshot)
        const projectedMessage = messages.find(
          (message) => message.id === runSnapshot.run.assistantMessageId
        )
        if (projectedMessage?.linkAccess !== undefined) {
          turn.linkAccess = projectedMessage.linkAccess
        }
        const liveTurn =
          liveTurns?.[runSnapshot.run.assistantMessageId] ||
          liveTurnList.find((item) => item.runId === runSnapshot.run.id) ||
          (activeRunIds.has(runSnapshot.run.id)
            ? liveTurnList.find((item) => item.isBrainThinking && !item.runFinished)
            : undefined)
        const resumed = resumeAssistantTurnFromLive(turn, liveTurn)
        nextTurns[runSnapshot.run.assistantMessageId] = resumed
        if (runSnapshot.run.artifacts && runSnapshot.run.artifacts.length > 0) {
          assistantArtifactsRef.current[runSnapshot.run.assistantMessageId] =
            runSnapshot.run.artifacts
        }
      }
      rememberPartnerTurns(partnerId, nextTurns)
      return nextTurns
    })
    const visibleActiveRun =
      activeRuns.find((item) => item.run.status === 'running') || activeRuns[0]
    setAiRunId(visibleActiveRun?.run.id || null)
    setLoading(Boolean(visibleActiveRun && visibleActiveRun.run.status === 'running'))
  }

  const loadPartnerOpen = async (
    partnerId: string,
    requestId: number,
    options?: { restoring?: boolean; switchStart?: number }
  ): Promise<void> => {
    try {
      const opened = await window.api.partnerOpen({ partnerId, limit: 30 })
      if (partnerSwitchRequestRef.current !== requestId) return
      /*
       * 优先用服务端读到的快照，内存缓存只作兜底。
       *
       * 内存缓存在同一次会话内可能是「已被校正过」的旧值；启动时若先被写入一份
       * 默认/回退状态，再用它覆盖，就会把数据库里正确的模型与档位一起冲掉。
       */
      const cached = partnerUiStatesRef.current[partnerId] || null
      const fromServer = opened.uiState || null
      const restored =
        fromServer && fromServer.composer?.modelSelection ? fromServer : cached || fromServer
      const temporaryPanel = temporaryPanels.get(partnerId)
      const uiState = temporaryPanel && restored ? { ...restored, panel: temporaryPanel } : restored
      applyPartnerUiState(partnerId, uiState)
      setActiveTimelineDayStart(null)
      pendingTimelineJumpDayRef.current = null
      const restoredActiveTab = uiState?.panel.tabs.find(
        (tab) => tab.id === uiState?.panel.activeTabId
      )
      if (
        restoredActiveTab?.state.kind === 'apply_workspace' &&
        restoredActiveTab.state.applyId &&
        !restoredActiveTab.state.applyId.startsWith('session:')
      ) {
        void loadApplyRecordRef.current({ applyId: restoredActiveTab.state.applyId })
      }
      setMessageLog(opened.messages)
      setPendingQuestions(opened.pendingQuestions || [])
      setPendingApprovals(opened.pendingApprovals || opened.activeRuns.flatMap(snapshot =>
        snapshot.pendingApproval && !snapshot.pendingApproval.internal ? [snapshot.pendingApproval] : []
      ))
      setHasMoreMessagesBefore(opened.hasMoreBefore)
      setHistoryDayStarts(opened.messageDayStarts || [])
      hydratePartnerView(partnerId, opened.messages, opened.activeRuns, opened.activeRuns)
      setSwitchingPartnerId(null)
      void restorePartnerScroll(partnerId, opened)

      // Give the messages a paint before a large detail response can occupy the renderer.
      if (options?.switchStart !== undefined && !document.hidden) {
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        })
        if (partnerSwitchRequestRef.current !== requestId) return
        measurePartnerSwitch(options.switchStart)
      }
      void window.api.partnerRunSummaries({ partnerId }).then((summary) => {
        if (partnerSwitchRequestRef.current !== requestId) return
        hydratePartnerView(partnerId, opened.messages, summary.runs, opened.activeRuns)
        void hydrateFileChangeTargetsForPartner(partnerId)
      })
    } catch (error) {
      if (partnerSwitchRequestRef.current === requestId) setSwitchingPartnerId(null)
      if (options?.restoring) throw error
      console.error('Failed to open session', error)
    }
  }

  const refreshContextUsage = useCallback(async (partnerId: string | null): Promise<void> => {
    if (partnerId !== currentPartnerIdRef.current) return
    const requestId = ++contextUsageRequestRef.current
    if (!partnerId) {
      setContextUsage(null)
      return
    }
    try {
      const response = await window.api.aiContextUsageGet({ partnerId })
      if (!response.success) {
        console.warn('Failed to refresh context usage', response.error)
        return
      }
      if (
        requestId !== contextUsageRequestRef.current ||
        partnerId !== currentPartnerIdRef.current
      ) {
        return
      }
      setContextUsage({
        partnerId,
        contextWindowTokens: response.contextWindowTokens || 0,
        usedContextTokens: response.usedContextTokens || 0,
        ratio: response.ratio || 0,
        basis: response.basis || 'estimate',
        updatedAt: response.updatedAt || Date.now()
      })
    } catch (error) {
      // Context usage is advisory; failures should not block chat, but a silent
      // failure leaves a stale ring on screen, so keep it observable.
      console.warn('Failed to refresh context usage', error)
    }
  }, [])

  const selectedManagedWindow = selectedManagedId
    ? managedCatalog?.models?.find((model) => managedModelConfigId(model.id) === selectedManagedId)
        ?.contextWindowTokens
    : undefined
  useEffect(() => {
    if (selectedManagedId) void refreshContextUsage(currentPartnerId)
  }, [currentPartnerId, refreshContextUsage, selectedManagedId, selectedManagedWindow, signedIn])

  const loadWorkspaces = useCallback(async (): Promise<void> => {
    const requestId = ++workspaceLoadRequestRef.current
    setWorkspaceLoadState('loading')
    try {
      const response = await window.api.workspaceList()
      if (requestId !== workspaceLoadRequestRef.current) return
      setWorkspaces(response.items)
      setWorkspaceLoadState('ready')
    } catch (error) {
      if (requestId !== workspaceLoadRequestRef.current) return
      setWorkspaceLoadState('error')
      console.error('Failed to load workspaces', error)
    }
  }, [])

  const fetchModelLists = useCallback(
    async (configs: LLMConfig[]): Promise<Record<string, LlmRemoteModel[]>> => {
      setModelListsLoading(true)
      try {
        const results = await Promise.all(
          configs.map(async (config) => {
            try {
              return {
                configId: config.id,
                response: await window.api.llmConfigModelList(config.id)
              }
            } catch (error) {
              return {
                configId: config.id,
                response: {
                  success: false,
                  items: [],
                  error: error instanceof Error ? error.message : String(error)
                }
              }
            }
          })
        )
        const lists = Object.fromEntries(
          results.map(({ configId, response }) => [
            configId,
            response.success ? response.items : []
          ])
        )
        const errors = Object.fromEntries(
          results.flatMap(({ configId, response }) =>
            response.success ? [] : [[configId, response.error || t(($) => $.common.unknownError)]]
          )
        )
        setModelListsByConfigId((current) =>
          Object.fromEntries(
            results.map(({ configId, response }) => [
              configId,
              response.success ? response.items : current[configId] || []
            ])
          )
        )
        setModelListErrorsByConfigId(errors)
        return lists
      } finally {
        setModelListsLoading(false)
      }
    },
    []
  )

  const loadModelConfigs = useCallback(async (): Promise<void> => {
    try {
      const [list, freeSnapshot, presetSnapshot] = await Promise.all([
        window.api.llmConfigList(),
        window.api.freeModelsGet().catch(() => ({
          updatedAt: null,
          fetchedAt: null,
          models: []
        })),
        window.api.presetModelsGet().catch(() => ({
          updatedAt: null,
          fetchedAt: null,
          providers: [] as LlmPresetProvider[]
        }))
      ])
      const freeModels = freeSnapshot.models
      const nextPresetProviders = presetSnapshot.providers
      setFreeModels(freeModels)
      setPresetProviders(nextPresetProviders)
      setModelConfigs(list)
      if (list.length === 0) {
        setModelListsByConfigId({})
        setModelListErrorsByConfigId({})
        const resolveModel = (
          model: WorkbenchModelSelection['mainModel']
        ): WorkbenchModelSelection['mainModel'] =>
          resolveSelectedWorkbenchModel({
            configs: [],
            modelListsByConfigId: {},
            selected: model,
            freeModels,
            presetProviders: nextPresetProviders
          })
        /* 配置列表为空时不能判定原选择有效性：resolveSelectedWorkbenchModel 拿不到
           config 会返回 null，随后回退到「第一个可用模型」，把用户存下的选择换掉。
           此时保留原选择，等配置加载完成后再校正。 */
        /* 恢复快照还没落地时不要校正：此时 modelSelectionRef 可能还是初始空值，
           拿它去判定会把用户存下的选择覆盖掉。 */
        if (uiStateReadyKeyRef.current !== currentPartnerIdRef.current) return
        const nextSelection: WorkbenchModelSelection = {
          mainModel: modelSelectionRef.current.mainModel
            ? resolveModel(modelSelectionRef.current.mainModel) ||
              modelSelectionRef.current.mainModel
            : null,
          ...(modelSelectionRef.current.effortMemory && {
            effortMemory: modelSelectionRef.current.effortMemory
          })
        }
        modelSelectionRef.current = nextSelection
        setModelSelection(nextSelection)
        return
      }

      const nextLists = await fetchModelLists(list)
      // An already restored selection is reconciled by the catalog effect below.
      if (uiStateReadyKeyRef.current && modelSelectionRef.current.mainModel) return

      const resolveModel = (
        model: WorkbenchModelSelection['mainModel']
      ): WorkbenchModelSelection['mainModel'] =>
        resolveSelectedWorkbenchModel({
          configs: list,
          modelListsByConfigId: nextLists,
          selected: model,
          freeModels,
          presetProviders: nextPresetProviders
        })
      const firstModel = pickFallbackWorkbenchModel({
        configs: list,
        modelListsByConfigId: nextLists,
        freeModels,
        presetProviders: nextPresetProviders
      })
      const nextSelection: WorkbenchModelSelection = {
        mainModel:
          resolveModel(modelSelectionRef.current.mainModel) ||
          (isFreeModelConfigId(modelSelectionRef.current.mainModel?.configId || '')
            ? null
            : firstModel),
        ...(modelSelectionRef.current.effortMemory && {
          effortMemory: modelSelectionRef.current.effortMemory
        })
      }
      modelSelectionRef.current = nextSelection
      setModelSelection(nextSelection)
    } catch (error) {
      console.error('Failed to load llm configs', error)
      setModelConfigs([])
      setPresetProviders([])
      setModelListsByConfigId({})
      setModelListErrorsByConfigId({})
      if (!uiStateReadyKeyRef.current) setModelSelection({ mainModel: null })
    } finally {
      setModelCatalogLoaded(true)
    }
  }, [fetchModelLists])

  const refreshModelLists = useCallback(async (): Promise<void> => {
    await fetchModelLists(modelConfigs)
  }, [fetchModelLists, modelConfigs])

  const addManualModel = useCallback(async (configId: string, modelName: string): Promise<void> => {
    const response = await window.api.llmConfigAddManualModel({ configId, modelName })
    if (!response.success) throw new Error(response.error)
    setModelConfigs((current) =>
      current.map((config) => (config.id === response.config.id ? response.config : config))
    )
  }, [])

  useEffect(() => {
    const key = currentPartnerIdRef.current || ''
    if (!modelCatalogLoaded || uiStateReadyKeyRef.current !== key || !modelSelection.mainModel)
      return
    const resolveModel = (
      selected: WorkbenchModelSelection['mainModel']
    ): WorkbenchModelSelection['mainModel'] =>
      resolveSelectedWorkbenchModel({
        configs: modelConfigs,
        modelListsByConfigId,
        selected,
        freeModels,
        presetProviders
      })
    /*
     * 配置尚未加载完时不要校正：此时 resolveSelectedWorkbenchModel 找不到 config
     * 会返回 null，进而回退到「第一个可用模型」，把用户存下的选择换成别的模型。
     * 表现就是重启后模型和档位都变了。等配置到位再判定。
     */
    const selectedConfigId = modelSelection.mainModel.configId
    const configKnown =
      isManagedModelConfigId(selectedConfigId) ||
      isFreeModelConfigId(selectedConfigId) ||
      modelConfigs.some((config) => config.id === selectedConfigId)
    if (!configKnown) return
    const nextSelection: WorkbenchModelSelection = {
      mainModel:
        resolveModel(modelSelection.mainModel) ||
        (isFreeModelConfigId(modelSelection.mainModel.configId)
          ? null
          : pickFallbackWorkbenchModel({
              configs: modelConfigs,
              modelListsByConfigId,
              freeModels,
              presetProviders
            })),
      /* 保留各模型的档位记忆，否则启动后第一次校正就把记忆清空。 */
      ...(modelSelection.effortMemory && { effortMemory: modelSelection.effortMemory })
    }
    if (JSON.stringify(nextSelection) === JSON.stringify(modelSelection)) return
    modelSelectionRef.current = nextSelection
    setModelSelection(nextSelection)
    void persistUiStateForKey(key, {
      ...buildUiStateForKey(key),
      composer: { ...buildUiStateForKey(key).composer, modelSelection: nextSelection }
    })
  }, [
    buildUiStateForKey,
    modelCatalogLoaded,
    freeModels,
    modelConfigs,
    modelListsByConfigId,
    modelSelection,
    persistUiStateForKey,
    presetProviders
  ])

  useEffect(() => {
    const key = currentPartnerIdRef.current || ''
    if (uiStateReadyKeyRef.current !== key || attachments.length === 0) return
    let cancelled = false
    const snapshot = attachments
    void Promise.all(
      snapshot.map(async (attachment) => ({
        attachment,
        exists: await window.api.fileExists(attachment.path)
      }))
    ).then((checked) => {
      if (cancelled || (currentPartnerIdRef.current || '') !== key) return
      const missingIds = new Set(
        checked.filter((item) => !item.exists).map((item) => item.attachment.id)
      )
      if (missingIds.size === 0) return
      setAttachments((current) => current.filter((attachment) => !missingIds.has(attachment.id)))
      if (!missingAttachmentNotifiedRef.current.has(key)) {
        missingAttachmentNotifiedRef.current.add(key)
        message.warning(t(($) => $.workbench.someAttachmentFilesNoLongerExistAndWereRemoved))
      }
    })
    return () => {
      cancelled = true
    }
  }, [attachments, message])

  const handleModelSelectionChange = useCallback(
    (selection: WorkbenchModelSelection): void => {
      /* 档位记忆只增不减：子组件拿到的可能是上一帧的 value，若直接覆盖，
         刚写入的档位会被旧闭包冲掉，表现为「切回时档位错位」。
         这里以当前 ref 为基线合并，保证各模型的记忆都能累积下来。 */
      const previous = modelSelectionRef.current?.effortMemory
      const merged: WorkbenchModelSelection =
        previous || selection.effortMemory
          ? { ...selection, effortMemory: { ...previous, ...selection.effortMemory } }
          : selection
      modelSelectionRef.current = merged
      setModelSelection(merged)
      const partnerId = currentPartnerIdRef.current
      void persistCurrentUiStateNow({ requireReady: false }).then(() =>
        refreshContextUsage(partnerId)
      )
    },
    [persistCurrentUiStateNow, refreshContextUsage]
  )

  const handleAiPreferenceChange = useCallback(
    (preference: WorkbenchAiPreference): void => {
      composerAiPreferenceRef.current = preference
      setComposerAiPreference(preference)
      void persistCurrentUiStateNow({ requireReady: false })
    },
    [persistCurrentUiStateNow]
  )

  const handleExecutionPermissionChange = useCallback(
    (permission: WorkbenchExecutionPermission): void => {
      if (
        permission === 'full_access' &&
        composerExecutionPermissionRef.current !== 'full_access'
      ) {
        setFullAccessConfirmOpen(true)
        return
      }
      composerExecutionPermissionRef.current = permission
      setComposerExecutionPermission(permission)
      void persistCurrentUiStateNow({ requireReady: false })
    },
    [persistCurrentUiStateNow]
  )

  const handleConfirmFullAccess = useCallback((): void => {
    setFullAccessConfirmOpen(false)
    composerExecutionPermissionRef.current = 'full_access'
    setComposerExecutionPermission('full_access')
    void persistCurrentUiStateNow({ requireReady: false })
  }, [persistCurrentUiStateNow])

  const handleCancelFullAccess = useCallback((): void => {
    setFullAccessConfirmOpen(false)
  }, [])

  const loadApplyRecord = async (input: {
    applyId: string
    detail?: AiFileChangeRecord | null
    openWorkspace?: boolean
  }): Promise<void> => {
    setApplyLoading(true)
    try {
      let nextRecord = input.detail || null
      if (!nextRecord) {
        const fileChange = await window.api.aiFileChangeGet({ changeId: input.applyId })
        nextRecord = fileChange.record || null
      }
      if (!nextRecord) {
        setActiveApplyRecord(null)
        return
      }
      if (currentPartnerIdRef.current !== nextRecord.partnerId) return
      const currentPanel = contentPanelRef.current
      if (
        !input.openWorkspace &&
        currentPanel.kind === 'apply_workspace' &&
        currentPanel.applyId !== input.applyId
      )
        return

      setActiveApplyRecord(nextRecord)
      setPartnerFileChangeRecords((current) =>
        current.map((record) => (record.id === nextRecord.id ? nextRecord : record))
      )
      if (isCurrentFileChangeRunScope(fileChangeRunScopeRef.current, nextRecord)) {
        setFileChangeRecords((current) =>
          current.map((record) => (record.id === nextRecord.id ? nextRecord : record))
        )
      }

      if (!isCurrentFileChangeRunScope(fileChangeRunScopeRef.current, nextRecord)) {
        void loadFileChangesForPartnerRef.current(nextRecord.partnerId, nextRecord.runId, {
          preferredApplyId: nextRecord.id,
          skipApplyRecordReload: true
        })
      }

      if (input.openWorkspace) {
        showApplyWorkspace(nextRecord)
      }
    } catch (error) {
      console.error('Failed to load apply record', error)
      setActiveApplyRecord(null)
    } finally {
      setApplyLoading(false)
    }
  }
  loadApplyRecordRef.current = loadApplyRecord

  const loadFileChangesForPartner = async (
    partnerId: string,
    runId: string,
    options?: {
      preferredApplyId?: string | null
      autoOpen?: boolean
      forceOpenWorkspace?: boolean
      skipApplyRecordReload?: boolean
      notifyNoEffectiveChange?: boolean
    }
  ): Promise<void> => {
    const requestId = fileChangeLoadRequestRef.current + 1
    fileChangeLoadRequestRef.current = requestId
    const partnerRecordsRequestId = ++partnerFileChangeLoadRequestRef.current
    const scope = createFileChangeRunScope({ partnerId, runId })
    fileChangeRunScopeRef.current = scope
    try {
      const shouldWaitForRecords =
        Boolean(options?.forceOpenWorkspace) || Boolean(options?.preferredApplyId)
      const maxAttempts = shouldWaitForRecords ? 6 : 1
      let allRecords: AiFileChangeRecord[] = []
      let partnerRecords: AiFileChangeRecord[] = []
      let activeRecords: AiFileChangeRecord[] = []

      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const response = await window.api.aiFileChangeList({ partnerId })
        partnerRecords = sortFileChangeRecords(response.items).filter(
          (item) => item.status !== 'failed' || item.error !== NO_EFFECTIVE_FILE_CHANGE_MESSAGE
        )
        const listedItems = sortFileChangeRecords(
          filterFileChangeRecordsForScope(response.items, scope)
        )
        const noEffectiveChangeRecords = listedItems.filter(
          (item) => item.status === 'failed' && item.error === NO_EFFECTIVE_FILE_CHANGE_MESSAGE
        )
        if (options?.notifyNoEffectiveChange) {
          noEffectiveChangeRecords.forEach((record) => {
            if (notifiedNoEffectiveChangeIdsRef.current.has(record.id)) return
            notifiedNoEffectiveChangeIdsRef.current.add(record.id)
            emitInfoMessage(t(($) => $.workbench.noEffectiveFileChange))
          })
        }
        const nextItems = listedItems.filter(
          (item) => item.status !== 'failed' || item.error !== NO_EFFECTIVE_FILE_CHANGE_MESSAGE
        )
        allRecords = nextItems
        activeRecords = filterVisibleFileChangeRecords(
          nextItems,
          getUserAttachmentPaths(currentMessages)
        ).filter((item) => ACTIVE_FILE_CHANGE_STATUSES.has(item.status))

        const missingPreferred =
          options?.preferredApplyId !== undefined &&
          options.preferredApplyId !== null &&
          !listedItems.some((record) => record.id === options.preferredApplyId)
        if (!missingPreferred) break
        if (attempt < maxAttempts - 1) await delay(150)
      }

      if (
        fileChangeLoadRequestRef.current !== requestId ||
        currentPartnerIdRef.current !== partnerId
      )
        return
      setFileChangeRecords(allRecords)
      if (partnerFileChangeLoadRequestRef.current === partnerRecordsRequestId) {
        setPartnerFileChangeRecords(partnerRecords)
      }

      const currentPanel = contentPanelRef.current
      const selectedApplyId =
        options?.preferredApplyId ||
        (currentPanel.kind === 'apply_workspace' ? currentPanel.applyId : null)
      const preferredRecord = selectedApplyId
        ? partnerRecords.find((record) => record.id === selectedApplyId) || null
        : null

      const nextSelectedRecord = preferredRecord || activeRecords[0] || null
      if (!nextSelectedRecord) {
        setActiveApplyRecord(null)
        setContentPanel((current) =>
          current.kind === 'apply_workspace' ? createEmptyPanel() : current
        )
        if (contentPanel.kind === 'apply_workspace') {
          collapseContentPanel()
        }
        return
      }

      const previewFileKey = contentPanel.kind === 'file_preview' ? contentPanel.file.path : null
      const panelCollapsed = contentPanelCollapsedRef.current
      if (options?.skipApplyRecordReload) {
        setActiveApplyRecord(nextSelectedRecord)
        if (
          options.forceOpenWorkspace ||
          (!panelCollapsed && contentPanel.kind === 'apply_workspace')
        ) {
          showApplyWorkspace(nextSelectedRecord)
        }
        return
      }

      const shouldOpenWorkspace =
        Boolean(options?.forceOpenWorkspace) ||
        (!panelCollapsed && contentPanel.kind === 'apply_workspace') ||
        (Boolean(options?.autoOpen) &&
          (contentPanel.kind === 'empty' ||
            (previewFileKey !== null && previewFileKey === nextSelectedRecord.path)))

      await loadApplyRecord({
        applyId: nextSelectedRecord.id,
        detail: nextSelectedRecord,
        openWorkspace: shouldOpenWorkspace
      })
    } catch (error) {
      if (
        fileChangeLoadRequestRef.current !== requestId ||
        currentPartnerIdRef.current !== partnerId
      )
        return
      console.error('Failed to load file change records', error)
      setActiveApplyRecord(null)
      setFileChangeRecords([])
    }
  }
  loadFileChangesForPartnerRef.current = loadFileChangesForPartner

  const hydrateFileChangeTargetsForPartner = async (partnerId: string): Promise<void> => {
    const requestId = ++partnerFileChangeLoadRequestRef.current
    try {
      const response = await window.api.aiFileChangeList({ partnerId })
      if (
        partnerFileChangeLoadRequestRef.current !== requestId ||
        currentPartnerIdRef.current !== partnerId
      )
        return
      setPartnerFileChangeRecords(
        sortFileChangeRecords(response.items).filter(
          (item) => item.status !== 'failed' || item.error !== NO_EFFECTIVE_FILE_CHANGE_MESSAGE
        )
      )
    } catch (error) {
      console.error('Failed to hydrate file change targets', error)
    }
  }

  const openExistingPartner = async (
    session: Partner,
    options?: { saveCurrentDraft?: boolean; restoring?: boolean }
  ): Promise<void> => {
    setWorkbenchView('chat')
    if (session.id !== requestedPartnerIdRef.current) {
      requestedPartnerIdRef.current = session.id
      if (!options?.restoring) void window.api.workbenchUiStateSave({ activeViewKey: session.id })
    }
    if (session.id === currentPartnerIdRef.current && !switchingPartnerId) return
    const switchStart = performance.now()
    const previousPartnerId = currentPartnerIdRef.current
    if (previousPartnerId) {
      // 必须先于 DOM 替换：此刻滚动区仍是上一个伙伴的布局。
      capturePartnerScrollAnchor(previousPartnerId)
      if (previousPartnerId !== session.id) {
        liveAssistantTurnsByPartnerRef.current[previousPartnerId] = {
          ...liveAssistantTurnsByPartnerRef.current[previousPartnerId],
          ...assistantTurns
        }
      }
    }
    if (options?.saveCurrentDraft !== false) await flushCurrentUiState()
    if (requestedPartnerIdRef.current !== session.id) return
    const requestId = ++partnerSwitchRequestRef.current

    clearPendingScrollRestore()
    restoredAnchorRef.current = null
    lastObservedScrollTopRef.current = null

    uiStateReadyKeyRef.current = null
    setUiStateReadyKey(null)
    currentPartnerIdRef.current = session.id
    partnerFileChangeLoadRequestRef.current += 1
    setPartnerFileChangeRecords([])
    setFileChangeRecords([])
    fileChangeRunScopeRef.current = null

    setCurrentPartnerId(session.id)
    setSwitchingPartnerId(session.id)
    setBrowserPresentationEnabled(false)
    void window.api.browserPanelHide()
    restoreContentPanelWithoutAnimationRef.current = false
    resetApplyWorkspaceState()

    await loadPartnerOpen(session.id, requestId, options?.restoring ? { restoring: true } : { switchStart })
    void refreshContextUsage(session.id)
  }
  const openExistingPartnerRef = useRef(openExistingPartner)
  openExistingPartnerRef.current = openExistingPartner

  const selectPartner = (session: PartnerListItem): void => {
    void openExistingPartner(session)
  }

  useEffect(() => {
    const openNotificationPartner = async (partnerId: string): Promise<void> => {
      setNotificationQuestionId(
        window.sessionStorage.getItem('ncurator.pending-notification-interaction')
      )
      const session = partners.find((item) => item.id === partnerId)
      if (session) {
        selectPartner(session)
        return
      }
      const loadedPartners = await loadPartners()
      const loadedSession = loadedPartners.find((item) => item.id === partnerId)
      if (loadedSession) selectPartner(loadedSession)
    }
    return window.api.onSystemNotificationOpenPartner(openNotificationPartner)
    // Session selection intentionally uses the current list captured by this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partners])

  useViewedCompletion(
    currentPartner?.id,
    Boolean(currentPartner?.mainUnread && !switchingPartnerId && !loading),
    messageListRef,
    currentMessages.at(-1)?.id,
    loadPartners
  )

  useEffect(() => {
    let cancelled = false
    // Returning from Settings must not wait for remote provider catalogs.
    void loadWorkspaces()
    void loadModelConfigs()
    void (async () => {
      try {
        const [list, saved] = await Promise.all([
          loadPartners(true).catch((error) => {
            throw new Error(t(($) => $.startup.partnersError), { cause: error })
          }),
          window.api.workbenchUiStateGet().catch((error) => {
            throw new Error(t(($) => $.startup.stateError), { cause: error })
          })
        ])
        if (!saved.success) throw new Error(t(($) => $.startup.stateError), { cause: saved.error || '' })
        if (cancelled) return
        const pendingId = window.sessionStorage.getItem('ncurator.pending-notification-partner')
        if (pendingId) window.sessionStorage.removeItem('ncurator.pending-notification-partner')
        if (requestedPartnerIdRef.current) return
        const pending = list.find((item) => item.id === pendingId)
        if (pending) {
          selectPartner(pending)
          return
        }
        const partner = list.find((item) => item.id === saved.state.activeViewKey)
        if (partner) await openExistingPartner(partner, { saveCurrentDraft: false, restoring: true })
      } catch (error) {
        if (cancelled) return
        const problem = error instanceof Error ? error : new Error(String(error))
        if (problem.cause !== undefined) {
          failBootSplash(problem.message, problem.cause instanceof Error ? problem.cause : new Error(String(problem.cause)))
        } else {
          failBootSplash(t(($) => $.startup.sessionError), problem)
        }
        console.error('Workbench restore failed', problem)
      } finally {
        if (!cancelled) {
          setRestoringPartner(false)
          dismissBootSplash()
        }
      }
    })()
    return () => {
      cancelled = true
    }
    // Initial bootstrap is intentionally explicit. Later list refreshes must not reopen partners.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const refreshSources = (): void => {
      void loadWorkspaces()
    }
    const unsubscribe = window.api.sourceListRefresh(refreshSources)
    return () => {
      unsubscribe()
    }
  }, [loadWorkspaces])

  useEffect(() => {
    window.localStorage.setItem(WORKBENCH_SIDEBAR_STORAGE_KEY, String(sidebarCollapsed))
  }, [sidebarCollapsed])

  useEffect(() => {
    window.localStorage.setItem(WORKBENCH_SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth))
  }, [sidebarWidth])

  useEffect(() => {
    contentPanelRatioRef.current = contentPanelRatio
    contentPanelCommittedRatioRef.current = contentPanelRatio
    window.localStorage.setItem(
      WORKBENCH_CONTENT_PANEL_RATIO_STORAGE_KEY,
      String(contentPanelRatio)
    )
    applyContentPanelRatioCss(contentPanelRatio)
    if (contentPanelShellMounted && !contentPanelDragStartRef.current) {
      syncContentPanelWidthFromRatio()
    }
  }, [
    applyContentPanelRatioCss,
    contentPanelRatio,
    contentPanelShellMounted,
    syncContentPanelWidthFromRatio
  ])

  useEffect(() => {
    if (!contentPanelShellMounted) return
    // 只在挂载/展开时校准一次像素缓存；窗口缩放交给 CSS flex-basis 比例，避免每帧 JS 写宽。
    syncContentPanelWidthFromRatio()
  }, [contentPanelShellMounted, syncContentPanelWidthFromRatio])

  // 窗口 live-resize：标记 body，供 CSS 关掉面板过渡、浏览器面板跳过 renderer setBounds。
  useEffect(() => {
    let settleTimer: number | null = null
    const handleWindowResize = (): void => {
      document.body.classList.add('workbench-window-resizing')
      if (settleTimer !== null) window.clearTimeout(settleTimer)
      settleTimer = window.setTimeout(() => {
        document.body.classList.remove('workbench-window-resizing')
        settleTimer = null
        window.dispatchEvent(new CustomEvent('ncurator:workbench-window-resize-settled'))
      }, 120)
    }
    window.addEventListener('resize', handleWindowResize)
    return () => {
      window.removeEventListener('resize', handleWindowResize)
      if (settleTimer !== null) window.clearTimeout(settleTimer)
      document.body.classList.remove('workbench-window-resizing')
    }
  }, [])

  // 向主进程注册右侧面板水平布局锚点：窗口 resize 时主进程同进程实时重算原生浏览器 view 的 bounds，
  // 避免 renderer→IPC→main 一拍延迟。仅在布局模型（比例/侧栏宽/挂载/折叠）变化时注册一次，缩放本身不发 IPC。
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      const split = mainSplitRef.current
      if (!split) return
      const rect = split.getBoundingClientRect()
      const contentWidth = document.documentElement.clientWidth
      window.api.browserPanelSetFollow({
        splitLeft: Math.round(rect.left),
        rightMargin: Math.max(0, Math.round(contentWidth - rect.right)),
        ratio: contentPanelRatioRef.current,
        minWidth: WORKBENCH_CONTENT_PANEL_MIN_WIDTH,
        middleMin: WORKBENCH_CONTENT_PANEL_MIDDLE_MIN_WIDTH,
        maxRatio: WORKBENCH_CONTENT_PANEL_MAX_RATIO
      })
    })
    return () => window.cancelAnimationFrame(raf)
  }, [contentPanelRatio, contentPanelShellMounted, sidebarWidth, sidebarCollapsed])

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent): void => {
      const drag = sidebarDragStartRef.current
      if (!drag || event.pointerId !== drag.pointerId) return
      const delta = event.clientX - drag.startX
      const nextWidth = clampWorkbenchSidebarWidth(drag.startWidth + delta)
      if (sidebarResizeFrameRef.current !== null) {
        window.cancelAnimationFrame(sidebarResizeFrameRef.current)
      }
      sidebarResizeFrameRef.current = window.requestAnimationFrame(() => {
        setSidebarWidth(nextWidth)
        sidebarResizeFrameRef.current = null
      })
    }

    const handlePointerUp = (event: PointerEvent): void => {
      const drag = sidebarDragStartRef.current
      if (!drag || event.pointerId !== drag.pointerId) return
      if (sidebarResizeFrameRef.current !== null) {
        window.cancelAnimationFrame(sidebarResizeFrameRef.current)
        sidebarResizeFrameRef.current = null
      }
      sidebarDragStartRef.current = null
      document.body.classList.remove('workbench-sidebar-resizing')
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      if (sidebarResizeFrameRef.current !== null) {
        window.cancelAnimationFrame(sidebarResizeFrameRef.current)
      }
    }
  }, [])

  useEffect(() => {
    const endContentPanelDrag = (): void => {
      if (contentPanelResizeFrameRef.current !== null) {
        window.cancelAnimationFrame(contentPanelResizeFrameRef.current)
        contentPanelResizeFrameRef.current = null
      }
      contentPanelDragStartRef.current = null
      exitContentPanelPixelResize()
      setContentPanelResizeGuide(false)
      document.body.classList.remove('workbench-content-panel-resizing')
      document.body.classList.remove('workbench-content-panel-settling')
    }

    const handlePointerMove = (event: PointerEvent): void => {
      const drag = contentPanelDragStartRef.current
      if (!drag || event.pointerId !== drag.pointerId) return
      const available = mainSplitRef.current?.clientWidth ?? 0
      if (available <= 0) return
      // 分隔条在右侧面板左缘：向左拖加大宽度，向右拖减小。
      const nextWidth = drag.startWidth + (drag.startX - event.clientX)
      if (nextWidth < WORKBENCH_CONTENT_PANEL_COLLAPSE_WIDTH) {
        endContentPanelDrag()
        contentPanelRatioRef.current = contentPanelCommittedRatioRef.current
        applyContentPanelRatioCss(contentPanelCommittedRatioRef.current)
        collapseContentPanelRef.current()
        return
      }
      const maxByMiddle = Math.max(0, available - WORKBENCH_CONTENT_PANEL_MIDDLE_MIN_WIDTH)
      const maxByRatio = available * WORKBENCH_CONTENT_PANEL_MAX_RATIO
      const maxWidth = Math.max(
        WORKBENCH_CONTENT_PANEL_COLLAPSE_WIDTH,
        Math.min(maxByMiddle, maxByRatio)
      )
      const clamped = Math.round(
        Math.max(WORKBENCH_CONTENT_PANEL_COLLAPSE_WIDTH, Math.min(maxWidth, nextWidth))
      )
      if (contentPanelResizeFrameRef.current !== null) {
        window.cancelAnimationFrame(contentPanelResizeFrameRef.current)
      }
      contentPanelResizeFrameRef.current = window.requestAnimationFrame(() => {
        applyContentPanelWidthPx(clamped)
        contentPanelRatioRef.current = clamped / available
        const splitLeft = mainSplitRef.current?.getBoundingClientRect().left ?? 0
        setContentPanelResizeGuide(true, splitLeft + available - clamped)
        contentPanelResizeFrameRef.current = null
      })
    }

    const handlePointerUp = (event: PointerEvent): void => {
      const drag = contentPanelDragStartRef.current
      if (!drag || event.pointerId !== drag.pointerId) return
      const available = mainSplitRef.current?.clientWidth ?? 0
      const width = contentPanelWidthPxRef.current

      if (contentPanelResizeFrameRef.current !== null) {
        window.cancelAnimationFrame(contentPanelResizeFrameRef.current)
        contentPanelResizeFrameRef.current = null
      }
      contentPanelDragStartRef.current = null
      setContentPanelResizeGuide(false)
      document.body.classList.remove('workbench-content-panel-resizing')

      if (available > 0 && width > 0) {
        const nextRatio = clampWorkbenchContentPanelRatio(width / available)
        contentPanelRatioRef.current = nextRatio
        contentPanelCommittedRatioRef.current = nextRatio
        window.localStorage.setItem(WORKBENCH_CONTENT_PANEL_RATIO_STORAGE_KEY, String(nextRatio))

        // 通过 settling 保持 transition: none，消除像素切回比例时的 200ms 补间滞后
        document.body.classList.add('workbench-content-panel-settling')
        applyContentPanelRatioCss(nextRatio)
        setContentPanelRatio(nextRatio)
        exitContentPanelPixelResize()

        if (contentPanelDragSettlingFrameRef.current !== null) {
          window.cancelAnimationFrame(contentPanelDragSettlingFrameRef.current)
        }
        contentPanelDragSettlingFrameRef.current = window.requestAnimationFrame(() => {
          contentPanelDragSettlingFrameRef.current = null
          document.body.classList.remove('workbench-content-panel-settling')

          // 拖拽完成且布局稳定后，恢复原生浏览器渲染
          if (contentPanelRef.current.kind === 'browser' && !contentPanelCollapsedRef.current) {
            setBrowserPresentationEnabled(true)
            if (contentPanelDragRestoreTimerRef.current !== null) {
              window.clearTimeout(contentPanelDragRestoreTimerRef.current)
            }
            contentPanelDragRestoreTimerRef.current = window.setTimeout(() => {
              contentPanelDragRestoreTimerRef.current = null
              setBrowserTransitionImage(null)
            }, 60)
          }
        })
      } else {
        exitContentPanelPixelResize()
      }
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)
    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
      endContentPanelDrag()
      if (contentPanelDragSettlingFrameRef.current !== null) {
        window.cancelAnimationFrame(contentPanelDragSettlingFrameRef.current)
        contentPanelDragSettlingFrameRef.current = null
      }
      if (contentPanelDragRestoreTimerRef.current !== null) {
        window.clearTimeout(contentPanelDragRestoreTimerRef.current)
        contentPanelDragRestoreTimerRef.current = null
      }
      document.body.classList.remove('workbench-content-panel-settling')
    }
  }, [
    applyContentPanelRatioCss,
    applyContentPanelWidthPx,
    exitContentPanelPixelResize,
    setContentPanelResizeGuide
  ])

  useEffect(() => {
    scrollToBottom()
  }, [assistantTurns, currentMessages, loading, pendingApprovalBatch, pendingQuestion, scrollToBottom])

  // 流式正文由打字机在本地逐帧补齐，store 不会再发事件；只靠上面的 effect 会停在
  // 最后一帧之前，末尾半行被压在可视区外。内容一长高就跟一次（是否跟随由 pin 状态决定）。
  const scrollToBottomRef = useRef(scrollToBottom)
  useLayoutEffect(() => {
    scrollToBottomRef.current = scrollToBottom
  }, [scrollToBottom])
  const realignRestoredAnchorRef = useRef(realignRestoredAnchor)
  useLayoutEffect(() => {
    realignRestoredAnchorRef.current = realignRestoredAnchor
  }, [realignRestoredAnchor])
  useLayoutEffect(() => {
    const content = messageListRef.current
    if (!content || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      realignRestoredAnchorRef.current()
      scrollToBottomRef.current()
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [])

  // Content can grow while the user reads further up; refresh without waiting for a scroll event.
  useEffect(() => {
    updateScrollToLatestVisibility(scrollRef.current)
  }, [assistantTurns, currentMessages, loading, updateScrollToLatestVisibility])

  useEffect(() => {
    let startTimer: number | null = null
    let finishTimer: number | null = null
    let imageTimer: number | null = null

    if (contentPanelCollapsed) {
      setBrowserPresentationEnabled(false)
      setContentPanelShellVisible(false)
      void window.api.browserPanelHide()
      finishTimer = window.setTimeout(() => {
        setContentPanelShellMounted(false)
        setBrowserTransitionImage(null)
      }, 220)
    } else {
      if (restoreContentPanelWithoutAnimationRef.current) {
        restoreContentPanelWithoutAnimationRef.current = false
        setContentPanelShellMounted(true)
        setContentPanelShellVisible(true)
        setBrowserPresentationEnabled(true)
        return
      }
      setBrowserPresentationEnabled(false)
      setContentPanelShellMounted(true)
      startTimer = window.setTimeout(() => {
        setContentPanelShellVisible(true)
        finishTimer = window.setTimeout(() => {
          setBrowserPresentationEnabled(true)
          imageTimer = window.setTimeout(() => setBrowserTransitionImage(null), 50)
        }, 220)
      })
    }

    return () => {
      if (startTimer !== null) window.clearTimeout(startTimer)
      if (finishTimer !== null) window.clearTimeout(finishTimer)
      if (imageTimer !== null) window.clearTimeout(imageTimer)
    }
  }, [contentPanelCollapsed, uiStateReadyKey])

  useEffect(
    () => () => {
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current)
      }
    },
    []
  )

  const requestDeletePartner = (event: React.MouseEvent, session: Partner): void => {
    event.stopPropagation()
    setDeleteConfirmPartner(session)
  }

  const togglePartnerPinned = (event: React.MouseEvent, session: PartnerListItem): void => {
    event.stopPropagation()
    const nextPinned = !session.pinned
    const nextPinnedAt = nextPinned ? Date.now() : null
    setPartners((items) => {
      const next = items.map((item) =>
        item.id === session.id ? { ...item, pinned: nextPinned, pinned_at: nextPinnedAt } : item
      )
      return next.sort((left, right) => {
        if (left.pinned !== right.pinned) return left.pinned ? -1 : 1
        if (left.pinned && right.pinned) {
          return (right.pinned_at || 0) - (left.pinned_at || 0)
        }
        return 0
      })
    })
    void window.api.partnerSetPinned({ id: session.id, pinned: nextPinned }).then((response) => {
      if (response.success) void loadPartners()
      if (!response.success) {
        emitErrorMessage(
          response.error ||
            (nextPinned ? t(($) => $.workbench.couldNotPin) : t(($) => $.workbench.couldNotUnpin))
        )
        void loadPartners()
      }
    })
  }

  const confirmDeletePartner = async (): Promise<string | void> => {
    const session = deleteConfirmPartner
    if (!session || deletingPartnerIds.has(session.id)) return
    const id = session.id
    setDeletingPartnerIds((current) => new Set(current).add(id))
    try {
      const response = await window.api.partnerDelete(id)
      if (!response.success) {
        return response.error || t(($) => $.workbench.couldNotDeleteTheConversation)
      }
      const remainingPartners = partners.filter((item) => item.id !== id)
      const retryTimer = persistRetryTimersRef.current[id]
      if (retryTimer !== undefined) window.clearTimeout(retryTimer)
      delete persistRetryTimersRef.current[id]
      delete persistRevisionsRef.current[id]
      delete composerDraftByPartnerIdRef.current[id]
      delete partnerUiStatesRef.current[id]
      temporaryPanels.delete(id)
      const closed = new Set(
        (partners.find((item) => item.id === id)?.sideChats ?? []).map((tab) => tab.id)
      )
      setSideDrafts((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([key]) => !closed.has(key)))
      )
      selectionLocationsRef.current.delete(id)
      partnerScrollMemory.delete(id)
      setTabWorkspaces((current) => {
        const next = { ...current }
        delete next[id]
        return next
      })
      setPartners(remainingPartners)
      if (requestedPartnerIdRef.current === id) requestedPartnerIdRef.current = null
      if (currentPartnerIdRef.current === id) {
        // PartnerStore clears the persisted selection atomically with deletion.
        partnerSwitchRequestRef.current += 1
        uiStateReadyKeyRef.current = null
        setUiStateReadyKey(null)
        currentPartnerIdRef.current = null
        setCurrentPartnerId(null)
        setSwitchingPartnerId(null)
        setMessageLog([])
        setAssistantTurns({})
        setPendingQuestions([])
        setPendingApprovals([])
        setAiRunId(null)
        setLoading(false)
        applyComposerDraft(createEmptyComposerDraft(), 'deleted')
        setContentPanel(createEmptyPanel())
        setContentPanelCollapsed(true)
        setBrowserPresentationEnabled(false)
      }
      setDeleteConfirmPartner(null)
      void loadPartners()
    } catch (error) {
      console.error(error)
      return t(($) => $.workbench.couldNotDeleteTheConversation)
    } finally {
      setDeletingPartnerIds((current) => {
        const next = new Set(current)
        next.delete(id)
        return next
      })
    }
  }

  const openFile = useCallback(
    async (file: WorkbenchFileRef, backTarget?: WorkbenchContentPanelState, sourceId?: string): Promise<void> => {
      await flushAllTextFiles()
      if (sourceId && tabWorkspacesRef.current[currentPartnerIdRef.current || '']?.activeTabId !== sourceId) return
      const state: Extract<WorkbenchContentPanelState, { kind: 'file_preview' }> = {
        kind: 'file_preview',
        title: t(($) => $.workbench.documentViewer),
        file,
        backTarget
      }
      openResourceTab({
        id: getFileTabId(file.path, detectRendererPlatform()),
        kind: 'file',
        title: file.fileName || getFileTabTitle(file.path),
        filePath: file.path,
        state
      }, sourceId)
    },
    [openResourceTab]
  )

  const openMarkdownReference = useCallback(
    async (reference: OpenableMarkdownReference): Promise<void> => {
      if (
        reference.resourceType === 'web' &&
        (isVideoPreviewSource(reference.path) || isAudioPreviewSource(reference.path))
      ) {
        await openFile({
          path: reference.path,
          fileName: decodeMarkdownHref(
            new URL(reference.path).pathname.split('/').pop() || reference.label
          ),
          origin: 'preview'
        })
        return
      }
      if (reference.resourceType === 'web') {
        await openBrowserTab({ url: reference.path, label: reference.label, reuse: true })
        return
      }

      await openFile({
        path: reference.path,
        fileName:
          reference.path.replace(/\\/g, '/').split('/').filter(Boolean).pop() || reference.label,
        origin: 'source'
      })
    },
    [openBrowserTab, openFile]
  )

  const handleOpenMarkdownReference = useCallback(
    (reference: OpenableMarkdownReference): void => {
      void openMarkdownReference(reference)
    },
    [openMarkdownReference]
  )

  const openFileChange = useCallback(
    (changeId: string): void => {
      const sequence = ++reviewOpenSequence.current
      void flushAllTextFiles()
        .then(() => window.api.aiFileChangeGet({ changeId }))
        .then((response) => {
          if (sequence !== reviewOpenSequence.current) return
          if (response.record && response.record.partnerId !== currentPartnerIdRef.current) return
          setReviewOpenRequest({ changeId })
          if (response.record) {
            void loadFileChangesForPartnerRef.current(
              response.record.partnerId,
              response.record.runId,
              {
                preferredApplyId: changeId,
                forceOpenWorkspace: true
              }
            )
            return
          }
          void loadApplyRecordRef.current({
            applyId: changeId,
            openWorkspace: true
          })
        })
        .catch((reason) =>
          message.error(
            t(($) => $.workbench.couldNotSaveOrLoadReviewData, { value1: String(reason) })
          )
        )
    },
    [message]
  )

  const presentResourceTab = useCallback(
    (tab: WorkbenchResourceTab): void => {
      const switchingAwayFromBrowser =
        contentPanel.kind === 'browser' &&
        (tab.kind !== 'browser' || tab.browserTabId !== contentPanel.browserTabId)
      if (switchingAwayFromBrowser) {
        void window.api.browserPanelHide()
      }
      setContentPanel(tab.state)
      if (tab.kind === 'browser' && tab.browserTabId) {
        void window.api.browserTabActivate({ tabId: tab.browserTabId })
        if (!contentPanelCollapsedRef.current) {
          setBrowserPresentationEnabled(true)
        }
      }
      if (
        tab.state.kind === 'apply_workspace' &&
        tab.state.applyId &&
        !tab.state.applyId.startsWith('session:')
      ) {
        void loadApplyRecordRef.current({ applyId: tab.state.applyId })
      }
    },
    [contentPanel]
  )

  const activateResourceTab = useCallback(
    (tabId: string): void => {
      const tab = tabWorkspace.tabs.find((item) => item.id === tabId)
      if (!tab) return
      updateCurrentTabWorkspace((current) => ({ ...current, activeTabId: tabId }))
      presentResourceTab(tab)
      expandContentPanel()
    },
    [expandContentPanel, presentResourceTab, tabWorkspace.tabs, updateCurrentTabWorkspace]
  )

  const activeSideId = contentPanel.kind === 'side_chat' ? contentPanel.sessionId : undefined
  const askInSideChat = useCallback(
    async (quotes: ChatQuote[] = [], create = true) => {
      if (!currentPartnerId) return
      if (!create && activeSideId && sideDrafts[activeSideId]) {
        setSideDrafts((prev) => {
          const existing = prev[activeSideId]
          return existing
            ? {
                ...prev,
                [activeSideId]: {
                  ...existing,
                  draft: {
                    ...existing.draft,
                    quotes: [...(existing.draft.quotes ?? []), ...quotes]
                  }
                }
              }
            : prev
        })
        expandContentPanel()
        return
      }
      try {
        const id = await window.api.sideChatOpen(currentPartnerId)
        if (currentPartnerIdRef.current !== currentPartnerId) {
          await window.api.sideChatClose([id])
          return
        }
        setSideDrafts((prev) => ({
          ...prev,
          [id]: {
            draft: { ...createEmptyComposerDraft(), quotes },
            version: 0,
            busy: false,
            sent: false,
            submitting: false
          }
        }))
        const title = t(($) => $.workbench.sideTitle)
        openResourceTab(
          { id, title, kind: 'side_chat', state: { title, kind: 'side_chat', sessionId: id } },
          contentPanel.kind === 'new_tab' ? (tabWorkspace.activeTabId ?? undefined) : undefined
        )
        void loadPartners()
      } catch (error) {
        emitErrorMessage(String(error))
      }
    },
    [
      activeSideId,
      currentPartnerId,
      contentPanel.kind,
      sideDrafts,
      expandContentPanel,
      loadPartners,
      openResourceTab,
      tabWorkspace.activeTabId,
      emitErrorMessage,
      setSideDrafts
    ]
  )
  const addChatTab = useCallback(() => void askInSideChat(), [askInSideChat])

  const removeResourceTabs = useCallback(
    (closing: WorkbenchResourceTab[]): void => {
      // 保存期间可能切换伙伴或打开新标签，只关闭用户操作时的目标。
      if ((currentPartnerIdRef.current || '') !== tabWorkspaceKey) return
      const workspace = tabWorkspacesRef.current[tabWorkspaceKey]
      if (!workspace) return
      const ids = new Set(closing.map((tab) => tab.id))
      const shouldRemove = (tab: WorkbenchResourceTab) =>
        ids.has(tab.id) ||
        (tab.state.kind === 'browser' && !!tab.state.sideChatId && ids.has(tab.state.sideChatId))
      const tabs = workspace.tabs.filter((tab) => !shouldRemove(tab))
      if (tabs.length === workspace.tabs.length) return
      const activeIndex = workspace.tabs.findIndex((tab) => tab.id === workspace.activeTabId)
      const nextTab =
        tabs.find((tab) => tab.id === workspace.activeTabId) ?? tabs[activeIndex] ?? tabs.at(-1)
      for (const tab of workspace.tabs) {
        if (ids.has(tab.id) && tab.kind === 'browser' && tab.browserTabId) {
          void window.api.browserTabClose({ tabId: tab.browserTabId })
        }
      }
      updateCurrentTabWorkspace((current) => ({
        ...current,
        tabs: current.tabs.filter((tab) => !shouldRemove(tab)),
        activeTabId: nextTab?.id ?? null
      }))
      if (!nextTab) {
        setContentPanel(createEmptyPanel())
        resetApplyWorkspaceState()
        collapseContentPanel(false)
      } else if (nextTab.id !== workspace.activeTabId) {
        presentResourceTab(nextTab)
      }
    },
    [collapseContentPanel, presentResourceTab, tabWorkspaceKey, updateCurrentTabWorkspace]
  )

  const closeResourceTabs = useCallback(
    (closing: WorkbenchResourceTab[]) => {
      const sideIds = closing.filter((tab) => tab.kind === 'side_chat').map((tab) => tab.id)
      if (!sideIds.length) return removeResourceTabs(closing)
      const running = sideIds.some(
        (id) =>
          sideDrafts[id]?.submitting ||
          (currentPartner?.sideChats?.find((s) => s.id === id)?.running ?? sideDrafts[id]?.busy)
      )
      const dirty = sideIds.some((id) => {
        const session = sideDrafts[id]
        return session && (session.sent || !isComposerDraftEmpty(session.draft))
      })
      const close = async () => {
        if (currentPartnerIdRef.current !== tabWorkspaceKey) return
        try {
          await window.api.sideChatClose(sideIds)
          setSideDrafts((prev) =>
            Object.fromEntries(Object.entries(prev).filter(([id]) => !sideIds.includes(id)))
          )
          removeResourceTabs(closing)
        } catch (error) {
          emitErrorMessage(String(error))
          throw error
        }
      }
      if (!running && !dirty) {
        void close().catch(() => {})
        return
      }
      setCloseSide({ running, close })
    },
    [
      currentPartner,
      emitErrorMessage,
      removeResourceTabs,
      sideDrafts,
      tabWorkspaceKey,
      setSideDrafts
    ]
  )

  const openAudioInPanel = useCallback(
    (source: string): void => {
      void openFile({ path: source, fileName: audioDisplayName(source), origin: 'preview' })
    },
    [openFile]
  )

  const takeAudioBack = useCallback(
    (source: string): void => {
      const workspace = tabWorkspacesRef.current[tabWorkspaceKey]
      const tab = workspace?.tabs.find(
        (item) => item.id === getFileTabId(source, detectRendererPlatform())
      )
      if (tab) closeResourceTabs([tab])
    },
    [closeResourceTabs, tabWorkspaceKey]
  )

  const audioPanelActions = useMemo(
    () => ({ open: openAudioInPanel, takeBack: takeAudioBack }),
    [openAudioInPanel, takeAudioBack]
  )

  const addTab = useCallback(() => openResourceTab(createNewResourceTab()), [openResourceTab])

  const restoreCollapsedContentPanel = useCallback((): void => {
    // Reuse the existing selection without capturing a detached BrowserView.
    setBrowserTransitionImage(null)
    setContentPanelShellMounted(true)
    if (tabWorkspace.tabs.length === 0) addTab()
    else expandContentPanel()
  }, [addTab, expandContentPanel, tabWorkspace.tabs.length])

  const addBrowserTab = useCallback((url?: string) => {
    const sourceId = tabWorkspace.activeTabId
    if (!sourceId || openingTabs.current.has(sourceId)) return
    openingTabs.current.add(sourceId)
    void openBrowserTab({ sourceId, url })
      .catch(error => emitErrorMessage(String(error)))
      .finally(() => openingTabs.current.delete(sourceId))
  }, [openBrowserTab, tabWorkspace.activeTabId, emitErrorMessage])

  const selectFile = useCallback((path: string, fileName: string) => {
    void openFile({ path, fileName, origin: 'preview' }, undefined, tabWorkspace.activeTabId ?? undefined)
  }, [openFile, tabWorkspace.activeTabId])

  const handleBrowserStateChange = useCallback(
    (browser: BrowserTabState): void => {
      const resourceId = `browser:${browser.id}`
      const title = browser.title || (browser.url ? browser.url : t(($) => $.workbench.browser))
      setTabWorkspaces((current) => {
        const ownerKey = browser.ownerId || tabWorkspaceKey
        const workspace = current[ownerKey]
        if (!workspace) return current
        const tab = workspace.tabs.find((item) => item.id === resourceId)
        // Only add temporary pages to a still-open session. A background page never selects itself.
        if (!tab && (!browser.sideChatId || !workspace.tabs.some((item) => item.id === browser.sideChatId))) {
          return current
        }
        if (tab?.title === title && tab.state.title === title) return current
        const updated = browserResourceTab(browser, title)
        const tabs = tab
          ? workspace.tabs.map((item) => item.id === resourceId ? updated : item)
          : [...workspace.tabs, updated]
        return { ...current, [ownerKey]: { ...workspace, tabs } }
      })
      setContentPanel((current) =>
        current.kind === 'browser' && current.browserTabId === browser.id && current.title !== title
          ? { ...current, title }
          : current
      )
    },
    [tabWorkspaceKey]
  )

  useEffect(
    () => window.api.onBrowserPanelStateChange(handleBrowserStateChange),
    [handleBrowserStateChange]
  )

  const addFileTab = useCallback((): void => {
    if (!tabWorkspace.activeTabId) return
    openResourceTab({
      id: tabWorkspace.activeTabId,
      kind: 'file',
      title: t(($) => $.workbench.openFile),
      state: { kind: 'file_launcher', title: t(($) => $.workbench.openFile) }
    })
  }, [openResourceTab, tabWorkspace.activeTabId])

  const openWorkspaceFile = useCallback(
    (filePath: string, fileName: string): void => {
      void openFile({ path: filePath, fileName, origin: 'preview' })
    },
    [openFile]
  )

  const handleWorkspaceFileRenamed = useCallback(
    (oldPath: string, entry: WorkspaceTreeEntry): void => {
      const platform = detectRendererPlatform()
      const oldId = getFileTabId(oldPath, platform)
      const newId = getFileTabId(entry.absolute_path, platform)
      const updatePreview = (state: WorkbenchContentPanelState): WorkbenchContentPanelState =>
        state.kind === 'file_preview' && getFileTabId(state.file.path, platform) === oldId
          ? { ...state, file: { ...state.file, path: entry.absolute_path, fileName: entry.name } }
          : state
      const updateWorkspace = (
        workspace: WorkbenchTabWorkspaceState
      ): WorkbenchTabWorkspaceState => {
        const renamedActive = workspace.tabs.some(
          (tab) =>
            tab.id === workspace.activeTabId &&
            tab.state.kind === 'file_preview' &&
            getFileTabId(tab.state.file.path, platform) === oldId
        )
        const tabs = workspace.tabs.map((tab) => {
          if (
            tab.state.kind !== 'file_preview' ||
            getFileTabId(tab.state.file.path, platform) !== oldId
          )
            return tab
          return {
            ...tab,
            id: newId,
            title: entry.name,
            filePath: entry.absolute_path,
            state: {
              ...tab.state,
              file: { ...tab.state.file, path: entry.absolute_path, fileName: entry.name }
            }
          }
        })
        return {
          ...workspace,
          tabs: tabs.filter((tab, index) => tabs.findIndex((item) => item.id === tab.id) === index),
          activeTabId: renamedActive ? newId : workspace.activeTabId
        }
      }
      setTabWorkspaces((current) =>
        Object.fromEntries(
          Object.entries(current).map(([key, workspace]) => [key, updateWorkspace(workspace)])
        )
      )
      // Persist the paths in already opened background partners without changing their drafts.
      for (const [key, workspace] of Object.entries(tabWorkspacesRef.current)) {
        if (
          !key ||
          key === currentPartnerIdRef.current ||
          !workspace.tabs.some(
            (tab) =>
              tab.state.kind === 'file_preview' &&
              getFileTabId(tab.state.file.path, platform) === oldId
          )
        )
          continue
        void updateBackgroundPanelState(key, (state) => {
          const updated = updateWorkspace({
            tabs: state.panel.tabs as WorkbenchResourceTab[],
            activeTabId: state.panel.activeTabId,
            panelCollapsed: state.panel.collapsed
          })
          return {
            ...state,
            panel: { ...state.panel, tabs: updated.tabs, activeTabId: updated.activeTabId }
          }
        })
      }
      setContentPanel(updatePreview)
    },
    [updateBackgroundPanelState]
  )

  const openWorkspaceChange = useCallback(
    (changeId: string): void => {
      openFileChange(changeId)
    },
    [openFileChange]
  )

  useEffect(() => {
    const pendingStreamDeltas = new Map<string, { roundId: string; text: string }>()
    let streamFlushFrame: number | null = null

    const flushStreamDeltas = (): void => {
      if (streamFlushFrame !== null) {
        window.cancelAnimationFrame(streamFlushFrame)
        streamFlushFrame = null
      }
      if (pendingStreamDeltas.size === 0) return
      const batch = Array.from(pendingStreamDeltas.entries())
      pendingStreamDeltas.clear()
      for (const [runId, entry] of batch) {
        updateTurnForRun(runId, (current) =>
          reduceAssistantTurnByRunEvent(current, {
            type: 'assistant_brain_stream_delta',
            runId,
            roundId: entry.roundId,
            text: entry.text,
            createdAt: Date.now()
          })
        )
      }
    }

    const unsubscribe = window.api.onAiRunEvent((event) => {
      if (event.sideChatId) {
        if (event.type === 'run_started' || event.type === 'background_task_updated')
          void loadPartners()
        return
      }
      // Internal per-chunk telemetry never affects the renderer model.
      if (event.type === 'llm_stream_delta') return

      // Provider chunks arrive in bursts (median gap 3ms); paint at most once per
      // frame. Every other event flushes first so ordering never changes.
      if (event.type === 'assistant_brain_stream_delta') {
        if (!activeRunMessageIdsRef.current[event.runId]) return
        const buffered = pendingStreamDeltas.get(event.runId)
        pendingStreamDeltas.set(event.runId, {
          roundId: event.roundId,
          text:
            buffered && buffered.roundId === event.roundId ? buffered.text + event.text : event.text
        })
        if (streamFlushFrame === null) {
          streamFlushFrame = window.requestAnimationFrame(() => {
            streamFlushFrame = null
            flushStreamDeltas()
          })
        }
        return
      }
      flushStreamDeltas()

      if (event.type === 'run_started') {
        activeRunPartnerIdsRef.current[event.runId] = event.partnerId
        setPartnerRunningState(event.partnerId, true)
        if (event.assistantMessageId && event.continuationMessages && event.partnerId === currentPartnerIdRef.current) {
          const id = event.assistantMessageId
          const additions = event.continuationMessages
          const replaced = new Set(additions.map(item => item.id))
          activeRunMessageIdsRef.current[event.runId] = id
          setAiRunId(event.runId)
          setLoading(true)
          setMessageLog(previous => appendMessagesDedupe(previous.filter(item => !replaced.has(item.id)), [
            ...additions, {
              id, role: 'assistant', partner_id: event.partnerId, userMessageId: additions.at(-1)?.id,
              runId: event.runId, conversationRunId: event.conversationRunId || event.runId,
              content: '', timestamp: Math.max(event.createdAt, additions.at(-1)?.timestamp ?? 0)
            }
          ]))
        }
      }
      const eventPartnerId = event.partnerId || activeRunPartnerIdsRef.current[event.runId]

      if (event.type === 'background_task_updated' || event.type === 'background_task_stream') return
      if (event.type === 'file_changes_finalized') {
        if (event.partnerId === currentPartnerIdRef.current) {
          void hydrateFileChangeTargetsForPartner(event.partnerId)
        }
        return
      }
      if (event.type === 'run_input_queued') {
        if (event.message.partner_id === currentPartnerIdRef.current) {
          setMessageLog(previous => appendMessagesDedupe(previous, [event.message]))
          if (isUserAuthoredMessage(event.message)) scrollToBottom()
        }
        return
      }
      if (event.type === 'human_interaction_required' && event.interaction.kind === 'question') {
        const interaction = event.interaction
        if (eventPartnerId) setPartnerQuestionState(eventPartnerId, true)
        if (eventPartnerId === currentPartnerIdRef.current) {
          setPendingQuestions(previous => previous.some(item => item.interaction.interactionId === interaction.interactionId)
            ? previous : [...previous, { runId: event.runId, interaction }])
          updateTurnForRun(event.runId, current => reduceAssistantTurnByRunEvent(current, event))
        }
        return
      }
      if (event.type === 'human_interaction_resolved' && event.kind === 'question') {
        if (eventPartnerId === currentPartnerIdRef.current) {
          setPendingQuestions(previous => previous.filter(item => item.interaction.interactionId !== event.interactionId))
          updateTurnForRun(event.runId, current => reduceAssistantTurnByRunEvent(current, event))
        }
        void loadPartners()
        return
      }
      if (event.type === 'approval_batch_required' && !event.internal && eventPartnerId === currentPartnerIdRef.current) {
        setPendingApprovals(previous => [...previous.filter(item => item.runId !== event.runId), event])
        if (!event.source) setLoading(false)
      }
      if ((event.type === 'approval_batch_decision' || event.type === 'approval_batch_cancelled') &&
        !event.internal && eventPartnerId === currentPartnerIdRef.current) {
        setPendingApprovals(previous => previous.filter(item => item.batchId !== event.batchId))
        if (!event.source) setLoading(true)
      }

      // 预算快照是上下文用量的真实来源：每轮 brain 前都会重算一次，
      // 压缩完成后这里的刷新会把圆圈从阈值上方拉回压缩后的真实值。
      // run 映射缺失时（如 resume）退化成刷新当前伙伴，不会串到别的会话。
      if (
        event.type === 'context_budget_evaluated' ||
        event.type === 'context_compaction_completed'
      ) {
        const budgetPartnerId = eventPartnerId ?? currentPartnerIdRef.current
        if (budgetPartnerId) void refreshContextUsage(budgetPartnerId)
      }

      if (event.type === 'run_pending_messages_parked') {
        if (eventPartnerId === currentPartnerIdRef.current) {
          setMessageLog((previous) =>
            previous.map((item) =>
              item.pending && event.messageIds.includes(item.id)
                ? { ...item, pending: false }
                : item
            )
          )
        }
        return
      }

      if (
        event.type === 'run_completed' ||
        event.type === 'run_failed' ||
        event.type === 'run_cancelled'
      ) {
        if (eventPartnerId) {
          if (event.type !== 'run_completed' || !event.continuationRunId) {
            setPartnerRunningState(eventPartnerId, false)
          }
          delete activeRunPartnerIdsRef.current[event.runId]
          void refreshContextUsage(eventPartnerId)
        }
        void loadPartners()
      }

      const partnerTurns = eventPartnerId ? liveAssistantTurnsByPartnerRef.current[eventPartnerId] : undefined
      const messageId = activeRunMessageIdsRef.current[event.runId] ||
        (event.type === 'subagent_updated' || event.type === 'file_artifact'
          ? Object.values(partnerTurns || {}).find(turn => turn.runId === event.runId)?.messageId
          : undefined)
      if (!messageId) {
        if (event.type === 'run_started' && event.partnerId === currentPartnerIdRef.current) {
          const requestId = partnerSwitchRequestRef.current + 1
          partnerSwitchRequestRef.current = requestId
          void loadPartnerOpen(event.partnerId, requestId)
        }
        return
      }

      if (eventPartnerId !== currentPartnerIdRef.current) {
        if (event.type === 'browser_panel_opened' && eventPartnerId) {
          persistBackgroundBrowserTab(eventPartnerId, event.browserTabId, event.background)
        }
        if (messageId) {
          updateTurnForRun(event.runId, (current) => reduceAssistantTurnByRunEvent(current, event), eventPartnerId)
        }
        return
      }

      if (event.type === 'run_started') {
        setAiRunId(event.runId)
      }

      updateTurnForRun(event.runId, (current) => reduceAssistantTurnByRunEvent(current, event), eventPartnerId)

      if (event.type === 'browser_panel_opened' && event.background && eventPartnerId) {
        persistBackgroundBrowserTab(eventPartnerId, event.browserTabId, event.background)
        return
      }
      if (event.type === 'browser_panel_opened') {
        void openBrowserTab({ existingTabId: event.browserTabId })
        return
      }

      if (event.type === 'file_artifact') {
        if (isInternalRuntimePath(event.path)) return
        appendArtifactForMessage(assistantArtifactsRef.current, messageId, {
          kind: 'file',
          capability: event.capability,
          path: event.path,
          fileName: event.fileName,
          operation: event.operation,
          applyId: event.applyId
        })
        setMessageLog((previous) =>
          previous.map((item) =>
            item.id === messageId
              ? { ...item, artifacts: assistantArtifactsRef.current[messageId] || [] }
              : item
          )
        )
        return
      }

      if (event.type === 'run_warning') {
        if (!event.internal) {
          if (event.code === 'approval_denied') {
            setLoading(false)
            setPendingApprovals(previous => previous.filter(item => item.runId !== event.runId))
          }
          message.warning(event.message || t(($) => $.workbench.thisRunHasAWarning))
        }
        return
      }

      if (event.type === 'approval_batch_required' || event.type === 'approval_batch_decision' ||
        event.type === 'approval_batch_cancelled' || event.type === 'human_interaction_required' ||
        event.type === 'human_interaction_resolved') return

      if (event.type === 'answer_token') {
        setMessageLog((previous) =>
          previous.map((item) =>
            item.id === messageId
              ? { ...item, content: `${item.content || ''}${event.token}` }
              : item
          )
        )
        scrollToBottom()
        return
      }

      if (event.type === 'answer_completed') {
        setMessageLog((previous) =>
          previous.map((item) => (item.id === messageId ? { ...item, content: event.text } : item))
        )
        return
      }

      if (event.type === 'run_failed') {
        const errorText = formatRunFailureTitle(event)
        setLoading(false)
        setAiRunId(null)
        setCancellingRun(false)
        setPendingApprovals(previous => previous.filter(item => item.runId !== event.runId || item.source))
        setMessageLog((previous) =>
          previous.map((item) =>
            item.id === messageId
              ? {
                  ...item,
                  error: true,
                  content: item.content
                    ? t(($) => $.workbench.failed3, { value1: item.content, value2: errorText })
                    : t(($) => $.workbench.failed4, { value1: errorText })
                }
              : item
          )
        )
        if (eventPartnerId && eventPartnerId === currentPartnerIdRef.current) {
          void loadFileChangesForPartnerRef.current(eventPartnerId, event.conversationRunId || event.runId)
          const requestId = partnerSwitchRequestRef.current + 1
          partnerSwitchRequestRef.current = requestId
          void loadPartnerOpen(eventPartnerId, requestId)
        }
        emitErrorMessage(errorText)
        return
      }

      if (event.type === 'run_cancelled') {
        setLoading(false)
        setAiRunId(null)
        setCancellingRun(false)
        setPendingApprovals(previous => previous.filter(item => item.runId !== event.runId || item.source))
        setMessageLog((previous) =>
          previous.map((item) =>
            item.id === messageId
              ? {
                  ...item,
                  error: false
                }
              : item
          )
        )
        if (eventPartnerId && eventPartnerId === currentPartnerIdRef.current) {
          void loadFileChangesForPartnerRef.current(eventPartnerId, event.conversationRunId || event.runId)
          const requestId = partnerSwitchRequestRef.current + 1
          partnerSwitchRequestRef.current = requestId
          void loadPartnerOpen(eventPartnerId, requestId)
        }
        message.info(t(($) => $.common.cancelled))
        return
      }

      if (event.type === 'run_completed') {
        if (event.continuationRunId) {
          setAiRunId(event.continuationRunId)
          return
        }
        setLoading(false)
        setAiRunId(null)
        setCancellingRun(false)
        setPendingApprovals(previous => previous.filter(item => item.runId !== event.runId || item.source))
        if (eventPartnerId && eventPartnerId === currentPartnerIdRef.current) {
          void loadFileChangesForPartnerRef.current(eventPartnerId, event.conversationRunId || event.runId, {
            notifyNoEffectiveChange: true
          })
        }
      }
    })
    return () => {
      if (streamFlushFrame !== null) window.cancelAnimationFrame(streamFlushFrame)
      streamFlushFrame = null
      pendingStreamDeltas.clear()
      unsubscribe()
    }
    // AI run listener is intentionally keyed by active run/session identity to avoid resubscribing on UI helper changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    currentPartnerId,
    loadPartners,
    message,
    refreshContextUsage,
    setPartnerQuestionState,
    setPartnerRunningState
  ])

  const refreshBusyCancelNotice = useCallback(async (): Promise<void> => {
    if (!currentPartnerId) {
      setBusyCancelTask(null)
      return
    }
    try {
      const tasks = await window.api.scheduledTaskList()
      const matched = tasks.find(
        (task) => task.partnerId === currentPartnerId && task.busyCancelNoticeAt !== null
      )
      setBusyCancelTask(matched || null)
    } catch (error) {
      console.error('[WORKBENCH] busy cancel notice refresh failed:', error)
      setBusyCancelTask(null)
    }
  }, [currentPartnerId])

  useEffect(() => {
    void refreshBusyCancelNotice()
  }, [refreshBusyCancelNotice])

  useEffect(() => {
    return window.api.onPartnerListRefresh(() => {
      void loadPartners()
      void refreshBusyCancelNotice()
    })
  }, [loadPartners, refreshBusyCancelNotice])

  const ensureAttachmentTarget = useCallback(async (): Promise<{
    partnerId: string
    assetBucketId: string
  } | null> => {
    if (!currentPartnerId) {
      message.warning(t(($) => $.workbench.selectAPartnerBeforeAddingAttachments))
      return null
    }

    let nextAssetBucketId = composerDraftValueRef.current.assetBucketId || assetBucketId
    if (!nextAssetBucketId) {
      nextAssetBucketId = crypto.randomUUID()
      setAssetBucketId(nextAssetBucketId)
      composerDraftValueRef.current = {
        ...composerDraftValueRef.current,
        assetBucketId: nextAssetBucketId
      }
    }

    return {
      partnerId: currentPartnerId,
      assetBucketId: nextAssetBucketId
    }
  }, [assetBucketId, currentPartnerId, message])

  const handleSend = async (): Promise<void> => {
    if (hasInteractionCard || !hasSendableDraft || (loading && !aiRunId) || cancellingRun || submitInFlightRef.current)
      return
    if (!currentPartnerId) {
      message.warning(t(($) => $.workbench.selectAPartnerBeforeSendingAMessage))
      return
    }
    if (!modelSelection.mainModel) {
      message.warning(t(($) => $.workbench.selectAMainModelAtTheBottomRightOf))
      return
    }
    if (composerSubmitDisabledReason) {
      message.warning(composerSubmitDisabledReason)
      return
    }

    submitInFlightRef.current = true
    try {
      await videoEditorRef.current?.pending()
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error))
      return
    } finally {
      submitInFlightRef.current = false
    }
    if (currentPartnerIdRef.current !== currentPartnerId) return
    const submittedDraft = composerDraftValueRef.current
    const queueAttempt = Boolean(aiRunId)
    if (!hasChatSubmissionContent(
      submittedDraft.contentNodes,
      submittedDraft.attachments,
      queueAttempt ? 'append' : 'start',
      submittedDraft.quotes
    )) return
    const submitPartnerId = currentPartnerId
    const userQuery = submittedDraft.input
    const submittedContentNodes = structuredClone(submittedDraft.contentNodes)
    const submittedReferences = submittedDraft.selectedReferences
    const submittedAttachments = submittedDraft.attachments
    const sentAt = Date.now()
    const activeTurn = Object.values(assistantTurns).find(turn => turn.runId === aiRunId)
    const optimisticUserMessage: ChatMessage = {
      id: `local-user-${crypto.randomUUID()}`,
      partner_id: submitPartnerId,
      role: 'user',
      content: userQuery,
      timestamp: sentAt,
      processAnchor: aiRunId && !getAssistantAnswerMarkdown(activeTurn)
        ? { runId: aiRunId, at: sentAt }
        : undefined,
      quotes: submittedDraft.quotes,
      contentNodes: submittedContentNodes.length > 0 ? submittedContentNodes : undefined,
      selectedReferences: submittedReferences.length > 0 ? submittedReferences : undefined,
      attachments: submittedAttachments.length > 0 ? submittedAttachments : undefined,
      error: false,
      pending: queueAttempt || undefined
    }
    const optimisticAssistantMessage: ChatMessage = {
      id: `local-assistant-${crypto.randomUUID()}`,
      partner_id: submitPartnerId,
      role: 'assistant',
      content: '',
      userMessageId: optimisticUserMessage.id,
      timestamp: optimisticUserMessage.timestamp + 1,
      error: false
    }
    const removeOptimisticMessages = (messages: ChatMessage[]): ChatMessage[] =>
      messages.filter(
        (messageItem) =>
          messageItem.id !== optimisticUserMessage.id &&
          messageItem.id !== optimisticAssistantMessage.id
      )
    const removeOptimisticAssistantTurn = (
      turns: Record<string, AssistantTurnViewModel>
    ): Record<string, AssistantTurnViewModel> => {
      const next = { ...turns }
      delete next[optimisticAssistantMessage.id]
      return next
    }
    const failOptimisticSubmit = (error: string): void => {
      const normalized = normalizeUserFacingError(error)
      if (queueAttempt) {
        setMessageLog((previous) => removeOptimisticMessages(previous))
        if (currentPartnerIdRef.current === submitPartnerId) {
          saveComposerDraftForPartner(submitPartnerId, submittedDraft)
          applyComposerDraft(submittedDraft, `queue-failed:${submitPartnerId}`)
        }
        emitErrorMessage(normalized)
        return
      }
      setLoading(false)
      setMessageLog((previous) =>
        previous.map((item) =>
          item.id === optimisticAssistantMessage.id
            ? {
                ...item,
                error: true,
                content: t(($) => $.workbench.failed4, { value1: normalized })
              }
            : item.id === optimisticUserMessage.id
              ? { ...item, error: true }
              : item
        )
      )
      setAssistantTurns((previous) => ({
        ...previous,
        [optimisticAssistantMessage.id]: {
          ...(previous[optimisticAssistantMessage.id] ||
            createThinkingAssistantTurn(optimisticAssistantMessage.id)),
          status: 'failed',
          error: normalized,
          processGroups: completeAssistantProcessGroups(
            previous[optimisticAssistantMessage.id]?.processGroups ||
              createThinkingAssistantTurn(optimisticAssistantMessage.id).processGroups,
            'failed'
          )
        }
      }))
      emitErrorMessage(normalized)
    }

    const clearAcceptedDraft = (): void => {
      saveComposerDraftForPartner(submitPartnerId, createEmptyComposerDraft())
      selectionLocationsRef.current.delete(submitPartnerId)
      if (currentPartnerIdRef.current === submitPartnerId) {
        videoEditorRef.current?.reset()
        setVideoNavigation(null)
        applyComposerDraft(createEmptyComposerDraft(), `clear:${submitPartnerId}`)
        setSelectionNavigation(null)
      }
    }
    shouldAutoScrollRef.current = true
    restoredAnchorRef.current = null
    scrollToBottom(true)
    if (!queueAttempt) {
      setCancellingRun(false)
    }
    lastSubmittedInputRef.current = userQuery
    setPartners((items) =>
      items.map((item) =>
        item.id === submitPartnerId
          ? {
              ...item,
              lastUserMessagePreview: clipPartnerListPreview(userQuery, submittedAttachments),
              lastActivityAt: optimisticUserMessage.timestamp
            }
          : item
      )
    )
    setMessageLog((previous) =>
      appendMessagesDedupe(
        previous,
        queueAttempt ? [optimisticUserMessage] : [optimisticUserMessage, optimisticAssistantMessage]
      )
    )
    if (!queueAttempt) {
      setAssistantTurns((previous) => {
        const next = {
          ...previous,
          [optimisticAssistantMessage.id]: createThinkingAssistantTurn(
            optimisticAssistantMessage.id
          )
        }
        rememberPartnerTurns(submitPartnerId, next)
        return next
      })
    }

    submitInFlightRef.current = true
    setSubmittingPartnerId(submitPartnerId)
    try {
      await flushReferencedTextFiles([
        ...documentSelections(submittedContentNodes).map((node) => node.filePath),
        ...chatReferences(submittedContentNodes).flatMap((ref) =>
          ref.kind === 'file' ? [ref.absolutePath] : []
        ),
        ...submittedAttachments.map((file) => file.path)
      ])
      const response = await window.api.chatSubmit({
        partnerId: submitPartnerId,
        preference: composerAiPreference,
        executionPermission: composerExecutionPermission,
        contentNodes: submittedContentNodes,
        quotes: submittedDraft.quotes?.length ? submittedDraft.quotes : undefined,
        attachments: submittedAttachments.length > 0 ? submittedAttachments : undefined,
        mainModel: modelSelection.mainModel
      })
      if (response.success && response.queued && response.userMessage) {
        clearAcceptedDraft()
        setMessageLog((previous) =>
          appendMessagesDedupe(removeOptimisticMessages(previous), [response.userMessage!])
        )
        void loadPartners()
        return
      }
      if (
        !response.success ||
        !response.run ||
        !response.userMessage ||
        !response.assistantMessage
      ) {
        failOptimisticSubmit(response.error || t(($) => $.workbench.couldNotStart))
        return
      }
      clearAcceptedDraft()
      const run = response.run
      const assistantMessageId = response.assistantMessage.id
      activeRunMessageIdsRef.current[run.id] = assistantMessageId
      activeRunPartnerIdsRef.current[run.id] = run.partnerId
      assistantArtifactsRef.current[assistantMessageId] = []
      setMessageLog((previous) =>
        appendMessagesDedupe(removeOptimisticMessages(previous), [
          response.userMessage,
          response.assistantMessage
        ])
      )
      setAiRunId(run.id)
      setLoading(true)
      setPartnerRunningState(run.partnerId, true)
      setAssistantTurns((previous) => {
        const next = removeOptimisticAssistantTurn(previous)
        const optimisticTurn = previous[optimisticAssistantMessage.id]
        const merged = {
          ...next,
          [assistantMessageId]: {
            ...(previous[assistantMessageId] ||
              optimisticTurn ||
              createThinkingAssistantTurn(assistantMessageId)),
            messageId: assistantMessageId,
            runId: run.id,
            startedAt: run.createdAt
          }
        }
        rememberPartnerTurns(run.partnerId, merged)
        return merged
      })
      void loadPartners()
    } catch (error) {
      console.error(error)
      failOptimisticSubmit(
        error instanceof Error ? error.message : t(($) => $.workbench.couldNotSend)
      )
    } finally {
      submitInFlightRef.current = false
      setSubmittingPartnerId(null)
    }
  }

  const handleCancel = async (runId = aiRunId): Promise<void> => {
    if (!runId || cancellingRun) return
    setCancellingRun(true)
    try {
      const response = await window.api.aiRunCancel(runId)
      if (!response.success) {
        setCancellingRun(false)
        emitErrorMessage(response.error || t(($) => $.workbench.couldNotCancel))
      }
      if (runId !== aiRunId) setCancellingRun(false)
    } catch (error) {
      setCancellingRun(false)
      emitErrorMessage(
        error instanceof Error ? error.message : t(($) => $.workbench.couldNotCancel)
      )
    }
  }

  const handleClearPartnerContext = useCallback((): void => {
    if (!currentPartnerId) return
    setClearConfirmPartner({
      id: currentPartnerId,
      name: currentPartner?.name || t(($) => $.common.partner)
    })
  }, [currentPartner?.name, currentPartnerId])

  const confirmClearPartnerContext = useCallback(
    async (deleteFileChanges: boolean): Promise<string | void> => {
      if (!clearConfirmPartner) return
      const partnerId = clearConfirmPartner.id
      try {
        await flushCurrentUiState()
        const response = await window.api.partnerClearContext({ partnerId, deleteFileChanges })
        if (!response.success)
          return response.error || t(($) => $.workbench.couldNotClearMessageHistory)
        if (currentPartnerIdRef.current === partnerId) {
          setMessageLog([])
          setHasMoreMessagesBefore(false)
          setActiveTimelineDayStart(null)
          setAssistantTurns({})
          if (deleteFileChanges) {
            setPartnerFileChangeRecords([])
            setFileChangeRecords([])
          }
        }
        delete liveAssistantTurnsByPartnerRef.current[partnerId]
        setContextUsage((previous) =>
          previous && previous.partnerId === partnerId
            ? { ...previous, usedContextTokens: 0, ratio: 0 }
            : previous
        )
        setClearConfirmPartner(null)
        void loadPartners()
        void refreshContextUsage(partnerId)
      } catch (error) {
        return error instanceof Error
          ? error.message
          : t(($) => $.workbench.couldNotClearMessageHistory)
      }
    },
    [clearConfirmPartner, loadPartners, refreshContextUsage, flushCurrentUiState]
  )

  const handleScheduledTaskBusyCancelAction = useCallback((): void => {
    if (!busyCancelTask) return
    const task = busyCancelTask
    modal.confirm({
      title: t(($) => $.common.runThisScheduledTaskNow),
      content: t(($) => $.common.theTaskWillRunInItsBoundPartnerUsing, { value1: task.name }),
      okText: t(($) => $.common.runNow),
      cancelText: t(($) => $.common.cancel),
      onOk: async () => {
        const response = await window.api.scheduledTaskRunNow({ id: task.id })
        if (!response.success) {
          message.warning(response.error || t(($) => $.common.couldNotStartTheTask))
          return
        }
        message.success(t(($) => $.common.taskStarted))
        setBusyCancelTask(null)
        void loadPartners()
      }
    })
  }, [busyCancelTask, loadPartners, message, modal])

  const handleDismissScheduledTaskBusyCancel = useCallback(async (): Promise<void> => {
    if (!busyCancelTask) return
    try {
      const response = await window.api.scheduledTaskDismissBusyNotice({ id: busyCancelTask.id })
      if (!response.success) {
        message.warning(response.error || t(($) => $.workbench.couldNotClose))
        return
      }
      setBusyCancelTask(null)
    } catch (error) {
      message.warning(error instanceof Error ? error.message : t(($) => $.workbench.couldNotClose))
    }
  }, [busyCancelTask, message])

  const submitPartnerForm = useCallback(async (): Promise<void> => {
    const name = createPartnerName.trim()
    if (!name) {
      message.warning(t(($) => $.workbench.enterAPartnerName))
      return
    }
    if (
      createPartnerSubmitting ||
      partnerSkills.loading ||
      partnerSkills.error ||
      partnerMemoryConfig.loading ||
      partnerMemoryConfig.error
    )
      return
    setCreatePartnerSubmitting(true)
    try {
      if (editingPartnerId) {
        const response = await window.api.partnerUpdate({
          id: editingPartnerId,
          name,
          avatar_shape: createPartnerShape,
          avatar_color: createPartnerColor,
          skillNames: partnerSkills.names,
          memoryEnabled: partnerMemoryConfig.enabled
        })
        if (!response.success || !response.partner) {
          emitErrorMessage(
            skillError(response.error || t(($) => $.workbench.couldNotSaveThePartner))
          )
          return
        }
        setCreatePartnerOpen(false)
        setEditingPartnerId(null)
        setCreatePartnerName('')
        void loadPartners()
        return
      }
      const response = await window.api.partnerCreate({
        name,
        avatar_shape: createPartnerShape,
        avatar_color: createPartnerColor,
        skillNames: partnerSkills.names,
        memoryEnabled: partnerMemoryConfig.enabled
      })
      if (!response.success || !response.partner) {
        emitErrorMessage(
          skillError(response.error || t(($) => $.workbench.couldNotCreateThePartner))
        )
        return
      }
      setCreatePartnerOpen(false)
      setCreatePartnerName('')
      await openExistingPartnerRef.current(response.partner, { saveCurrentDraft: false })
      void loadPartners()
    } catch (error) {
      emitErrorMessage(
        error instanceof Error
          ? error.message
          : editingPartnerId
            ? t(($) => $.workbench.couldNotSaveThePartner)
            : t(($) => $.workbench.couldNotCreateThePartner)
      )
    } finally {
      setCreatePartnerSubmitting(false)
    }
  }, [
    createPartnerColor,
    createPartnerName,
    createPartnerShape,
    createPartnerSubmitting,
    partnerSkills.names,
    partnerSkills.loading,
    partnerSkills.error,
    partnerMemoryConfig.enabled,
    partnerMemoryConfig.loading,
    partnerMemoryConfig.error,
    editingPartnerId,
    emitErrorMessage,
    loadPartners,
    message
  ])

  const openCreatePartnerModal = (): void => {
    setWorkbenchView('chat')
    setEditingPartnerId(null)
    originalPartnerForm.current = JSON.stringify(['', 'circle', 'blue'])
    setCreatePartnerName('')
    setCreatePartnerShape('circle')
    setCreatePartnerColor('blue')
    setCreatePartnerOpen(true)
  }

  const openEditPartnerModal = (
    event: React.MouseEvent<HTMLButtonElement>,
    partner: PartnerListItem
  ): void => {
    event.stopPropagation()
    originalPartnerForm.current = JSON.stringify([
      partner.name,
      partner.avatar_shape,
      partner.avatar_color
    ])
    setEditingPartnerId(partner.id)
    setCreatePartnerName(partner.name)
    setCreatePartnerShape(partner.avatar_shape)
    setCreatePartnerColor(partner.avatar_color)
    setCreatePartnerOpen(true)
  }

  useEffect(() => {
    if (!pendingQuestion || pendingQuestion.interaction.interactionId !== notificationQuestionId)
      return
    const frame = requestAnimationFrame(() => {
      const card = document.querySelector<HTMLElement>(
        '[data-testid="workbench-human-question-card"]'
      )
      card?.scrollIntoView({ block: 'nearest' })
      card?.querySelector<HTMLElement>('textarea, button')?.focus()
      window.sessionStorage.removeItem('ncurator.pending-notification-interaction')
      setNotificationQuestionId(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [notificationQuestionId, pendingQuestion])

  const submitHumanQuestion = async (answers: AskUserQuestionResult): Promise<void> => {
    if (!pendingQuestion) throw new Error(t(($) => $.workbench.thereAreNoQuestionsAwaitingAnAnswer))
    const response = await window.api.aiRunHumanInteractionSubmit({
      runId: pendingQuestion.runId,
      interactionId: pendingQuestion.interaction.interactionId,
      answers
    } satisfies AiRunHumanInteractionRequest)
    if (!response.success) {
      throw new Error(response.error || t(($) => $.workbench.couldNotSubmitAnswers))
    }
    // Resolution events own dismissal; a queued approval or question may already be visible.
  }

  const submitApprovalBatch = async (decisions: AiApprovalBatchDecision[]): Promise<void> => {
    if (!pendingApprovalBatch)
      throw new Error(t(($) => $.workbench.thereAreNoOperationsAwaitingReview))
    const response = await window.api.aiRunApprovalBatchDecide({
      runId: pendingApprovalBatch.runId,
      batchId: pendingApprovalBatch.batchId,
      decisions
    })
    if (!response.success)
      throw new Error(response.error || t(($) => $.workbench.couldNotSubmitTheReview))
    // Resolution events own dismissal, including transitions to the next batch.
  }

  const handleApplyRevert = async (): Promise<void> => {
    if (!activeApplyRecord || !currentPartnerId || applyReverting) return
    setApplyRevertConfirm({
      changeId: activeApplyRecord.id,
      stage: 'confirm',
      content: t(($) => $.workbench.theFileWillBeRestoredToItsStateBefore)
    })
  }

  const handleApplyRevertConfirm = async (): Promise<void> => {
    if (!applyRevertConfirm || !currentPartnerId || applyReverting) return
    setApplyReverting(true)
    try {
      await flushAllTextFiles()
      const response = await window.api.aiFileChangeRevert({
        changeId: applyRevertConfirm.changeId,
        force: applyRevertConfirm.stage === 'force'
      })
      if (response.requiresForce) {
        setApplyRevertConfirm({
          changeId: applyRevertConfirm.changeId,
          stage: 'force',
          content:
            response.warning ||
            t(($) => $.workbench.theFileHasChangedAgainSinceThisOperationReverting)
        })
        return
      }
      if (!response.success) {
        emitErrorMessage(response.error || t(($) => $.workbench.couldNotRevert))
        return
      }
      if (response.record) {
        setActiveApplyRecord(response.record)
        showApplyWorkspace(response.record)
      }
      setApplyRevertConfirm(null)
      emitSuccessMessage(t(($) => $.workbench.changeReverted))
      const record = response.record || activeApplyRecord
      if (!record) return
      await loadFileChangesForPartner(record.partnerId, record.runId, {
        preferredApplyId: response.record?.id || applyRevertConfirm.changeId,
        autoOpen: true,
        forceOpenWorkspace: true,
        skipApplyRecordReload: true
      })
    } catch (error) {
      console.error(error)
      emitErrorMessage(t(($) => $.workbench.couldNotRevert))
    } finally {
      setApplyReverting(false)
    }
  }

  const handleCopyUserMessage = async (messageItem: ChatMessage): Promise<void> => {
    try {
      await navigator.clipboard.writeText(getUserMessagePlainText(messageItem))
      emitSuccessMessage(t(($) => $.common.copied))
    } catch (error) {
      console.error(error)
      emitErrorMessage(t(($) => $.workbench.couldNotCopy))
    }
  }

  const handleEditUserMessage = (messageItem: ChatMessage): void => {
    if (!currentPartnerId || aiRunId || messageItem.id !== latestUserMessageId) return
    modal.confirm({
      title: t(($) => $.workbench.editThisMessage),
      content: t(($) => $.workbench.repliesAfterThisMessageWillBeWithdrawnAndIts),
      okText: t(($) => $.common.confirm),
      okButtonProps: {
        danger: true,
        'data-testid': workbenchSelectors.editMessageConfirmButton
      },
      cancelText: t(($) => $.common.cancel),
      cancelButtonProps: {
        'data-testid': workbenchSelectors.editMessageConfirmCancelButton
      },
      onOk: async () => {
        if (!currentPartnerId || aiRunId || messageItem.id !== latestUserMessageId) return
        const targetIndex = currentMessages.findIndex((item) => item.id === messageItem.id)
        if (targetIndex < 0) return
        const previousMessages = currentMessages
        const previousAssistantTurns = assistantTurns
        const previousAssistantArtifacts = { ...assistantArtifactsRef.current }
        const previousDraft = composerDraftValueRef.current
        const followingMessages = currentMessages.slice(targetIndex + 1)
        const followingAssistantIds = followingMessages
          .filter((item) => item.role === 'assistant')
          .map((item) => item.id)
        const draft: ComposerDraftValue = {
          input: messageItem.content,
          quotes: messageItem.quotes,
          contentNodes: getUserMessageContentNodes(messageItem),
          selectedReferences: chatReferences(getUserMessageContentNodes(messageItem)),
          attachments: messageItem.attachments || []
        }
        setMessageLog(currentMessages.slice(0, targetIndex))
        followingAssistantIds.forEach((assistantMessageId) => {
          delete assistantArtifactsRef.current[assistantMessageId]
        })
        setAssistantTurns((previous) => {
          const next = { ...previous }
          followingAssistantIds.forEach((assistantMessageId) => {
            delete next[assistantMessageId]
          })
          return next
        })
        saveComposerDraftForPartner(currentPartnerId, draft)
        applyComposerDraft(draft, `edit:${messageItem.id}`)
        shouldAutoScrollRef.current = true
        restoredAnchorRef.current = null
        try {
          const response = await window.api.chatTurnRetractLatest({
            partnerId: currentPartnerId,
            userMessageId: messageItem.id
          })
          if (!response.success || !response.userMessage) {
            setMessageLog(previousMessages)
            setAssistantTurns(previousAssistantTurns)
            assistantArtifactsRef.current = previousAssistantArtifacts
            if (composerDraftValueRef.current.input === draft.input) {
              saveComposerDraftForPartner(currentPartnerId, previousDraft)
              applyComposerDraft(previousDraft, `edit-failed:${messageItem.id}`)
            }
            emitErrorMessage(response.error || t(($) => $.workbench.thisMessageCannotBeEdited))
            return
          }

          setMessageLog(response.messages)
          if (response.runId) {
            delete activeRunMessageIdsRef.current[response.runId]
          }
          if (response.assistantMessageId) {
            delete assistantArtifactsRef.current[response.assistantMessageId]
            setAssistantTurns((previous) => {
              const next = { ...previous }
              delete next[response.assistantMessageId!]
              return next
            })
          }
          void refreshContextUsage(currentPartnerId)
        } catch (error) {
          console.error(error)
          setMessageLog(previousMessages)
          setAssistantTurns(previousAssistantTurns)
          assistantArtifactsRef.current = previousAssistantArtifacts
          if (composerDraftValueRef.current.input === draft.input) {
            saveComposerDraftForPartner(currentPartnerId, previousDraft)
            applyComposerDraft(previousDraft, `edit-failed:${messageItem.id}`)
          }
          emitErrorMessage(t(($) => $.workbench.couldNotEdit))
        }
      }
    })
  }

  const renderUserMessage = (messageItem: ChatMessage): React.ReactNode => {
    if (isTaskReceipt(messageItem)) {
      const task = messageItem.inputTaskId ? tasksById.get(messageItem.inputTaskId) : undefined
      const group = processes.receiptGroup(messageItem, task)
      if (group && !conversationProcessState(group, expandedProcesses).expanded) return null
      const receipt = {
        kind: 'receipt' as const,
        id: messageItem.id,
        createdAt: messageItem.timestamp,
        message: messageItem
      }
      return (
        <AssistantActivity
          key={messageItem.id}
          entry={{
            kind: 'activity',
            id: messageItem.id,
            category: activityGroup(receipt, tasksById),
            rows: [receipt]
          }}
          tasksById={tasksById}
          onOpenTask={openBackgroundTaskById}
        />
      )
    }
    const contentNodes = getUserMessageContentNodes(messageItem)
    const canEdit =
      Boolean(currentPartnerId) &&
      !aiRunId &&
      !messageItem.pending &&
      messageItem.id === latestUserMessageId
    const showTime = userMessageTimeIds.has(messageItem.id)
    return (
      <div
        key={messageItem.id}
        className={messageItem.pending ? 'opacity-60' : undefined}
        data-message-id={messageItem.id}
        data-message-pending={messageItem.pending ? 'true' : undefined}
        data-testid={`${workbenchSelectors.userMessagePrefix}-${messageItem.id}`}
      >
        {showTime ? (
          <div
            className="nc-message-time"
            data-testid={`${workbenchSelectors.userMessageTimePrefix}-${messageItem.id}`}
          >
            {messageTimeLabel(messageItem.timestamp)}
          </div>
        ) : null}
        <div className="group/user-message flex justify-end">
          <div className="flex w-full min-w-0 flex-col items-end">
            <QuoteGroup quotes={messageItem.quotes ?? []} />
            {renderSentAttachments(messageItem)}
            <UserMessageBody
              onOpenFile={openWorkspaceFile}
              messageId={messageItem.id}
              contentNodes={contentNodes}
              onToggle={() => {
                shouldAutoScrollRef.current = false
                restoredAnchorRef.current = null
              }}
              actions={
                <>
                  <Tooltip title={t(($) => $.common.copy)}>
                    <button
                      type="button"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--notion-text-faint)] transition hover:bg-[var(--notion-surface)] hover:text-[var(--notion-text)]"
                      aria-label={t(($) => $.workbench.copyMessage)}
                      data-testid={`${workbenchSelectors.userMessageCopyButtonPrefix}-${messageItem.id}`}
                      onClick={() => void handleCopyUserMessage(messageItem)}
                    >
                      <HiOutlineClipboardDocument className="h-4 w-4" />
                    </button>
                  </Tooltip>
                  {canEdit ? (
                    <Tooltip title={t(($) => $.common.edit)}>
                      <button
                        type="button"
                        className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--notion-text-faint)] transition hover:bg-[var(--notion-surface)] hover:text-[var(--notion-text)]"
                        aria-label={t(($) => $.workbench.editMessage)}
                        data-testid={`${workbenchSelectors.userMessageEditButtonPrefix}-${messageItem.id}`}
                        onClick={() => handleEditUserMessage(messageItem)}
                      >
                        <HiOutlinePencilSquare className="h-4 w-4" />
                      </button>
                    </Tooltip>
                  ) : null}
                </>
              }
            />
          </div>
        </div>
      </div>
    )
  }

  const processes = useMemo(
    () => projectConversationProcesses(currentMessages, assistantTurns, tasksById),
    [currentMessages, assistantTurns, tasksById]
  )
  const changesByConversation = useMemo(
    () => groupConversationChanges(
      filterVisibleFileChangeRecords(partnerFileChangeRecords, getUserAttachmentPaths(currentMessages))
    ),
    [partnerFileChangeRecords, currentMessages]
  )

  const renderAssistantMessage = (messageItem: ChatMessage): React.ReactNode => {
    const turn = assistantTurns[messageItem.id]
    const hoverProps = {
      'data-message-id': messageItem.id,
      className: 'w-full'
    }
    if (!turn) {
      return (
        <div key={messageItem.id} {...hoverProps}>
          <div className="min-w-0 text-[15px] leading-7 text-[var(--notion-text)]">
            <MarkdownRenderer
              content={messageItem.content}
              linkAccess={messageItem.linkAccess}
              onOpenReference={handleOpenMarkdownReference}
              onOpenImage={setPreviewImage}
            />
          </div>
        </div>
      )
    }

    const group = processes.byMessage.get(messageItem.id)
    const running = group?.finishedAt === undefined
    const processState = group && conversationProcessState(group, expandedProcesses)
    const runId = turn.runId || messageItem.runId || messageItem.id
    const changes = group && !running && group.lastId === messageItem.id
      ? changesByConversation.get(group.id)
      : undefined
    return (
      <div key={messageItem.id} {...hoverProps}>
        <AssistantTurnCard
          messageId={messageItem.id}
          turn={turn}
          isStreaming={loading && Boolean(turn.runId && turn.runId === aiRunId)}
          isLatestMessage={currentMessages.at(-1)?.id === messageItem.id}
          fileChanges={changes?.length ? (
            <ConversationFileChanges
              messageId={messageItem.id}
              records={changes}
              workspaces={workspaces}
              onOpen={openFileChange}
            />
          ) : null}
          onOpenReference={handleOpenMarkdownReference}
          onPreviewImage={setPreviewImage}
          onOpenTask={openBackgroundTaskById}
          tasksById={tasksById}
          terminalTasks={terminalsByRun.get(runId)}
          process={group && processState ? {
            showHeader: group.firstId === messageItem.id,
            retained: group.retained,
            expanded: processState.expanded,
            startedAt: group.startedAt,
            finishedAt: group.finishedAt,
            inputs: processes.inputs.get(runId),
            renderInput: renderUserMessage,
            toggle: () => setExpandedProcesses(previous => ({
              ...previous, [processState.key]: !(previous[processState.key] ?? running)
            }))
          } : undefined}
        />
      </div>
    )
  }

  const handleComposerDraftChange = useCallback(
    (draft: ComposerDraftValue) => {
      if (submitInFlightRef.current && submittingPartnerId === currentPartnerId) return
      draft = renumberComposerSelections(draft)
      composerDraftValueRef.current = draft
      setInput(draft.input)
      setComposerQuotes(draft.quotes)
      setComposerContentNodes(draft.contentNodes)
      setSelectedReferences(draft.selectedReferences)
      setAttachments(draft.attachments || [])
      setAssetBucketId(draft.assetBucketId || null)
      saveComposerDraftForPartner(currentPartnerId, draft)
    },
    [currentPartnerId, saveComposerDraftForPartner, submittingPartnerId]
  )

  const timelineMessageDayStarts = useMemo(() => {
    const days = new Set<number>(historyDayStarts)
    // 已加载的消息可能带来新的一天（比如刚发送的今天），和全量历史合并。
    for (const dayStart of collectMessageDayStarts(currentMessages.map((item) => item.timestamp))) {
      days.add(dayStart)
    }
    return [...days].sort((left, right) => left - right)
  }, [currentMessages, historyDayStarts])

  const timelineNodes = useMemo(
    () =>
      buildTimelineNodes({
        messageDayStarts: timelineMessageDayStarts
      }),
    [timelineMessageDayStarts]
  )

  const activeTimelineNodeId = useMemo(
    () =>
      resolveActiveTimelineNodeId({
        nodes: timelineNodes,
        activeDayStart: activeTimelineDayStart
      }),
    [activeTimelineDayStart, timelineNodes]
  )

  const outlineItems = useMemo(
    () =>
      buildConversationOutline({
        messages: currentMessages,
        dayStart: activeTimelineDayStart,
        resolveReply: (message) => {
          const turn = assistantTurns[message.id]
          if (!turn) return undefined
          const answer = getAssistantAnswerMarkdown(turn)
          if (answer.trim() && (!message.error || turn.error)) {
            return {
              text: answer,
              final: turn.linkAccess !== undefined || turn.status === 'completed'
            }
          }
          const streamingProgress =
            turn.streamingRole === 'thought' ? turn.streamingMarkdown.trim() : ''
          const progress = streamingProgress || turn.processThoughts.at(-1)?.text
          return progress ? { text: progress, final: false } : undefined
        }
      }),
    [activeTimelineDayStart, assistantTurns, currentMessages]
  )

  const outlineActiveId = useMemo(
    () =>
      activeOutlineMessageId && outlineItems.some((item) => item.id === activeOutlineMessageId)
        ? activeOutlineMessageId
        : null,
    [activeOutlineMessageId, outlineItems]
  )

  useEffect(() => {
    if (activeTimelineDayStart != null || currentMessages.length === 0) return
    const latest = currentMessages[currentMessages.length - 1]
    const question = latest && resolveConversationQuestion(currentMessages, latest.id)
    if (question) setActiveTimelineDayStart(startOfLocalDay(question.timestamp))
  }, [activeTimelineDayStart, currentMessages])

  const sessionSwitching = Boolean(switchingPartnerId)
  // 判断是否为新会话（没有消息）
  const isNewSession = useMemo(
    () => !sessionSwitching && currentMessages.length === 0,
    [currentMessages, sessionSwitching]
  )
  const composerPlan = useMemo(() => {
    const activeTurn = aiRunId
      ? Object.values(assistantTurns).find((turn) => turn.runId === aiRunId)
      : undefined
    if (activeTurn?.status === 'completed') return []
    if (activeTurn?.plan.length) return activeTurn.plan

    for (let index = currentMessages.length - 1; index >= 0; index -= 1) {
      const messageItem = currentMessages[index]
      if (messageItem.role !== 'assistant') continue
      const turn = assistantTurns[messageItem.id]
      if (!turn || turn.status === 'completed') return []
      return turn.plan
    }
    return []
  }, [aiRunId, assistantTurns, currentMessages])

  const renderPartnerRow = (partner: PartnerListItem): React.JSX.Element => {
    const PinIcon = partner.pinned ? BsPinAngleFill : BsPinAngle
    return (
      <div
        key={partner.id}
        role="button"
        tabIndex={0}
        data-testid={`${workbenchSelectors.partnerItemPrefix}-${partner.id}`}
        className={`nc-sidebar-item group relative ${
          currentPartnerId === partner.id ? 'nc-sidebar-item-active' : 'bg-transparent'
        } ${deletingPartnerIds.has(partner.id) ? 'pointer-events-none opacity-60' : ''} px-3 py-2`}
        draggable
        data-drop={dropAt?.id === partner.id ? (dropAt.after ? 'after' : 'before') : undefined}
        onDragStart={(e) => {
          draggedPartner.current = partner.id
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('application/x-ncurator-partner', partner.id)
        }}
        onDragEnd={() => {
          draggedPartner.current = null
          setDropAt(null)
        }}
        onDragOver={(e) => {
          const source = partners.find((p) => p.id === draggedPartner.current)
          if (!source || source.pinned !== partner.pinned || source === partner) {
            setDropAt(null)
            return
          }
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          const bounds = e.currentTarget.getBoundingClientRect()
          setDropAt({ id: partner.id, after: e.clientY > bounds.top + bounds.height / 2 })
        }}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          const source = partners.find((p) => p.id === draggedPartner.current)
          draggedPartner.current = null
          setDropAt(null)
          if (
            !source ||
            source.pinned !== partner.pinned ||
            source === partner ||
            dropAt?.id !== partner.id
          )
            return
          const next = partners.filter((p) => p !== source)
          next.splice(next.indexOf(partner) + Number(dropAt.after), 0, source)
          setPartners(next)
          void window.api.partnerReorder(next.map((p) => p.id)).catch((error) => {
            emitErrorMessage(String(error))
            void loadPartners()
          })
        }}
        onClick={() => selectPartner(partner)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            selectPartner(partner)
          }
        }}
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <LuGripVertical
            aria-hidden
            className="absolute left-0 top-1/2 -translate-y-1/2 cursor-grab text-[var(--notion-text-soft)] opacity-0 group-hover:opacity-100"
            size={12}
          />
          <PartnerAvatar
            shape={partner.avatar_shape}
            color={partner.avatar_color}
            size={40}
            title={partner.name}
            animationSeed={partner.id}
            unread={partner.hasUnreadCompletion}
            animated={partner.isRunning}
          />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1">
              <div className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--notion-text)]">
                {partner.name}
              </div>
              <Tooltip
                title={partner.pinned ? t(($) => $.workbench.unpin) : t(($) => $.workbench.pin)}
                placement="top"
              >
                <button
                  type="button"
                  className={`${PARTNER_ROW_ACTION_CLASS} ${
                    partner.pinned ? 'flex' : 'hidden group-hover:flex'
                  }`}
                  data-testid={`${workbenchSelectors.partnerPinButtonPrefix}-${partner.id}`}
                  aria-label={
                    partner.pinned ? t(($) => $.workbench.unpin) : t(($) => $.workbench.pin)
                  }
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={(event) => togglePartnerPinned(event, partner)}
                >
                  <PinIcon className="h-3.5 w-3.5" />
                </button>
              </Tooltip>
              <Tooltip title={t(($) => $.common.edit)} placement="top">
                <button
                  type="button"
                  className={`${PARTNER_ROW_ACTION_CLASS} hidden group-hover:flex`}
                  data-testid={`${workbenchSelectors.partnerEditButtonPrefix}-${partner.id}`}
                  aria-label={t(($) => $.workbench.editPartner)}
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={(event) => openEditPartnerModal(event, partner)}
                >
                  <HiOutlinePencilSquare className="h-3.5 w-3.5" />
                </button>
              </Tooltip>
              <Tooltip title={t(($) => $.common.delete)} placement="top">
                <button
                  type="button"
                  className={`${PARTNER_ROW_ACTION_CLASS} hidden group-hover:flex`}
                  data-testid={`${workbenchSelectors.partnerDeleteButtonPrefix}-${partner.id}`}
                  aria-label={t(($) => $.workbench.deletePartner)}
                  disabled={deletingPartnerIds.has(partner.id)}
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={(event) => requestDeletePartner(event, partner)}
                >
                  <HiTrash className="h-3.5 w-3.5" />
                </button>
              </Tooltip>
              <div className="flex h-6 shrink-0 items-center gap-1 text-[11px] text-[var(--notion-text-faint)] group-hover:hidden">
                {partner.isRunning ? (
                  <span
                    className="nc-session-running-spinner"
                    aria-label={t(($) => $.workbench.taskRunning)}
                  />
                ) : null}
                {partner.hasUnreadCompletion ? (
                  <span
                    className="nc-session-unread-dot"
                    aria-label={t(($) => $.workbench.taskCompletedUnread)}
                  />
                ) : null}
                <span>{formatRelativeTime(partner.lastActivityAt)}</span>
              </div>
            </div>
            <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12px] leading-4">
              <span className="min-w-0 flex-1 truncate text-[var(--notion-text-soft)]">
                {partner.lastUserMessagePreview || t(($) => $.preferences.partnerEmptyPreview)}
              </span>
              {partner.needsAssistance ? (
                <span
                  className="shrink-0 rounded-full bg-[var(--notion-blue-bg)] px-2 py-0.5 text-[11px] leading-4 text-[var(--notion-blue)]"
                  data-testid={`${workbenchSelectors.partnerNeedsAssistancePrefix}-${partner.id}`}
                  role="status"
                >
                  {t(($) => $.workbench.yourInputIsNeeded)}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    )
  }

  // 获取平台信息
  const [platform, setPlatform] = useState<string>(() => detectRendererPlatform())
  useEffect(() => {
    setPlatform(detectRendererPlatform())
  }, [])

  const currentDocumentSelections = useMemo(
    () => documentSelections(composerContentNodes),
    [composerContentNodes]
  )
  const locations =
    selectionLocationsRef.current.get(currentPartnerId || '') ||
    new Map<string, SelectionLocation>()
  if (currentPartnerId) selectionLocationsRef.current.set(currentPartnerId, locations)
  const selectionState: DocumentSelectionState = {
    partnerId: currentPartnerId || '',
    enabled:
      Boolean(currentPartnerId) &&
      workbenchView === 'chat' &&
      !hasInteractionCard,
    locked: Boolean(currentPartnerId) && submittingPartnerId === currentPartnerId,
    selections: currentDocumentSelections,
    locations,
    navigation: selectionNavigation,
    save: (node, location) => {
      if (!currentPartnerId || submittingPartnerId === currentPartnerId) return
      const draft = composerDraftValueRef.current
      const existing = documentSelections(draft.contentNodes).find((item) => item.id === node.id)
      const saved: DocumentSelectionNode = { ...node, number: existing?.number || 0 }
      if (location) locations.set(saved.id, location)
      const currentContent = draft.contentNodes
      const lastNode = currentContent.findLast((item) => item.kind !== 'video_feedback')
      const needsSeparator = lastNode && (lastNode.kind !== 'text' || !/\s$/.test(lastNode.text))
      const contentNodes: ChatMessageContentNode[] = existing
        ? draft.contentNodes.map((item) =>
            item.kind === 'document_selection' && item.id === saved.id ? saved : item
          )
        : [
            ...currentContent,
            ...(needsSeparator ? [{ kind: 'text' as const, text: ' ' }] : []),
            saved
          ]
      const next = {
        ...draft,
        contentNodes,
        input: chatContentText(contentNodes),
        selectedReferences: chatReferences(contentNodes)
      }
      saveComposerDraftForPartner(currentPartnerId, next)
      applyComposerDraft(next, `selection:${saved.id}`)
    },
    remove: (id) => {
      if (!currentPartnerId || submittingPartnerId === currentPartnerId) return
      const draft = composerDraftValueRef.current
      const contentNodes = draft.contentNodes.filter(
        (item) => item.kind !== 'document_selection' || item.id !== id
      )
      const next = {
        ...draft,
        contentNodes,
        input: chatContentText(contentNodes),
        selectedReferences: chatReferences(contentNodes)
      }
      locations.delete(id)
      saveComposerDraftForPartner(currentPartnerId, next)
      applyComposerDraft(next, `selection-delete:${id}`)
    },
    navigate: (node) => {
      void openFile({
        path: node.filePath,
        fileName: node.filePath.split(/[/\\]/).pop() || node.filePath,
        origin: 'preview'
      })
      setSelectionNavigation({ node, requestId: Date.now() })
    }
  }

  const updateVideoFeedback = (id: string, replacement?: VideoFeedbackNode): void => {
    if (
      !currentPartnerId ||
      currentPartnerIdRef.current !== currentPartnerId ||
      submittingPartnerId === currentPartnerId
    ) return
    const draft = composerDraftValueRef.current
    const notes = new Map(videoFeedback(draft.contentNodes).map((note) => [note.id, note]))
    if (replacement) notes.set(id, replacement)
    else notes.delete(id)
    const contentNodes = [
      ...notes.values(),
      ...draft.contentNodes.filter((item) => item.kind !== 'video_feedback')
    ]
    handleComposerDraftChange({ ...draft, contentNodes, input: chatContentText(contentNodes) })
  }

  const afterVideoSave = (action: () => void): void => {
    const pending = videoEditorRef.current?.pending()
    if (!pending) return action()
    // Capture reports its own failure. Never replay an action on the next partner.
    void pending.then(() => {
      if (currentPartnerIdRef.current === currentPartnerId && !submitInFlightRef.current) action()
    }, () => {})
  }

  const videoState: VideoFeedbackState = {
    partnerId: currentPartnerId || '',
    editor: videoEditorRef,
    locked: !currentPartnerId || submittingPartnerId === currentPartnerId,
    nodes: videoFeedback(composerContentNodes),
    navigation: videoNavigation,
    save: (node) => updateVideoFeedback(node.id, node),
    remove: (id) => afterVideoSave(() => {
      videoEditorRef.current?.discard(id)
      setVideoNavigation((previous) => previous?.id === id ? null : previous)
      updateVideoFeedback(id)
    }),
    previewImage: setPreviewImage,
    navigate: (node) =>
      afterVideoSave(() => {
        if (videoEditorRef.current?.openDraft(node.id)) {
          expandContentPanel()
          return
        }
        void openFile({
          path: node.filePath,
          fileName: node.filePath.split(/[/\\]/u).pop() || node.filePath,
          origin: 'preview'
        })
        setVideoNavigation({ id: node.id })
      })
  }

  const renderSentAttachments = (messageItem: ChatMessage) =>
    messageItem.attachments && messageItem.attachments.length > 0 ? (
      <div className="mb-2 w-full min-w-0 max-w-full pt-1">
        <div
          className="w-full min-w-0 max-w-full overflow-x-auto overflow-y-hidden pb-1"
          onWheel={(event) => {
            const element = event.currentTarget
            const maxScrollLeft = element.scrollWidth - element.clientWidth
            if (maxScrollLeft <= 0) return
            const delta =
              Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX
            if (!delta) return
            const nextScrollLeft = Math.max(0, Math.min(maxScrollLeft, element.scrollLeft + delta))
            if (nextScrollLeft === element.scrollLeft) return
            event.preventDefault()
            element.scrollLeft = nextScrollLeft
          }}
        >
          <div className="flex w-max min-w-full flex-nowrap justify-end gap-2">
            {messageItem.attachments.map((attachment) => (
              <button
                key={attachment.id}
                type="button"
                className={`h-[44px] shrink-0 rounded-[8px] border border-[var(--notion-line-strong)] bg-[var(--notion-page)] text-left shadow-[0_1px_2px_rgba(15,15,15,0.04)] transition hover:border-[var(--notion-line-strong)] ${
                  attachment.kind === 'image'
                    ? 'w-[44px] overflow-hidden p-0'
                    : 'flex w-[200px] items-center gap-1.5 px-1.5 py-1'
                }`}
                title={attachment.name}
                aria-label={attachment.name}
                data-testid={`${workbenchSelectors.userMessageAttachmentPrefix}-${attachment.id}`}
                onClick={() => {
                  if (attachment.kind === 'image') {
                    void acquireLocalImageUrl(attachment.path).then((reference) => {
                      if (!reference) return
                      setPreviewImage({
                        name: attachment.name,
                        group: messageItem.attachments?.filter((a) => a.kind === 'image'),
                        index: messageItem.attachments
                          ?.filter((a) => a.kind === 'image')
                          .indexOf(attachment),
                        src: reference.url,
                        release: reference.release
                      })
                    })
                    return
                  }
                  if (attachment.kind === 'directory') {
                    void openPathOrNotify(attachment.path)
                    return
                  }
                  if (isAttachmentDocumentPreviewable(attachment)) {
                    void openFile({
                      path: attachment.path,
                      fileName: attachment.name,
                      origin: 'preview'
                    })
                    return
                  }
                  void revealPathOrNotify(attachment.path)
                }}
              >
                {attachment.kind === 'image' ? (
                  <span className="relative flex size-full items-center justify-center bg-[var(--notion-surface)]">
                    <FileIcon kind="image" className="size-5" />
                    <AttachmentCover key={attachment.path} attachment={attachment} />
                  </span>
                ) : attachment.kind === 'directory' ? (
                  <>
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] bg-[var(--notion-surface)] text-[var(--notion-text-soft)]">
                      <FileIcon
                        kind="directory"
                        className="h-[21px] w-[21px] text-[var(--notion-text-soft)]"
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium leading-5 text-[var(--notion-text)]">
                        {attachment.name}
                      </span>
                    </span>
                  </>
                ) : (
                  <>
                    <AttachmentFileIcon fileName={attachment.name} />
                    <span className="min-w-0 flex-1">
                      <span className="flex text-[13px] font-medium leading-5 text-[var(--notion-text)]">
                        <ReferenceName name={attachment.name} />
                      </span>
                    </span>
                  </>
                )}
              </button>
            ))}
          </div>
        </div>
      </div>
    ) : null

  const commonComposerProps = {
    partnerName: currentPartner?.name,
    partnerAvatar: currentPartner
      ? { shape: currentPartner.avatar_shape, color: currentPartner.avatar_color }
      : null,
    aiPreference: composerAiPreference,
    onAiPreferenceChange: handleAiPreferenceChange,
    executionPermission: composerExecutionPermission,
    onExecutionPermissionChange: handleExecutionPermissionChange,
    modelConfigs,
    modelListsByConfigId,
    modelListErrorsByConfigId,
    modelListsLoading,
    modelSelection,
    onModelSelectionChange: handleModelSelectionChange,
    onRefreshModelLists: refreshModelLists,
    onAddManualModel: addManualModel,
    onFreeModelsChange: setFreeModels,
    onPreviewImage: setPreviewImage,
    onPreviewFile: (file: WorkbenchFileRef) => void openFile(file)
  }

  const workbench = (
    <div className="nc-app-shell" data-testid={workbenchSelectors.page} data-workbench-mode="ai">
      {currentPartnerId && (
        <ChatSelectionToolbar
          key={currentPartnerId}
          viewport={messageListRef}
          append={Boolean(activeSideId)}
          onAdd={(parts) => {
            const draft = composerDraftValueRef.current
            handleComposerDraftChange({ ...draft, quotes: [...(draft.quotes ?? []), ...parts] })
          }}
          onAsk={(parts, create) => void askInSideChat(parts, create)}
        />
      )}
      <div
        className="nc-left-titlebar-chrome"
        style={{
          width: sidebarCollapsed ? WORKBENCH_LEFT_TITLEBAR_COLLAPSED_WIDTH : sidebarWidth
        }}
      >
        {platform === 'darwin' ? (
          <div className="nc-left-titlebar-window-controls" aria-hidden="true" />
        ) : null}
        <button
          type="button"
          className="nc-sidebar-titlebar-toggle nc-sidebar-titlebar-toggle-chrome"
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
          onClick={(event) => {
            event.stopPropagation()
            setSidebarCollapsed((previous) => !previous)
          }}
          data-testid={workbenchSelectors.partnersToggle}
          aria-label={
            sidebarCollapsed
              ? t(($) => $.workbench.expandSidebar)
              : t(($) => $.workbench.collapseSidebar)
          }
        >
          <SidebarPanelIcon variant={sidebarCollapsed ? 'expand' : 'collapse'} />
        </button>
        <div className="nc-left-titlebar-drag" aria-hidden="true" />
      </div>
      <aside
        className={`nc-sidebar ${platform === 'darwin' ? 'nc-sidebar-mac' : ''} ${
          sidebarCollapsed ? 'nc-sidebar-hidden' : ''
        }`}
        style={{ width: sidebarWidth, flexBasis: sidebarWidth }}
        data-testid={workbenchSelectors.sidebar}
      >
        {platform === 'win32' ? (
          <div className="nc-sidebar-brand-row px-2" data-testid={workbenchSelectors.sidebarBrand}>
            <div className="flex h-9 w-full items-center gap-2 px-3">
              <img
                src={brandIcon}
                alt=""
                className="nc-brand-mark h-[22px] w-[22px] shrink-0"
                aria-hidden="true"
              />
              <span className="truncate text-[14px] font-semibold text-[var(--notion-text)]">
                {getProductName()}
              </span>
            </div>
          </div>
        ) : (
          <div className="nc-sidebar-window-spacer" aria-hidden="true" />
        )}

        <div className="px-2 py-3">
          <button
            type="button"
            className="nc-sidebar-nav-row nc-sidebar-new-chat"
            onClick={openCreatePartnerModal}
            data-testid={workbenchSelectors.newPartnerButton}
            aria-label={t(($) => $.workbench.createPartner)}
          >
            <LuPlus
              className="h-[18px] w-[18px] shrink-0 text-[var(--notion-text-soft)]"
              aria-hidden="true"
            />
            <span>{t(($) => $.workbench.createPartner)}</span>
          </button>
          <button
            type="button"
            className={`nc-sidebar-nav-row ${scheduledTasksActive ? 'nc-sidebar-item-active' : ''}`}
            onClick={() => void openScheduledTasks()}
            data-testid={workbenchSelectors.scheduledTasksButton}
            aria-label={
              scheduledTaskEnabledCount > 0
                ? t(($) => $.workbench.scheduledTasksEnabled, { value1: scheduledTaskEnabledCount })
                : t(($) => $.common.scheduledTasks)
            }
          >
            <HiOutlineClock className="h-[18px] w-[18px] shrink-0 text-[var(--notion-text-soft)]" />
            <span className="min-w-0 flex-1 truncate text-left">
              {t(($) => $.common.scheduledTasks)}
            </span>
            <ScheduledTaskCountChip
              enabledCount={scheduledTaskEnabledCount}
              dataTestId={workbenchSelectors.scheduledTasksCountChip}
            />
          </button>
          <button
            type="button"
            className={`nc-sidebar-nav-row ${workbenchView === 'skills' ? 'nc-sidebar-item-active' : ''}`}
            onClick={() => setWorkbenchView('skills')}
            data-testid={userSkillsSelectors.button}
          >
            <HiOutlineBookOpen className="h-[18px] w-[18px] shrink-0 text-[var(--notion-text-soft)]" />
            <span>{t(($) => $.userSkills.title)}</span>
          </button>
        </div>

        <div
          className="flex-1 overflow-y-auto px-2 py-2"
          data-testid={workbenchSelectors.partnersList}
          data-hydrated={partnersListHydrated ? 'true' : 'false'}
        >
          {partners.length === 0 ? null : (
            <div className="flex flex-col gap-1">
              {partners.map((partner) => renderPartnerRow(partner))}
            </div>
          )}
        </div>

        <div className="px-2 py-2">
          {getRendererRuntime().distribution === 'domestic' ? (
            <div className="nc-account-footer">
              <DesktopAccountMenu onSettings={() => openSettings('general')} />
              <SidebarUpdateControl compact />
            </div>
          ) : (
            <div className="flex items-center">
              <button
                type="button"
                onClick={() => openSettings('model')}
                className="nc-sidebar-nav-row flex-1"
                aria-label={t(($) => $.common.settings)}
              >
                <HiOutlineCog6Tooth className="h-[18px] w-[18px] shrink-0 text-[var(--notion-text-soft)]" />
                <span>{t(($) => $.common.settings)}</span>
              </button>
              <SidebarUpdateControl />
              <Tooltip title={t(($) => $.common.viewHelp)} placement="right">
                <button
                  type="button"
                  className="nc-manual-help-button"
                  onClick={() => void window.api.openExternal(getContactUrl())}
                  aria-label={t(($) => $.common.viewHelp)}
                  data-testid={workbenchSelectors.settingsHelpButton}
                >
                  <HiOutlineQuestionMarkCircle className="h-4 w-4" />
                </button>
              </Tooltip>
            </div>
          )}
        </div>
        <div
          className="nc-sidebar-resizer workbench-no-drag"
          data-testid={workbenchSelectors.sidebarResizer}
          onPointerDown={(event) => {
            event.preventDefault()
            event.stopPropagation()
            event.currentTarget.setPointerCapture(event.pointerId)
            sidebarDragStartRef.current = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startWidth: sidebarWidth
            }
            document.body.classList.add('workbench-sidebar-resizing')
          }}
        />
      </aside>

      <div className="nc-main-pane min-w-0 flex-1" style={WORKBENCH_POSITIONED_PANE_STYLE}>
        {workbenchView === 'skills' ? (
          <UserSkillsView />
        ) : scheduledTasksActive ? (
          <ScheduledTasksView
            onEnabledCountChange={setScheduledTaskEnabledCount}
            onAiCreate={async (partnerId) => {
              const partner = partners.find((item) => item.id === partnerId)
              if (!partner) return
              await openExistingPartner(partner)
              const initialInput =
                '我们一起来设置一个定时任务吧。询问我需要安排什么，以及应该在什么时候运行。'
              applyComposerDraft(
                {
                  ...createEmptyComposerDraft(),
                  input: initialInput,
                  contentNodes: [{ kind: 'text', text: initialInput }]
                },
                'scheduled-task-ai-create'
              )
            }}
          />
        ) : (
          <WorkbenchFind
            resource={
              !contentPanelShellVisible
                ? null
                : contentPanel.kind === 'browser'
                  ? 'web'
                  : contentPanel.kind === 'file_preview' || contentPanel.kind === 'apply_workspace'
                    ? 'file'
                    : null
            }
            resourceId={tabWorkspace.activeTabId}
            partnerId={currentPartnerId}
            panel={contentPanelShellRef}
            chat={messageListRef}
            oldest={currentMessages[0]?.id}
            loadEarlier={
              hasMoreMessagesBefore && !loadingOlderMessages && !switchingPartnerId
                ? loadOlderMessages
                : undefined
            }
            onSearchChat={pauseFollowForSearch}
          >
            <div className="nc-main-split flex h-full min-h-0 overflow-hidden" ref={mainSplitRef}>
              <div className="relative flex min-w-0 flex-1 flex-col">
                {isNewSession ? (
                  <div className="nc-main-empty-titlebar">
                    <div
                      className="nc-main-empty-titlebar-safe-zone"
                      style={{
                        width: sidebarCollapsed ? WORKBENCH_LEFT_TITLEBAR_COLLAPSED_WIDTH : 0
                      }}
                    />
                    <div
                      className="nc-main-empty-titlebar-drag-region"
                      data-testid={workbenchSelectors.emptyDragRegion}
                    />
                    {currentPartnerId && (
                      <div className="pointer-events-auto ml-auto flex items-center pr-1">
                        <PartnerMemoryPopover
                          key={currentPartnerId}
                          partnerId={currentPartnerId}
                          partnerName={currentPartner?.name || t(($) => $.common.partner)}
                        />
                      </div>
                    )}
                    {contentPanelCollapsed && !contentPanelShellMounted ? (
                      <button
                        type="button"
                        className="nc-content-panel-titlebar-toggle"
                        title={t(($) => $.workbench.expandRightSidebar)}
                        onClick={() => {
                          restoreCollapsedContentPanel()
                        }}
                        data-testid={workbenchSelectors.contentPanelToggle}
                        aria-label={t(($) => $.workbench.expandRightSidebar)}
                      >
                        <SidebarPanelIcon variant="expand" />
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {!isNewSession ? (
                  <div className="nc-topbar" data-testid={workbenchSelectors.topbar}>
                    <div
                      className="nc-topbar-collapsed-safe-zone"
                      style={{
                        width: sidebarCollapsed ? WORKBENCH_LEFT_TITLEBAR_COLLAPSED_WIDTH : 0
                      }}
                      aria-hidden="true"
                    />
                    <div className="nc-topbar-title-region min-w-0 flex-1 bg-[var(--notion-page)]">
                      {currentPartner ? (
                        <div className="flex min-w-0 items-center gap-2 leading-none">
                          <div className="nc-topbar-title-text truncate text-sm font-semibold leading-none text-[var(--notion-text)]">
                            {currentPartner.name}
                          </div>
                          <BackgroundTaskButtons tasks={backgroundTasks} onOpen={openBackgroundTask} />
                        </div>
                      ) : null}
                    </div>

                    {currentPartnerId && (
                      <PartnerMemoryPopover
                        key={currentPartnerId}
                        partnerId={currentPartnerId}
                        partnerName={currentPartner?.name || t(($) => $.common.partner)}
                      />
                    )}

                    {clearContextVisible ? (
                      <Tooltip
                        placement="bottomRight"
                        title={t(($) => $.workbench.clearAllMessagesForPartner, {
                          value1: currentPartner?.name || t(($) => $.common.partner)
                        })}
                      >
                        <button
                          type="button"
                          className="nc-topbar-action group"
                          onClick={handleClearPartnerContext}
                          data-testid={workbenchSelectors.clearContextButton}
                          aria-label={t(($) => $.workbench.clearMessageHistory)}
                        >
                          <ClearChatIcon />
                        </button>
                      </Tooltip>
                    ) : null}

                    {contentPanelCollapsed && !contentPanelShellMounted ? (
                      <button
                        type="button"
                        className="nc-content-panel-titlebar-toggle"
                        title={t(($) => $.workbench.expandRightSidebar)}
                        onClick={() => {
                          restoreCollapsedContentPanel()
                        }}
                        data-testid={workbenchSelectors.contentPanelToggle}
                        aria-label={t(($) => $.workbench.expandRightSidebar)}
                      >
                        <SidebarPanelIcon variant="expand" />
                      </button>
                    ) : null}
                  </div>
                ) : null}

                <div
                  className="relative flex min-h-0 flex-1 overflow-hidden"
                  data-testid={workbenchSelectors.attachmentDropTarget}
                  onDragEnter={(event) => {
                    if (!event.dataTransfer.types.includes('Files')) return
                    event.preventDefault()
                    attachmentDragDepthRef.current += 1
                    setIsAttachmentDropActive(true)
                  }}
                  onDragOver={(event) => {
                    if (!event.dataTransfer.types.includes('Files')) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = 'copy'
                  }}
                  onDragLeave={(event) => {
                    if (!event.dataTransfer.types.includes('Files')) return
                    attachmentDragDepthRef.current = Math.max(0, attachmentDragDepthRef.current - 1)
                    if (attachmentDragDepthRef.current === 0) setIsAttachmentDropActive(false)
                  }}
                  onDrop={(event) => {
                    if (!event.dataTransfer.types.includes('Files')) return
                    event.preventDefault()
                    attachmentDragDepthRef.current = 0
                    setIsAttachmentDropActive(false)
                    const files = getDroppedFiles(event.dataTransfer)
                    if (files.length > 0) composerFileDropHandlerRef.current?.(files)
                  }}
                >
                  <div className="relative flex h-full min-h-0 min-w-0 flex-1">
                    {!isNewSession ? (
                      <MessageTimeline
                        nodes={timelineNodes}
                        messageDayStarts={timelineMessageDayStarts}
                        activeNodeId={activeTimelineNodeId}
                        onSelectNode={handleTimelineNodeSelect}
                        onPickDay={jumpToTimelineDay}
                      />
                    ) : null}
                    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
                      <div
                        className={`relative flex min-h-0 min-w-0 flex-1 ${
                          isNewSession && currentPartnerId ? '!hidden' : ''
                        }`}
                      >
                        <div
                          className={`nc-document-scroll ${isNewSession ? '!hidden' : ''}`}
                          ref={scrollRef}
                          onScroll={handleMessageScroll}
                        >
                          <div
                            className="nc-document"
                            data-testid={workbenchSelectors.messageList}
                            ref={messageListRef}
                          >
                            {loadingOlderMessages ? (
                              <div className="py-3 text-center text-xs text-[var(--notion-text-soft)]">
                                {t(($) => $.workbench.loadingEarlierMessages)}
                              </div>
                            ) : null}
                            {currentMessages.map((messageItem) => {
                              if (processes.anchored.has(messageItem.id)) return null
                              if (messageItem.role === 'user') return renderUserMessage(messageItem)
                              return renderAssistantMessage(messageItem)
                            })}
                          </div>
                          <div
                            ref={timelinePinSpacerRef}
                            className="nc-timeline-pin-spacer"
                            aria-hidden="true"
                          />
                        </div>

                        <ChatLinkMenu
                          key={currentPartnerId}
                          viewport={scrollRef}
                          onNewTab={url => openBrowserTab({ url })}
                          onSuccess={emitSuccessMessage}
                          onError={emitErrorMessage}
                        />
                        {outlineVisible && !isNewSession && outlineItems.length > 0 ? (
                          <ConversationOutline
                            key={`${currentPartnerId}:${activeTimelineDayStart}`}
                            items={outlineItems}
                            activeId={outlineActiveId}
                            onSelect={handleOutlineSelect}
                          />
                        ) : null}

                        {showScrollToLatest && !isNewSession ? (
                          <button
                            type="button"
                            className="nc-scroll-to-latest"
                            data-testid={workbenchSelectors.scrollToLatestButton}
                            aria-label={t(($) => $.workbench.scrollToLatest)}
                            title={t(($) => $.workbench.scrollToLatest)}
                            onClick={handleScrollToLatest}
                          >
                            <HiOutlineArrowDown className="h-4 w-4" />
                          </button>
                        ) : null}

                        {!currentPartnerId && !restoringPartner ? (
                          <div
                            className="nc-empty-state"
                            data-testid={workbenchSelectors.emptyState}
                          >
                            <p className="max-w-[760px] px-6 text-center text-[14px] leading-7 text-[var(--notion-text-soft)]">
                              {partners.length === 0
                                ? t(($) => $.workbench.noPartnersYetCreateOneFromTheSidebarTo)
                                : t(($) => $.workbench.selectAPartnerToStartAConversation)}
                            </p>
                          </div>
                        ) : null}
                      </div>

                      <div
                        className={`nc-floating-composer-shell ${
                          isNewSession ? 'flex flex-1 items-center justify-center' : ''
                        } ${currentPartnerId ? '' : 'hidden'}`}
                        data-empty={isNewSession ? 'true' : undefined}
                        data-testid={workbenchSelectors.composerShell}
                      >
                        <div className="relative mx-auto w-full max-w-[800px]">
                          {isNewSession && currentPartnerId ? (
                            <div className="mb-8 flex items-center justify-center text-center text-[28px] font-normal tracking-[-0.02em] text-[var(--notion-text)]">
                              <span>{t(($) => $.workbench.whatWouldYouLikeToDo)}</span>
                            </div>
                          ) : null}
                          {currentPartnerId && pendingQuestion ? (
                            <HumanInteractionCard
                              key={pendingQuestion.interaction.interactionId}
                              interaction={pendingQuestion.interaction}
                              cancelling={cancellingRun}
                              onSubmit={submitHumanQuestion}
                              onCancel={() => void handleCancel(pendingQuestion.runId)}
                            />
                          ) : null}
                          {currentPartnerId && pendingApprovalBatch ? (
                            <ApprovalInteractionCard
                              key={pendingApprovalBatch.batchId}
                              items={pendingApprovalBatch.items}
                              source={pendingApprovalBatch.source}
                              partnerName={currentPartner?.name}
                              cancelling={cancellingRun}
                              onSubmit={submitApprovalBatch}
                              onCancel={() => {
                                const childId = pendingApprovalBatch.source?.childRunId
                                if (childId && currentPartnerId) {
                                  void window.api.backgroundTaskTerminate({ partnerId: currentPartnerId, taskId: childId })
                                    .catch(error => emitErrorMessage(String(error)))
                                } else void handleCancel(pendingApprovalBatch.runId)
                              }}
                            />
                          ) : null}
                          {!currentPartnerId || hasInteractionCard ? null : (
                            <div className="relative">
                              {busyCancelTask ? (
                                <div className="mb-2 flex flex-col items-start gap-2">
                                  {busyCancelTask ? (
                                    <MessageActionCapsule
                                      icon={<HiOutlineClock className="h-3.5 w-3.5" />}
                                      label={t(($) => $.workbench.runNow2, {
                                        value1: busyCancelTask.name
                                      })}
                                      tooltip={t(
                                        ($) => $.workbench.thePartnerWasBusyWhenWasScheduledSoThis,
                                        { value1: busyCancelTask.name }
                                      )}
                                      onAction={handleScheduledTaskBusyCancelAction}
                                      dismissible
                                      onDismiss={() => void handleDismissScheduledTaskBusyCancel()}
                                      actionTestId={
                                        workbenchSelectors.scheduledTaskBusyCancelCapsule
                                      }
                                      dismissTestId={
                                        workbenchSelectors.scheduledTaskBusyCancelDismiss
                                      }
                                    />
                                  ) : null}
                                </div>
                              ) : null}
                              <WorkbenchComposer
                                {...commonComposerProps}
                                onDraftChange={handleComposerDraftChange}
                                onSubmit={() => void handleSend()}
                                onCancel={() => void handleCancel()}
                                loading={loading}
                                cancelling={cancellingRun}
                                canSubmit={composerCanSubmit}
                                submitDisabledReason={
                                  hasSendableDraft ? composerSubmitDisabledReason : null
                                }
                                showCancel={Boolean(aiRunId)}
                                draftValue={composerDraftValue}
                                draftKey={composerDraftKey}
                                contextUsage={
                                  contextUsage?.partnerId === currentPartnerId ? contextUsage : null
                                }
                                plan={composerPlan}
                                requestAttachmentTarget={ensureAttachmentTarget}
                                onFileDropHandlerReady={(handler) => {
                                  composerFileDropHandlerRef.current = handler
                                }}
                              />
                            </div>
                          )}
                          <p className="mt-2 text-center text-xs leading-4 text-[var(--notion-text-soft)]">
                            {t(($) => $.workbench.aiContentNotice)}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                  {isAttachmentDropActive ? (
                    <div
                      className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-[var(--notion-page)]/55 backdrop-blur-[1px]"
                      data-testid={workbenchSelectors.attachmentDropOverlay}
                    >
                      <div className="border border-dashed border-[var(--notion-blue)] bg-[var(--notion-page)]/85 px-5 py-3 text-sm font-medium text-[var(--notion-blue)] shadow-sm">
                        {t(($) => $.workbench.dropToAddFilesOrFolders)}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>

              {contentPanelShellMounted ? (
                <>
                  <div
                    ref={contentPanelResizeGuideRef}
                    className="nc-content-panel-resize-guide"
                    data-active="false"
                    aria-hidden="true"
                  />
                  <div
                    className="nc-content-panel-resizer workbench-no-drag"
                    data-testid={workbenchSelectors.contentPanelResizer}
                    onPointerEnter={() => {
                      if (
                        contentPanel.kind === 'browser' &&
                        contentPanel.browserTabId &&
                        browserPresentationEnabled &&
                        browserTransitionImage?.tabId !== contentPanel.browserTabId
                      ) {
                        void captureBrowserTransition(contentPanel.browserTabId)
                      }
                    }}
                    onPointerDown={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      event.currentTarget.setPointerCapture(event.pointerId)

                      if (contentPanelDragRestoreTimerRef.current !== null) {
                        window.clearTimeout(contentPanelDragRestoreTimerRef.current)
                        contentPanelDragRestoreTimerRef.current = null
                      }
                      if (contentPanelDragSettlingFrameRef.current !== null) {
                        window.cancelAnimationFrame(contentPanelDragSettlingFrameRef.current)
                        contentPanelDragSettlingFrameRef.current = null
                      }
                      document.body.classList.remove('workbench-content-panel-settling')

                      // 用当前真实渲染宽度作为起点，避免从 flex-basis 比例切到像素时跳变。
                      const startWidth = Math.round(
                        contentPanelShellRef.current?.getBoundingClientRect().width ??
                          contentPanelWidthPxRef.current
                      )
                      applyContentPanelWidthPx(startWidth)
                      enterContentPanelPixelResize()
                      contentPanelDragStartRef.current = {
                        pointerId: event.pointerId,
                        startX: event.clientX,
                        startWidth
                      }
                      const splitLeft = mainSplitRef.current?.getBoundingClientRect().left ?? 0
                      const available = mainSplitRef.current?.clientWidth ?? 0
                      setContentPanelResizeGuide(true, splitLeft + available - startWidth)
                      document.body.classList.add('workbench-content-panel-resizing')

                      if (contentPanel.kind === 'browser' && contentPanel.browserTabId) {
                        const tabId = contentPanel.browserTabId
                        const switchViewToSnapshot = (): void => {
                          setBrowserPresentationEnabled(false)
                          void window.api.browserPanelHide()
                        }
                        if (browserTransitionImage?.tabId === tabId) {
                          switchViewToSnapshot()
                        } else {
                          void captureBrowserTransition(tabId).then((dataUrl) => {
                            if (contentPanelDragStartRef.current && dataUrl) {
                              switchViewToSnapshot()
                            }
                          })
                        }
                      }
                    }}
                  />
                  <div
                    ref={contentPanelShellRef}
                    className="nc-content-panel-shell"
                    data-testid={workbenchSelectors.contentPanelShell}
                    data-panel-visible={contentPanelShellVisible ? 'true' : 'false'}
                  >
                    <div
                      className="nc-content-panel-shell-inner"
                      style={{
                        transform: contentPanelShellVisible ? 'translateX(0)' : 'translateX(24px)',
                        opacity: contentPanelShellVisible ? 1 : 0
                      }}
                    >
                      <WorkbenchContentPanel
                        state={contentPanel}
                        tabs={resourceTabs}
                        activeTabId={tabWorkspace.activeTabId}
                        backgroundTasks={backgroundTasks}
                        activeApplyRecord={activeApplyRecord}
                        reviewOpenRequest={reviewOpenRequest}
                        applyLoading={applyLoading}
                        applyReverting={applyReverting}
                        workspaces={workspaces}
                        workspaceLoadState={workspaceLoadState}
                        onOpenWorkspaceSettings={() => openSettings('workspace')}
                        onReloadWorkspaces={loadWorkspaces}
                        fileChangeRecords={fileChangeRecords}
                        partnerFileChangeRecords={partnerFileChangeRecords}
                        onRevertApply={() => void handleApplyRevert()}
                        onBackToPanelState={showContentPanel}
                        onRevealPath={revealPathOrNotify}
                        onActivateTab={activateResourceTab}
                        onCloseTabs={closeResourceTabs}
                        onOpenReference={handleOpenMarkdownReference}
                        onPreviewImage={setPreviewImage}
                        ownerId={tabWorkspaceKey}
                        onAddTab={addTab}
                        onSelectFile={selectFile}
                        onAddFileTab={addFileTab}
                        onAddBrowserTab={addBrowserTab}
                        onAddChatTab={addChatTab}
                        sideChat={
                          activeSideId && sideDrafts[activeSideId] && !contentPanelCollapsed ? (
                            <DocumentSelectionContext.Provider value={null}>
                              <SideChatPane
                                key={activeSideId}
                                id={activeSideId}
                                state={sideDrafts[activeSideId]}
                                unread={Boolean(
                                  currentPartner?.sideChats?.find((tab) => tab.id === activeSideId)
                                    ?.unread
                                )}
                                onChange={(change, title) => {
                                  setSideDrafts((prev) =>
                                    prev[activeSideId]
                                      ? {
                                          ...prev,
                                          [activeSideId]: { ...prev[activeSideId], ...change }
                                        }
                                      : prev
                                  )
                                  if (title)
                                    updateCurrentTabWorkspace((workspace) => ({
                                      ...workspace,
                                      tabs: workspace.tabs.map((tab) =>
                                        tab.id === activeSideId
                                          ? { ...tab, title, state: { ...tab.state, title } }
                                          : tab
                                      )
                                    }))
                                }}
                                onViewed={loadPartners}
                                renderAttachments={renderSentAttachments}
                                composer={{
                                  ...commonComposerProps,
                                  submitDisabledReason: composerSubmitDisabledReason
                                }}
                                fromSnapshot={buildAssistantTurnFromRunSnapshot}
                                reduce={reduceAssistantTurnByRunEvent}
                                onOpenReference={handleOpenMarkdownReference}
                                onOpenFile={openWorkspaceFile}
                              />
                            </DocumentSelectionContext.Provider>
                          ) : null
                        }
                        onCollapse={() => collapseContentPanel()}
                        onBrowserStateChange={handleBrowserStateChange}
                        onOpenWorkspaceFile={openWorkspaceFile}
                        onWorkspaceFileRenamed={handleWorkspaceFileRenamed}
                        onOpenWorkspaceChange={openWorkspaceChange}
                        isAiRunActive={Boolean(aiRunId)}
                        onSuccessMessage={emitSuccessMessage}
                        onInfoMessage={emitInfoMessage}
                        browserPresentationEnabled={browserPresentationEnabled}
                        browserTransitionImage={browserTransitionImage}
                      />
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          </WorkbenchFind>
        )}
        <NativeOverlay
          active={
            contentPanel.kind === 'browser' &&
            browserPresentationEnabled &&
            Boolean(
              applyRevertConfirm ||
              previewImage ||
              createPartnerOpen ||
              fullAccessConfirmOpen ||
              closeSide
            )
          }
        >
          <Modal
            open={Boolean(closeSide)}
            centered
            width={346}
            title={
              closeSide?.running ? t(($) => $.workbench.sideStop) : t(($) => $.workbench.sideClose)
            }
            okText={
              closeSide?.running ? t(($) => $.workbench.sideStopClose) : t(($) => $.common.close)
            }
            cancelText={t(($) => $.common.cancel)}
            okButtonProps={{ danger: true }}
            onCancel={() => {
              if (!closingSide) setCloseSide(undefined)
            }}
            confirmLoading={closingSide}
            onOk={async () => {
              if (!closeSide || closingSide) return
              setClosingSide(true)
              try {
                await closeSide.close()
                setCloseSide(undefined)
              } catch {
                /* Keep the tab and allow retry. */
              } finally {
                setClosingSide(false)
              }
            }}
          >
            {t(($) => $.workbench.sideIrreversible)}
          </Modal>
          <Modal
            open={Boolean(applyRevertConfirm)}
            title={
              applyRevertConfirm?.stage === 'force'
                ? t(($) => $.workbench.revertThisChangeAnyway)
                : t(($) => $.workbench.revertThisChange3)
            }
            okText={
              applyRevertConfirm?.stage === 'force'
                ? t(($) => $.workbench.revertAnyway)
                : t(($) => $.workbench.revert)
            }
            cancelText={t(($) => $.common.cancel)}
            okButtonProps={{
              danger: applyRevertConfirm?.stage === 'force',
              'data-testid': workbenchSelectors.applyRevertConfirmButton
            }}
            cancelButtonProps={{
              'data-testid': workbenchSelectors.applyRevertCancelButton
            }}
            confirmLoading={applyReverting}
            onOk={() => void handleApplyRevertConfirm()}
            onCancel={() => setApplyRevertConfirm(null)}
            data-testid={workbenchSelectors.applyRevertConfirmModal}
          >
            <p>{applyRevertConfirm?.content}</p>
          </Modal>
          <ImageLightbox image={previewImage} onClose={() => setPreviewImage(null)} />
          <NativeConfirmDialog
            open={Boolean(clearConfirmPartner)}
            title={t(($) => $.workbench.clearMessageHistory2)}
            message={t(($) => $.workbench.clearAllConversationMessagesAndTemporaryCacheFor, {
              value1: clearConfirmPartner?.name || t(($) => $.common.partner)
            })}
            checkbox={{
              label: t(($) => $.workbench.alsoDeleteFileChangeHistory),
              help: t(($) => $.workbench.aiEditedSourceFilesAreBackedUpDeletingThis)
            }}
            confirmText={t(($) => $.workbench.clear)}
            danger
            onConfirm={confirmClearPartnerContext}
            onCancel={() => setClearConfirmPartner(null)}
            onError={emitErrorMessage}
          />
          <NativeConfirmDialog
            open={Boolean(deleteConfirmPartner)}
            title={t(($) => $.workbench.deleteThisPartner)}
            message={t(($) => $.workbench.thisDeletesThePartnerSMessagesMemoryAndRecovery)}
            detail={
              deleteConfirmPartner
                ? deleteConfirmPartner.name || t(($) => $.workbench.unnamedPartner)
                : undefined
            }
            confirmText={t(($) => $.common.delete)}
            cancelText={t(($) => $.common.cancel)}
            danger
            onConfirm={confirmDeletePartner}
            onCancel={() => {
              if (deleteConfirmPartner && deletingPartnerIds.has(deleteConfirmPartner.id)) return
              setDeleteConfirmPartner(null)
            }}
            onError={emitErrorMessage}
          />
          <ConfigurationDrawer
            open={createPartnerOpen}
            title={
              editingPartnerId
                ? t(($) => $.workbench.editPartner)
                : t(($) => $.workbench.createPartner)
            }
            saveText={editingPartnerId ? t(($) => $.common.save) : t(($) => $.workbench.create)}
            busy={createPartnerSubmitting}
            disabled={
              partnerSkills.loading ||
              Boolean(partnerSkills.error) ||
              partnerMemoryConfig.loading ||
              Boolean(partnerMemoryConfig.error) ||
              !createPartnerName.trim()
            }
            dirty={
              partnerMemoryConfig.dirty ||
              partnerSkills.dirty ||
              JSON.stringify([createPartnerName, createPartnerShape, createPartnerColor]) !==
                originalPartnerForm.current
            }
            onSave={() => void submitPartnerForm()}
            onClose={() => {
              setCreatePartnerOpen(false)
              setEditingPartnerId(null)
            }}
            testId={workbenchSelectors.createPartnerModal}
          >
            <div className="space-y-5">
              <label className="flex flex-col gap-1.5">
                <ConfigurationFieldLabel required>
                  {t(($) => $.workbench.name2)}
                </ConfigurationFieldLabel>
                <Input
                  className="nc-document-title"
                  aria-label={t(($) => $.workbench.name2)}
                  value={createPartnerName}
                  onChange={(event) => setCreatePartnerName(event.target.value)}
                  placeholder={t(($) => $.workbench.giveThisPartnerAName)}
                  maxLength={40}
                  onPressEnter={() => void submitPartnerForm()}
                  data-testid={workbenchSelectors.createPartnerNameInput}
                />
              </label>
              <div className="flex items-center gap-3">
                <PartnerAvatar
                  shape={createPartnerShape}
                  color={createPartnerColor}
                  size={48}
                  title={createPartnerName || t(($) => $.workbench.partnerPreview)}
                  animationSeed={`preview-${createPartnerShape}-${createPartnerColor}`}
                  animated
                />
                <div className="text-[13px] text-[var(--notion-text-soft)]">
                  {t(($) => $.workbench.avatarPreview)}
                </div>
              </div>
              <div>
                <div className="mb-1.5">
                  <ConfigurationFieldLabel>{t(($) => $.workbench.shape)}</ConfigurationFieldLabel>
                </div>
                <div className="flex flex-wrap gap-2">
                  {PARTNER_AVATAR_SHAPES.map((shape) => (
                    <button
                      key={shape}
                      type="button"
                      className={`overflow-visible rounded-full p-0.5 ${
                        createPartnerShape === shape ? 'ring-2 ring-[var(--notion-accent)]' : ''
                      }`}
                      onClick={() => setCreatePartnerShape(shape)}
                      aria-label={shape}
                    >
                      <PartnerAvatar
                        shape={shape}
                        color={createPartnerColor}
                        size={28}
                        animationSeed={`picker-${shape}`}
                        animated
                      />
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-1.5">
                  <ConfigurationFieldLabel>{t(($) => $.workbench.color)}</ConfigurationFieldLabel>
                </div>
                <div className="flex flex-wrap gap-2">
                  {PARTNER_AVATAR_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`h-6 w-6 rounded-full ${
                        createPartnerColor === color
                          ? 'ring-2 ring-[var(--notion-accent)] ring-offset-2'
                          : ''
                      }`}
                      style={{ backgroundColor: PARTNER_AVATAR_COLOR_HEX[color] }}
                      onClick={() => setCreatePartnerColor(color)}
                      aria-label={color}
                    />
                  ))}
                </div>
              </div>
              <PartnerMemoryConfig draft={partnerMemoryConfig} disabled={createPartnerSubmitting} />
              <PartnerSkillPicker draft={partnerSkills} disabled={createPartnerSubmitting} />
            </div>
          </ConfigurationDrawer>
          <FullAccessConfirmModal
            open={fullAccessConfirmOpen}
            onConfirm={handleConfirmFullAccess}
            onCancel={handleCancelFullAccess}
          />
        </NativeOverlay>
      </div>
    </div>
  )
  return (
    <DocumentSelectionContext.Provider value={selectionState}>
      <VideoFeedbackContext.Provider value={videoState}>
        <AudioPanelContext.Provider value={audioPanelActions}>
          <QuoteNavigation
            partnerId={currentPartnerId}
            oldest={currentMessages[0]?.id}
            loadEarlier={hasMoreMessagesBefore && !loadingOlderMessages && !switchingPartnerId ? loadOlderMessages : undefined}
            pauseFollow={pauseFollowForSearch}
          >
            {workbench}
          </QuoteNavigation>
        </AudioPanelContext.Provider>
      </VideoFeedbackContext.Provider>
    </DocumentSelectionContext.Provider>
  )
}

export default ChatPage
