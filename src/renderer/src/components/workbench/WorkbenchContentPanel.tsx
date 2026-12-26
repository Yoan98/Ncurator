import { PiFolderOpen } from 'react-icons/pi'
import type { ReviewFileVersion, ReviewLocation } from '../../../../shared/fileReview'
import { t, getManualUrl } from '../../i18n'
import { BsFolder, BsFolder2Open } from 'react-icons/bs'
import React, { useEffect, useMemo, useState } from 'react'
import { Empty, Spin, Tooltip, message } from 'antd'
import { LuChevronDown, LuUndo2 } from 'react-icons/lu'
import {
  HiArrowLeft,
  HiArrowTopRightOnSquare,
  HiArrowsRightLeft,
  HiDocumentText,
  HiOutlineQuestionMarkCircle
} from 'react-icons/hi2'
import type {
  AiFileChangeRecord,
  BrowserTabState,
  OpenWithApplication,
  WorkspaceListItem,
  WorkspaceSource,
  WorkspaceTreeEntry
} from '../../../../shared/types'
import { FileRenderViewer } from '../fileRenders'
import type { FileRenderDocument } from '../fileRenders'
import { classifyEditableTextKind, type EditableTextKind } from '../fileRenders/editableTextKind'
import { resolveRegisteredPreviewType } from '../fileRenders/capabilities'
import WorkbenchBrowserPanel from './WorkbenchBrowserPanel'
import type {
  WorkbenchContentPanelState,
  WorkbenchResourceTab,
  WorkbenchReviewOpenRequest,
  WorkspaceLoadState
} from './types'
import { workbenchSelectors } from '../../testing/selectors'
import ChangeCountBadges from './ChangeCountBadges'
import FileOpenWithMenu from './FileOpenWithMenu'
import WorkspacePathLabel from './WorkspacePathLabel'
import PreviewModeSwitch from './PreviewModeSwitch'
import './document-toolbar.css'
const TextFileDiffViewer = React.lazy(() =>
  import('./TextFileDiffViewer').then((m) => ({ default: m.TextFileDiffViewer }))
)
import { PdfDiffViewer } from './PdfDiffViewer'
import type { PdfBox } from '../../../../shared/pdfReview'
import { OfficeFileReview } from './OfficeReviewNavigation'
import { openWithExtension } from '../../../../shared/fileReview'
import { flushReferencedTextFiles } from '../fileRenders/pendingTextSaves'
import WorkbenchNewTab from './WorkbenchNewTab'
import WorkbenchTabBar from './WorkbenchTabBar'
import { resolveBackgroundTabs } from './backgroundTaskTabs'
import { BackgroundTaskPanel, type BackgroundPreviewProps } from './BackgroundTaskPanel'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'
import WorkspaceFileExplorer, { type WorkspaceFileExplorerMode } from './WorkspaceFileExplorer'
import WorkspaceFilesEmptyState from './WorkspaceFilesEmptyState'
import { findLatestFileChangeForPath } from './fileChangeGroups'
import { shouldShowWpsOpenWithHint, WPS_OPEN_WITH_HINT } from './wpsOpenWithHint'

type WorkbenchContentPanelProps = {
  state: WorkbenchContentPanelState
  tabs: WorkbenchResourceTab[]
  activeTabId: string | null
  backgroundTasks?: BackgroundTask[]
  activeApplyRecord: AiFileChangeRecord | null
  reviewOpenRequest: WorkbenchReviewOpenRequest | null
  applyLoading: boolean
  applyReverting: boolean
  workspaces: WorkspaceListItem[]
  workspaceLoadState: WorkspaceLoadState
  onOpenWorkspaceSettings: () => void
  onReloadWorkspaces: () => void
  fileChangeRecords: AiFileChangeRecord[]
  partnerFileChangeRecords: AiFileChangeRecord[]
  onRevertApply: () => void
  onBackToPanelState: (state: WorkbenchContentPanelState) => void
  isAiRunActive: boolean
  onSuccessMessage: (content: string) => void
  onInfoMessage: (content: string) => void
  onRevealPath: (filePath: string) => Promise<void>
  onActivateTab: (tabId: string) => void
  onCloseTabs: (tabs: WorkbenchResourceTab[]) => void
  onOpenReference: BackgroundPreviewProps['onOpenReference']
  onPreviewImage: BackgroundPreviewProps['onPreviewImage']
  ownerId: string
  onAddTab: () => void
  onAddFileTab: () => void
  sideChat?: React.ReactNode
  onAddChatTab: () => void
  onAddBrowserTab: (url?: string) => void
  onSelectFile: (path: string, name: string) => void
  onCollapse: () => void
  onBrowserStateChange: (state: BrowserTabState) => void
  onOpenWorkspaceFile: (filePath: string, fileName: string) => void
  onWorkspaceFileRenamed: (oldPath: string, entry: WorkspaceTreeEntry) => void
  onOpenWorkspaceChange: (changeId: string) => void
  browserPresentationEnabled: boolean
  browserTransitionImage?: { tabId: string; dataUrl: string } | null
}

type DocumentDisplayMode = 'preview' | 'review'
type DocumentDisplayState = { mode: DocumentDisplayMode; status: AiFileChangeRecord['status'] }

const getDefaultDocumentDisplayMode = (
  status: AiFileChangeRecord['status'] | null | undefined
): DocumentDisplayMode => (status === 'reverted' ? 'preview' : 'review')

const canSwitchDocumentDisplayMode = (record: AiFileChangeRecord | null): boolean =>
  Boolean(
    record &&
    record.operation !== 'renamed' &&
    record.operation !== 'deleted' &&
    (record.capability === 'docx' ||
      record.capability === 'pdf' ||
      record.capability === 'ppt' ||
      record.capability === 'excel' ||
      record.capability === 'text_file') &&
    record.previewPath &&
    (record.afterSnapshotPath || record.path)
  )

const getApplyDocumentPath = (
  record: AiFileChangeRecord,
  displayMode: DocumentDisplayMode
): string => {
  if (displayMode === 'preview') return record.path
  return record.previewPath || ''
}

const getPathFileName = (value?: string): string => {
  const normalized = (value || '').replace(/\\/g, '/').replace(/\/+$/g, '')
  return normalized.split('/').filter(Boolean).pop() || normalized
}

const FileChangeNotice: React.FC<{ record: AiFileChangeRecord }> = ({ record }) => {
  let title: string = t(($) => $.workbench.fileModified)
  let description: string = t(($) => $.workbench.inAppReviewIsNotSupportedForThisFile)

  if (record.status === 'reverted') {
    title = t(($) => $.workbench.thisChangeWasReverted)
    description = t(($) => $.workbench.theFileHasBeenRestoredToItsStateBefore)
  } else if (record.operation === 'renamed') {
    title = t(($) => $.workbench.theFileWasRenamed)
    description = t(($) => $.workbench.theFileContentsDidNotChange)
  } else if (record.operation === 'deleted') {
    title = t(($) => $.workbench.thisFileWasDeleted)
    description = t(($) => $.workbench.revertThisChangeToRestoreTheFile)
  }

  return (
    <div
      className="flex h-full items-center justify-center px-8 text-center"
      data-testid={workbenchSelectors.applyChangeNotice}
    >
      <div className="max-w-[460px]">
        <HiDocumentText className="mx-auto h-10 w-10 text-[var(--notion-text-faint)]" />
        <div className="mt-4 text-[15px] font-semibold text-[var(--notion-text)]">{title}</div>
        {record.operation === 'renamed' && record.status !== 'reverted' ? (
          <div className="mt-4 grid grid-cols-[minmax(0,1fr)_20px_minmax(0,1fr)] items-center gap-2 text-left text-[13px]">
            <div className="min-w-0 rounded-[6px] bg-[var(--notion-surface)] px-3 py-2">
              <div className="text-[11px] text-[var(--notion-text-faint)]">
                {t(($) => $.workbench.originalFileName)}
              </div>
              <div
                className="mt-0.5 truncate text-[var(--notion-text-soft)]"
                title={record.beforePath}
              >
                {getPathFileName(record.beforePath)}
              </div>
            </div>
            <HiArrowsRightLeft className="h-4 w-4 text-[var(--notion-text-faint)]" />
            <div className="min-w-0 rounded-[6px] bg-[var(--notion-surface)] px-3 py-2">
              <div className="text-[11px] text-[var(--notion-text-faint)]">
                {t(($) => $.workbench.currentFileName)}
              </div>
              <div className="mt-0.5 truncate text-[var(--notion-text)]" title={record.afterPath}>
                {getPathFileName(record.afterPath || record.path)}
              </div>
            </div>
          </div>
        ) : null}
        <div className="mt-2 text-[13px] leading-6 text-[var(--notion-text-soft)]">
          {description}
        </div>
      </div>
    </div>
  )
}

const WorkbenchEmptyPanel: React.FC = () => (
  <div className="flex h-full items-center justify-center px-5 py-4">
    <div className="flex h-full w-full items-center justify-center rounded-[8px] border border-dashed border-[var(--notion-line)] bg-[var(--notion-page)]">
      <div className="text-center">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <span className="text-[12px] text-[var(--notion-text-faint)]">
              {t(($) => $.workbench.nothingOpenYet)}
            </span>
          }
        />
      </div>
    </div>
  </div>
)

const getParentPath = (filePath: string): string => {
  const normalized = filePath.replace(/[/\\]+$/, '')
  const separatorIndex = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  return separatorIndex > 0 ? normalized.slice(0, separatorIndex) : filePath
}

type WorkbenchDocumentPreviewPanelProps = {
  filePath: string
  reviewVersion?: ReviewFileVersion
  documents: FileRenderDocument[]
  content?:
    | React.ReactNode
    | ((summary: React.ReactNode, revert: React.ReactNode) => React.ReactNode)
  mode: 'preview' | 'edit'
  status?: AiFileChangeRecord['status']
  operation?: AiFileChangeRecord['operation']
  insertCount?: number
  deleteCount?: number
  testId?: string
  loading?: boolean
  reverting?: boolean
  canRevert?: boolean
  canOpen?: boolean
  errorMessage?: string | null
  emptyText?: string
  workspaces: WorkspaceSource[]
  backTarget?: WorkbenchContentPanelState
  onBackToPanelState: (state: WorkbenchContentPanelState) => void
  onRevealPath: (filePath: string) => Promise<void>
  onRevert?: () => void
  explorerOpen?: boolean
  onToggleExplorer?: () => void
  displayMode?: DocumentDisplayMode
  onSwitchDisplayMode?: () => void
  showStaleExternalApplicationHint?: boolean
  onInfoMessage: (content: string) => void
}

const WorkbenchDocumentPreviewPanelBase: React.FC<WorkbenchDocumentPreviewPanelProps> = ({
  filePath,
  reviewVersion,
  documents,
  content,
  mode,
  status,
  operation,
  insertCount = 0,
  deleteCount = 0,
  testId,
  loading = false,
  reverting = false,
  canRevert = false,
  canOpen = true,
  errorMessage,
  emptyText,
  workspaces,
  backTarget,
  onBackToPanelState,
  onRevealPath,
  onRevert,
  explorerOpen = false,
  onToggleExplorer,
  displayMode = 'preview',
  onSwitchDisplayMode,
  showStaleExternalApplicationHint = false,
  onInfoMessage
}) => {
  const [previewActions, setPreviewActions] = useState<HTMLDivElement | null>(null)
  const [openWithApplications, setOpenWithApplications] = useState<OpenWithApplication[]>([])
  const [preferredApplicationId, setPreferredApplicationId] = useState<string | undefined>()
  const [openWithLoading, setOpenWithLoading] = useState(false)
  const [openWithError, setOpenWithError] = useState<string | null>(null)
  const isDeletedCreatedFile = mode === 'edit' && status === 'reverted' && operation === 'created'
  // Remote media (video or audio over HTTPS) opens externally; nothing lives on disk to reveal.
  const isRemoteMedia = /^https:\/\//iu.test(filePath)
  const revealPath = isDeletedCreatedFile ? getParentPath(filePath) : filePath
  const defaultApplication = openWithApplications.find((application) => application.isDefault)
  const openWithLabel = defaultApplication?.name || t(($) => $.workbench.openWithSystemDefault)
  const openTitle = isDeletedCreatedFile
    ? t(($) => $.workbench.theFileWasDeletedAndCannotBeOpened)
    : defaultApplication?.name
      ? t(($) => $.workbench.openWithApplication, { name: defaultApplication.name })
      : openWithLabel
  const folderTitle = explorerOpen
    ? t(($) => $.workbench.collapseFileList)
    : t(($) => $.workbench.expandFileList)
  const revertTitle =
    status === 'reverted'
      ? isDeletedCreatedFile
        ? t(($) => $.workbench.revertedFileDeleted)
        : t(($) => $.workbench.alreadyReverted)
      : t(($) => $.workbench.revertThisChange)
  const statusBadgeLabel =
    status === 'reverted'
      ? operation === 'created'
        ? t(($) => $.common.deleted)
        : t(($) => $.workbench.reverted)
      : null
  const showReviewActions = mode === 'edit' && (!onSwitchDisplayMode || displayMode === 'review')
  const showWpsOpenWithHint = shouldShowWpsOpenWithHint(filePath, openWithApplications)
  const showExternalApplicationHint = (): void => {
    if (showStaleExternalApplicationHint) {
      onInfoMessage(t(($) => $.workbench.ifAnotherApplicationStillShowsOldContentCloseAnd))
    }
  }

  const loadOpenWithApplications = async (): Promise<void> => {
    if (
      !canOpen ||
      isDeletedCreatedFile ||
      isRemoteMedia ||
      typeof window.api.listOpenWithApplications !== 'function'
    ) {
      return
    }
    setOpenWithLoading(true)
    setOpenWithError(null)
    try {
      const response = await window.api.listOpenWithApplications({ filePath })
      if (!response.success) {
        setOpenWithApplications([])
        // Keep the raw shell error out of the menu; the user only needs to know
        // the list is unavailable and can still open through the system default.
        setOpenWithError(t(($) => $.workbench.couldNotLoadAvailableApplications))
        return
      }
      setOpenWithApplications(response.applications)
      setPreferredApplicationId(response.preferredApplicationId)
      if (response.preferenceReset)
        message.info(t(($) => $.workbench.thePreviousDefaultAppIsUnavailableUsingTheSystem))
    } catch {
      setOpenWithApplications([])
      setOpenWithError(t(($) => $.workbench.couldNotLoadAvailableApplications))
    } finally {
      setOpenWithLoading(false)
    }
  }

  useEffect(() => {
    setOpenWithApplications([])
    setOpenWithError(null)
    if (canOpen && !isDeletedCreatedFile) void loadOpenWithApplications()
    // The file path is the native association query key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, canOpen, isDeletedCreatedFile])

  useEffect(() => {
    const refresh = () => {
      void loadOpenWithApplications()
    }
    const unsubscribe = window.api.onOpenWithPreferenceChanged((extension) => {
      if (extension === openWithExtension(filePath)) refresh()
    })
    window.addEventListener('focus', refresh)
    return () => {
      unsubscribe()
      window.removeEventListener('focus', refresh)
    }
    // The native association query is keyed by the active path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, canOpen, isDeletedCreatedFile])
  const setPreferred = async (applicationId: string | null): Promise<boolean> => {
    try {
      const result = await window.api.setPreferredOpenApplication({ filePath, applicationId })
      if (!result.success) throw new Error(result.error)
      setOpenWithApplications(result.applications)
      setPreferredApplicationId(result.preferredApplicationId)
      const name = result.applications.find((item) => item.id === applicationId)?.name
      message.success(
        name
          ? t(($) => $.workbench.isNowTheDefaultAppFor, {
              value1: name,
              value2: openWithExtension(filePath)
            })
          : t(($) => $.workbench.restoredTheSystemDefault)
      )
      return true
    } catch {
      message.error(t(($) => $.workbench.couldNotSetDefaultApplication))
      return false
    }
  }

  const openWithApplication = async (application?: OpenWithApplication): Promise<void> => {
    try {
      if (isRemoteMedia) {
        const response = await window.api.openExternal(filePath)
        if (!response.success)
          void message.error(response.error || t(($) => $.workbench.couldNotOpenTheApplication))
        return
      }
      await flushReferencedTextFiles([filePath])
      const response = await window.api.openFileWithApplication({
        filePath,
        applicationId: application?.id
      })
      if (!response.success) {
        // Surface a readable failure; raw PowerShell/COM text stays out of the UI.
        message.error(t(($) => $.workbench.couldNotOpenTheApplication))
        return
      }
      showExternalApplicationHint()
    } catch {
      message.error(t(($) => $.workbench.couldNotOpenTheApplication))
    }
  }

  const summary = showReviewActions ? (
    <>
      <ChangeCountBadges
        insertCount={insertCount}
        deleteCount={deleteCount}
        className="nc-document-counts"
      />
      {statusBadgeLabel ? (
        <span className="nc-document-status inline-flex h-5 items-center rounded-[4px] bg-[var(--notion-surface)] px-1.5 text-[11px] font-medium text-[var(--notion-text-soft)]">
          {statusBadgeLabel}
        </span>
      ) : null}
    </>
  ) : null
  const revert = showReviewActions ? (
    <Tooltip title={revertTitle}>
      <button
        type="button"
        aria-label={t(($) => $.workbench.revertThisChange)}
        className="nc-review-revert"
        aria-busy={reverting}
        disabled={!canRevert || reverting}
        data-testid={workbenchSelectors.applyRevertButton}
        onClick={onRevert}
      >
        {reverting ? <Spin size="small" /> : <LuUndo2 className="h-4 w-4" />}
        <span>{t(($) => $.workbench.revert)}</span>
      </button>
    </Tooltip>
  ) : null

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-testid={testId}
      data-file-change-status={mode === 'edit' ? status : undefined}
    >
      <div className="nc-document-toolbar" data-testid={workbenchSelectors.documentToolbar}>
        {backTarget ? (
          <Tooltip title={t(($) => $.workbench.back2)}>
            <button
              type="button"
              aria-label={t(($) => $.workbench.back2)}
              className="nc-icon-button nc-document-back"
              onClick={() => onBackToPanelState(backTarget)}
            >
              <HiArrowLeft className="h-4 w-4" />
            </button>
          </Tooltip>
        ) : null}
        <WorkspacePathLabel filePath={filePath} workspaces={workspaces} toolbar />
        {mode === 'edit' && onSwitchDisplayMode && (
          <PreviewModeSwitch
            mode="review"
            active={displayMode === 'review'}
            onSwitch={onSwitchDisplayMode}
          />
        )}
        <div ref={setPreviewActions} className="flex empty:hidden" />
        {showWpsOpenWithHint ? (
          <Tooltip title={WPS_OPEN_WITH_HINT} placement="bottom">
            <button
              type="button"
              className="nc-icon-button"
              onClick={() => {
                void window.api.openExternal(getManualUrl('#wps-integration'))
              }}
              aria-label={WPS_OPEN_WITH_HINT}
              data-testid={workbenchSelectors.wpsOpenWithHint}
            >
              <HiOutlineQuestionMarkCircle className="h-4 w-4" />
            </button>
          </Tooltip>
        ) : null}
        <div className="nc-open-menu" data-testid={workbenchSelectors.openWithMenu}>
          <Tooltip title={openTitle} trigger={['hover', 'focus']}>
            <button
              type="button"
              aria-label={openTitle}
              data-testid={workbenchSelectors.openWithButton}
              disabled={!canOpen || isDeletedCreatedFile}
              onClick={() => void openWithApplication()}
            >
              {defaultApplication?.iconDataUrl ? (
                <img
                  src={defaultApplication.iconDataUrl}
                  alt=""
                  className="h-4 w-4 object-contain"
                />
              ) : (
                <HiArrowTopRightOnSquare className="h-4 w-4" />
              )}
              <span className="nc-open-label">{t(($) => $.common.open)}</span>
            </button>
          </Tooltip>
          <FileOpenWithMenu
            key={filePath}
            applications={openWithApplications}
            preferredApplicationId={preferredApplicationId}
            loading={openWithLoading}
            error={openWithError}
            onLoad={() => {
              void loadOpenWithApplications()
            }}
            onOpen={(application) => {
              void openWithApplication(application)
            }}
            onOpenSystemDefault={() => {
              void openWithApplication()
            }}
            onSetPreferred={setPreferred}
            onReveal={() => {
              void onRevealPath(revealPath)
            }}
          >
            <button
              type="button"
              aria-label={t(($) => $.workbench.chooseAnApplication)}
              aria-haspopup="menu"
              className="nc-open-choices"
              data-testid={workbenchSelectors.applyOpenSystemButton}
              disabled={isRemoteMedia}
            >
              <LuChevronDown className="h-3.5 w-3.5" />
            </button>
          </FileOpenWithMenu>
        </div>
        {onToggleExplorer ? (
          <Tooltip title={folderTitle}>
            <button
              type="button"
              aria-label={folderTitle}
              aria-pressed={explorerOpen}
              className="nc-icon-button"
              data-testid={workbenchSelectors.workspaceExplorerToggle}
              data-icon="folder"
              onClick={onToggleExplorer}
            >
              {explorerOpen ? (
                <BsFolder2Open aria-hidden className="size-[16px]" />
              ) : (
                <BsFolder aria-hidden className="size-[16px]" />
              )}
            </button>
          </Tooltip>
        ) : null}
      </div>
      {showReviewActions && typeof content !== 'function' && (
        <div className="nc-review-toolbar flex shrink-0 items-center gap-2 border-b border-[var(--notion-line)] px-3 text-xs text-[var(--notion-text-soft)]">
          {summary}
          <div className="ml-auto">{revert}</div>
        </div>
      )}
      {reviewVersion && reviewVersion !== 'same' && (
        <div role="status" className="shrink-0 bg-[var(--notion-surface)] px-4 py-1.5 text-xs text-[var(--notion-text-soft)]">
          {reviewVersion === 'changed'
            ? t(($) => $.workbench.reviewFileChanged)
            : reviewVersion === 'missing'
              ? t(($) => $.workbench.reviewFileMissing)
              : t(($) => $.workbench.reviewFileUnknown)}
        </div>
      )}
      {errorMessage ? (
        <div className="shrink-0 border-b border-[var(--notion-red)] bg-[var(--notion-page)] px-4 py-2.5 text-xs text-[var(--notion-red)]">
          {errorMessage}
        </div>
      ) : null}
      <div
        className="min-h-0 flex-1 bg-[var(--notion-page)]"
        data-find-file
        data-testid={workbenchSelectors.documentView}
      >
        {isDeletedCreatedFile && !content ? (
          <div className="flex h-full items-center justify-center">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <span className="text-[var(--notion-text-soft)]">
                  {t(($) => $.workbench.thisFileWasDeletedWhenTheChangeWasReverted)}
                </span>
              }
            />
          </div>
        ) : loading ? (
          <div className="flex h-full items-center justify-center">
            <Spin />
          </div>
        ) : typeof content === 'function' ? (
          content(summary, revert)
        ) : content ? (
          content
        ) : (
          <FileRenderViewer
            documents={documents}
            framed={false}
            emptyText={emptyText}
            actionsContainer={previewActions}
          />
        )}
      </div>
    </div>
  )
}

const arePreviewPanelPropsEqual = (
  previous: WorkbenchDocumentPreviewPanelProps,
  next: WorkbenchDocumentPreviewPanelProps
): boolean =>
  previous.filePath === next.filePath &&
  previous.reviewVersion === next.reviewVersion &&
  previous.documents === next.documents &&
  previous.content === next.content &&
  previous.mode === next.mode &&
  previous.status === next.status &&
  previous.operation === next.operation &&
  previous.insertCount === next.insertCount &&
  previous.deleteCount === next.deleteCount &&
  previous.testId === next.testId &&
  previous.loading === next.loading &&
  previous.reverting === next.reverting &&
  previous.canRevert === next.canRevert &&
  previous.canOpen === next.canOpen &&
  previous.errorMessage === next.errorMessage &&
  previous.emptyText === next.emptyText &&
  previous.workspaces === next.workspaces &&
  previous.backTarget === next.backTarget &&
  previous.displayMode === next.displayMode &&
  previous.onSwitchDisplayMode === next.onSwitchDisplayMode &&
  previous.explorerOpen === next.explorerOpen

const WorkbenchDocumentPreviewPanel = React.memo(
  WorkbenchDocumentPreviewPanelBase,
  arePreviewPanelPropsEqual
)

const WorkbenchContentPanelBase: React.FC<WorkbenchContentPanelProps> = ({
  state,
  tabs,
  activeTabId,
  backgroundTasks,
  activeApplyRecord,
  reviewOpenRequest,
  applyLoading,
  applyReverting,
  workspaces,
  workspaceLoadState,
  onOpenWorkspaceSettings,
  onReloadWorkspaces,
  fileChangeRecords,
  partnerFileChangeRecords,
  onRevertApply,
  onBackToPanelState,
  onRevealPath,
  onActivateTab,
  onCloseTabs,
  onOpenReference,
  onPreviewImage,
  ownerId,
  onAddTab,
  onSelectFile,
  onAddFileTab,
  onAddChatTab,
  sideChat,
  onAddBrowserTab,
  onCollapse,
  onBrowserStateChange,
  onOpenWorkspaceFile,
  onWorkspaceFileRenamed,
  onOpenWorkspaceChange,
  isAiRunActive,
  onSuccessMessage,
  onInfoMessage,
  browserPresentationEnabled,
  browserTransitionImage
}) => {
  const [explorerOpen, setExplorerOpen] = useState(state.kind === 'file_launcher')
  const [explorerMode, setExplorerMode] = useState<WorkspaceFileExplorerMode>(
    state.kind === 'apply_workspace' ? 'changed' : 'all'
  )
  const [explorerReloadToken, setExplorerReloadToken] = useState(0)
  const [documentDisplayModes, setDocumentDisplayModes] = useState<
    Record<string, DocumentDisplayState>
  >({})
  const handledReviewOpen = React.useRef<WorkbenchReviewOpenRequest | null>(null)
  const savedMode = activeApplyRecord ? documentDisplayModes[activeApplyRecord.id] : undefined
  const documentDisplayMode =
    savedMode && savedMode.status === activeApplyRecord?.status
      ? savedMode.mode
      : getDefaultDocumentDisplayMode(activeApplyRecord?.status)
  const setDocumentDisplayMode = React.useCallback(
    (mode: DocumentDisplayMode): void => {
      if (!activeApplyRecord) return
      setDocumentDisplayModes((current) => ({
        ...current,
        [activeApplyRecord.id]: { mode, status: activeApplyRecord.status }
      }))
    },
    [activeApplyRecord]
  )
  const [textReviewCounts, setTextReviewCounts] = useState<{
    id: string
    insertCount: number
    deleteCount: number
  } | null>(null)
  const activeReviewId = activeApplyRecord?.id
  const updateTextReviewCounts = React.useCallback(
    (counts: { insertCount: number; deleteCount: number }) => {
      if (activeReviewId) setTextReviewCounts({ id: activeReviewId, ...counts })
    },
    [activeReviewId]
  )
  const savingFilePath = state.kind === 'file_preview' ? state.file.path : activeApplyRecord?.path
  const afterSave = React.useCallback(
    (action: () => void, filePaths: string[] = []): void => {
      void flushReferencedTextFiles(savingFilePath ? [savingFilePath, ...filePaths] : filePaths)
        .then(action)
        .catch((reason) =>
          message.error(t(($) => $.workbench.couldNotSave2, { value1: String(reason) }))
        )
    },
    [savingFilePath]
  )

  const [pdfLocation, setPdfLocation] = useState<{
    recordId: string
    page: number
    box?: PdfBox
  }>()
  const locatePdfChange = React.useCallback(
    (page: number, box?: PdfBox) => {
      if (!activeReviewId) return
      afterSave(() => {
        setPdfLocation({ recordId: activeReviewId, page, box })
        setDocumentDisplayMode('preview')
      })
    },
    [activeReviewId, afterSave, setDocumentDisplayMode]
  )
  const [officeLocation, setOfficeLocation] = useState<{
    recordId: string
    id: number
    target: ReviewLocation
  }>()
  const locateOfficeChange = React.useCallback(
    (target: ReviewLocation) => {
      if (!activeReviewId) return
      afterSave(() => {
        setOfficeLocation({ recordId: activeReviewId, id: Date.now(), target })
        setDocumentDisplayMode('preview')
      })
    },
    [activeReviewId, afterSave, setDocumentDisplayMode]
  )
  const [previewRevision, setPreviewRevision] = useState(0)
  const [editableKind, setEditableKind] = useState<EditableTextKind>(null)
  const aiRunActiveRef = React.useRef(isAiRunActive)
  const previousAiRunActiveRef = React.useRef(isAiRunActive)
  const explorerNavigationRef = React.useRef(false)
  const previousExplorerOpenRef = React.useRef(explorerOpen)
  const suppressExternalNoticeUntilRef = React.useRef(isAiRunActive ? Number.POSITIVE_INFINITY : 0)
  const floatingExplorer = state.kind === 'file_preview' || state.kind === 'apply_workspace'
  const hasWorkspace = workspaces.length > 0
  const bumpExplorerReload = React.useCallback((): void => {
    setExplorerReloadToken((current) => current + 1)
  }, [])
  const activeEditableFile =
    state.kind === 'file_preview' && !state.file.isDirectory
      ? { path: state.file.path, fileName: state.file.fileName }
      : state.kind === 'apply_workspace' &&
          documentDisplayMode === 'preview' &&
          activeApplyRecord &&
          canSwitchDocumentDisplayMode(activeApplyRecord)
        ? { path: activeApplyRecord.path, fileName: activeApplyRecord.fileName }
        : null
  useEffect(() => {
    const path = activeEditableFile?.path
    const fileName = activeEditableFile?.fileName
    if (!path || !fileName) {
      setEditableKind(null)
      return
    }
    // 已知扩展名先同步标记，避免先只读预览再切编辑器造成空白闪一下
    const registered = resolveRegisteredPreviewType(fileName)
    if (registered === 'md') {
      setEditableKind('markdown')
      return
    }
    if (registered === 'txt') {
      setEditableKind('plain-text')
      return
    }
    if (registered || /^https:\/\//iu.test(path)) {
      setEditableKind(null)
      return
    }
    let cancelled = false
    void classifyEditableTextKind(path, fileName)
      .then((kind) => {
        if (!cancelled) setEditableKind(kind)
      })
      .catch(() => {
        if (!cancelled) setEditableKind(null)
      })
    return () => {
      cancelled = true
    }
  }, [activeEditableFile?.path, activeEditableFile?.fileName])
  const reviewedFile =
    state.kind === 'apply_workspace' && documentDisplayMode === 'review' &&
    activeApplyRecord?.status === 'applied' && activeApplyRecord.previewPath &&
    ['docx', 'ppt', 'excel', 'pdf'].includes(activeApplyRecord.capability)
      ? activeApplyRecord : null
  const [version, setVersion] = useState<{ id: string; value: ReviewFileVersion }>()
  const reviewId = reviewedFile?.id
  useEffect(() => {
    if (!reviewId) {
      setVersion(undefined)
      return
    }
    let cancelled = false
    void window.api.getFileReviewVersion({changeRecordId: reviewId})
      .catch(() => 'unknown' as const)
      .then((value) => {
        if (!cancelled) setVersion({ id: reviewId, value })
      })
    return () => { cancelled = true }
  }, [reviewId, previewRevision])
  // In review mode only the version notice follows the live file. The review
  // itself keeps its saved snapshot, scroll position and navigation targets.
  const previewWatchPath = reviewedFile?.afterPath || reviewedFile?.path || (
    activeEditableFile &&
    editableKind === null &&
    !/\.(docx|xlsx)$/i.test(activeEditableFile.path) &&
    !/^https:\/\//iu.test(activeEditableFile.path)
      ? activeEditableFile.path
      : null)
  useEffect(() => {
    if (state.kind === 'file_launcher') {
      setExplorerOpen(true)
      setExplorerMode('all')
      bumpExplorerReload()
    }
    if (state.kind === 'apply_workspace') {
      if (!explorerNavigationRef.current) setExplorerOpen(false)
      setExplorerMode('changed')
    }
    explorerNavigationRef.current = false
  }, [bumpExplorerReload, state.kind])
  useEffect(() => {
    if (explorerOpen && !previousExplorerOpenRef.current) {
      bumpExplorerReload()
    }
    previousExplorerOpenRef.current = explorerOpen
  }, [bumpExplorerReload, explorerOpen])
  React.useLayoutEffect(() => {
    if (
      !reviewOpenRequest ||
      handledReviewOpen.current === reviewOpenRequest ||
      state.kind !== 'apply_workspace' ||
      state.applyId !== reviewOpenRequest.changeId ||
      activeApplyRecord?.id !== reviewOpenRequest.changeId
    )
      return
    handledReviewOpen.current = reviewOpenRequest
    const { id, status } = activeApplyRecord
    const mode = getDefaultDocumentDisplayMode(status)
    setDocumentDisplayModes((current) =>
      current[id]?.mode === mode && current[id]?.status === status
        ? current
        : { ...current, [id]: { mode, status } }
    )
  }, [reviewOpenRequest, state, activeApplyRecord])
  useEffect(() => {
    const openRecords = new Set(
      tabs.flatMap((tab) => (tab.state.kind === 'apply_workspace' ? [tab.state.applyId] : []))
    )
    setDocumentDisplayModes((current) => {
      const entries = Object.entries(current).filter(([id]) => openRecords.has(id))
      return entries.length === Object.keys(current).length ? current : Object.fromEntries(entries)
    })
  }, [tabs])
  useEffect(() => {
    aiRunActiveRef.current = isAiRunActive
    if (isAiRunActive) {
      suppressExternalNoticeUntilRef.current = Number.POSITIVE_INFINITY
    } else if (previousAiRunActiveRef.current) {
      suppressExternalNoticeUntilRef.current = Date.now() + 1_500
      if (explorerOpen) bumpExplorerReload()
    }
    previousAiRunActiveRef.current = isAiRunActive
  }, [bumpExplorerReload, explorerOpen, isAiRunActive])
  useEffect(() => {
    if (!previewWatchPath) return () => undefined
    let disposed = false
    let watchId: string | null = null

    const refreshPreview = (): void => {
      if (disposed) return
      setPreviewRevision((current) => current + 1)
      if (reviewId) return
      const noticeSuppressed =
        aiRunActiveRef.current || Date.now() <= suppressExternalNoticeUntilRef.current
      if (!noticeSuppressed) {
        void window.api.fileExists(previewWatchPath).then((exists) => {
          if (exists && !disposed)
            onSuccessMessage(
              t(($) => $.workbench.externalFileChangesDetectedTheFileWasRefreshedAutomatically)
            )
        })
      }
    }

    const unsubscribe = window.api.onFileWatchChange((event) => {
      if (event.watchId === watchId) refreshPreview()
    })
    const startWatch = async (): Promise<void> => {
      const response = await window.api.fileWatchStart({ filePath: previewWatchPath })
      if (!response.success || !response.watchId) return
      if (disposed) {
        await window.api.fileWatchStop({ watchId: response.watchId }).catch(() => undefined)
        return
      }
      watchId = response.watchId
    }
    const checkOnFocus = (): void => {
      if (reviewId && !watchId) return refreshPreview()
      if (!watchId) return
      void window.api.fileWatchCheck({ watchId }).then((response) => {
        if (response.success && response.changed) refreshPreview()
      })
    }

    void startWatch()
    window.addEventListener('focus', checkOnFocus)
    const checkOnVisibility = (): void => {
      if (!document.hidden) checkOnFocus()
    }
    document.addEventListener('visibilitychange', checkOnVisibility)
    return () => {
      disposed = true
      unsubscribe()
      window.removeEventListener('focus', checkOnFocus)
      document.removeEventListener('visibilitychange', checkOnVisibility)
      if (watchId) void window.api.fileWatchStop({ watchId }).catch(() => undefined)
    }
  }, [onSuccessMessage, previewWatchPath, reviewId])
  useEffect(() => {
    if (!explorerOpen || !floatingExplorer) return () => undefined
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) setExplorerOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [explorerOpen, floatingExplorer])
  const notifyExternalReload = React.useCallback(() => {
    if (!aiRunActiveRef.current && Date.now() > suppressExternalNoticeUntilRef.current) {
      onSuccessMessage(
        t(($) => $.workbench.externalFileChangesDetectedTheFileWasRefreshedAutomatically)
      )
    }
  }, [onSuccessMessage])
  const previewDocuments = useMemo<FileRenderDocument[]>(
    () =>
      state.kind === 'file_preview'
        ? [
            {
              filePath: state.file.path,
              fileName: state.file.fileName,
              contentRevision: previewRevision,
              editable: editableKind !== null || /\.(docx|xlsx)$/i.test(state.file.path),
              metadata: {
                viewKey: `${activeTabId}:preview`,
                pageNumber: state.file.pageNumber,
                onExternalReload: notifyExternalReload,
                allowDocumentSelection: true,
                docxOverview: 'references'
              }
            }
          ]
        : [],
    [previewRevision, state, editableKind, notifyExternalReload, activeTabId]
  )
  const previewChangeRecord = useMemo(() => {
    if (state.kind !== 'file_preview' || state.file.isDirectory) return null
    const record = findLatestFileChangeForPath(partnerFileChangeRecords, state.file.path)
    return canSwitchDocumentDisplayMode(record) ? record : null
  }, [partnerFileChangeRecords, state])
  const hasDedicatedPreview = Boolean(activeApplyRecord?.previewPath)
  const canSwitchDisplayMode = canSwitchDocumentDisplayMode(activeApplyRecord)
  const applyDocuments = useMemo<FileRenderDocument[]>(() => {
    if (!activeApplyRecord) return []
    if (!canSwitchDocumentDisplayMode(activeApplyRecord)) {
      if (
        activeApplyRecord.status !== 'applied' ||
        (activeApplyRecord.operation !== 'created' &&
          !['image', 'video'].includes(activeApplyRecord.capability))
      ) {
        return []
      }
      return [
        {
          filePath:
            activeApplyRecord.capability === 'image'
              ? activeApplyRecord.afterSnapshotPath || activeApplyRecord.path
              : activeApplyRecord.capability === 'video' || documentDisplayMode === 'preview'
                ? activeApplyRecord.path
                : activeApplyRecord.previewPath || '',
          fileName: activeApplyRecord.fileName
        }
      ]
    }
    const filePath = getApplyDocumentPath(activeApplyRecord, documentDisplayMode)
    if (!filePath) return []
    const editable =
      documentDisplayMode === 'preview' &&
      (editableKind !== null || ['docx', 'excel'].includes(activeApplyRecord.capability)) &&
      filePath === activeApplyRecord.path
    return [
      {
        filePath,
        fileName: activeApplyRecord.fileName,
        contentRevision: documentDisplayMode === 'preview' ? previewRevision : undefined,
        editable,
        metadata: {
          viewKey: `${activeTabId}:preview`,
          pdfLocation:
            documentDisplayMode === 'preview' && activeApplyRecord.status === 'applied' &&
            pdfLocation?.recordId === activeApplyRecord.id && activeApplyRecord.afterChecksum
              ? { ...pdfLocation, checksum: activeApplyRecord.afterChecksum }
              : undefined,
          location: officeLocation?.recordId === activeApplyRecord.id ? officeLocation : undefined,
          onExternalReload: notifyExternalReload,
          docxOverview: documentDisplayMode === 'preview' ? 'references' : 'changes',
          excelReview: activeApplyRecord.capability === 'excel' && documentDisplayMode === 'review',
          allowDocumentSelection:
            documentDisplayMode === 'preview' && filePath === activeApplyRecord.path
        }
      }
    ]
  }, [
    activeApplyRecord,
    documentDisplayMode,
    editableKind,
    previewRevision,
    notifyExternalReload,
    activeTabId,
    officeLocation,
    pdfLocation
  ])
  const applyContent = useMemo(
    () =>
      activeApplyRecord &&
      documentDisplayMode === 'review' &&
      !['image', 'video'].includes(activeApplyRecord.capability) &&
      !activeApplyRecord.previewPath ? (
        <div className="flex h-full items-center justify-center text-sm text-[var(--notion-red)]">
          {t(($) => $.workbench.reviewDataIsMissingOrUsesAnUnsupportedFormat)}
        </div>
      ) : activeApplyRecord &&
        ['docx', 'ppt', 'excel'].includes(activeApplyRecord.capability) &&
        documentDisplayMode === 'review' ? (
        <OfficeFileReview
          key={activeApplyRecord.id}
          record={activeApplyRecord}
          viewKey={`${activeTabId}:review:${activeApplyRecord.id}`}
          onInternalNavigate={locateOfficeChange}
        />
      ) : activeApplyRecord?.capability === 'pdf' &&
        documentDisplayMode === 'review' &&
        activeApplyRecord.previewPath?.endsWith('.json') ? (
        <PdfDiffViewer
          key={activeApplyRecord.id}
          record={activeApplyRecord}
          onNavigate={locatePdfChange}
        />
      ) : activeApplyRecord?.capability === 'text_file' && documentDisplayMode === 'review' ? (
        (summary: React.ReactNode, revert: React.ReactNode) => (
          <React.Suspense fallback={<Spin />}>
            <TextFileDiffViewer
              key={activeApplyRecord.id}
              record={activeApplyRecord}
              onCountsChange={updateTextReviewCounts}
              summary={summary}
              revert={revert}
            />
          </React.Suspense>
        )
      ) : undefined,
    [
      activeApplyRecord,
      documentDisplayMode,
      updateTextReviewCounts,
      activeTabId,
      locateOfficeChange,
      locatePdfChange
    ]
  )
  const applyEmptyText =
    activeApplyRecord?.operation === 'created'
      ? t(($) => $.workbench.thisFileWasCreatedInThisRunInApp)
      : hasDedicatedPreview
        ? t(($) => $.workbench.couldNotLoadReviewContentOpenTheFileIn)
        : t(($) => $.workbench.inAppPreviewIsCurrentlyUnavailableForThisFile)
  const fallbackChangeContent =
    activeApplyRecord &&
    (activeApplyRecord.operation === 'renamed' ||
      activeApplyRecord.operation === 'deleted' ||
      (!canSwitchDisplayMode &&
        !['image', 'video'].includes(activeApplyRecord.capability) &&
        (activeApplyRecord.status === 'reverted' || activeApplyRecord.operation !== 'created'))) ? (
      <FileChangeNotice record={activeApplyRecord} />
    ) : undefined
  const activePath =
    state.kind === 'file_preview'
      ? state.file.path
      : state.kind === 'apply_workspace'
        ? activeApplyRecord?.path
        : null
  const activePathRef = React.useRef(activePath)
  React.useLayoutEffect(() => {
    activePathRef.current = activePath
  }, [activePath])
  const openWorkspaceChangeFromExplorer = (change: AiFileChangeRecord): void => {
    explorerNavigationRef.current = state.kind !== 'apply_workspace'
    onOpenWorkspaceChange(change.id)
  }
  const handleExplorerFileChanged = (filePath: string): void => {
    if (
      filePath === activePathRef.current ||
      activePathRef.current?.replaceAll('\\', '/').startsWith(filePath.replaceAll('\\', '/') + '/')
    )
      setPreviewRevision((current) => current + 1)
  }
  const backgroundTabs = useMemo(() => resolveBackgroundTabs(tabs, backgroundTasks), [tabs, backgroundTasks])
  const backgroundTab = state.kind === 'background_task' ? backgroundTabs.get(state.taskId) : undefined

  return (
    <aside
      className="flex h-full min-h-0 flex-col border-l border-[var(--notion-line)] bg-[var(--notion-page)]"
      data-testid={workbenchSelectors.contentPanel}
    >
      <WorkbenchTabBar
        key={ownerId}
        tabs={tabs}
        activeTabId={activeTabId}
        backgroundTabs={backgroundTabs}
        onActivateTab={(id) => afterSave(() => onActivateTab(id))}
        onCloseTabs={(closing) => {
          const paths = closing.flatMap((tab) => (tab.filePath ? [tab.filePath] : []))
          afterSave(() => onCloseTabs(closing), paths)
        }}
        onAddTab={() => afterSave(onAddTab)}
        onCollapse={() => afterSave(onCollapse)}
      />
      <div className="nc-document-container min-h-0 flex-1 overflow-hidden">
        <div className="nc-document-region relative flex h-full min-h-0">
          <div className="min-w-0 flex-1 overflow-hidden">
            {state.kind === 'side_chat' && sideChat}
            {state.kind === 'empty' ? <WorkbenchEmptyPanel /> : null}
            {state.kind === 'new_tab' ? (
              <WorkbenchNewTab
                key={activeTabId}
                ownerId={ownerId}
                onFiles={onAddFileTab}
                onChat={onAddChatTab}
                onBrowser={onAddBrowserTab}
                onFile={onSelectFile}
              />
            ) : null}
            {backgroundTab ? (
              <BackgroundTaskPanel
                key={backgroundTab.task.id}
                task={backgroundTab.task}
                title={backgroundTab.title}
                onOpenFile={onOpenWorkspaceFile}
                onOpenReference={onOpenReference}
                onPreviewImage={onPreviewImage}
              />
            ) : null}
            {state.kind === 'file_launcher' ? (
              hasWorkspace ? (
                <div className="flex h-full items-center justify-center text-center">
                  <div>
                    <PiFolderOpen
                      aria-hidden
                      className="mx-auto size-8 text-[var(--notion-text-faint)]"
                    />
                    <div className="mt-2 text-[16px] font-medium text-[var(--notion-text)]">
                      {t(($) => $.workbench.openFile)}
                    </div>
                    <div className="mt-1.5 text-[12.5px] text-[var(--notion-text-soft)]">
                      {t(($) => $.workbench.chooseFromTheWorkspaceFileListOnTheRight)}
                    </div>
                  </div>
                </div>
              ) : (
                <WorkspaceFilesEmptyState
                  loadState={workspaceLoadState}
                  onOpenSettings={onOpenWorkspaceSettings}
                  onRetry={onReloadWorkspaces}
                />
              )
            ) : null}
            {state.kind === 'file_preview' ? (
              <WorkbenchDocumentPreviewPanel
                filePath={state.file.path}
                documents={previewDocuments}
                mode={previewChangeRecord ? 'edit' : 'preview'}
                status={previewChangeRecord?.status}
                displayMode="preview"
                onSwitchDisplayMode={
                  previewChangeRecord
                    ? () => onOpenWorkspaceChange(previewChangeRecord.id)
                    : undefined
                }
                canOpen={!state.file.isDirectory}
                workspaces={workspaces}
                backTarget={state.backTarget}
                onBackToPanelState={(next) => afterSave(() => onBackToPanelState(next))}
                onRevealPath={onRevealPath}
                onInfoMessage={onInfoMessage}
                explorerOpen={explorerOpen}
                onToggleExplorer={() => setExplorerOpen((current) => !current)}
              />
            ) : null}
            {state.kind === 'apply_workspace' ? (
              activeApplyRecord ? (
                <WorkbenchDocumentPreviewPanel
                  filePath={activeApplyRecord.path}
                  reviewVersion={reviewId && version?.id === reviewId ? version.value : undefined}
                  documents={applyDocuments}
                  content={fallbackChangeContent || applyContent}
                  mode="edit"
                  status={activeApplyRecord.status}
                  operation={activeApplyRecord.operation}
                  insertCount={
                    activeApplyRecord.capability === 'text_file' &&
                    textReviewCounts?.id === activeApplyRecord.id
                      ? textReviewCounts.insertCount
                      : activeApplyRecord.insertCount
                  }
                  deleteCount={
                    activeApplyRecord.capability === 'text_file' &&
                    textReviewCounts?.id === activeApplyRecord.id
                      ? textReviewCounts.deleteCount
                      : activeApplyRecord.deleteCount
                  }
                  testId={workbenchSelectors.applyPanel}
                  loading={applyLoading}
                  reverting={applyReverting}
                  canRevert={activeApplyRecord.status === 'applied' && !applyReverting}
                  errorMessage={
                    activeApplyRecord.status === 'failed' ? activeApplyRecord.error : null
                  }
                  emptyText={applyEmptyText}
                  workspaces={workspaces}
                  onBackToPanelState={(next) => afterSave(() => onBackToPanelState(next))}
                  onRevealPath={onRevealPath}
                  onInfoMessage={onInfoMessage}
                  onRevert={() => afterSave(onRevertApply)}
                  displayMode={documentDisplayMode}
                  onSwitchDisplayMode={
                    canSwitchDocumentDisplayMode(activeApplyRecord)
                      ? () =>
                          afterSave(() => {
                            setPdfLocation(undefined)
                            setDocumentDisplayMode(
                              documentDisplayMode === 'review' ? 'preview' : 'review'
                            )
                          })
                      : undefined
                  }
                  explorerOpen={explorerOpen}
                  onToggleExplorer={() => setExplorerOpen((current) => !current)}
                  showStaleExternalApplicationHint={activeApplyRecord.status === 'applied'}
                />
              ) : (
                <div
                  className="flex h-full items-center justify-center text-sm text-[var(--notion-text-faint)]"
                  data-testid={workbenchSelectors.applyPanel}
                >
                  {applyLoading ? <Spin /> : t(($) => $.workbench.noAiFileChangesYet)}
                </div>
              )
            ) : null}
            {state.kind === 'browser' ? (
              <WorkbenchBrowserPanel
                tabId={state.browserTabId}
                presentationEnabled={browserPresentationEnabled}
                transitionImage={
                  browserTransitionImage?.tabId === state.browserTabId
                    ? browserTransitionImage.dataUrl
                    : null
                }
                onStateChange={onBrowserStateChange}
              />
            ) : null}
          </div>
          {floatingExplorer && explorerOpen ? (
            <button
              type="button"
              aria-label={t(($) => $.workbench.closeFileList)}
              className="absolute inset-x-0 bottom-0 top-[var(--explorer-top)] z-10 cursor-default bg-transparent"
              data-testid={workbenchSelectors.workspaceExplorerBackdrop}
              onClick={() => setExplorerOpen(false)}
            />
          ) : null}
          {explorerOpen &&
          (floatingExplorer || (state.kind === 'file_launcher' && hasWorkspace)) ? (
            <div
              key="workspace-file-explorer"
              className={
                floatingExplorer
                  ? 'absolute bottom-0 right-0 top-[var(--explorer-top)] z-20 w-[300px] max-w-[85%] overflow-hidden bg-[var(--notion-page)] shadow-[-8px_8px_24px_rgba(0,0,0,0.12)]'
                  : 'nc-launcher-tree shrink-0'
              }
              data-testid={
                floatingExplorer ? workbenchSelectors.workspaceExplorerOverlay : undefined
              }
            >
              <WorkspaceFileExplorer
                key={JSON.stringify(workspaces.map(({ id, root_path }) => [id, root_path]))}
                workspaces={workspaces}
                workspaceLoadState={workspaceLoadState}
                onOpenWorkspaceSettings={onOpenWorkspaceSettings}
                onReloadWorkspaces={onReloadWorkspaces}
                changeRecords={fileChangeRecords}
                mode={explorerMode}
                reloadToken={explorerReloadToken}
                liveRefreshEnabled={explorerOpen}
                onModeChange={setExplorerMode}
                onOpenFile={(entry) => onOpenWorkspaceFile(entry.absolute_path, entry.name)}
                onOpenChange={openWorkspaceChangeFromExplorer}
                onFileChanged={handleExplorerFileChanged}
                onFileRenamed={onWorkspaceFileRenamed}
              />
            </div>
          ) : null}
        </div>
      </div>
    </aside>
  )
}

const areContentPanelPropsEqual = (
  previous: WorkbenchContentPanelProps,
  next: WorkbenchContentPanelProps
): boolean =>
  previous.state === next.state &&
  previous.tabs === next.tabs &&
  previous.activeTabId === next.activeTabId &&
  previous.backgroundTasks === next.backgroundTasks &&
  previous.activeApplyRecord === next.activeApplyRecord &&
  previous.reviewOpenRequest === next.reviewOpenRequest &&
  previous.applyLoading === next.applyLoading &&
  previous.applyReverting === next.applyReverting &&
  previous.workspaces === next.workspaces &&
  previous.workspaceLoadState === next.workspaceLoadState &&
  previous.onOpenWorkspaceSettings === next.onOpenWorkspaceSettings &&
  previous.onReloadWorkspaces === next.onReloadWorkspaces &&
  previous.onWorkspaceFileRenamed === next.onWorkspaceFileRenamed &&
  previous.fileChangeRecords === next.fileChangeRecords &&
  previous.partnerFileChangeRecords === next.partnerFileChangeRecords &&
  previous.isAiRunActive === next.isAiRunActive &&
  previous.onSuccessMessage === next.onSuccessMessage &&
  previous.onInfoMessage === next.onInfoMessage &&
  previous.sideChat === next.sideChat &&
  previous.onAddChatTab === next.onAddChatTab &&
  previous.browserPresentationEnabled === next.browserPresentationEnabled &&
  previous.browserTransitionImage === next.browserTransitionImage

const WorkbenchContentPanel = React.memo(WorkbenchContentPanelBase, areContentPanelPropsEqual)

export default WorkbenchContentPanel
