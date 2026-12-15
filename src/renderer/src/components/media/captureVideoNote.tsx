import { renderToStaticMarkup } from 'react-dom/server'
import type { VideoPreviewSnapshot } from '../../../../shared/preview'
import type { VideoFeedbackNode } from '../../../../shared/types'
import { t } from '../../i18n'
import { MarkArtwork } from './VideoAnnotations'
import type { Note, Size } from './videoNotes'

async function waitForFrame(player: HTMLVideoElement, time: number) {
  const unavailable = () => new Error(t(($) => $.editors.videoNotes.frameUnavailable))
  player.pause()
  if (Math.abs(player.currentTime - time) > 0.0001) player.currentTime = time
  if (player.seeking || player.readyState < 2) {
    await new Promise<void>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer)
        player.removeEventListener('loadeddata', ready)
        player.removeEventListener('seeked', ready)
        player.removeEventListener('error', fail)
      }
      const ready = () => {
        if (player.seeking || player.readyState < 2) return
        finish()
        resolve()
      }
      const fail = () => {
        finish()
        reject(unavailable())
      }
      const timer = setTimeout(fail, 15000)
      player.addEventListener('loadeddata', ready)
      player.addEventListener('seeked', ready)
      player.addEventListener('error', fail)
    })
  }
  if (!player.paused || Math.abs(player.currentTime - time) > 0.001) throw unavailable()
}

export async function captureVideoNote(
  player: HTMLVideoElement,
  stageSize: Size,
  note: Note,
  snapshot: VideoPreviewSnapshot,
  partnerId: string,
  filePath: string
): Promise<VideoFeedbackNode> {
  await waitForFrame(player, note.time)
  const marks = note.marks.filter((mark) => mark.text.trim())
  const canvas = document.createElement('canvas')
  const scale = Math.max(1, Math.min(4, 720 / player.videoHeight))
  canvas.width = Math.round(player.videoWidth * scale)
  canvas.height = Math.round(player.videoHeight * scale)
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(player, 0, 0, canvas.width, canvas.height)
  if (marks.length) {
    const color = getComputedStyle(player).getPropertyValue('--notion-accent-blue').trim()
    const svg = renderToStaticMarkup(
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={canvas.width}
        height={canvas.height}
        viewBox={`0 0 ${stageSize.width} ${stageSize.height}`}
        color={color}
      >
        <MarkArtwork marks={marks} size={stageSize} />
      </svg>
    )
    const overlay = new Image()
    overlay.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    await overlay.decode()
    ctx.drawImage(overlay, 0, 0)
  }
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (value) =>
        value ? resolve(value) : reject(new Error(t(($) => $.editors.videoNotes.captureFailed))),
      'image/png'
    )
  )
  const frozen = await window.api.previewVideoFreeze({ id: snapshot.id, partnerId })
  const saved = await window.api.attachmentSaveFile({
    partnerId,
    assetBucketId: crypto.randomUUID(),
    name: `video-${note.id}.png`,
    bytes: new Uint8Array(await blob.arrayBuffer()),
    mimeType: 'image/png',
    kind: 'image'
  })
  if (!saved.success || !saved.attachment)
    throw new Error(saved.error || t(($) => $.editors.videoNotes.captureFailed))
  return {
    kind: 'video_feedback',
    id: note.id,
    filePath,
    ...frozen,
    timeSeconds: note.time,
    range: note.range,
    screenshotPath: saved.attachment.path,
    screenshotSize: { width: canvas.width, height: canvas.height, sizeBytes: blob.size },
    frameText: note.text.trim() || undefined,
    annotations: marks.map(({ number, kind, text }) => ({ number, kind, text: text.trim() })),
    geometry: marks.map(({ number, kind, x1, y1, x2, y2 }) => ({ number, kind, x1, y1, x2, y2 }))
  }
}
