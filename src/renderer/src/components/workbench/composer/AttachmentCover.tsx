import { useEffect, useRef, useState } from 'react'
import type { ChatAttachment } from '../../../../../shared/types'
import { getFileIconKind } from '../../../../../shared/fileIconKind'
import { COVER_FILE_LIMIT, supportsDocumentCover } from '../../../../../shared/attachmentCover'
import { loadLocalImageUrl } from '../../../utils/localImageObjectUrl'

export default function AttachmentCover({ attachment }: { attachment: ChatAttachment }) {
  const { path, kind, name, size } = attachment
  const picture = kind === 'image'
  const slide = getFileIconKind(name) === 'ppt'
  const original = picture && size !== undefined && size <= 1024 * 1024
  const enabled = (size ?? 0) <= COVER_FILE_LIMIT && (picture || supportsDocumentCover(path))
  const ref = useRef<HTMLSpanElement>(null)
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    if (!enabled) return
    let pending: string | undefined
    const cancel = () => {
      if (pending && !original) window.api.cancelAttachmentCover(pending)
      pending = undefined
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) {
        cancel()
        return
      }
      const id = crypto.randomUUID()
      pending = id
      const load = original ? loadLocalImageUrl(path) : window.api.attachmentCover(path, id)
      void load
        .catch(() => null)
        .then((url) => {
          if (pending !== id) return
          pending = undefined
          observer.disconnect()
          if (url) setSrc(url)
        })
    })
    observer.observe(ref.current!)
    return () => {
      observer.disconnect()
      cancel()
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
