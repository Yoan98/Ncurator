import { fileExtensionOf } from './imageFiles'

/** Formats the audio preview and the file-type icon share. */
const audioExtensions = new Set(['aac', 'flac', 'm4a', 'mp3', 'oga', 'ogg', 'opus', 'wav', 'weba'])

export const isAudioFileExtension = (extension: string): boolean =>
  audioExtensions.has(extension.trim().toLowerCase())

/** Accepts local paths, `file:` URLs and http(s) URLs; query strings are ignored. */
export const isAudioPreviewSource = (source: string): boolean =>
  isAudioFileExtension(fileExtensionOf(source))