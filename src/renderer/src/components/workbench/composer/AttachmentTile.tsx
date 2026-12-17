import { useEffect, useRef, useState } from 'react'
import { HiXMark } from 'react-icons/hi2'
import { t } from '../../../i18n'
import { workbenchSelectors } from '../../../testing/selectors'
import type { ChatAttachment } from '../../../../../shared/types'
import FileIcon from '../../FileIcon'
import { getFileIconKind } from '../../../../../shared/fileIconKind'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

/** Render just the first page. Large, encrypted or unreadable files keep the file icon. */
function PdfCover({ path }: { path: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let disposed = false
    let task: ReturnType<typeof import('pdfjs-dist').getDocument> | undefined
    const draw = async () => {
      const pdf = await import('pdfjs-dist')
      if (disposed) return
      const bytes = await window.api.readFile(path)
      if (disposed) return
      pdf.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
      task = pdf.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false })
      const doc = await task.promise
      const page = await doc.getPage(1)
      const target = canvas.current
      if (disposed || !target) return
      const original = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({
        scale: Math.min(300 / original.width, 460 / original.height)
      })
      target.width = Math.ceil(viewport.width)
      target.height = Math.ceil(viewport.height)
      const ctx = target.getContext('2d')
      if (!ctx) return
      await page.render({ canvas: target, canvasContext: ctx, viewport }).promise
      if (!disposed) setReady(true)
    }
    const release = () => {
      const active = task
      task = undefined
      void active?.destroy().catch(() => {})
    }
    void draw()
      .catch(() => {})
      .finally(release)
    return () => {
      disposed = true
      release()
    }
  }, [path])
  return (
    <canvas
      ref={canvas}
      aria-hidden="true"
      className={
        ready ? 'absolute inset-0 h-full w-full bg-white object-cover object-top' : 'hidden'
      }
    />
  )
}

type Props = {
  attachment: ChatAttachment
  onOpen: (src?: string) => void
  onRemove: () => void
}

export default function AttachmentTile({ attachment, onOpen, onRemove }: Props) {
  const { id, kind, name, path, mimeType, size } = attachment
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    if (kind !== 'image') return
    let disposed = false
    let url: string | undefined
    void window.api
      .readFile(path)
      .then((bytes) => {
        if (disposed) return
        url = URL.createObjectURL(
          new Blob([new Uint8Array(bytes)], { type: mimeType || 'image/png' })
        )
        setSrc(url)
      })
      .catch(() => {})
    return () => {
      disposed = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [path, kind, mimeType])
  const pdf =
    kind === 'file' &&
    (/\.pdf$/i.test(name) || mimeType === 'application/pdf') &&
    (size ?? 0) <= 20 * 1024 * 1024
  const iconKind = kind === 'directory' ? 'directory' : getFileIconKind(name)
  return (
    <div
      className="group relative size-[122px] shrink-0"
      title={name}
      data-testid={`${workbenchSelectors.attachmentCardPrefix}-${id}`}
    >
      <button
        type="button"
        aria-label={name}
        onClick={() => onOpen(src)}
        className="flex size-full flex-col overflow-hidden rounded-[11px] border border-[var(--notion-line)] bg-[var(--notion-page)] text-[var(--notion-text-soft)] transition-colors hover:border-[var(--notion-line-strong)] focus-visible:outline-2 focus-visible:outline-[var(--notion-accent-blue)]"
      >
        {kind === 'image' ? (
          src ? (
            <img
              src={src}
              alt={name}
              className="size-full object-cover"
              onError={() => setSrc(undefined)}
            />
          ) : (
            <FileIcon kind="image" className="m-auto size-8" />
          )
        ) : (
          <>
            <span className="relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden">
              <FileIcon kind={iconKind} className="size-[38px]" />
              {pdf && <PdfCover key={path} path={path} />}
            </span>
            <span className="flex h-8 w-full shrink-0 items-center gap-1.5 bg-[var(--notion-surface)] px-2 text-left text-[12px] font-medium text-[var(--notion-text)]">
              <span
                className="flex size-[16px] shrink-0 items-center justify-center"
                data-reference-icon-kind={iconKind}
              >
                <FileIcon kind={iconKind} className="size-[16px]" />
              </span>
              <span className="truncate">{name}</span>
            </span>
          </>
        )}
      </button>
      <button
        type="button"
        aria-label={t(($) => $.workbench.removeAttachment) + ' ' + name}
        className="absolute -right-1.5 -top-1.5 flex size-6 items-center justify-center rounded-full text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:outline-2 focus-visible:outline-[var(--notion-accent-blue)]"
        data-testid={`${workbenchSelectors.attachmentRemoveButtonPrefix}-${id}`}
        onClick={onRemove}
      >
        <span className="flex size-[18px] items-center justify-center rounded-full bg-neutral-500 hover:bg-neutral-700">
          <HiXMark className="size-3" />
        </span>
      </button>
    </div>
  )
}
