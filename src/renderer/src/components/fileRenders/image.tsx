import { t } from '../../i18n'
import type { DocRenderer, DocRendererProps } from 'react-doc-viewer'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { HiMinus, HiPlus } from 'react-icons/hi2'
import { IMAGE_PREVIEW_FILE_TYPES } from './capabilities'
import type { LoadedFileRenderDocument } from './types'

type ImageViewport = { scale: number; x: number; y: number }

const MIN_IMAGE_SCALE = 0.25
const MAX_IMAGE_SCALE = 4
const ZOOM_STEP = 0.1
const WHEEL_ZOOM_STEP = 0.12

const clampImageScale = (value: number): number =>
  Math.max(MIN_IMAGE_SCALE, Math.min(MAX_IMAGE_SCALE, value))

const ImagePreviewViewer: React.FC<{ document: LoadedFileRenderDocument }> = ({ document }) => {
  const [viewport, setViewport] = useState<ImageViewport>({ scale: 1, x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{
    pointerId: number
    x: number
    y: number
    originX: number
    originY: number
  } | null>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const documentKey = `${document.uri}:${document.filePath || ''}:${document.fileName || ''}`

  useEffect(() => {
    dragRef.current = null
    setDragging(false)
    setViewport({ scale: 1, x: 0, y: 0 })
  }, [documentKey])

  // Ratio-based update keeps the point under the pointer (or the viewport center for
  // toolbar buttons, passing 0,0) fixed on screen while the scale changes.
  const scaleAround = useCallback(
    (resolveScale: (current: number) => number, pointerX: number, pointerY: number): void => {
      setViewport((current) => {
        const scale = clampImageScale(resolveScale(current.scale))
        const ratio = scale / current.scale
        return {
          scale,
          x: current.x + (pointerX - current.x) * (1 - ratio),
          y: current.y + (pointerY - current.y) * (1 - ratio)
        }
      })
    },
    []
  )

  // React's onWheel is passive; preventDefault needs a non-passive native listener
  // so the wheel zooms the image instead of scrolling an ancestor panel.
  useEffect(() => {
    const surface = surfaceRef.current
    if (!surface) return
    const handleWheel = (event: WheelEvent): void => {
      if (event.deltaY === 0) return
      event.preventDefault()
      const rect = surface.getBoundingClientRect()
      const pointerX = event.clientX - rect.left - rect.width / 2
      const pointerY = event.clientY - rect.top - rect.height / 2
      const intensity = Math.max(0.1, Math.min(1, Math.abs(event.deltaY) / 100))
      const factor =
        event.deltaY < 0 ? 1 + WHEEL_ZOOM_STEP * intensity : 1 - WHEEL_ZOOM_STEP * intensity
      scaleAround((current) => current * factor, pointerX, pointerY)
    }
    surface.addEventListener('wheel', handleWheel, { passive: false })
    return () => surface.removeEventListener('wheel', handleWheel)
  }, [scaleAround])

  const changeZoomByButton = (delta: number): void => {
    scaleAround((current) => current + delta, 0, 0)
  }

  const resetViewport = (): void => {
    dragRef.current = null
    setDragging(false)
    setViewport({ scale: 1, x: 0, y: 0 })
  }

  const scaleLabel = useMemo(() => `${Math.round(viewport.scale * 100)}%`, [viewport.scale])
  const zoomState = useMemo(
    () => ({
      canZoomOut: viewport.scale > MIN_IMAGE_SCALE,
      canZoomIn: viewport.scale < MAX_IMAGE_SCALE
    }),
    [viewport.scale]
  )

  return (
    <div
      ref={surfaceRef}
      className="relative flex h-full w-full items-center justify-center overflow-hidden bg-[var(--notion-surface)] p-6"
      data-testid="workbench-image-preview"
      style={{ cursor: dragging ? 'grabbing' : 'grab' }}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        if (
          event.target instanceof Element &&
          event.target.closest('button')
        )
          return
        dragRef.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          originX: viewport.x,
          originY: viewport.y
        }
        setDragging(true)
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current
        if (!drag || drag.pointerId !== event.pointerId) return
        setViewport((current) => ({
          ...current,
          x: drag.originX + event.clientX - drag.x,
          y: drag.originY + event.clientY - drag.y
        }))
      }}
      onPointerUp={(event) => {
        if (dragRef.current?.pointerId !== event.pointerId) return
        dragRef.current = null
        setDragging(false)
      }}
      onPointerCancel={(event) => {
        if (dragRef.current?.pointerId !== event.pointerId) return
        dragRef.current = null
        setDragging(false)
      }}
      onDoubleClick={resetViewport}
    >
      <div
        className="flex h-full w-full items-center justify-center"
        style={{
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
          transformOrigin: 'center center',
          willChange: 'transform'
        }}
      >
        <img
          src={document.uri}
          alt={document.fileName || t(($) => $.editors.imagePreview)}
          draggable={false}
          className="max-h-full max-w-full select-none object-contain"
        />
      </div>
      <div
        className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full border border-[var(--notion-line)] bg-[var(--notion-page)]/95 px-1.5 py-1 text-[var(--notion-text)] shadow-[0_8px_24px_rgba(15,15,15,0.12)]"
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full transition hover:bg-[var(--notion-surface-hover)] disabled:opacity-40"
          aria-label={t(($) => $.common.zoomOut)}
          title={t(($) => $.common.zoomOut)}
          disabled={!zoomState.canZoomOut}
          onClick={() => changeZoomByButton(-ZOOM_STEP)}
        >
          <HiMinus className="h-4 w-4" />
        </button>
        <button
          type="button"
          className="min-w-[56px] rounded-full px-1.5 py-1 text-center text-[12px] font-medium tabular-nums transition hover:bg-[var(--notion-surface-hover)]"
          aria-label={t(($) => $.editors.fitToWindow)}
          title={t(($) => $.editors.fitToWindow)}
          onClick={resetViewport}
        >
          {scaleLabel}
        </button>
        <button
          type="button"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full transition hover:bg-[var(--notion-surface-hover)] disabled:opacity-40"
          aria-label={t(($) => $.common.zoomIn)}
          title={t(($) => $.common.zoomIn)}
          disabled={!zoomState.canZoomIn}
          onClick={() => changeZoomByButton(ZOOM_STEP)}
        >
          <HiPlus className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}

const CustomImageRenderer: DocRenderer = ({ mainState }: DocRendererProps) => {
  const document = mainState.currentDocument as LoadedFileRenderDocument | undefined
  if (!document?.uri) return null

  return <ImagePreviewViewer document={document} />
}

CustomImageRenderer.fileTypes = IMAGE_PREVIEW_FILE_TYPES
CustomImageRenderer.weight = 2

export default CustomImageRenderer