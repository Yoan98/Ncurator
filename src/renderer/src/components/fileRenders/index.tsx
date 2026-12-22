import { t } from '../../i18n'
import React, { useEffect, useRef, useState } from 'react'
import { Empty, Modal, Spin } from 'antd'
import DocViewer from 'react-doc-viewer'
import CustomPDFRenderer from './pdf'
import { CustomMarkdownRenderer, CustomPlainTextRenderer } from './markdown'
import CustomDocxRenderer, { DocxPreview } from './docx'
import CustomPptxRenderer from './pptx'
import CustomImageRenderer from './image'
import CustomXlsxRenderer from './xlsx'
import { prepareFileRenderDocument } from './utils'
import { getPreviewTypeLabel, resolveRegisteredPreviewType } from './capabilities'
import VideoPreview from '../media/VideoPreview'
import AudioPreview from '../media/AudioPreview'
import HtmlPreview from '../media/HtmlPreview'
import type {
  FileRenderDocument,
  LoadedFileRenderDocument,
  UnsupportedFileRenderDocument
} from './types'
export type { FileRenderDocument, FileRenderMetadata } from './types'

type FileRenderViewerProps = {
  documents: FileRenderDocument[]
  emptyText?: string
  className?: string
  framed?: boolean
  actionsContainer?: HTMLElement | null
}

type FileRenderProps = {
  open: boolean
  documents: FileRenderDocument[]
  onCancel: () => void
  title?: string
  modalTestId?: string
}

const getDocumentsSignature = (documents: FileRenderDocument[]): string =>
  documents
    .map((document) =>
      [
        document.filePath,
        document.fileName,
        document.uri,
        document.fileType,
        document.contentRevision,
        document.editable ? 'editable' : '',
        document.metadata ? JSON.stringify(document.metadata) : ''
      ].join('\u0000')
    )
    .join('\u0001')

const getPreviewErrorMessage = (error: unknown): string =>
  error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : t(($) => $.common.unknownError)

const usePreparedDocuments = (
  documents: FileRenderDocument[]
): {
  documents: LoadedFileRenderDocument[]
  loading: boolean
  errorMessage: string | null
  unsupportedDocument: UnsupportedFileRenderDocument | null
} => {
  const [loadedDocuments, setLoadedDocuments] = useState<LoadedFileRenderDocument[]>([])
  const [loading, setLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [unsupportedDocument, setUnsupportedDocument] =
    useState<UnsupportedFileRenderDocument | null>(null)
  const latestDocumentsRef = useRef(documents)
  const lastSignatureRef = useRef('')
  const documentsSignature = getDocumentsSignature(documents)

  if (lastSignatureRef.current !== documentsSignature) {
    lastSignatureRef.current = documentsSignature
    latestDocumentsRef.current = documents
  }

  useEffect(() => {
    const documentsToLoad = latestDocumentsRef.current
    let createdUrls: string[] = []

    const cleanupUrls = (): void => {
      createdUrls.forEach((url) => URL.revokeObjectURL(url))
      createdUrls = []
    }

    if (documentsToLoad.length === 0) {
      cleanupUrls()
      setLoadedDocuments([])
      setLoading(false)
      setErrorMessage(null)
      setUnsupportedDocument(null)
      return cleanupUrls
    }

    let cancelled = false

    const loadDocuments = async (): Promise<void> => {
      setLoading(true)
      setErrorMessage(null)
      setUnsupportedDocument(null)
      cleanupUrls()

      try {
        const preparedDocuments = await Promise.all(
          documentsToLoad.map((document) => prepareFileRenderDocument(document, createdUrls))
        )
        const validDocuments = preparedDocuments
          .filter((result) => result.status === 'ready')
          .map((result) => result.document)
          .filter((document) => Boolean(document.uri))
        const firstUnsupported =
          preparedDocuments.find((result) => result.status === 'unsupported') || null
        if (!cancelled) {
          setLoadedDocuments(validDocuments)
          setUnsupportedDocument(firstUnsupported)
          setErrorMessage(null)
        } else {
          cleanupUrls()
        }
      } catch (error) {
        console.error('Failed to load file preview', error)
        if (!cancelled) {
          setLoadedDocuments([])
          setUnsupportedDocument(null)
          setErrorMessage(getPreviewErrorMessage(error))
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    void loadDocuments()

    return () => {
      cancelled = true
      cleanupUrls()
    }
  }, [documentsSignature])

  return {
    documents: loadedDocuments,
    loading,
    errorMessage,
    unsupportedDocument
  }
}

const renderers = [
  CustomPDFRenderer,
  CustomMarkdownRenderer,
  CustomPlainTextRenderer,
  CustomDocxRenderer,
  CustomPptxRenderer,
  CustomImageRenderer,
  CustomXlsxRenderer
]

const FileRenderViewerBase: React.FC<FileRenderViewerProps> = ({
  documents,
  emptyText = t(($) => $.editors.selectAFileToViewItsContentsHere),
  className,
  actionsContainer,
  framed = true
}) => {
  const singleDocument = documents.length === 1 ? documents[0] : undefined
  const specialType = singleDocument
    ? resolveRegisteredPreviewType(
        singleDocument.fileName || '',
        singleDocument.fileType,
        undefined,
        singleDocument.filePath || singleDocument.uri
      )
    : null
  const special = singleDocument && (specialType === 'html' || specialType === 'video' || specialType === 'audio')
  const {
    documents: loadedDocuments,
    loading,
    errorMessage,
    unsupportedDocument
  } = usePreparedDocuments(special ? [] : documents)
  const surfaceClassName = framed
    ? `rounded-[8px] border border-[var(--notion-line)] bg-[var(--notion-page)] ${className || ''}`
    : `bg-[var(--notion-page)] ${className || ''}`

  if (special) {
    const source = singleDocument.filePath || singleDocument.uri || ''
    return (
      <div className={`h-full overflow-hidden ${surfaceClassName}`}>
        {specialType === 'html' ? (
          <HtmlPreview filePath={source} revision={singleDocument.contentRevision} />
        ) : specialType === 'audio' ? (
          <AudioPreview
            key={`${source}:${singleDocument.contentRevision || 0}`}
            source={source}
            name={singleDocument.fileName}
          />
        ) : (
          <VideoPreview
            key={`${source}:${singleDocument.contentRevision || 0}`}
            source={source}
            name={singleDocument.fileName}
            actionsContainer={actionsContainer}
          />
        )}
      </div>
    )
  }

  if (documents.length === 0) {
    return (
      <div
        className={`flex h-full items-center justify-center ${
          framed
            ? 'rounded-[8px] border border-dashed border-[var(--notion-line)] bg-[var(--notion-surface)]'
            : 'bg-[var(--notion-page)]'
        } ${className || ''}`}
      >
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={<span className="text-[var(--notion-text-soft)]">{emptyText}</span>}
        />
      </div>
    )
  }

  if (loading) {
    return (
      <div
        className={`flex h-full items-center justify-center ${
          framed
            ? 'rounded-[8px] border border-[var(--notion-line)] bg-[var(--notion-page)]'
            : 'bg-[var(--notion-page)]'
        } ${className || ''}`}
      >
        <Spin size="large" />
      </div>
    )
  }

  if (loadedDocuments.length === 0) {
    const unsupportedType = unsupportedDocument
      ? getPreviewTypeLabel(unsupportedDocument.fileName, unsupportedDocument.fileType)
      : null
    return (
      <div
        className={`flex h-full items-center justify-center ${
          framed
            ? 'rounded-[8px] border border-[var(--notion-line)] bg-[var(--notion-page)]'
            : 'bg-[var(--notion-page)]'
        } ${className || ''}`}
      >
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <span className="max-w-[420px] whitespace-pre-wrap break-words text-[var(--notion-text-soft)]">
              {errorMessage
                ? errorMessage === t(($) => $.editors.fileDeleted)
                  ? errorMessage
                  : t(($) => $.editors.filePreviewUnavailable, { value1: errorMessage })
                : unsupportedType
                  ? t(($) => $.editors.previewIsNotSupportedForFiles, {
                      value1: unsupportedType
                    })
                  : t(($) => $.editors.filePreviewUnavailable2)}
            </span>
          }
        />
      </div>
    )
  }

  return (
    <div className={`h-full overflow-hidden ${surfaceClassName}`}>
      {loadedDocuments.length === 1 && loadedDocuments[0].fileType === 'docx' ? (
        // DocViewer remounts its renderer on window resize, losing the active selection editor.
        <DocxPreview document={loadedDocuments[0]} />
      ) : (
        <DocViewer
          className="h-full w-full"
          style={{ height: '100%', width: '100%' }}
          documents={loadedDocuments}
          pluginRenderers={renderers}
          config={{
            header: {
              disableHeader: true,
              disableFileName: true,
              retainURLParams: false
            }
          }}
        />
      )}
    </div>
  )
}

export const FileRenderViewer = React.memo(
  FileRenderViewerBase,
  (previous, next) =>
    previous.emptyText === next.emptyText &&
    previous.className === next.className &&
    previous.framed === next.framed &&
    previous.actionsContainer === next.actionsContainer &&
    getDocumentsSignature(previous.documents) === getDocumentsSignature(next.documents)
)

const FileRender: React.FC<FileRenderProps> = ({
  open,
  documents,
  onCancel,
  title,
  modalTestId
}) => {
  return (
    <Modal
      className="file-preview-modal"
      width="72vw"
      styles={{ body: { height: '72vh', minHeight: 480, padding: 4, overflow: 'hidden' } }}
      destroyOnClose
      footer={null}
      title={title || documents[0]?.fileName || t(($) => $.editors.filePreview)}
      open={open}
      onCancel={onCancel}
      data-testid={modalTestId}
    >
      <FileRenderViewer documents={documents} />
    </Modal>
  )
}

export default FileRender
