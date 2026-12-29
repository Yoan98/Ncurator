import { fileExtensionOf } from './imageFiles'

export const PREVIEW_SCHEME = 'ncurator-preview'

const VIDEO_PREVIEW_EXTENSIONS = ['mp4', 'm4v', 'mov', 'webm', 'mkv'] as const

export const isVideoPreviewSource = (source: string): boolean => {
  const extension = fileExtensionOf(source)
  return VIDEO_PREVIEW_EXTENSIONS.some((item) => item === extension)
}

export type PreviewResource = { id: string; url: string }

export type VideoPreviewSnapshot = PreviewResource & {
  status: 'ready' | 'converting' | 'failed'
  mimeType: string
  codecs?: string
  width?: number
  height?: number
  duration?: number
  progress?: number
  converted: boolean
  fps?: number
  error?: 'source_unavailable' | 'conversion_failed' | 'unsupported'
}

export type VideoPreviewOpenRequest = { source: string }
export type VideoPreviewConvertRequest = { id: string; forceTranscode?: boolean }
export type VideoPreviewFrame = { timeSeconds: number; url: string }

/**
 * Audio preview shares the `ncurator-preview` scheme with video but has its own snapshot:
 * audio has no picture, no frames and no annotation workbench.
 */
export type AudioPreviewSnapshot = PreviewResource & {
  status: 'ready' | 'converting' | 'failed'
  mimeType: string
  codec?: string
  duration?: number
  /** 0–100 while `status === 'converting'`. */
  progress?: number
  /** True when `url` points at a converted cache copy instead of the source file. */
  converted: boolean
  error?: 'source_unavailable' | 'conversion_failed' | 'unsupported'
}

export type AudioPreviewOpenRequest = { source: string; resumeId?: string }
export type AudioPreviewConvertRequest = { id: string; forceTranscode?: boolean }
