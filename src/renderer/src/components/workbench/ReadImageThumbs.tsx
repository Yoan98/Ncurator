import React, { useEffect, useState } from 'react'
import { HiPhoto } from 'react-icons/hi2'
import { workbenchSelectors } from '../../testing/selectors'
import type { ImageLightboxImage } from './ImageLightbox'
import {
  isReadImageRemotePath,
  readImageDisplayName
} from '../../../../shared/workbench/readImageThumbUtils'
import { acquireLocalImageUrl, type LocalImageReference } from '../../utils/localImageObjectUrl'

type ReadImageThumbsProps = {
  paths: string[]
  onPreviewImage?: (image: ImageLightboxImage) => void
}

const ReadImageThumbs: React.FC<ReadImageThumbsProps> = ({ paths, onPreviewImage }) => {
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({})
  const pathsKey = paths.join('\0')

  useEffect(() => {
    let cancelled = false
    const localPaths = pathsKey.length > 0 ? pathsKey.split('\0') : []
    const references: LocalImageReference[] = []

    void Promise.all(
      [...new Set(localPaths)]
        .filter((pathValue) => !isReadImageRemotePath(pathValue))
        .map(async (pathValue) => ({
          pathValue,
          reference: await acquireLocalImageUrl(pathValue)
        }))
    ).then((entries) => {
      for (const entry of entries) {
        if (entry.reference && !cancelled) references.push(entry.reference)
        else entry.reference?.release()
      }
      if (cancelled) return
      setPreviewUrls(() => {
        const next: Record<string, string> = {}
        for (const entry of entries) {
          if (entry.reference) next[entry.pathValue] = entry.reference.url
        }
        return next
      })
    })

    return () => {
      cancelled = true
      for (const reference of references) reference.release()
    }
  }, [pathsKey])

  if (paths.length === 0) return null

  return (
    <div className="mt-1 flex max-w-full flex-wrap gap-2 pb-0.5">
      {paths.map((pathValue, index) => {
        const name = readImageDisplayName(pathValue)
        const src = isReadImageRemotePath(pathValue) ? pathValue : previewUrls[pathValue]
        return (
          <button
            key={`${pathValue}-${String(index)}`}
            type="button"
            className="h-[72px] max-w-full min-w-6 shrink-0 overflow-hidden rounded-[8px] border border-[var(--notion-line-strong)] bg-[var(--notion-page)] p-0 text-left shadow-[0_1px_2px_rgba(15,15,15,0.04)] transition hover:border-[var(--notion-line-strong)]"
            title={name}
            data-testid={`${workbenchSelectors.readImageThumbPrefix}-${String(index)}`}
            onClick={() => {
              if (!src) return
              const group = paths.flatMap((p) => {
                const url = isReadImageRemotePath(p) ? p : previewUrls[p]
                return url ? [{ name: readImageDisplayName(p), src: url }] : []
              })
              onPreviewImage?.({
                name,
                src,
                group,
                index: paths
                  .slice(0, index)
                  .filter((p) => isReadImageRemotePath(p) || previewUrls[p]).length
              })
            }}
          >
            <span className="flex h-full w-full items-center justify-center bg-[var(--notion-surface)] text-[var(--notion-text-soft)]">
              {src ? (
                <img src={src} alt={name} className="h-full w-auto object-cover" />
              ) : (
                <HiPhoto className="h-5 w-5" />
              )}
            </span>
          </button>
        )
      })}
    </div>
  )
}

export default ReadImageThumbs
