import { useEffect, useRef, useState } from 'react'
import type { ChatAttachment } from '../../../../../shared/types'
import { getFileIconKind } from '../../../../../shared/fileIconKind'
import { COVER_FILE_LIMIT, supportsDocumentCover } from '../../../../../shared/attachmentCover'
import { acquireLocalImageUrl, type LocalImageReference } from '../../../utils/localImageObjectUrl'

async function firstFrame(path: string): Promise<LocalImageReference | null> {
  const reference = await acquireLocalImageUrl(path)
  if (!reference) return null
  try {
    const bitmap = await createImageBitmap(await (await fetch(reference.url)).blob())
    try {
      const canvas = document.createElement('canvas')
      const ratio = Math.min(1, 320 / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio))
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio))
      const context = canvas.getContext('2d')
      if (!context) return null
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      return { url: canvas.toDataURL('image/png'), release: () => undefined }
    } finally {
      bitmap.close()
    }
  } catch {
    return null
  } finally {
    reference.release()
  }
}

export default function AttachmentCover({ attachment }: { attachment: ChatAttachment }) {
  const { path, kind, name, size } = attachment
  const picture = kind === 'image'
  const slide = getFileIconKind(name) === 'ppt'
  const original = picture && (size ?? 0) <= COVER_FILE_LIMIT && !/\.tiff?$/i.test(path)
  const enabled = picture || ((size ?? 0) <= COVER_FILE_LIMIT && supportsDocumentCover(path))
  const ref = useRef<HTMLSpanElement>(null)
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    if (!enabled) return
    let pending: string | undefined
    let held: LocalImageReference | null = null
    const cancel = () => {
      if (pending) window.api.cancelAttachmentCover(pending)
      pending = undefined
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) {
        cancel()
        return
      }
      const id = crypto.randomUUID()
      pending = id
      const load = async (): Promise<LocalImageReference | null> => {
        if (original) {
          const frame = await firstFrame(path)
          if (frame || pending !== id) return frame
        }
        const url = await window.api.attachmentCover(path, id).catch(() => null)
        return url ? { url, release: () => undefined } : null
      }
      void load().then((reference) => {
        if (pending !== id || !reference) {
          reference?.release()
          if (pending === id) pending = undefined
          return
        }
        pending = undefined
        observer.disconnect()
        held?.release()
        held = reference
        setSrc(reference.url)
      })
    })
    observer.observe(ref.current!)
    return () => {
      observer.disconnect()
      cancel()
      held?.release()
      held = null
    }
  }, [path, original, enabled])
  return (
    <span ref={ref} className="absolute inset-0" aria-hidden="true">
      {src && (
        <img
          data-role="attachment-cover"
          src={src}
          alt={picture ? name : ''}
          onError={() => setSrc(undefined)}
          className={
            'size-full bg-[var(--notion-sidebar)] ' +
            (picture ? 'object-cover' : slide ? 'object-contain' : 'object-cover object-top')
          }
        />
      )}
    </span>
  )
}
