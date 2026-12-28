import { IndexExclusions } from './IndexExclusions'
import { t } from '../../i18n'
import { LuFolderPlus } from 'react-icons/lu'
import FileIcon from '../FileIcon'
import { getVisibleExpandedPaths, useWorkspaceTreeExpansion } from '../useWorkspaceTreeExpansion'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { App as AntdApp, Button, Empty, Modal, Popover, Tabs, Tooltip, message } from 'antd'
import type { EmbeddingIndexSnapshot } from '../../../../shared/embeddingModels'
import EmbeddingIndexNotice from './EmbeddingIndexNotice'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type {
  KnowledgeIndexSpeed,
  WorkspaceIndexJobRecord,
  WorkspaceListItem,
  WorkspaceTreeEntry,
  WorkspaceDirectoryListResponse
} from '../../../../shared/types'
import {
  HiArrowPath,
  HiChevronDown,
  HiChevronRight,
  HiCircleStack,
  HiOutlineQuestionMarkCircle,
  HiOutlineTrash
} from 'react-icons/hi2'
import { importSelectors, settingsSelectors } from '../../testing/selectors'
import { normalizeUserFacingError } from '../../utils/userFacingError'
import WebSourcesSettingsPanel from './WebSourcesSettingsPanel'
import WorkspaceIndexJobProgress from './WorkspaceIndexJobProgress'
import { KnowledgeIndexStatus } from './KnowledgeIndexStatus'
import { KnowledgeIndexSpeedControl, type IndexSpeedSettings } from './KnowledgeIndexSpeedControl'
import IndexPrepareCancelModal from './IndexPrepareCancelModal'
import { getTreeEntryStatusMeta } from './utils/workspace'
import { prepareWorkspacesSequentially } from '../../../../shared/prepareWorkspacesSequentially'
import { beginPrepareHeld, endPrepareHeld } from './prepareHeld'
import type { WorkspaceJobMap } from './types'

type WorkspaceDirectoryMap = Record<string, Record<string, WorkspaceTreeEntry[]>>
type WorkspaceDirectoryLoadingMap = Record<string, Record<string, boolean>>
type WorkspaceDirectoryErrorMap = Record<string, Record<string, string | undefined>>

let treeSnapshot:
  | {
      workspaces: WorkspaceListItem[]
      directories: WorkspaceDirectoryMap
      summaries: Record<string, NonNullable<WorkspaceDirectoryListResponse['summary']>>
    }
  | undefined

const HELD_FILE_PREPARE_JOB: WorkspaceIndexJobRecord = {
  id: 'held-file-prepare',
  workspace_id: '',
  source_kind: 'file',
  action: 'prepare',
  status: 'running',
  phase: 'index',
  step_index: 1,
  step_total: 1,
  total_count: 0,
  processed_count: 0,
  failed_count: 0,
  target_ids: [],
  started_at: 0,
  updated_at: 0
}

const getRootDisplayName = (workspace: WorkspaceListItem): string =>
  workspace.root_path.split(/[/\\]/).filter(Boolean).pop() || workspace.root_path

const useIndexSpeed = (): IndexSpeedSettings => {
  const [current, setCurrent] = useState<KnowledgeIndexSpeed>()
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void window.api
      .appSettingsGet()
      .then((settings) => setCurrent(settings.knowledgeIndexSpeed))
      .catch(() => message.error(t(($) => $.settings.couldNotLoadIndexingSpeed)))
  }, [])

  const update = async (knowledgeIndexSpeed: KnowledgeIndexSpeed): Promise<void> => {
    if (!current || saving || current === knowledgeIndexSpeed) return
    setSaving(true)
    setCurrent(knowledgeIndexSpeed)
    try {
      const response = await window.api.appSettingsSave({ knowledgeIndexSpeed })
      if (!response.success)
        throw new Error(
          normalizeUserFacingError(response.error, '') || t(($) => $.common.couldNotSave)
        )
      setCurrent(response.settings?.knowledgeIndexSpeed ?? knowledgeIndexSpeed)
    } catch (error) {
      setCurrent(current)
      message.error(
        error instanceof Error
          ? normalizeUserFacingError(error.message)
          : t(($) => $.settings.couldNotSaveIndexingSpeed)
      )
    } finally {
      setSaving(false)
    }
  }

  return { current, saving, update }
}

const WorkspaceSettingsPanel: React.FC = () => {
  const indexSpeed = useIndexSpeed()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const requestedTab = searchParams.get('source') === 'web' ? 'web' : 'files'
  const [embeddingIndex, setEmbeddingIndex] = useState<EmbeddingIndexSnapshot | null>(null)
  const previousModelState = useRef('')
  const { modal } = AntdApp.useApp()
  const [workspaces, setWorkspaces] = useState(() => treeSnapshot?.workspaces || [])
  const [workspaceDirectories, setWorkspaceDirectories] = useState(
    () => treeSnapshot?.directories || {}
  )
  const [workspaceDirectoryLoading, setWorkspaceDirectoryLoading] =
    useState<WorkspaceDirectoryLoadingMap>({})
  const [workspaceDirectoryErrors, setWorkspaceDirectoryErrors] =
    useState<WorkspaceDirectoryErrorMap>({})
  const [workspaceTreeSummaries, setWorkspaceTreeSummaries] = useState<
    Record<string, NonNullable<WorkspaceDirectoryListResponse['summary']>>
  >(() => treeSnapshot?.summaries || {})
  const { expandedDirectories: workspaceExpandedKeys, setDirectoryExpanded } =
    useWorkspaceTreeExpansion('settings')
  const [restoringTree, setRestoringTree] = useState(
    () =>
      !treeSnapshot ||
      workspaces.some((workspace) =>
        getVisibleExpandedPaths(workspaceExpandedKeys[workspace.id] || []).some(
          (path) => !workspaceDirectories[workspace.id]?.[path]
        )
      )
  )
  const [workspaceIndexJobs, setWorkspaceIndexJobs] = useState<WorkspaceJobMap>({})
  const [workspaceLoading, setWorkspaceLoading] = useState(true)
  const [workspaceDirectoryReloadVersion, setWorkspaceDirectoryReloadVersion] = useState(0)
  const [selectedTabKey, setSelectedTabKey] = useState<'files' | 'web'>(requestedTab)
  const [deleteWorkspaceId, setDeleteWorkspaceId] = useState<string | null>(null)
  const [hasVectorModel, setHasVectorModel] = useState<boolean | null>(null)
  const [vectorModelStatus, setVectorModelStatus] = useState('')
  const [vectorModelError, setVectorModelError] = useState('')
  const [webSourceCount, setWebSourceCount] = useState(0)
  const [filePrepareCancelling, setFilePrepareCancelling] = useState(false)
  const [fileCancelModalOpen, setFileCancelModalOpen] = useState(false)
  const [filePrepareHeld, setFilePrepareHeld] = useState(false)
  const filePrepareSessionRef = useRef({ completed: 0, startedIds: new Set<string>() })
  const lastPrepareJobRef = useRef<WorkspaceIndexJobRecord | undefined>(undefined)
  const workspaceDirectoryRequestIds = useRef<Record<string, Record<string, number>>>({})
  const workspaceDirectoriesRef = useRef<WorkspaceDirectoryMap>({})
  const workspacesRef = useRef(workspaces)
  const workspaceExpandedKeysRef = useRef(workspaceExpandedKeys)
  workspaceDirectoriesRef.current = workspaceDirectories
  workspacesRef.current = workspaces
  workspaceExpandedKeysRef.current = workspaceExpandedKeys

  useEffect(() => {
    if (restoringTree) return
    treeSnapshot = {
      workspaces,
      directories: workspaceDirectories,
      summaries: workspaceTreeSummaries
    }
  }, [restoringTree, workspaces, workspaceDirectories, workspaceTreeSummaries])

  const loadWorkspaceDirectory = useCallback(
    async (workspaceId: string, relativePath: string): Promise<void> => {
      const requestId = (workspaceDirectoryRequestIds.current[workspaceId]?.[relativePath] || 0) + 1
      workspaceDirectoryRequestIds.current = {
        ...workspaceDirectoryRequestIds.current,
        [workspaceId]: {
          ...workspaceDirectoryRequestIds.current[workspaceId],
          [relativePath]: requestId
        }
      }
      const isLatestRequest = (): boolean =>
        workspaceDirectoryRequestIds.current[workspaceId]?.[relativePath] === requestId
      const existingItems = workspaceDirectoriesRef.current[workspaceId]?.[relativePath]
      if (!existingItems) {
        setWorkspaceDirectoryLoading((previous) => ({
          ...previous,
          [workspaceId]: { ...previous[workspaceId], [relativePath]: true }
        }))
      }
      setWorkspaceDirectoryErrors((previous) => ({
        ...previous,
        [workspaceId]: { ...previous[workspaceId], [relativePath]: undefined }
      }))
      try {
        const response = await window.api.workspaceDirectoryList({ workspaceId, relativePath })
        if (response.error) throw new Error(response.error)
        if (!isLatestRequest()) return
        setWorkspaceDirectories((previous) => ({
          ...previous,
          [workspaceId]: { ...previous[workspaceId], [relativePath]: response.items }
        }))
        if (response.summary) {
          setWorkspaceTreeSummaries((previous) => ({
            ...previous,
            [workspaceId]: response.summary as NonNullable<
              WorkspaceDirectoryListResponse['summary']
            >
          }))
        }
      } catch (error) {
        if (!isLatestRequest()) return
        setWorkspaceDirectoryErrors((previous) => ({
          ...previous,
          [workspaceId]: {
            ...previous[workspaceId],
            [relativePath]: error instanceof Error ? error.message : String(error)
          }
        }))
      } finally {
        if (isLatestRequest()) {
          setWorkspaceDirectoryLoading((previous) => ({
            ...previous,
            [workspaceId]: { ...previous[workspaceId], [relativePath]: false }
          }))
        }
      }
    },
    []
  )

  const refreshWorkspaceDirectories = useCallback(
    (workspaceId: string): void => {
      const cachedPaths = Object.keys(workspaceDirectoriesRef.current[workspaceId] || {})
      const relativePaths = cachedPaths.length > 0 ? cachedPaths : ['']
      if (!relativePaths.includes('')) relativePaths.unshift('')
      relativePaths.forEach((relativePath) => {
        void loadWorkspaceDirectory(workspaceId, relativePath)
      })
    },
    [loadWorkspaceDirectory]
  )

  const refreshVisibleWorkspaceTree = useCallback(async (): Promise<void> => {
    setWorkspaceLoading(true)
    try {
      const workspaceResponse = await window.api.workspaceList()
      setWorkspaces(workspaceResponse.items)
      workspaceResponse.items.forEach((workspace) => {
        if (!workspace.root_path || workspace.root_kind === 'file') return
        refreshWorkspaceDirectories(workspace.id)
      })
    } catch (error) {
      console.error(error)
      message.error(t(($) => $.settings.couldNotRefresh))
    } finally {
      setWorkspaceLoading(false)
    }
  }, [refreshWorkspaceDirectories])

  const loadWorkspaces = useCallback(async (): Promise<void> => {
    setWorkspaceLoading(true)
    try {
      const workspaceResponse = await window.api.workspaceList()
      setWorkspaces(workspaceResponse.items)
      setWorkspaceDirectoryReloadVersion((value) => value + 1)
    } catch (error) {
      console.error(error)
      message.error(t(($) => $.settings.couldNotLoadTheWorkspace))
    } finally {
      setWorkspaceLoading(false)
    }
  }, [])

  const refreshWorkspaceList = useCallback(async (): Promise<void> => {
    setWorkspaceLoading(true)
    try {
      const workspaceResponse = await window.api.workspaceList()
      setWorkspaces(workspaceResponse.items)
    } catch (error) {
      console.error(error)
      message.error(t(($) => $.settings.couldNotLoadTheWorkspace))
    } finally {
      setWorkspaceLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadWorkspaces()
  }, [loadWorkspaces])

  useEffect(() => {
    setSelectedTabKey(requestedTab)
  }, [requestedTab])

  useEffect(() => {
    if (searchParams.get('focus') !== 'index' || selectedTabKey !== 'files') return
    const timer = setTimeout(() => {
      const target = document.getElementById('workspace-file-index-action')
      target?.scrollIntoView({ block: 'nearest' })
      target?.querySelector('button')?.focus({ preventScroll: true })
    }, 0)
    return () => clearTimeout(timer)
  }, [searchParams, selectedTabKey])

  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const refresh = async (): Promise<void> => {
      try {
        const snapshot = await window.api.embeddingModelsGet()
        const remote = snapshot.remoteModels.find((model) => model.id === snapshot.activeModelId)
        const models = remote ? [] : await window.api.getModels()
        const local = models.find((model) => `local:${model.id}` === snapshot.activeModelId)
        if (disposed) return
        setEmbeddingIndex(snapshot.index)
        const modelState = `${snapshot.activeModelId}:${snapshot.index.staleFileCount > 0}`
        if (!snapshot.index.running && previousModelState.current !== modelState) {
          if (previousModelState.current) setWorkspaceDirectoryReloadVersion((value) => value + 1)
          previousModelState.current = modelState
        }
        setHasVectorModel(Boolean(remote || local?.isDownloaded))
        setVectorModelError('')
        setVectorModelStatus(
          remote
            ? t(($) => $.settings.embedding.selectedRemote, { name: remote.name })
            : local
              ? local.isDownloaded
                ? t(($) => $.settings.embedding.selectedLocal, { name: local.name })
                : t(($) => $.settings.embedding.selectedLocalMissing, { name: local.name })
              : t(($) => $.settings.embedding.selectionMissing)
        )
      } catch (error) {
        if (disposed) return
        setHasVectorModel(false)
        setVectorModelError(
          `${t(($) => $.settings.embedding.loadFailed)} ${normalizeUserFacingError(error instanceof Error ? error.message : String(error))}`
        )
      } finally {
        if (!disposed) timer = setTimeout(() => void refresh(), 2000)
      }
    }
    void refresh()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    const unsubscribe = window.api.sourceListRefresh(() => {
      void refreshWorkspaceList()
    })
    return () => {
      unsubscribe()
    }
  }, [refreshWorkspaceList])

  useEffect(() => {
    const handleProgress = (job: WorkspaceIndexJobRecord): void => {
      if (job.source_kind !== 'file') return
      setWorkspaceIndexJobs((previous) => ({
        ...previous,
        [job.workspace_id]: job.status === 'running' ? job : undefined
      }))
      if (job.status !== 'running') {
        workspacesRef.current.forEach((workspace) => {
          if (!workspace.root_path || workspace.root_kind === 'file') return
          refreshWorkspaceDirectories(workspace.id)
        })
      }
    }
    return window.api.onWorkspaceIndexJobProgress(handleProgress)
  }, [refreshWorkspaceDirectories])

  useEffect(() => {
    workspaces.forEach((workspace) => {
      void window.api
        .workspaceIndexJobGet({ workspaceId: workspace.id, sourceKind: 'file' })
        .then((response) => {
          if (!response.success) return
          setWorkspaceIndexJobs((previous) => {
            if (response.job?.status === 'running') {
              return { ...previous, [workspace.id]: response.job }
            }
            if (previous[workspace.id]?.status === 'running') return previous
            return { ...previous, [workspace.id]: undefined }
          })
        })
        .catch(console.error)
    })
  }, [workspaces])

  useEffect(() => {
    if (workspaceLoading) return
    const requests = workspaces.flatMap((workspace) => {
      if (!workspace.root_path || workspace.root_kind === 'file') return []
      const paths = new Set([
        '',
        ...getVisibleExpandedPaths(workspaceExpandedKeysRef.current[workspace.id] || [])
      ])
      return Array.from(paths, (path) => loadWorkspaceDirectory(workspace.id, path))
    })
    void Promise.all(requests)
  }, [loadWorkspaceDirectory, workspaces, workspaceDirectoryReloadVersion, workspaceLoading])

  useEffect(() => {
    if (!restoringTree || workspaceLoading) return
    const pending = workspaces.some(
      (workspace) =>
        workspace.root_path &&
        workspace.root_kind !== 'file' &&
        ['', ...getVisibleExpandedPaths(workspaceExpandedKeys[workspace.id] || [])].some(
          (path) =>
            !workspaceDirectories[workspace.id]?.[path] &&
            !workspaceDirectoryErrors[workspace.id]?.[path]
        )
    )
    if (!pending) setRestoringTree(false)
  }, [
    restoringTree,
    workspaceLoading,
    workspaces,
    workspaceExpandedKeys,
    workspaceDirectories,
    workspaceDirectoryErrors
  ])

  const summedSummary = useMemo(() => {
    const summaries = workspaces.flatMap((workspace) =>
      workspaceTreeSummaries[workspace.id] ? [workspaceTreeSummaries[workspace.id]] : []
    )
    if (summaries.length === 0) {
      return workspaces.reduce(
        (acc, workspace) => ({
          file_count: acc.file_count + workspace.file_count,
          indexed_file_count: acc.indexed_file_count,
          needs_index_count: acc.needs_index_count,
          failed_file_count: acc.failed_file_count
        }),
        { file_count: 0, indexed_file_count: 0, needs_index_count: 0, failed_file_count: 0 }
      )
    }
    return summaries.reduce(
      (acc, summary) => ({
        file_count: acc.file_count + summary.file_count,
        indexed_file_count: acc.indexed_file_count + summary.indexed_file_count,
        needs_index_count: acc.needs_index_count + summary.needs_index_count,
        failed_file_count: acc.failed_file_count + summary.failed_file_count
      }),
      { file_count: 0, indexed_file_count: 0, needs_index_count: 0, failed_file_count: 0 }
    )
  }, [workspaceTreeSummaries, workspaces])

  const runningFileJob = useMemo(
    () => Object.values(workspaceIndexJobs).find((job) => job?.status === 'running'),
    [workspaceIndexJobs]
  )
  if (runningFileJob?.action === 'prepare') {
    lastPrepareJobRef.current = runningFileJob
  }
  const displayFileIndexJob = useMemo(() => {
    if (runningFileJob) return runningFileJob
    if (!filePrepareHeld) return undefined
    return lastPrepareJobRef.current
      ? { ...lastPrepareJobRef.current, status: 'running' as const }
      : HELD_FILE_PREPARE_JOB
  }, [filePrepareHeld, runningFileJob])

  useEffect(() => {
    if (runningFileJob?.action === 'prepare' || filePrepareHeld) return
    setFilePrepareCancelling(false)
    setFileCancelModalOpen(false)
  }, [filePrepareHeld, runningFileJob])

  const toggleWorkspaceDirectory = (workspaceId: string, relativePath: string): void => {
    const paths = workspaceExpandedKeys[workspaceId] || []
    const opening = !paths.includes(relativePath)
    setDirectoryExpanded(workspaceId, relativePath, opening)
    if (opening) {
      getVisibleExpandedPaths([...paths, relativePath]).forEach((path) => {
        if (
          !workspaceDirectories[workspaceId]?.[path] &&
          !workspaceDirectoryLoading[workspaceId]?.[path]
        ) {
          void loadWorkspaceDirectory(workspaceId, path)
        }
      })
    }
  }

  const renderWorkspaceEntries = (
    workspaceId: string,
    parentPath: string,
    depth: number
  ): React.ReactNode => {
    const entries = workspaceDirectories[workspaceId]?.[parentPath]
    const expanded = new Set(workspaceExpandedKeys[workspaceId] || [])
    const loading = workspaceDirectoryLoading[workspaceId]?.[parentPath] === true
    const error = workspaceDirectoryErrors[workspaceId]?.[parentPath]
    return (
      <div>
        {entries?.map((entry) => {
          const isDirectory = entry.kind === 'directory'
          const isExpanded = expanded.has(entry.relative_path)
          const entryStatus = getTreeEntryStatusMeta(entry)
          const childLoading =
            workspaceDirectoryLoading[workspaceId]?.[entry.relative_path] === true
          return (
            <React.Fragment key={entry.id}>
              <button
                type="button"
                className="ant-tree-treenode flex min-h-[30px] w-full items-center gap-1.5 rounded-[4px] px-2 text-left text-[13px] text-[var(--notion-text)]"
                style={{ paddingLeft: 8 + depth * 18 }}
                onClick={() =>
                  isDirectory
                    ? toggleWorkspaceDirectory(workspaceId, entry.relative_path)
                    : undefined
                }
                aria-expanded={isDirectory ? isExpanded : undefined}
              >
                <span className="ant-tree-switcher flex h-4 w-4 shrink-0 items-center justify-center text-[var(--notion-text-faint)]">
                  {isDirectory ? isExpanded ? <HiChevronDown /> : <HiChevronRight /> : null}
                </span>
                <FileIcon
                  name={entry.name}
                  extension={entry.file_ext}
                  kind={isDirectory ? 'directory' : undefined}
                  expanded={isExpanded}
                />
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                {entryStatus ? (
                  <span
                    className={`shrink-0 rounded-[4px] border px-1.5 text-[10px] ${entryStatus.className}`}
                  >
                    {entryStatus.label}
                  </span>
                ) : null}
                {childLoading ? (
                  <HiArrowPath className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--notion-text-faint)]" />
                ) : null}
              </button>
              {isDirectory && isExpanded
                ? renderWorkspaceEntries(workspaceId, entry.relative_path, depth + 1)
                : null}
            </React.Fragment>
          )
        })}
        {!loading && !error && entries?.length === 0 ? (
          <div className="px-3 py-2 text-[12px] text-[var(--notion-text-faint)]">
            {t(($) => $.workbench.thisDirectoryHasNoFiles)}
          </div>
        ) : null}
        {loading && !entries?.length ? (
          <div className="px-3 py-2 text-[12px] text-[var(--notion-text-faint)]">
            {t(($) => $.settings.loading)}
          </div>
        ) : null}
        {error ? (
          <button
            type="button"
            className="px-3 py-2 text-[12px] text-[var(--notion-red)]"
            onClick={() => void loadWorkspaceDirectory(workspaceId, parentPath)}
          >
            {t(($) => $.settings.couldNotLoadClickToRetry)}
          </button>
        ) : null}
      </div>
    )
  }

  const formatQuotedPaths = (paths: string[]): string =>
    paths.map((item) => `「${item}」`).join('、')

  const showRootConflictModal = (input: {
    title: string
    content: string
    testId: string
  }): void => {
    // Native directory dialog steals focus; defer so the confirm modal actually appears.
    window.setTimeout(() => {
      modal.warning({
        title: input.title,
        content: input.content,
        okText: t(($) => $.settings.gotIt),
        centered: true,
        okButtonProps: {
          'data-testid': input.testId
        }
      })
    }, 50)
  }

  const handleAddRoot = async (): Promise<void> => {
    const selection = await window.api.pickDirectory()
    if (selection.error) {
      message.error(selection.error)
      return
    }
    if (selection.canceled || !selection.path) return
    const rootPath = selection.path.trim()
    const response = await window.api.workspaceCreate({ rootPath })
    if (response.conflict?.reason === 'exists') {
      showRootConflictModal({
        title: t(($) => $.settings.directoryAlreadyAdded),
        content: t(($) => $.settings.thisDirectoryIsAlreadyInYourFileLocations),
        testId: importSelectors.workspaceRootConflictExistsOk
      })
      return
    }
    if (response.conflict?.reason === 'nested') {
      showRootConflictModal({
        title: t(($) => $.settings.directoryAlreadyIncluded),
        content: t(($) => $.settings.thisDirectoryIsAlreadyIncludedIn, {
          value1: formatQuotedPaths(response.conflict.existingPaths)
        }),
        testId: importSelectors.workspaceRootConflictNestedOk
      })
      return
    }
    if (!response.success || !response.workspace) {
      message.error(
        normalizeUserFacingError(
          response.error,
          t(($) => $.settings.couldNotAddTheLocation)
        )
      )
      return
    }
    message.success(t(($) => $.settings.directoryAlreadyAdded))
    await loadWorkspaces()
  }

  const handleWorkspaceScanAll = async (): Promise<void> => {
    try {
      const results = await Promise.all(
        workspaces.map((workspace) => window.api.workspaceScan({ workspaceId: workspace.id }))
      )
      const failed = results.find((response) => !response.success)
      if (failed) {
        message.error(
          normalizeUserFacingError(
            failed.error,
            t(($) => $.common.couldNotCheckForUpdates)
          )
        )
      }
    } catch (error) {
      console.error(error)
      message.error(t(($) => $.common.couldNotCheckForUpdates))
    }
  }

  const handleWorkspacePrepareAll = async (): Promise<void> => {
    if (hasVectorModel !== true) {
      setFilePrepareHeld(false)
      message.warning(vectorModelError || t(($) => $.settings.embedding.requirement))
      return
    }
    const heldAt = beginPrepareHeld(setFilePrepareHeld)
    try {
      filePrepareSessionRef.current = { completed: 0, startedIds: new Set<string>() }
      await window.api.workspaceIndexPrepareSessionBegin({ sourceKind: 'file' })
      const results = await prepareWorkspacesSequentially(
        workspaces.map((workspace) => workspace.id),
        async (workspaceId) => {
          filePrepareSessionRef.current.startedIds.add(workspaceId)
          const response = await window.api.workspacePrepare({ workspaceId })
          if (
            response.job &&
            (response.job.status === 'succeeded' || response.job.status === 'failed')
          ) {
            filePrepareSessionRef.current.completed += response.job.processed_count
          }
          return response
        },
        (response) => !response.cancelled && response.job?.status !== 'cancelled'
      )
      const failed = results.find((response) => !response.success)
      if (failed) {
        message.error(
          normalizeUserFacingError(
            failed.error,
            t(($) => $.settings.couldNotUpdateTheIndex)
          )
        )
      }
    } catch (error) {
      console.error(error)
      message.error(t(($) => $.settings.couldNotUpdateTheIndex))
    } finally {
      await endPrepareHeld(setFilePrepareHeld, heldAt)
    }
  }

  const handleWorkspacePrepareButtonClick = (): void => {
    if (filePrepareCancelling) return
    if (runningFileJob?.action === 'prepare' || filePrepareHeld) {
      setFileCancelModalOpen(true)
      return
    }
    if (hasVectorModel !== true) {
      message.warning(vectorModelError || t(($) => $.settings.embedding.requirement))
      return
    }
    beginPrepareHeld(setFilePrepareHeld)
    void handleWorkspacePrepareAll()
  }

  const handleConfirmFilePrepareCancel = async (): Promise<void> => {
    setFileCancelModalOpen(false)
    const hasRunningPrepare = runningFileJob?.action === 'prepare' || filePrepareHeld
    if (hasRunningPrepare) setFilePrepareCancelling(true)
    try {
      const response = await window.api.workspaceIndexCancel({ sourceKind: 'file' })
      if (!response.success) {
        setFilePrepareCancelling(false)
        message.error(
          normalizeUserFacingError(
            response.error,
            t(($) => $.settings.couldNotStopTheIndexUpdate)
          )
        )
      }
    } catch (error) {
      setFilePrepareCancelling(false)
      console.error(error)
      message.error(t(($) => $.settings.couldNotStopTheIndexUpdate))
    }
  }

  const [indexRevision, setIndexRevision] = useState(0)
  const reloadIndex = async () => {
    setWorkspaceIndexJobs({})
    setWorkspaceTreeSummaries({})
    lastPrepareJobRef.current = undefined
    setIndexRevision((v) => v + 1)
    await loadWorkspaces()
    setEmbeddingIndex((await window.api.embeddingModelsGet()).index)
  }
  const clearIndex = () =>
    modal.confirm({
      title: t(($) => $.settings.indexClearTitle),
      content: t(($) => $.settings.indexClearHint),
      icon: null,
      centered: true,
      width: 346,
      okText: t(($) => $.settings.indexClearAction),
      cancelText: t(($) => $.common.cancel),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await window.api.workspaceClearIndex()
          await reloadIndex()
        } catch (error) {
          message.error(String(error))
          throw error
        }
      }
    })

  const handleDeleteWorkspace = async (): Promise<void> => {
    if (!deleteWorkspaceId) return
    try {
      const response = await window.api.workspaceDelete(deleteWorkspaceId)
      if (!response.success) {
        message.error(
          normalizeUserFacingError(
            response.error,
            t(($) => $.settings.couldNotRemove)
          )
        )
        return
      }
      message.success(t(($) => $.settings.removed))
      setDeleteWorkspaceId(null)
      await loadWorkspaces()
    } catch (error) {
      console.error(error)
      message.error(t(($) => $.settings.couldNotRemove))
    }
  }

  const vectorModelMissing = hasVectorModel === false
  const hasWorkspaceList = workspaces.length > 0
  const workspaceScanDisabled = !hasWorkspaceList
  const filePrepareRunning = runningFileJob?.action === 'prepare' || filePrepareHeld
  const workspacePrepareDisabled = filePrepareCancelling
    ? true
    : filePrepareRunning
      ? false
      : hasVectorModel !== true || !hasWorkspaceList
  const workspacePrepareLabel = filePrepareCancelling
    ? t(($) => $.settings.stopping)
    : filePrepareRunning
      ? t(($) => $.common.cancel)
      : embeddingIndex?.staleFileCount
        ? t(($) => $.settings.embedding.rebuild)
        : t(($) => $.settings.updateIndex)
  const vectorModelRequirementContent = (
    <div className="w-[220px]">
      <div className="mt-1 text-[12px] leading-5 text-[var(--notion-text-soft)]">
        {vectorModelError || t(($) => $.settings.embedding.requirement)}
      </div>
      <Button
        type="link"
        size="small"
        className="mt-2 !h-auto !p-0 !text-[var(--notion-text)]"
        onClick={() => navigate('/settings/vector')}
      >
        {t(($) => $.settings.embedding.configure)}
      </Button>
    </div>
  )

  const webCount = webSourceCount

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-hidden"
      data-testid={settingsSelectors.workspacePanel}
    >
      <div
        className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--notion-page)]"
        data-testid={importSelectors.page}
      >
        <div className="min-h-0 flex flex-1 flex-col overflow-hidden">
          {embeddingIndex ? (
            <EmbeddingIndexNotice
              filesComplete={
                selectedTabKey === 'files' &&
                embeddingIndex.staleFileCount === 0 &&
                embeddingIndex.staleWebCount > 0
              }
              index={embeddingIndex}
              onNavigate={
                selectedTabKey === 'files' &&
                embeddingIndex.staleFileCount === 0 &&
                embeddingIndex.staleWebCount > 0
                  ? () => setSelectedTabKey('web')
                  : undefined
              }
            />
          ) : null}
          <Tabs
            className="flex h-full min-h-0 flex-col [&_.ant-tabs-content]:h-full [&_.ant-tabs-content-holder]:min-h-0 [&_.ant-tabs-content-holder]:flex-1 [&_.ant-tabs-nav]:mb-4 [&_.ant-tabs-tabpane]:h-full [&_.ant-tabs-tabpane]:overflow-hidden"
            activeKey={selectedTabKey}
            onChange={(key) => setSelectedTabKey(key as 'files' | 'web')}
            items={[
              {
                key: 'files',
                label: (
                  <span>
                    {t(($) => $.settings.file2, { value1: summedSummary.file_count })}
                    {embeddingIndex?.staleFileCount ? (
                      <span className="ml-2 rounded-full bg-[var(--notion-yellow-bg)] px-2 py-0.5 text-[12px] text-[var(--notion-yellow)]">
                        {t(($) => $.settings.embedding.stale)}
                      </span>
                    ) : null}
                  </span>
                ),
                children: (
                  <div className="flex h-full min-h-0 flex-col gap-4">
                    <div className="nc-settings-workspace-columns">
                      <div className="nc-settings-workspace-sidebar">
                        <section className="nc-settings-side-section">
                          <div className="nc-workspace-heading">
                            {t(($) => $.settings.fileLocations)}
                          </div>
                          <div className="mt-2 text-[12px] leading-5 text-[var(--notion-text-soft)]">
                            {t(($) => $.settings.addYourUsualWorkingDirectories)}
                          </div>
                          <div className="mt-4">
                            <Button
                              type="primary"
                              className="w-full"
                              icon={<LuFolderPlus aria-hidden className="h-4 w-4" />}
                              onClick={() => void handleAddRoot()}
                              data-testid={importSelectors.createWorkspaceButton}
                            >
                              {t(($) => $.settings.addDirectory)}
                            </Button>
                          </div>
                          <IndexExclusions
                            workspaces={workspaces}
                            directories={workspaceDirectories}
                            expand={loadWorkspaceDirectory}
                            onSaved={reloadIndex}
                          />
                        </section>

                        <section className="nc-settings-side-section">
                          <KnowledgeIndexStatus
                            onClear={clearIndex}
                            source="file"
                            pending={summedSummary.needs_index_count}
                            failed={summedSummary.failed_file_count}
                            stale={embeddingIndex?.staleFileCount ?? 0}
                            complete={
                              !restoringTree &&
                              !displayFileIndexJob &&
                              summedSummary.file_count > 0 &&
                              summedSummary.file_count === summedSummary.indexed_file_count
                            }
                          />
                          <KnowledgeIndexSpeedControl
                            speed={indexSpeed}
                            prepareRunning={filePrepareRunning}
                          />
                          {vectorModelError || vectorModelStatus ? (
                            <div
                              role={vectorModelError ? 'alert' : 'status'}
                              className={`mt-3 break-words text-[12px] ${vectorModelError ? 'text-[var(--notion-red)]' : 'text-[var(--notion-text-soft)]'}`}
                            >
                              {vectorModelError || vectorModelStatus}
                            </div>
                          ) : null}
                          <div className="mt-4 flex flex-col gap-2">
                            <Button
                              icon={<HiArrowPath className="h-4 w-4" />}
                              onClick={() => void handleWorkspaceScanAll()}
                              loading={runningFileJob?.action === 'scan'}
                              disabled={workspaceScanDisabled}
                              data-testid={importSelectors.workspaceQuickScanButton}
                            >
                              {t(($) => $.common.checkForUpdates)}
                            </Button>

                            <div className="relative min-w-0" id="workspace-file-index-action">
                              <Button
                                type="primary"
                                icon={<HiCircleStack className="h-4 w-4" />}
                                onClick={handleWorkspacePrepareButtonClick}
                                disabled={workspacePrepareDisabled}
                                className={`w-full min-w-0 ${vectorModelMissing ? '!pr-9' : ''}`}
                                data-testid={importSelectors.workspaceQuickPrepareButton}
                              >
                                {workspacePrepareLabel}
                              </Button>

                              {vectorModelMissing ? (
                                <Popover
                                  trigger={['hover', 'click']}
                                  placement="topRight"
                                  content={vectorModelRequirementContent}
                                >
                                  <button
                                    type="button"
                                    className="absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-[6px] border border-[var(--notion-line)] bg-[var(--notion-page)] text-[var(--notion-text-faint)] transition hover:border-[var(--notion-line-strong)] hover:text-[var(--notion-text)]"
                                    aria-label={t(($) => $.settings.whyIndexingIsUnavailable)}
                                  >
                                    <HiOutlineQuestionMarkCircle className="h-4 w-4" />
                                  </button>
                                </Popover>
                              ) : null}
                            </div>
                          </div>
                          <WorkspaceIndexJobProgress
                            job={displayFileIndexJob}
                            testId={importSelectors.workspaceIndexJobProgress}
                          />
                        </section>
                      </div>

                      <div className="nc-settings-panel flex min-h-0 min-w-0 flex-col">
                        <div className="nc-settings-panel-toolbar shrink-0">
                          <div>{t(($) => $.settings.directoryTree)}</div>
                          <Tooltip title={t(($) => $.common.refresh)}>
                            <Button
                              size="small"
                              aria-label={t(($) => $.settings.refreshDirectoryTree)}
                              icon={
                                <HiArrowPath
                                  className={
                                    workspaceLoading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'
                                  }
                                />
                              }
                              onClick={() => void refreshVisibleWorkspaceTree()}
                              data-testid={importSelectors.workspaceTreeRefreshButton}
                            />
                          </Tooltip>
                        </div>
                        <div
                          className="flex min-h-0 flex-1 overflow-auto px-2 py-3"
                          data-testid={importSelectors.workspaceTree}
                          aria-busy={restoringTree}
                        >
                          {restoringTree ? (
                            <div
                              role="status"
                              className="px-3 py-2 text-xs text-[var(--notion-text-faint)]"
                            >
                              {t(($) => $.settings.loading)}
                            </div>
                          ) : workspaces.length === 0 ? (
                            <div
                              className="flex min-h-0 flex-1 items-center justify-center"
                              data-testid={importSelectors.workspaceEmptyState}
                            >
                              <Empty
                                image={Empty.PRESENTED_IMAGE_SIMPLE}
                                description={
                                  <span className="text-[var(--notion-text-soft)]">
                                    {t(($) => $.settings.noFileLocationsYet)}
                                  </span>
                                }
                              />
                            </div>
                          ) : (
                            <div
                              className="workspace-file-tree w-full"
                              data-testid={importSelectors.workspaceList}
                            >
                              {workspaces.map((workspace) => {
                                const isRootCollapsed =
                                  !workspaceExpandedKeys[workspace.id]?.includes('')
                                const isDirectoryRoot = workspace.root_kind !== 'file'
                                return (
                                  <div
                                    key={workspace.id}
                                    data-testid={`${importSelectors.workspaceCardPrefix}-${workspace.id}`}
                                  >
                                    <div className="group flex min-h-[30px] w-full items-center gap-1.5 rounded-[4px] px-2 text-[13px] text-[var(--notion-text)]">
                                      <button
                                        type="button"
                                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                        aria-expanded={
                                          isDirectoryRoot ? !isRootCollapsed : undefined
                                        }
                                        onClick={() =>
                                          isDirectoryRoot
                                            ? toggleWorkspaceDirectory(workspace.id, '')
                                            : undefined
                                        }
                                      >
                                        <span className="flex h-4 w-4 shrink-0 items-center justify-center text-[var(--notion-text-faint)]">
                                          {isDirectoryRoot ? (
                                            isRootCollapsed ? (
                                              <HiChevronRight />
                                            ) : (
                                              <HiChevronDown />
                                            )
                                          ) : null}
                                        </span>
                                        <FileIcon
                                          name={getRootDisplayName(workspace)}
                                          kind={isDirectoryRoot ? 'directory' : undefined}
                                          expanded={!isRootCollapsed}
                                        />
                                        <div className="min-w-0 flex-1">
                                          <div className="truncate font-medium">
                                            {getRootDisplayName(workspace)}
                                          </div>
                                          <div className="truncate text-[11px] text-[var(--notion-text-faint)]">
                                            {workspace.root_path}
                                          </div>
                                        </div>
                                      </button>
                                      <Tooltip title={t(($) => $.settings.remove)}>
                                        <Button
                                          danger
                                          type="text"
                                          size="small"
                                          icon={<HiOutlineTrash className="h-4 w-4" />}
                                          className="!h-6 !w-6 !p-0 opacity-0 group-hover:opacity-100"
                                          aria-label={t(($) => $.settings.remove2, {
                                            value1: getRootDisplayName(workspace)
                                          })}
                                          onClick={() => setDeleteWorkspaceId(workspace.id)}
                                          data-testid={importSelectors.workspaceRemoveButton}
                                        />
                                      </Tooltip>
                                    </div>
                                    {isDirectoryRoot && !isRootCollapsed
                                      ? renderWorkspaceEntries(workspace.id, '', 1)
                                      : null}
                                  </div>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )
              },
              {
                key: 'web',
                label: (
                  <span>
                    {t(($) => $.settings.webpage, { value1: webCount })}
                    {embeddingIndex?.staleWebCount ? (
                      <span className="ml-2 rounded-full bg-[var(--notion-yellow-bg)] px-2 py-0.5 text-[12px] text-[var(--notion-yellow)]">
                        {t(($) => $.settings.embedding.stale)}
                      </span>
                    ) : null}
                  </span>
                ),
                children: (
                  <WebSourcesSettingsPanel
                    key={indexRevision}
                    indexSpeed={indexSpeed}
                    staleIndexCount={embeddingIndex?.staleWebCount ?? 0}
                    focusIndex={selectedTabKey === 'web' && searchParams.get('focus') === 'index'}
                    embedded
                    hasVectorModel={hasVectorModel}
                    vectorModelStatus={vectorModelError || vectorModelStatus}
                    onVectorModelSettingsOpen={() => navigate('/settings/vector')}
                    onSummaryChange={(summary) => setWebSourceCount(summary.web_count)}
                  />
                )
              }
            ]}
          />
        </div>
      </div>

      <Modal
        title={t(($) => $.settings.removeFileLocation)}
        open={Boolean(deleteWorkspaceId)}
        maskClosable={false}
        onCancel={() => setDeleteWorkspaceId(null)}
        onOk={() => void handleDeleteWorkspace()}
        okText={t(($) => $.settings.remove)}
        okButtonProps={{
          danger: true,
          'data-testid': importSelectors.workspaceDeleteConfirmButton
        }}
        cancelText={t(($) => $.common.cancel)}
        cancelButtonProps={{ 'data-testid': importSelectors.workspaceDeleteCancelButton }}
        className="[&_.ant-modal-content]:!rounded-[8px]"
      >
        <p className="mb-0 text-[var(--notion-text-soft)]">
          {t(($) => $.settings.thisPathWillNoLongerBeASourceRoot)}
        </p>
      </Modal>
      <IndexPrepareCancelModal
        open={fileCancelModalOpen}
        confirmTestId={importSelectors.workspaceIndexCancelConfirmButton}
        continueTestId={importSelectors.workspaceIndexCancelContinueButton}
        onStop={() => void handleConfirmFilePrepareCancel()}
        onContinue={() => setFileCancelModalOpen(false)}
      />
    </div>
  )
}

export default WorkspaceSettingsPanel
