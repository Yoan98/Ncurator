import type { SelectedReference } from '../../../../../shared/types'
import ReferenceIcon from './ReferenceIcon'
import ReferenceName from './ReferenceName'
import { REFERENCE_TOKEN_CLASS_NAME } from './referenceVisuals'

type ReferenceInlineTokenProps = {
  reference: SelectedReference
  onOpenFile: (path: string, name: string) => void
}

export default function ReferenceInlineToken({ reference, onOpenFile }: ReferenceInlineTokenProps) {
  const props = {
    className: REFERENCE_TOKEN_CLASS_NAME,
    'data-role': 'reference-inline-token',
    'aria-label': reference.name,
    title: reference.name
  }
  const content = (
    <>
      <ReferenceIcon reference={reference} size="inline" />
      <ReferenceName name={reference.name} file={reference.kind === 'file'} />
    </>
  )
  return reference.kind === 'file' ? (
    <button
      type="button"
      {...props}
      onClick={() => onOpenFile(reference.absolutePath, reference.name)}
    >
      {content}
    </button>
  ) : (
    <span {...props}>{content}</span>
  )
}
