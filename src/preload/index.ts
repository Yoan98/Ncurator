import {
  REMOTE_COMMAND,
  REMOTE_SELECTION,
  REMOTE_PROCESS,
  type ProcessSnapshot,
  type RemoteSelection
} from '../shared/remoteControl'
import { CLIENT_PERFORMANCE_CHANNEL } from '../shared/clientPerformance'
import type { BrowserCommand, BrowserFindResult } from '../shared/browserActions'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { WpsIntegrationNotice } from '../shared/wpsIntegration'
import { electronAPI } from '@electron-toolkit/preload'
import type {
  AiLlmIoRecord,
  AiRunEvent,
  AppStartupStatus,
  StartupProgress,
  AppUpdateSnapshot,
  BrowserTabState,
  JsonValue,
  WorkspaceIndexJobRecord
} from '../shared/types'
import {
  APP_QUIT_CHANNEL,
  APP_STARTUP_GET_STATUS_CHANNEL,
  APP_UPDATE_CHECK_CHANNEL,
  APP_UPDATE_DOWNLOAD_CHANNEL,
  APP_UPDATE_GET_SNAPSHOT_CHANNEL,
  APP_UPDATE_INSTALL_CHANNEL,
  APP_UPDATE_STATUS_CHANNEL,
  APP_THEME_CHANGED_CHANNEL
} from '../shared/constants'
import type { AppResolvedTheme } from '../shared/appPreferences'
import type { DesktopApi, DownloadProgress } from './api'
import {
  DESKTOP_ACCOUNT_CHANGED,
  DESKTOP_ACCOUNT_COMMAND,
  type DesktopAccountSnapshot
} from '../shared/desktopAccount'
import { MANAGED_MODELS_GET } from '../shared/managedModels'
import { isModelSource, type ModelSource } from '../shared/modelSources'

const isE2EFixtureMode = process.env.NCURATOR_E2E_MODE === '1'
const isE2EObserverEnabled = isE2EFixtureMode || process.env.NCURATOR_E2E_OBSERVER === '1'
const downloadProgressListeners = new Set<(progressData: DownloadProgress) => void>()
const workspaceIndexJobProgressListeners = new Set<(job: WorkspaceIndexJobRecord) => void>()
const appUpdateFixtureListeners = new Set<(snapshot: AppUpdateSnapshot) => void>()
const systemNotificationPartnerListeners = new Set<(partnerId: string) => void>()
let pendingSystemNotificationPartnerId: string | null = null
const APP_UPDATE_E2E_SET_SNAPSHOT_EVENT = 'ncurator-e2e-app-update-set-snapshot'

let appUpdateFixtureSnapshot: AppUpdateSnapshot = {
  status: 'idle',
  currentVersion: '0.1.0',
  isPackaged: true,
  updateSupported: true,
  platform: process.platform
}

const waitForAppUpdateFixtureStep = async (): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, 1_000))
}

const setAppUpdateFixtureSnapshot = (snapshot: AppUpdateSnapshot): void => {
  appUpdateFixtureSnapshot = { ...snapshot }
  for (const listener of appUpdateFixtureListeners) {
    listener({ ...appUpdateFixtureSnapshot })
  }
}

const emitE2EIpcCall = (name: string, payload?: JsonValue): void => {
  if (!isE2EObserverEnabled) return
  window.dispatchEvent(
    new CustomEvent('ncurator-e2e-ipc-call', {
      detail: {
        name,
        payload
      }
    })
  )
}

const emitE2EAiRunEvent = (event: AiRunEvent): void => {
  if (!isE2EObserverEnabled) return
  window.dispatchEvent(
    new CustomEvent<AiRunEvent>('ncurator-e2e-ai-run-event', {
      detail: event
    })
  )
}

const emitE2ELlmIo = (record: AiLlmIoRecord): void => {
  if (!isE2EObserverEnabled) return
  window.dispatchEvent(
    new CustomEvent<AiLlmIoRecord>('ncurator-e2e-llm-io', {
      detail: record
    })
  )
}

const emitDownloadProgress = (payload: DownloadProgress): void => {
  for (const listener of downloadProgressListeners) {
    listener(payload)
  }
}

ipcRenderer.on(
  'system-notification-open-session',
  (_event, partnerId: string, interactionId?: string) => {
    if (interactionId)
      window.sessionStorage.setItem('ncurator.pending-notification-interaction', interactionId)
    else window.sessionStorage.removeItem('ncurator.pending-notification-interaction')
    pendingSystemNotificationPartnerId = partnerId
    for (const listener of systemNotificationPartnerListeners) listener(partnerId)
  }
)

if (isE2EObserverEnabled) {
  ipcRenderer.on('ai-run-event', (_event: Electron.IpcRendererEvent, data: AiRunEvent) => {
    emitE2EAiRunEvent(data)
  })
  ipcRenderer.on('e2e-llm-io', (_event: Electron.IpcRendererEvent, data: AiLlmIoRecord) => {
    emitE2ELlmIo(data)
  })
}

if (isE2EFixtureMode) {
  window.addEventListener(APP_UPDATE_E2E_SET_SNAPSHOT_EVENT, (event) => {
    const detail = (event as CustomEvent<string>).detail
    if (typeof detail !== 'string') return
    try {
      setAppUpdateFixtureSnapshot(JSON.parse(detail) as AppUpdateSnapshot)
    } catch (error) {
      console.error('Failed to apply app update E2E snapshot', error)
    }
  })
}

// Custom APIs for renderer
const api: DesktopApi = {
  remoteControl: (command) => ipcRenderer.invoke(REMOTE_COMMAND, command),
  voicePack: (action) => ipcRenderer.invoke('voice-pack', action),
  onVoiceProgress: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: number) => listener(value)
    ipcRenderer.on('voice-progress', receive)
    return () => ipcRenderer.removeListener('voice-progress', receive)
  },
  onRemoteProcess: (project) => {
    ipcRenderer.on(REMOTE_PROCESS, (event, snapshot: ProcessSnapshot) => {
      const port = event.ports[0]
      if (!port) return
      void project(snapshot)
        .then(
          (rows) => port.postMessage(rows),
          () => port.postMessage(null)
        )
        .finally(() => port.close())
    })
  },
  onRemoteSelection: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, change: RemoteSelection) => listener(change)
    ipcRenderer.on(REMOTE_SELECTION, receive)
    return () => ipcRenderer.removeListener(REMOTE_SELECTION, receive)
  },
  desktopAccount: (command) => ipcRenderer.invoke(DESKTOP_ACCOUNT_COMMAND, command),
  imagePriceRangeGet: () => ipcRenderer.invoke(MANAGED_MODELS_GET, 'image'),
  managedModelsGet: () => ipcRenderer.invoke(MANAGED_MODELS_GET),
  onDesktopAccountChanged(listener) {
    const receive = (_event: Electron.IpcRendererEvent, snapshot: DesktopAccountSnapshot) =>
      listener(snapshot)
    ipcRenderer.on(DESKTOP_ACCOUNT_CHANGED, receive)
    return () => ipcRenderer.removeListener(DESKTOP_ACCOUNT_CHANGED, receive)
  },
  appStartupGetStatus: () =>
    ipcRenderer.invoke(APP_STARTUP_GET_STATUS_CHANNEL) as Promise<AppStartupStatus>,
  onStartupProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: StartupProgress): void =>
      callback(progress)
    ipcRenderer.on('startup-progress', listener)
    return () => ipcRenderer.removeListener('startup-progress', listener)
  },
  startupAction: (action, detail) => ipcRenderer.invoke('startup-action', action, detail),
  appQuit: () => ipcRenderer.invoke(APP_QUIT_CHANNEL),
  ingestWeb: (payload): Promise<{ success: boolean; count?: number; error?: string }> =>
    ipcRenderer.invoke('ingest-web', payload),
  ingestWebs: (payload): Promise<{ success: boolean; created?: number; error?: string }> =>
    ipcRenderer.invoke('ingest-webs', payload),
  openExternal: async (url: string): Promise<{ success: boolean; error?: string }> => {
    emitE2EIpcCall('openExternal', String(url || '').trim())
    try {
      const response = (await ipcRenderer.invoke('open-external', url)) as {
        success: boolean
        error?: string
      }
      emitE2EIpcCall('openExternalResult', response)
      return response
    } catch (error) {
      const response = {
        success: false,
        error: error instanceof Error ? error.message : String(error)
      }
      emitE2EIpcCall('openExternalResult', response)
      return response
    }
  },
  openPath: (filePath: string): Promise<{ success: boolean; error?: string }> => {
    const safePath = String(filePath || '').trim()
    emitE2EIpcCall('openPath', safePath)
    return ipcRenderer.invoke('open-path', filePath)
  },
  fileWatchStart: (payload) => {
    emitE2EIpcCall('fileWatchStart', { filePath: String(payload.filePath || '').trim() })
    return ipcRenderer.invoke('file-watch-start', payload)
  },
  fileWatchCheck: (payload) => {
    emitE2EIpcCall('fileWatchCheck', { watchId: String(payload.watchId || '').trim() })
    return ipcRenderer.invoke('file-watch-check', payload)
  },
  fileWatchStop: (payload) => {
    emitE2EIpcCall('fileWatchStop', { watchId: String(payload.watchId || '').trim() })
    return ipcRenderer.invoke('file-watch-stop', payload)
  },
  onFileWatchChange: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, change: Parameters<typeof cb>[0]): void =>
      cb(change)
    ipcRenderer.on('file-watch-changed', listener)
    return () => {
      ipcRenderer.removeListener('file-watch-changed', listener)
    }
  },
  revealPath: (filePath: string): Promise<{ success: boolean; error?: string }> => {
    const safePath = String(filePath || '').trim()
    emitE2EIpcCall('revealPath', safePath)
    return ipcRenderer.invoke('reveal-path', filePath)
  },
  pickDirectory: async () => {
    emitE2EIpcCall('pickDirectory')
    const response = await ipcRenderer.invoke('pick-directory')
    emitE2EIpcCall('pickDirectoryResult', response)
    return response
  },
  pickFile: (defaultPath?: string) => ipcRenderer.invoke('pick-file', defaultPath),
  getFileReview: (payload) => ipcRenderer.invoke('file-review-get', payload),
  getFileReviewVersion: (payload) => ipcRenderer.invoke('file-review-version', payload),
  openFileReviewLocation: (payload) => ipcRenderer.invoke('file-review-open-location', payload),
  setPreferredOpenApplication: (payload) => ipcRenderer.invoke('open-with-set-preferred', payload),
  onWpsIntegrationNotice: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, notice: WpsIntegrationNotice): void =>
      cb(notice)
    ipcRenderer.on('wps-integration-notice', listener)
    return () => ipcRenderer.removeListener('wps-integration-notice', listener)
  },
  onOpenWithPreferenceChanged: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, extension: string): void => cb(extension)
    ipcRenderer.on('open-with-preference-changed', listener)
    return () => ipcRenderer.removeListener('open-with-preference-changed', listener)
  },
  listOpenWithApplications: (payload) => {
    emitE2EIpcCall('listOpenWithApplications', {
      filePath: String(payload.filePath || '').trim()
    })
    return ipcRenderer.invoke('list-open-with-applications', payload)
  },
  openFileWithApplication: (payload) => {
    emitE2EIpcCall('openFileWithApplication', {
      filePath: String(payload.filePath || '').trim(),
      applicationId: String(payload.applicationId || '').trim()
    })
    return ipcRenderer.invoke('open-file-with-application', payload)
  },
  workspaceExclusions: () => ipcRenderer.invoke('workspace-exclusions'),
  workspaceSetExclusions: (paths) => ipcRenderer.invoke('workspace-set-exclusions', paths),
  workspaceClearIndex: () => ipcRenderer.invoke('workspace-clear-index'),
  workspaceList: () => ipcRenderer.invoke('workspace-list'),
  workspaceCreate: (payload) => ipcRenderer.invoke('workspace-create', payload),
  workspaceSetRootPath: (payload) => ipcRenderer.invoke('workspace-set-root-path', payload),
  workspaceDelete: (workspaceId: string) => ipcRenderer.invoke('workspace-delete', workspaceId),
  workspaceTree: (payload) => ipcRenderer.invoke('workspace-tree', payload),
  workspaceDirectoryList: (payload) => {
    emitE2EIpcCall('workspaceDirectoryList', {
      workspaceId: String(payload.workspaceId || '').trim(),
      relativePath: String(payload.relativePath || '')
    })
    return ipcRenderer.invoke('workspace-directory-list', payload)
  },
  workspaceFileRename: (payload) => ipcRenderer.invoke('workspace-file-rename', payload),
  workspaceFileCreate: (payload) => ipcRenderer.invoke('workspace-file-create', payload),
  workspaceFileTrash: (payload) => ipcRenderer.invoke('workspace-file-trash', payload),
  workspaceScan: (payload) => {
    emitE2EIpcCall('workspaceScan', {
      workspaceId: String(payload.workspaceId || '').trim()
    })
    return ipcRenderer.invoke('workspace-scan', payload)
  },
  workspacePrepare: (payload) => {
    emitE2EIpcCall('workspacePrepare', {
      workspaceId: String(payload.workspaceId || '').trim()
    })
    return ipcRenderer.invoke('workspace-prepare', payload)
  },
  workspaceIndexPrepareSessionBegin: (payload) =>
    ipcRenderer.invoke('workspace-index-prepare-session-begin', payload),
  workspaceIndexCancel: (payload) => {
    emitE2EIpcCall('workspaceIndexCancel', {
      sourceKind: payload.sourceKind
    })
    return ipcRenderer.invoke('workspace-index-cancel', payload)
  },
  workspaceIndexJobGet: (payload) => ipcRenderer.invoke('workspace-index-job-get', payload),
  onWorkspaceIndexJobProgress: (cb) => {
    workspaceIndexJobProgressListeners.add(cb)
    return () => {
      workspaceIndexJobProgressListeners.delete(cb)
    }
  },
  referenceItemList: (payload) => {
    emitE2EIpcCall('referenceItemList')
    return ipcRenderer.invoke('reference-item-list', payload)
  },
  webSourceList: (payload) => ipcRenderer.invoke('web-source-list', payload),
  webSourcesScan: (payload) => ipcRenderer.invoke('web-sources-scan', payload),
  webSourcesPrepare: (payload) => ipcRenderer.invoke('web-sources-prepare', payload),
  webSourceRefresh: async (payload) => {
    emitE2EIpcCall('webSourceRefresh', {
      webSourceId: String(payload.webSourceId || '').trim()
    })
    return ipcRenderer.invoke('web-source-refresh', payload)
  },
  webSourceDelete: (payload) => ipcRenderer.invoke('web-source-delete', payload),
  sourceListRefresh: (cb: () => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('source-list-refresh', listener)
    return () => {
      ipcRenderer.removeListener('source-list-refresh', listener)
    }
  },
  downloadModel: async (
    repoId: string,
    source?: ModelSource
  ): Promise<{ success: boolean; error?: string }> => {
    const safeRepoId = String(repoId || '').trim()
    const safeSource = source && isModelSource(source) ? source : undefined
    emitE2EIpcCall('downloadModel', {
      repoId: safeRepoId,
      ...(safeSource ? { source: safeSource } : {})
    })
    return ipcRenderer.invoke('download-model', repoId, safeSource)
  },
  onDownloadProgress: (cb) => {
    downloadProgressListeners.add(cb)
  },
  removeDownloadProgressListeners: () => {
    downloadProgressListeners.clear()
  },
  getActiveDownload: () => ipcRenderer.invoke('get-active-download'),
  deleteModel: (repoId: string): Promise<{ success: boolean; error?: string }> => {
    const safeRepoId = String(repoId || '').trim()
    emitE2EIpcCall('deleteModel', safeRepoId)
    return ipcRenderer.invoke('delete-model', repoId)
  },
  getModels: () => {
    emitE2EIpcCall('getModels')
    return ipcRenderer.invoke('get-models')
  },
  getEmbeddingStatus: () => ipcRenderer.invoke('get-embedding-status'),
  embeddingModelsGet: () => ipcRenderer.invoke('embedding-models-get'),
  embeddingModelSave: (input) => ipcRenderer.invoke('embedding-model-save', input),
  embeddingModelDelete: (id) => ipcRenderer.invoke('embedding-model-delete', id),
  embeddingModelSelect: (id) => ipcRenderer.invoke('embedding-model-select', id),
  embeddingModelTest: (input) => ipcRenderer.invoke('embedding-model-test', input),
  readFile: (filePath: string): Promise<Uint8Array> => ipcRenderer.invoke('read-file', filePath),
  previewHtmlOpen: (source) => ipcRenderer.invoke('preview-html-open', source),
  previewResourceRelease: (id) => ipcRenderer.invoke('preview-resource-release', id),
  previewVideoOpen: (request) => ipcRenderer.invoke('preview-video-open', request),
  previewVideoGet: (id) => ipcRenderer.invoke('preview-video-get', id),
  previewVideoFrames: (id) => ipcRenderer.invoke('preview-video-frames', id),
  previewVideoConvert: (request) => ipcRenderer.invoke('preview-video-convert', request),
  previewAudioOpen: (request) => ipcRenderer.invoke('preview-audio-open', request),
  previewAudioGet: (id) => ipcRenderer.invoke('preview-audio-get', id),
  previewAudioConvert: (request) => ipcRenderer.invoke('preview-audio-convert', request),
  fileExists: (filePath: string): Promise<boolean> => ipcRenderer.invoke('file-exists', filePath),
  canWriteOfficeFile: (filePath) => ipcRenderer.invoke('can-write-office-file', filePath),
  exportExcelFile: (payload) => ipcRenderer.invoke('export-excel-file', payload),
  writeExcelFile: (payload) => ipcRenderer.invoke('write-excel-file', payload),
  writeOfficeFile: (payload) => ipcRenderer.invoke('write-office-file', payload),
  writeTextFile: (payload) => {
    emitE2EIpcCall('writeTextFile', {
      filePath: String(payload?.filePath || '').trim()
    })
    return ipcRenderer.invoke('write-text-file', payload)
  },
  attachmentCover: (path, id) => ipcRenderer.invoke('attachment-cover', path, id),
  cancelAttachmentCover: (id) => ipcRenderer.send('cancel-attachment-cover', id),
  attachmentPick: (payload) => {
    emitE2EIpcCall('attachmentPick')
    return ipcRenderer.invoke('attachment-pick', payload)
  },
  attachmentGetSourcePath: (file) => webUtils.getPathForFile(file),
  attachmentCreateFromPath: (payload) => {
    emitE2EIpcCall('attachmentCreateFromPath')
    return ipcRenderer.invoke('attachment-create-from-path', payload)
  },
  attachmentSaveFile: (payload) => {
    emitE2EIpcCall('attachmentSaveFile')
    return ipcRenderer.invoke('attachment-save-file', payload)
  },

  // Chat & LLM
  partnerMemoryGet: (partnerId) => ipcRenderer.invoke('partner-memory-get', partnerId),
  partnerMemoryUpdate: (request) => ipcRenderer.invoke('partner-memory-update', request),
  onPartnerMemoryChanged: (callback) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      snapshot: import('../shared/partnerMemory').PartnerMemorySnapshot
    ): void => callback(snapshot)
    ipcRenderer.on('partner-memory-changed', handler)
    return () => ipcRenderer.removeListener('partner-memory-changed', handler)
  },
  partnerList: () => ipcRenderer.invoke('chat-session-list'),
  partnerCreate: (payload) => ipcRenderer.invoke('partner-create', payload),
  partnerUpdate: (payload) => ipcRenderer.invoke('partner-update', payload),
  partnerSave: (partner) => ipcRenderer.invoke('chat-session-save', partner),
  sideChatOpen: (owner) => ipcRenderer.invoke('side-chat-open', owner),
  sideChatClose: (ids) => ipcRenderer.invoke('side-chat-close', ids),
  partnerReorder: (ids) => ipcRenderer.invoke('partner-reorder', ids),
  partnerMarkViewed: (id: string) => ipcRenderer.invoke('chat-session-mark-viewed', id),
  partnerSetPinned: (payload) => ipcRenderer.invoke('chat-session-set-pinned', payload),
  partnerDelete: (id: string) => ipcRenderer.invoke('chat-session-delete', id),
  confirmDialogShow: (payload) => ipcRenderer.invoke('confirm-dialog-show', payload),
  confirmDialogClose: (dialogId) => ipcRenderer.invoke('confirm-dialog-close', dialogId),
  partnerMessageList: (partnerId: string) => ipcRenderer.invoke('chat-message-list', partnerId),
  officialSkillsList: () => ipcRenderer.invoke('official-skills-list'),
  officialSkillsPrepare: (id) => ipcRenderer.invoke('official-skills-prepare', id),
  officialSkillsCommit: (token) => ipcRenderer.invoke('official-skills-commit', token),
  officialSkillsCancel: (token) => ipcRenderer.invoke('official-skills-cancel', token),
  userSkillsList: () => ipcRenderer.invoke('user-skills-list'),
  onUserSkillsChanged: (callback) => {
    const handler = (): void => callback()
    ipcRenderer.on('user-skills-changed', handler)
    return () => ipcRenderer.removeListener('user-skills-changed', handler)
  },
  userSkillsImport: () => ipcRenderer.invoke('user-skills-import'),
  userSkillsCommitImport: (input) => ipcRenderer.invoke('user-skills-commit-import', input),
  userSkillsCancelImport: (token) => ipcRenderer.invoke('user-skills-cancel-import', token),
  userSkillsGet: (name) => ipcRenderer.invoke('user-skills-get', name),
  userSkillsPreviewResource: (source, relative) =>
    ipcRenderer.invoke('user-skills-preview-resource', source, relative),
  userSkillsOpenFolder: (source) => ipcRenderer.invoke('user-skills-open-folder', source),
  userSkillsUpdate: (input) => ipcRenderer.invoke('user-skills-update', input),
  userSkillsCreate: (input) => ipcRenderer.invoke('user-skills-create', input),
  userSkillsDelete: (name) => ipcRenderer.invoke('user-skills-delete', name),
  userSkillsGetEnabled: (partnerId) => ipcRenderer.invoke('user-skills-get-enabled', partnerId),
  scheduledTaskList: () => {
    emitE2EIpcCall('scheduledTaskList')
    return ipcRenderer.invoke('scheduled-task-list')
  },
  scheduledTaskSave: (payload) => {
    emitE2EIpcCall('scheduledTaskSave', {
      name: String(payload?.name || '').trim(),
      scheduleType: String(payload?.scheduleType || '').trim(),
      timeOfDay: String(payload?.timeOfDay || '').trim()
    })
    return ipcRenderer.invoke('scheduled-task-save', payload)
  },
  scheduledTaskDelete: (id: string) => {
    emitE2EIpcCall('scheduledTaskDelete', String(id || '').trim())
    return ipcRenderer.invoke('scheduled-task-delete', id)
  },
  scheduledTaskSetEnabled: (payload) => {
    emitE2EIpcCall('scheduledTaskSetEnabled', {
      id: String(payload?.id || '').trim(),
      enabled: Boolean(payload?.enabled)
    })
    return ipcRenderer.invoke('scheduled-task-set-enabled', payload)
  },
  scheduledTaskRunNow: (payload) => {
    emitE2EIpcCall('scheduledTaskRunNow', {
      id: String(payload?.id || '').trim()
    })
    return ipcRenderer.invoke('scheduled-task-run-now', payload)
  },
  scheduledTaskDismissBusyNotice: (payload) => {
    emitE2EIpcCall('scheduledTaskDismissBusyNotice', {
      id: String(payload?.id || '').trim()
    })
    return ipcRenderer.invoke('scheduled-task-dismiss-busy-notice', payload)
  },
  onPartnerListRefresh: (cb: () => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('chat-session-list-refresh', listener)
    return () => {
      ipcRenderer.removeListener('chat-session-list-refresh', listener)
    }
  },
  partnerOpen: (payload) => ipcRenderer.invoke('chat-session-open', payload),
  reportSlowOperation: (metric, startedAt, durationMs) =>
    ipcRenderer.send(CLIENT_PERFORMANCE_CHANNEL, metric, startedAt, durationMs),
  partnerUiStateSave: (payload) => ipcRenderer.invoke('chat-session-ui-state-save', payload),
  workbenchUiStateGet: () => ipcRenderer.invoke('workbench-ui-state-get'),
  workbenchUiStateSave: (payload) => ipcRenderer.invoke('workbench-ui-state-save', payload),
  partnerRunSummaries: (payload) => ipcRenderer.invoke('chat-session-run-summaries', payload),
  partnerSnapshotGet: (payload) => ipcRenderer.invoke('chat-session-snapshot-get', payload),
  partnerClearContext: (payload) => ipcRenderer.invoke('partner-clear-context', payload),
  partnerCachePreview: (payload) => ipcRenderer.invoke('partner-cache-preview', payload),
  partnerCacheCleanup: (payload) => {
    emitE2EIpcCall('partnerCacheCleanup')
    return ipcRenderer.invoke('partner-cache-cleanup', payload)
  },
  partnerCacheOpenDirectory: (payload) => {
    emitE2EIpcCall('partnerCacheOpenDirectory', payload)
    return ipcRenderer.invoke('partner-cache-open-directory', payload)
  },
  chatSubmit: (payload) => {
    emitE2EIpcCall('chatSubmit')
    return ipcRenderer.invoke('chat-submit', payload)
  },
  chatTurnRetractLatest: (payload) => ipcRenderer.invoke('chat-turn-retract-latest', payload),
  backgroundTaskList: (partnerId) => ipcRenderer.invoke('background-task-list', partnerId),
  backgroundTaskOutput: (request) => ipcRenderer.invoke('background-task-output', request),
  backgroundTaskTerminate: (request) => ipcRenderer.invoke('background-task-terminate', request),
  llmConfigList: () => {
    emitE2EIpcCall('llmConfigList')
    return ipcRenderer.invoke('llm-config-list')
  },
  llmConfigSave: (config) => ipcRenderer.invoke('llm-config-save', config),
  llmConfigDelete: (id: string) => ipcRenderer.invoke('llm-config-delete', id),
  llmConfigAddManualModel: (input) => ipcRenderer.invoke('llm-config-add-manual-model', input),
  llmConfigModelList: (id: string) => {
    emitE2EIpcCall('llmConfigModelList', id)
    return ipcRenderer.invoke('llm-config-model-list', id)
  },
  freeModelsGet: (options) => ipcRenderer.invoke('free-models-get', options),
  freeModelsRefresh: () => ipcRenderer.invoke('free-models-refresh'),
  presetModelsGet: (options) => ipcRenderer.invoke('preset-models-get', options),
  presetModelsRefresh: () => ipcRenderer.invoke('preset-models-refresh'),
  isE2EMode: () => isE2EObserverEnabled,
  appSettingsGet: () => ipcRenderer.invoke('app-settings-get'),
  computerUsePermission: (action) => ipcRenderer.invoke('computer-use-permission', action),
  appSettingsSave: (settings) => ipcRenderer.invoke('app-settings-save', settings),
  errorLogOpenDirectory: () => {
    emitE2EIpcCall('errorLogOpenDirectory')
    return ipcRenderer.invoke('error-log-open-directory')
  },

  aiRunCancel: (runId: string) => ipcRenderer.invoke('ai-run-cancel', runId),
  aiRunApprovalBatchDecide: (payload) => {
    emitE2EIpcCall('aiRunApprovalBatchDecide')
    return ipcRenderer.invoke('ai-run-approval-batch-decide', payload)
  },
  aiRunHumanInteractionSubmit: (payload) => {
    emitE2EIpcCall('aiRunHumanInteractionSubmit')
    return ipcRenderer.invoke('ai-run-human-interaction-submit', payload)
  },
  aiContextUsageGet: (payload) => ipcRenderer.invoke('ai-context-usage-get', payload),
  browserFind: (payload) => ipcRenderer.invoke('browser-find', payload),
  browserClearData: () => ipcRenderer.invoke('browser-clear-data'),
  onBrowserCommand: (fn) => {
    const listener = (_event: Electron.IpcRendererEvent, id: string, command: BrowserCommand) =>
      fn(id, command)
    ipcRenderer.on('browser-command', listener)
    return () => {
      ipcRenderer.removeListener('browser-command', listener)
    }
  },
  onBrowserFindResult: (fn) => {
    const listener = (_event: Electron.IpcRendererEvent, result: BrowserFindResult) => fn(result)
    ipcRenderer.on('browser-find-result', listener)
    return () => {
      ipcRenderer.removeListener('browser-find-result', listener)
    }
  },
  browserPanelSetBounds: (payload) => ipcRenderer.invoke('browser-panel-set-bounds', payload),
  browserPanelSetFollow: (payload) => ipcRenderer.send('browser-panel-set-follow', payload),
  browserTabList: (payload) => ipcRenderer.invoke('browser-tab-list', payload),
  browserTabCreate: (payload) => ipcRenderer.invoke('browser-tab-create', payload),
  browserTabActivate: (payload) => ipcRenderer.invoke('browser-tab-activate', payload),
  browserTabClose: (payload) => ipcRenderer.invoke('browser-tab-close', payload),
  browserTabNavigate: (payload) => ipcRenderer.invoke('browser-tab-navigate', payload),
  browserTabBack: (payload) => ipcRenderer.invoke('browser-tab-back', payload),
  browserTabForward: (payload) => ipcRenderer.invoke('browser-tab-forward', payload),
  browserPanelShow: (payload) => ipcRenderer.invoke('browser-panel-show', payload),
  browserPanelHide: (payload) => ipcRenderer.invoke('browser-panel-hide', payload),
  browserPanelOpenMenu: (payload) => ipcRenderer.invoke('browser-panel-open-menu', payload),
  browserPanelCloseMenu: () => ipcRenderer.invoke('browser-panel-close-menu'),
  browserPanelCapture: (payload) => ipcRenderer.invoke('browser-panel-capture', payload),
  browserPanelReload: (payload) => ipcRenderer.invoke('browser-panel-reload', payload),
  browserPanelStop: (payload) => ipcRenderer.invoke('browser-panel-stop', payload),
  browserPanelOpenExternal: (payload) => ipcRenderer.invoke('browser-panel-open-external', payload),
  browserPanelStateGet: (payload) => ipcRenderer.invoke('browser-panel-state-get', payload),
  browserPanelZoomIn: (payload) => ipcRenderer.invoke('browser-panel-zoom-in', payload),
  browserPanelZoomOut: (payload) => ipcRenderer.invoke('browser-panel-zoom-out', payload),
  browserPanelZoomReset: (payload) => ipcRenderer.invoke('browser-panel-zoom-reset', payload),
  aiFileChangeList: (payload) => ipcRenderer.invoke('ai-file-change-list', payload),
  aiFileChangeGet: (payload) => ipcRenderer.invoke('ai-file-change-get', payload),
  aiFileChangeRevert: (payload) => {
    emitE2EIpcCall('aiFileChangeRevert')
    return ipcRenderer.invoke('ai-file-change-revert', payload)
  },
  appUpdateGetSnapshot: () =>
    isE2EFixtureMode
      ? Promise.resolve({ ...appUpdateFixtureSnapshot })
      : ipcRenderer.invoke(APP_UPDATE_GET_SNAPSHOT_CHANNEL),
  appUpdateCheck: async () => {
    emitE2EIpcCall('appUpdateCheck')
    if (!isE2EFixtureMode) {
      return await ipcRenderer.invoke(APP_UPDATE_CHECK_CHANNEL)
    }

    setAppUpdateFixtureSnapshot({
      ...appUpdateFixtureSnapshot,
      status: 'checking',
      error: undefined
    })
    await waitForAppUpdateFixtureStep()
    setAppUpdateFixtureSnapshot({
      ...appUpdateFixtureSnapshot,
      status: 'available',
      availableVersion: '0.1.1',
      releaseName: 'v0.1.1',
      releaseDate: '2026-07-13T08:00:00.000Z'
    })
    return {
      success: true,
      snapshot: { ...appUpdateFixtureSnapshot }
    }
  },
  appUpdateDownload: async () => {
    emitE2EIpcCall('appUpdateDownload')
    if (!isE2EFixtureMode) {
      return await ipcRenderer.invoke(APP_UPDATE_DOWNLOAD_CHANNEL)
    }
    if (
      appUpdateFixtureSnapshot.status !== 'available' &&
      !(appUpdateFixtureSnapshot.status === 'error' && appUpdateFixtureSnapshot.availableVersion)
    ) {
      return {
        success: false,
        snapshot: { ...appUpdateFixtureSnapshot },
        error: '当前没有可下载的更新'
      }
    }
    setAppUpdateFixtureSnapshot({
      ...appUpdateFixtureSnapshot,
      status: 'downloading',
      progressPercent: undefined,
      transferredBytes: undefined,
      totalBytes: undefined,
      bytesPerSecond: undefined,
      error: undefined
    })
    await waitForAppUpdateFixtureStep()
    setAppUpdateFixtureSnapshot({
      ...appUpdateFixtureSnapshot,
      status: 'downloading',
      progressPercent: 42,
      transferredBytes: 42 * 1024 * 1024,
      totalBytes: 100 * 1024 * 1024,
      bytesPerSecond: 8 * 1024 * 1024
    })
    await waitForAppUpdateFixtureStep()
    setAppUpdateFixtureSnapshot({
      ...appUpdateFixtureSnapshot,
      status: 'downloaded',
      progressPercent: 100,
      transferredBytes: 100 * 1024 * 1024
    })
    return {
      success: true,
      snapshot: { ...appUpdateFixtureSnapshot }
    }
  },
  appUpdateInstall: async () => {
    emitE2EIpcCall('appUpdateInstall')
    if (!isE2EFixtureMode) {
      return await ipcRenderer.invoke(APP_UPDATE_INSTALL_CHANNEL)
    }
    if (appUpdateFixtureSnapshot.status !== 'downloaded') {
      return {
        success: false,
        snapshot: { ...appUpdateFixtureSnapshot },
        error: '更新包尚未下载完成'
      }
    }
    return {
      success: true,
      snapshot: { ...appUpdateFixtureSnapshot }
    }
  },
  onAppUpdateStatus: (cb: (snapshot: AppUpdateSnapshot) => void) => {
    if (isE2EFixtureMode) {
      appUpdateFixtureListeners.add(cb)
      return () => {
        appUpdateFixtureListeners.delete(cb)
      }
    }
    const listener = (_event: Electron.IpcRendererEvent, snapshot: AppUpdateSnapshot): void => {
      cb(snapshot)
    }
    ipcRenderer.on(APP_UPDATE_STATUS_CHANNEL, listener)
    return () => {
      ipcRenderer.removeListener(APP_UPDATE_STATUS_CHANNEL, listener)
    }
  },
  onAppThemeChanged: (cb: (theme: AppResolvedTheme) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, theme: AppResolvedTheme): void => {
      cb(theme)
    }
    ipcRenderer.on(APP_THEME_CHANGED_CHANNEL, listener)
    return () => {
      ipcRenderer.removeListener(APP_THEME_CHANGED_CHANNEL, listener)
    }
  },
  onAiRunEvent: (cb: (event: AiRunEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: AiRunEvent): void => {
      cb(data)
    }
    ipcRenderer.on('ai-run-event', listener)
    return () => {
      ipcRenderer.removeListener('ai-run-event', listener)
    }
  },

  onWindowPointerResync: (cb: (payload: { reason: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { reason: string }): void => {
      cb(payload)
    }
    ipcRenderer.on('window-pointer-resync', listener)
    return () => {
      ipcRenderer.removeListener('window-pointer-resync', listener)
    }
  },
  nudgeWindowCursor: () => {
    emitE2EIpcCall('nudgeWindowCursor')
    return ipcRenderer.invoke('window-cursor-nudge')
  },
  onSystemNotificationOpenPartner: (cb: (partnerId: string) => void) => {
    systemNotificationPartnerListeners.add(cb)
    if (pendingSystemNotificationPartnerId) {
      const partnerId = pendingSystemNotificationPartnerId
      pendingSystemNotificationPartnerId = null
      queueMicrotask(() => cb(partnerId))
    }
    return () => {
      systemNotificationPartnerListeners.delete(cb)
    }
  },
  onWorkbenchUiFlushRequest: (cb: () => void | Promise<void>) => {
    const listener = (_event: Electron.IpcRendererEvent, requestId: string): void => {
      void Promise.resolve(cb()).finally(() => {
        ipcRenderer.send('workbench-ui-flush-complete', requestId)
      })
    }
    ipcRenderer.on('workbench-ui-flush-request', listener)
    return () => {
      ipcRenderer.removeListener('workbench-ui-flush-request', listener)
    }
  },
  onBrowserPanelStateChange: (cb: (state: BrowserTabState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: BrowserTabState): void => {
      cb(state)
    }
    ipcRenderer.on('browser-panel-state-change', listener)
    return () => {
      ipcRenderer.removeListener('browser-panel-state-change', listener)
    }
  }
}

ipcRenderer.on('download-progress', (_event, data: DownloadProgress) => {
  emitDownloadProgress(data)
})

ipcRenderer.on('workspace-index-job-progress', (_event, data: WorkspaceIndexJobRecord) => {
  for (const listener of workspaceIndexJobProgressListeners) {
    listener(data)
  }
})

window.addEventListener('error', (event) => {
  void ipcRenderer.invoke('app-error-log-renderer', {
    message: event.message,
    stack: event.error instanceof Error ? event.error.stack : ''
  })
})

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason
  void ipcRenderer.invoke('app-error-log-renderer', {
    message: reason instanceof Error ? reason.message : String(reason || 'Unhandled rejection'),
    stack: reason instanceof Error ? reason.stack : ''
  })
})

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
