import type { SelectedReference } from '../../../../../shared/types'
import { getFileIconKind } from '../../../../../shared/fileIconKind'
import FileIcon from '../../FileIcon'

type ReferenceIconProps = {
  reference: SelectedReference
  size: 'sm' | 'inline'
}

export default function ReferenceIcon({ reference, size }: ReferenceIconProps) {
  const kind =
    reference.kind === 'file'
      ? getFileIconKind(reference.relativePath || reference.name, reference.fileExt)
      : reference.kind
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center ${size === 'inline' ? 'size-[18px]' : 'size-[22px]'}`}
      data-reference-icon-kind={kind}
    >
      <FileIcon kind={kind} />
    </span>
  )
}
