import { fileExtensionOf } from './imageFiles'

/** Formats the audio preview and the file-type icon share. */
export const AUDIO_FILE_EXTENSIONS = [
  'aac',
  'flac',
  'm4a',
  'mp3',
  'oga',
  'ogg',
  'opus',
  'wav',
  'weba'
] as const
export type AudioFileExtension = (typeof AUDIO_FILE_EXTENSIONS)[number]

const AUDIO_MIME_BY_EXTENSION: Record<AudioFileExtension, string> = {
  aac: 'audio/aac',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  oga: 'audio/ogg',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  weba: 'audio/webm'
}

const normalize = (value: string): string => value.trim().toLowerCase()

export const isAudioFileExtension = (extension: string): boolean =>
  normalize(extension) in AUDIO_MIME_BY_EXTENSION

export const audioMimeFromExtension = (extension: string): string | undefined => {
  const normalized = normalize(extension)
  return isAudioFileExtension(normalized)
    ? AUDIO_MIME_BY_EXTENSION[normalized as AudioFileExtension]
    : undefined
}

/** Accepts local paths, `file:` URLs and http(s) URLs; query strings are ignored. */
export const isAudioPreviewSource = (source: string): boolean =>
  isAudioFileExtension(fileExtensionOf(source))