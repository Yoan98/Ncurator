import DocumentSelectionLayer from './selection/DocumentSelectionLayer'
import { pdfAdapter } from './selection/pdfAdapter'
import { useState, useEffect, useMemo, useRef } from 'react'
import { pdfjs, Document, Page } from 'react-pdf'
import { Pagination } from 'antd'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { DocRenderer, DocRendererProps } from 'react-doc-viewer'
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import type { LoadedFileRenderDocument } from './types'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

const createPageNumbers = (numPages: number): number[] => {
  return Array.from({ length: numPages }, (_, index) => index + 1)
}

const clampPageNumber = (pageNumber: number, numPages: number): number => {
  if (numPages <= 0) return 1
  return Math.min(Math.max(pageNumber, 1), numPages)
}

const CustomPDFRenderer: DocRenderer = ({ mainState }: DocRendererProps) => {
  const currentDocument = mainState.currentDocument as LoadedFileRenderDocument | undefined
  const [numPages, setNumPages] = useState(0)
  const [pageNumber, setPageNumber] = useState(1)
  const [selectionContainer, setSelectionContainer] = useState<HTMLDivElement | null>(null)
  const location = currentDocument?.metadata?.pdfLocation
  const searchPage = currentDocument?.metadata?.pageNumber
  const filePath = currentDocument?.filePath
  const fileData = currentDocument?.fileData
  const documentUri = currentDocument?.uri
  const documentFile = currentDocument?.file
  const file = useMemo(() => {
    // PDF.js transfers binary input to its worker. Keep a private copy and a stable
    // Document input so page/selection state updates do not reload a detached buffer.
    if (fileData instanceof Uint8Array || fileData instanceof ArrayBuffer) {
      return { data: fileData.slice(0) }
    }
    return documentUri || documentFile
  }, [fileData, documentUri, documentFile])
  const selectionAdapter = useMemo(
    () => (selectionContainer && filePath ? pdfAdapter(selectionContainer, filePath) : null),
    [selectionContainer, filePath]
  )
  const pageRefs = useRef<Record<number, HTMLDivElement | null>>({})
  const pageNumbers = useMemo(() => createPageNumbers(numPages), [numPages])

  useEffect(() => {
    setNumPages(0)
    setPageNumber(location?.page || searchPage || 1)
    pageRefs.current = {}
  }, [currentDocument, location, searchPage])

  useEffect(() => {
    if (numPages <= 0) return
    const targetPage = clampPageNumber(pageNumber, numPages)
    if (targetPage !== pageNumber) {
      setPageNumber(targetPage)
      return
    }

    window.requestAnimationFrame(() => {
      pageRefs.current[targetPage]?.scrollIntoView({
        block: 'start',
        inline: 'nearest'
      })
    })
  }, [numPages, pageNumber])

  if (!currentDocument) return null

  if (!file) return null

  const onDocumentLoadSuccess = (pdf: PDFDocumentProxy): void => {
    setNumPages(pdf.numPages)
  }

  const onDocumentLoadError = (error: Error): void => {
    console.error('Failed to render PDF preview', error)
  }

  const onPageChange = (page: number): void => {
    setPageNumber(clampPageNumber(page, numPages))
  }

  return (
    <div
      id="my-pdf-renderer"
      ref={setSelectionContainer}
      className="relative h-full w-full overflow-auto bg-[var(--notion-surface)] p-4"
    >
      <Document
        file={file}
        onLoadSuccess={onDocumentLoadSuccess}
        onLoadError={onDocumentLoadError}
        loading={
          <div className="flex h-full items-center justify-center text-[var(--notion-text-faint)]">
            Loading PDF...
          </div>
        }
        className="mx-auto flex w-fit flex-col items-center gap-4 pb-20"
      >
        {pageNumbers.map((page) => (
          <div
            key={page}
            ref={(element) => {
              pageRefs.current[page] = element
            }}
            data-pdf-page={page}
            className="relative shadow-none"
          >
            <Page
              pageNumber={page}
              renderTextLayer={true}
              renderAnnotationLayer={true}
              scale={1.0}
              onRenderSuccess={() => {
                if (page !== pageNumber) return
                // Page placeholders have no height until PDF.js loads the page.
                if (location?.page === page) {
                  const el = pageRefs.current[page]
                  ;(el?.querySelector('[data-pdf-location]') ?? el)?.scrollIntoView({
                    block: 'center',
                    inline: 'center'
                  })
                } else if (searchPage === page) {
                  pageRefs.current[page]?.scrollIntoView({ block: 'start', inline: 'nearest' })
                }
              }}
            />
            {location?.page === page && location.box && (
              <div
                data-pdf-location
                data-selection-ignore
                className="pointer-events-none absolute z-10 rounded-sm border border-[var(--notion-blue)] bg-blue-400/20"
                style={{
                  left: location.box.x * 100 + '%',
                  top: location.box.y * 100 + '%',
                  width: location.box.width * 100 + '%',
                  height: location.box.height * 100 + '%'
                }}
              />
            )}
          </div>
        ))}
        {numPages > 1 && (
          <div
            data-selection-ignore
            className="sticky bottom-4 left-1/2 z-10 w-fit min-w-[200px] -translate-x-1/2 rounded-full bg-[var(--notion-page)]/80 p-2 opacity-20 shadow-none backdrop-blur-sm transition-opacity duration-300 hover:opacity-100"
          >
            <Pagination
              current={pageNumber}
              total={numPages}
              onChange={onPageChange}
              simple
              pageSize={1}
              showSizeChanger={false}
            />
          </div>
        )}
      </Document>
      {currentDocument.metadata?.allowDocumentSelection && filePath && selectionAdapter && (
        <DocumentSelectionLayer
          container={selectionContainer}
          filePath={filePath}
          revision={numPages}
          adapter={selectionAdapter}
          testPrefix="pdf"
        />
      )}
    </div>
  )
}

CustomPDFRenderer.fileTypes = ['pdf', 'application/pdf']
CustomPDFRenderer.weight = 1

export default CustomPDFRenderer
