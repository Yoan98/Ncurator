import FileIcon from '../../FileIcon'
import { getFileIconKind } from '../../../../../shared/fileIconKind'

export default function AttachmentFileIcon({ fileName }: { fileName: string }) {
  const kind = getFileIconKind(fileName)
  return (
    <span
      className="flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-[var(--notion-surface)]"
      data-reference-icon-kind={kind}
    >
      <FileIcon kind={kind} className="size-[21px]" />
    </span>
  )
}
