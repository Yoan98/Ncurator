import * as arrow from 'apache-arrow'
import {
  DocumentRecord as SharedDocumentRecord,
  WebSourceIdentityKind,
  WebSourceIndexStatus,
  WebSourceRecord,
  WorkspaceListItem,
  WorkspaceSource,
  WorkspaceFileIndexRecord,
  WorkspaceTreeEntry,
  WorkspaceFileSummary,
  WorkspaceFileIndexStatus,
  WorkspaceWebSummary,
  SelectedReference,
  WorkspaceIndexJobAction,
  WorkspaceIndexJobGetRequest,
  WorkspaceIndexJobPhase,
  WorkspaceIndexJobRecord,
  WorkspaceIndexJobResponse,
  WorkspaceIndexJobSourceKind,
  WorkspaceIndexJobStatus,
  WorkspaceListResponse,
  WorkspaceTreeListResponse,
  ReferenceItemListResponse,
  WebSourceListResponse,
  CreateWorkspaceSourceRequest,
  WorkspaceMutationResponse,
  PickDirectoryResponse,
  DeleteWorkspaceSourceResponse,
  ListWorkspaceTreeRequest,
  ListWorkspaceDirectoryRequest,
  WorkspaceDirectoryListResponse,
  WorkspaceJobResponse,
  WorkspaceIndexCancelRequest,
  WorkspaceIndexPrepareSessionBeginRequest,
  DeleteWebSourceRequest,
  DeleteWebSourceResponse,
  ListReferenceItemsRequest,
  SearchResult,
  DocumentListResponse,
  ChunkListResponse,
  Partner,
  PartnerListItem,
  PartnerCreateRequest,
  PartnerCreateResponse,
  PartnerUpdateRequest,
  PartnerUpdateResponse,
  PartnerClearContextRequest,
  PartnerClearContextResponse,
  PartnerSetPinnedRequest,
  PartnerAvatarShape,
  PartnerAvatarColor,
  AttachmentPickRequest,
  AttachmentPickResponse,
  AttachmentCreateFromPathRequest,
  AttachmentProcessResponse,
  AttachmentSaveRequest,
  PartnerSnapshotRequest,
  PartnerSnapshotResponse,
  PartnerOpenRequest,
  PartnerOpenResponse,
  PartnerUiStateSaveRequest,
  PartnerUiStateSaveResponse,
  PartnerRunSummariesRequest,
  PartnerRunSummariesResponse,
  ChatSubmitRequest,
  ChatSubmitResponse,
  ChatTurnRetractLatestRequest,
  ChatTurnRetractLatestResponse,
  LLMConfig,
  LlmRuntimeConfig,
  LlmModelListResponse,
  ListOpenWithApplicationsRequest,
  ListOpenWithApplicationsResponse,
  OpenFileWithApplicationRequest,
  OpenFileWithApplicationResponse,
  AppSettings,
  AiRunCancelResponse,
  AiRunApprovalBatchDecisionRequest,
  AiRunApprovalBatchDecisionResponse,
  ListAiFileChangeRecordsRequest,
  ListAiFileChangeRecordsResponse,
  GetAiFileChangeRecordRequest,
  GetAiFileChangeRecordResponse,
  RevertAiFileChangeRequest,
  RevertAiFileChangeResponse,
  WorkbenchUiStateResponse,
  WorkbenchUiStateSaveRequest
} from '../../shared/types'
export type {
  WebSourceIdentityKind,
  WebSourceIndexStatus,
  WebSourceRecord,
  WorkspaceListItem,
  WorkspaceSource,
  WorkspaceFileIndexRecord,
  WorkspaceTreeEntry,
  WorkspaceFileSummary,
  WorkspaceFileIndexStatus,
  WorkspaceWebSummary,
  SelectedReference,
  WorkspaceIndexJobAction,
  WorkspaceIndexJobGetRequest,
  WorkspaceIndexJobPhase,
  WorkspaceIndexJobRecord,
  WorkspaceIndexJobResponse,
  WorkspaceIndexJobSourceKind,
  WorkspaceIndexJobStatus,
  WorkspaceListResponse,
  WorkspaceTreeListResponse,
  ReferenceItemListResponse,
  WebSourceListResponse,
  CreateWorkspaceSourceRequest,
  WorkspaceMutationResponse,
  PickDirectoryResponse,
  DeleteWorkspaceSourceResponse,
  ListWorkspaceTreeRequest,
  WorkspaceJobResponse,
  WorkspaceIndexCancelRequest,
  WorkspaceIndexPrepareSessionBeginRequest,
  DeleteWebSourceRequest,
  DeleteWebSourceResponse,
  ListReferenceItemsRequest,
  SearchResult,
  DocumentListResponse,
  ChunkListResponse,
  Partner,
  PartnerListItem,
  PartnerCreateRequest,
  PartnerCreateResponse,
  PartnerUpdateRequest,
  PartnerUpdateResponse,
  PartnerClearContextRequest,
  PartnerClearContextResponse,
  PartnerSetPinnedRequest,
  PartnerAvatarShape,
  PartnerAvatarColor,
  AttachmentPickRequest,
  AttachmentPickResponse,
  AttachmentCreateFromPathRequest,
  AttachmentProcessResponse,
  AttachmentSaveRequest,
  PartnerSnapshotRequest,
  PartnerSnapshotResponse,
  PartnerOpenRequest,
  PartnerOpenResponse,
  PartnerUiStateSaveRequest,
  PartnerUiStateSaveResponse,
  PartnerRunSummariesRequest,
  PartnerRunSummariesResponse,
  ChatSubmitRequest,
  ChatSubmitResponse,
  ChatTurnRetractLatestRequest,
  ChatTurnRetractLatestResponse,
  LLMConfig,
  LlmRuntimeConfig,
  LlmModelListResponse,
  ListOpenWithApplicationsRequest,
  ListOpenWithApplicationsResponse,
  OpenFileWithApplicationRequest,
  OpenFileWithApplicationResponse,
  AppSettings,
  AiRunCancelResponse,
  AiRunApprovalBatchDecisionRequest,
  AiRunApprovalBatchDecisionResponse,
  ListAiFileChangeRecordsRequest,
  ListAiFileChangeRecordsResponse,
  GetAiFileChangeRecordRequest,
  GetAiFileChangeRecordResponse,
  RevertAiFileChangeRequest,
  RevertAiFileChangeResponse,
  ListWorkspaceDirectoryRequest,
  WorkspaceDirectoryListResponse,
  WorkbenchUiStateResponse,
  WorkbenchUiStateSaveRequest
}

export type DocumentRecord = SharedDocumentRecord & {
  embedding_identity?: string
  embedding_dim?: number
  embedding_error?: string
}

/**
 * LanceDB Table Configuration
 */
export interface TableConfig {
  name: string
  schema: arrow.Schema
  scalarIndexColumns?: string[]
  vectorIndexConfig?: {
    column: string
    options?: Record<string, unknown>
  }
  ftsIndexConfig?: {
    column: string
    options?: Record<string, unknown>
  }
}

/**
 * Document chunk input for indexing
 */
export interface ChunkInput {
  text: string
  id: string
  document_id: string
  workspace_id: string
  document_name: string
  source_type: string
  metadata: {
    page: number
  }
}
