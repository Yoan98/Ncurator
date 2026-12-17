import type { OpenDialogOptions } from 'electron'

export function attachmentDialogProperties(
  platform: NodeJS.Platform
): NonNullable<OpenDialogOptions['properties']> {
  // On Windows and Linux, combining both modes opens a directory-only picker.
  return platform === 'darwin'
    ? ['openFile', 'openDirectory', 'multiSelections', 'dontAddToRecent']
    : ['openFile', 'multiSelections', 'dontAddToRecent']
}
