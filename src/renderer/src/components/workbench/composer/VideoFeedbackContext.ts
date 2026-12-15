import { createContext, type RefObject } from 'react'
import type { ImageLightboxImage } from '../ImageLightbox'
import type { VideoFeedbackNode } from '../../../../../shared/types'

export type VideoEditorHandle = {
  pending: () => Promise<void> | null
  openDraft: (id: string) => boolean
  discard: (id: string) => void
}

export type VideoFeedbackState = {
  partnerId: string
  editor: RefObject<VideoEditorHandle | null>
  locked: boolean
  nodes: VideoFeedbackNode[]
  navigation: { node: VideoFeedbackNode; requestId: number } | null
  save: (node: VideoFeedbackNode) => void
  remove: (id: string) => void
  previewImage: (image: ImageLightboxImage) => void
  navigate: (node: VideoFeedbackNode, draft: boolean) => void
}
export const VideoFeedbackContext = createContext<VideoFeedbackState | null>(null)
