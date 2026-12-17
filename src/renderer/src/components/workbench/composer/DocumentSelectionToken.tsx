import type { DocumentSelectionNode } from '../../../../../shared/types'
import { selectionLabel } from '../../../../../shared/chatContent'
import { getFileIconKind } from '../../../../../shared/fileIconKind'
import FileIcon from '../../FileIcon'
import ReferenceName from './ReferenceName'
import { REFERENCE_TOKEN_CLASS_NAME, selectionFileName, selectionTitle } from './referenceVisuals'

type SelectionProps = { node: DocumentSelectionNode; location: string }

export function SelectionContent({ node, location }: SelectionProps) {
  const name = selectionFileName(node)
  const kind = getFileIconKind(name)
  return (
    <>
      <span
        className="inline-flex size-[18px] shrink-0"
        data-reference-icon-kind={kind}
        aria-hidden="true"
      >
        <FileIcon kind={kind} />
      </span>
      <ReferenceName name={name} />
      <span className="nc-reference-location" data-role="selection-location">
        {location}
      </span>
    </>
  )
}

export default function DocumentSelectionToken({
  node,
  location,
  onClick
}: SelectionProps & { onClick: () => void }) {
  return (
    <button
      type="button"
      data-role="document-selection-token"
      aria-label={selectionLabel(node)}
      aria-description={location}
      title={selectionTitle(node)}
      className={REFERENCE_TOKEN_CLASS_NAME}
      onClick={onClick}
    >
      <SelectionContent node={node} location={location} />
    </button>
  )
}
