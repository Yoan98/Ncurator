import { HiXMark } from 'react-icons/hi2'
import { t } from '../../../i18n'
import { workbenchSelectors } from '../../../testing/selectors'
import type { ChatAttachment } from '../../../../../shared/types'
import FileIcon from '../../FileIcon'
import { getFileIconKind } from '../../../../../shared/fileIconKind'
import AttachmentCover from './AttachmentCover'
import { acquireLocalImageUrl } from '../../../utils/localImageObjectUrl'
import type { ImageLightboxImage } from '../ImageLightbox'
import ReferenceName from './ReferenceName'

type Props = {
  attachment: ChatAttachment
  onOpen: (image?: ImageLightboxImage) => void
  onRemove: () => void
}

export default function AttachmentTile({ attachment, onOpen, onRemove }: Props) {
  const { id, kind, name, path } = attachment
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
        onClick={() => {
          if (kind !== 'image') return onOpen()
          void acquireLocalImageUrl(path).then((reference) => {
            if (!reference) return
            onOpen({
              name,
              src: reference.url,
              release: reference.release
            })
          })
        }}
        className="flex size-full flex-col overflow-hidden rounded-[11px] border border-[var(--notion-line)] bg-[var(--notion-page)] text-[var(--notion-text-soft)] transition-colors hover:border-[var(--notion-line-strong)] focus-visible:outline-2 focus-visible:outline-[var(--notion-accent-blue)]"
      >
        {kind === 'image' ? (
          <span className="relative flex size-full items-center justify-center">
            <FileIcon kind="image" className="size-8" />
            <AttachmentCover key={path} attachment={attachment} />
          </span>
        ) : (
          <>
            <span className="relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden">
              <FileIcon kind={iconKind} className="size-[38px]" />
              {kind === 'file' && <AttachmentCover key={path} attachment={attachment} />}
            </span>
            <span className="flex h-8 w-full shrink-0 items-center gap-1.5 bg-[var(--notion-surface)] px-2 text-left text-[12px] font-medium text-[var(--notion-text)]">
              <span
                className="flex size-[16px] shrink-0 items-center justify-center"
                data-reference-icon-kind={iconKind}
              >
                <FileIcon kind={iconKind} className="size-[16px]" />
              </span>
              <ReferenceName name={name} file={kind === 'file'} />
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
