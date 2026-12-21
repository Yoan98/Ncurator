import ExcelJS from 'exceljs'
import { rangeBoundaries } from '@office-kit/xlsx/utils'

// Some WPS exports contain intersecting merges. Keep the first range for display
// only. Edits are applied to the original file, never the normalized preview.
export function acceptPreviewMerge() {
  const accepted: ReturnType<typeof rangeBoundaries>[] = []
  return (ref: string) => {
    const box = rangeBoundaries(ref)
    if (
      accepted.some(
        (other) =>
          box.minRow <= other.maxRow &&
          box.maxRow >= other.minRow &&
          box.minCol <= other.maxCol &&
          box.maxCol >= other.minCol
      )
    )
      return false
    accepted.push(box)
    return true
  }
}

export async function loadExcelPreview(bytes: ArrayBuffer) {
  const load = (data: ArrayBuffer) => new ExcelJS.Workbook().xlsx.load(data as never)
  try {
    return await load(bytes)
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'Cannot merge already merged cells')
      throw error
    const { default: JSZip } = await import('jszip')
    const zip = await JSZip.loadAsync(bytes)
    for (const entry of zip.file(/^xl\/worksheets\/[^/]+\.xml$/u)) {
      const doc = new DOMParser().parseFromString(await entry.async('text'), 'application/xml')
      const keep = acceptPreviewMerge()
      const group = doc.getElementsByTagNameNS('*', 'mergeCells')[0]
      if (!group) continue
      let changed = false
      for (const merge of Array.from(group.getElementsByTagNameNS('*', 'mergeCell'))) {
        if (keep(merge.getAttribute('ref')!)) continue
        group.removeChild(merge)
        changed = true
      }
      if (changed) {
        group.setAttribute('count', String(group.childElementCount))
        zip.file(entry.name, new XMLSerializer().serializeToString(doc))
      }
    }
    return load(await zip.generateAsync({ type: 'arraybuffer' }))
  }
}
