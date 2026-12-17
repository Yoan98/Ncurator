import { selectionTooltip } from '../../../../../shared/documentSelection'
import type { DocumentSelectionNode } from '../../../../../shared/types'
import { t } from '../../../i18n'

export const REFERENCE_LABEL_CLASS_NAME = 'text-[var(--notion-text)]'
export const REFERENCE_TOKEN_CLASS_NAME = 'nc-reference-token'

export const selectionFileName = (node: DocumentSelectionNode): string =>
  node.filePath.split(/[/\\]/).pop() || node.filePath

export function selectionTitle(node: DocumentSelectionNode): string {
  return selectionFileName(node) + '\n' + selectionTooltip(node)
}

/** Only unanchored excerpts need a display index. Never change the message's own numbering. */
export function selectionLocations(nodes: DocumentSelectionNode[]): Map<string, string> {
  const locations = new Map<string, string>()
  const excerpts = new Map<string, string[]>()
  const range = (start: number, end: number) => (start === end ? String(start) : `${start}–${end}`)
  for (const { anchor, id, filePath } of nodes) {
    if (!anchor) {
      const ids = excerpts.get(filePath) ?? []
      ids.push(id)
      excerpts.set(filePath, ids)
    } else if (anchor.kind === 'excel') {
      locations.set(id, anchor.range)
    } else if (anchor.kind === 'text') {
      locations.set(
        id,
        t(($) => $.editors.referenceLines, { value: range(anchor.startLine, anchor.endLine) })
      )
    } else {
      const value =
        anchor.kind === 'pdf' ? range(anchor.startPage, anchor.endPage) : String(anchor.page)
      locations.set(
        id,
        t(($) => $.editors.referencePages, { value })
      )
    }
  }
  for (const ids of excerpts.values()) {
    ids.forEach((id, i) =>
      locations.set(
        id,
        ids.length === 1
          ? t(($) => $.editors.referenceExcerpt)
          : t(($) => $.editors.referenceExcerptNumber, { value: i + 1 })
      )
    )
  }
  return locations
}
