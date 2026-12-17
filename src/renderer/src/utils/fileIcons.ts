import { getFileIconKind, type FileIconKind } from '../../../shared/fileIconKind'

/**
 * 分类规则在 `src/shared/fileIconKind.ts`；这里保留原导出路径，
 * 继续承担图标与配色这类 renderer 专有的展示定义。
 */
export type { FileIconKind }
export { getFileIconKind }

export const FILE_ICON_SIZE_CLASSES = {
  sm: 'h-[18px] w-[18px]',
  md: 'h-[21px] w-[21px]',
  inline: 'h-[18px] w-[18px]'
} as const

export const DIRECTORY_ICON_SIZE_CLASSES = {
  sm: 'h-[16px] w-[16px]',
  md: FILE_ICON_SIZE_CLASSES.md,
  inline: 'h-[16px] w-[16px]'
} as const

export type FileVisualSpec = {
  kind: FileIconKind
  iconClassName: string
  documentFillClassName: string
  documentAccentClassName: string
  documentLabel?: string
}

const DOCUMENT_LABELS: Partial<Record<FileIconKind, string>> = {
  pdf: 'PDF',
  docx: 'DOC',
  xlsx: 'XLS',
  ppt: 'PPT'
}

export const getFileVisualSpec = (kind: FileIconKind): FileVisualSpec => ({
  kind,
  iconClassName: 'text-[var(--notion-text-soft)]',
  documentFillClassName: 'fill-current',
  documentAccentClassName: 'fill-[var(--file-fold,var(--notion-line-strong))]',
  documentLabel: DOCUMENT_LABELS[kind]
})
