import type { SelectedReference } from '../../../../../shared/types'
import ReferenceIcon from './ReferenceIcon'
import { INLINE_TOKEN_LABEL_CLASS_NAME, REFERENCE_TOKEN_CLASS_NAME } from './referenceVisuals'

type ReferenceInlineTokenProps = {
  reference: SelectedReference
  onOpenFile: (path: string, name: string) => void
}

export default function ReferenceInlineToken({ reference, onOpenFile }: ReferenceInlineTokenProps) {
  const props = {
    className: REFERENCE_TOKEN_CLASS_NAME,
    'data-role': 'reference-inline-token',
    title: reference.name
  }
  const content = (
    <>
      <ReferenceIcon reference={reference} size="inline" />
      <span className={INLINE_TOKEN_LABEL_CLASS_NAME}>{reference.name}</span>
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
