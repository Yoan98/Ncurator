import { createContext, useContext } from 'react'

/**
 * How a conversation-embedded audio bar reaches the right-hand panel. ChatPage provides
 * the real actions; the defaults keep Markdown rendering usable outside the workbench.
 */
export type AudioPanelActions = {
  /** Show this source as a file tab in the right panel. */
  open: (source: string) => void
  /** Close that tab and resume control in the conversation bar. */
  takeBack: (source: string) => void
}

export const AudioPanelContext = createContext<AudioPanelActions>({
  open: () => {},
  takeBack: () => {}
})

export const useAudioPanelActions = (): AudioPanelActions => useContext(AudioPanelContext)