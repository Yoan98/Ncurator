import { useFindTarget } from '../workbench/useFindTarget'
import {
  indexedMatches,
  matchRanges,
  paintMatches,
  clearHighlights,
  type FindTarget
} from '../workbench/findText'
import { t } from '../../i18n'
import { useOfficeReviewNavigation } from '../workbench/OfficeReviewContext'
import DocumentSelectionLayer from './selection/DocumentSelectionLayer'
import { pptAdapter, interactivePptSvg } from './selection/pptAdapter'
import { POINTER_CLICK_THRESHOLD, type SelectionAdapter } from './selection/types'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Empty, Spin, Tooltip } from 'antd'
import { HiHandRaised, HiMinus, HiPlus } from 'react-icons/hi2'

export type PptViewerSlide = {
  id: string
  index: number
  svg?: string
  primaryUrl?: string
  secondaryUrl?: string
  label?: string
  marker?: 'added' | 'deleted' | 'modified' | 'moved'
}

type Viewport = { scale: number; x: number; y: number }

const MouseScrollIcon: React.FC = () => (
  <svg
    viewBox="0 0 24 24"
    className="h-4 w-4"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="7" y="3" width="10" height="18" rx="5" />
    <path d="M12 6v4" />
  </svg>
)

export type PptSlideDeckViewerProps = {
  slides: PptViewerSlide[]
  loading?: boolean
  error?: string | null
  diff?: boolean
  filter?: { changedOnly: boolean; onChange: (changedOnly: boolean) => void }
  testId?: string
  beforeTestId?: string
  afterTestId?: string
  thumbnailsTestId?: string
  hintTestId?: string
  selectionFilePath?: string
  contentRevision?: string
  emptyText?: string
  pageView?: {
    render: (id: string, side: 'before' | 'after') => React.ReactNode
    detail: (id: string, side: 'before' | 'after') => React.ReactNode
    thumbnail: (id: string) => React.ReactNode
    toolbar: (id: string, select: (id: string) => boolean) => React.ReactNode
    label: (id: string, side: 'before' | 'after') => string
    onSelect: (id: string) => void
  }
}

const PptSlideDeckViewer: React.FC<PptSlideDeckViewerProps> = ({
  slides,
  loading = false,
  error = null,
  diff = false,
  filter,
  testId,
  beforeTestId,
  afterTestId,
  thumbnailsTestId,
  hintTestId,
  selectionFilePath,
  contentRevision = '',
  pageView,
  emptyText = t(($) => $.editors.presentationPreviewUnavailable)
}) => {
  const reviewNavigation = useOfficeReviewNavigation()
  const [selectionContainer, setSelectionContainer] = useState<HTMLDivElement | null>(null)
  const spaceRef = useRef(false)
  const [spacePressed, setSpacePressed] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [hoveringElement, setHoveringElement] = useState(false)
  const panGesture = useRef(false)
  const [activeId, setActiveId] = useState<string | null>(slides[0]?.id || null)
  const [viewport, setViewport] = useState<Viewport>({ scale: 1, x: 0, y: 0 })
  const dragRef = useRef<{
    pointerId: number
    x: number
    y: number
    originX: number
    originY: number
    surface: HTMLDivElement
  } | null>(null)
  const visibleSlides = useMemo(
    () => (filter?.changedOnly ? slides.filter((slide) => slide.marker) : slides),
    [filter, slides]
  )
  const activeIndex = Math.max(
    0,
    visibleSlides.findIndex((slide) => slide.id === activeId)
  )
  const activeSlide = visibleSlides[activeIndex] || visibleSlides[0]
  const activeReviewRegions = useMemo(
    () =>
      new Map(
        reviewNavigation?.index.regions
          .filter((region) => region.surface === activeSlide?.id)
          .map((region) => [region.key, region])
      ),
    [reviewNavigation?.index, activeSlide?.id]
  )
  // Viewport and cursor updates must preserve SVG nodes used by the current pointer gesture.
  const isSlideReview = reviewNavigation !== null
  const isReview = isSlideReview || !!pageView
  const [reviewMarkup, setReviewMarkup] = useState<{ before?: string; after?: string }>({})
  useEffect(() => {
    if (!isSlideReview) return
    let cancelled = false
    setReviewMarkup({})
    const load = async (url?: string) =>
      url ? interactivePptSvg(await (await fetch(url)).text()) : undefined
    void Promise.all([load(activeSlide?.primaryUrl), load(activeSlide?.secondaryUrl)])
      .then(([before, after]) => {
        if (!cancelled) setReviewMarkup({ before, after })
      })
      .catch(() => {
        if (!cancelled) setReviewMarkup({})
      })
    return () => {
      cancelled = true
    }
  }, [isSlideReview, activeSlide?.primaryUrl, activeSlide?.secondaryUrl])
  const interactiveMarkup = useMemo(() => ({ __html: activeSlide?.svg || '' }), [activeSlide?.svg])

  React.useEffect(() => {
    if (!visibleSlides.length) return
    if (!visibleSlides.some((slide) => slide.id === activeId)) setActiveId(visibleSlides[0]!.id)
  }, [activeId, visibleSlides])

  const onSelect = pageView?.onSelect
  const thumbnails = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (isReview)
      thumbnails.current
        ?.querySelector('[aria-current="page"]')
        ?.scrollIntoView({ block: 'nearest' })
  }, [activeSlide?.id, filter?.changedOnly, isReview])
  const selectSlide = React.useCallback(
    (id: string): boolean => {
      if (!slides.some((slide) => slide.id === id)) return false
      onSelect?.(id)
      setActiveId(id)
      setViewport({ scale: 1, x: 0, y: 0 })
      return true
    },
    [slides, onSelect]
  )
  const slideContent = useRef<HTMLDivElement>(null)
  useFindTarget(
    useMemo<FindTarget | null>(
      () =>
        !isReview
          ? (query, report) => {
              const hits = visibleSlides.flatMap((slide) => {
                if (!slide.svg) return []
                const svg = new DOMParser().parseFromString(slide.svg, 'image/svg+xml')
                return matchRanges(svg.documentElement, query).map((_, index) => ({
                  id: slide.id,
                  index
                }))
              })
              let frame = 0
              return indexedMatches(
                hits,
                report,
                ({ id, index }) => {
                  selectSlide(id)
                  cancelAnimationFrame(frame)
                  frame = requestAnimationFrame(() => {
                    const ranges = slideContent.current
                      ? matchRanges(slideContent.current, query)
                      : []
                    if (ranges[index]) paintMatches(ranges, ranges[index])
                  })
                },
                () => {
                  cancelAnimationFrame(frame)
                  clearHighlights()
                }
              )
            }
          : null,
      [isReview, visibleSlides, selectSlide]
    )
  )
  const [selectionAdapter, setSelectionAdapter] = useState<SelectionAdapter | null>(null)
  React.useEffect(() => {
    setSelectionAdapter(
      selectionContainer && selectionFilePath && activeSlide
        ? pptAdapter(
            selectionContainer,
            selectionFilePath,
            activeSlide,
            contentRevision,
            selectSlide,
            () => panGesture.current
          )
        : null
    )
  }, [selectionContainer, selectionFilePath, activeSlide, contentRevision, selectSlide])
  const finishPan = React.useCallback(() => {
    const drag = dragRef.current
    dragRef.current = null
    setDragging(false)
    if (drag?.surface.hasPointerCapture(drag.pointerId))
      drag.surface.releasePointerCapture(drag.pointerId)
  }, [])
  React.useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (
        event.code === 'Space' &&
        event.target instanceof Element &&
        selectionContainer?.contains(event.target) &&
        !event.target.closest('button,input,textarea,[contenteditable="true"]')
      ) {
        event.preventDefault()
        spaceRef.current = true
        setSpacePressed(true)
      }
    }
    const up = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return
      spaceRef.current = false
      setSpacePressed(false)
    }
    const blur = () => {
      spaceRef.current = false
      setSpacePressed(false)
      if (dragRef.current) panGesture.current = true
      finishPan()
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [selectionContainer, finishPan])
  const resetViewport = (): void => {
    setViewport({ scale: 1, x: 0, y: 0 })
  }
  const changeZoom = (factor: number): void => {
    setViewport((current) => {
      const scale = Math.min(4, Math.max(0.25, current.scale * factor))
      return { ...current, scale }
    })
  }
  const onWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    event.preventDefault()
    const rect = event.currentTarget.getBoundingClientRect()
    const pointerX = event.clientX - rect.left - rect.width / 2
    const pointerY = event.clientY - rect.top - rect.height / 2
    const factor = event.deltaY < 0 ? 1.12 : 0.89
    setViewport((current) => {
      const scale = Math.min(4, Math.max(0.25, current.scale * factor))
      const ratio = scale / current.scale
      return {
        scale,
        x: current.x + (pointerX - current.x) * (1 - ratio),
        y: current.y + (pointerY - current.y) * (1 - ratio)
      }
    })
  }
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 && event.button !== 1) return
    panGesture.current = spaceRef.current || event.button === 1
    if (pageView && (event.target as Element).closest('[data-review-detail]')) return
    // Native SVG text/image dragging must never compete with canvas navigation.
    event.preventDefault()
    selectionContainer?.focus({ preventScroll: true })
    dragRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      originX: viewport.x,
      originY: viewport.y,
      surface: event.currentTarget
    }
  }
  const reviewRegionAt = (element: Element | null) => {
    const key = element?.closest('[data-nc-shape-id]')?.getAttribute('data-nc-shape-id') || 'slide'
    return activeReviewRegions.get(key) || activeReviewRegions.get('slide')
  }
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const element = event.target instanceof Element ? event.target : null
    setHoveringElement(
      Boolean(
        (selectionFilePath && element?.closest('[data-nc-shape-id]')) ||
        (reviewNavigation?.enabled && reviewRegionAt(element))
      )
    )
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > POINTER_CLICK_THRESHOLD)
      panGesture.current = true
    if (!panGesture.current) return
    event.preventDefault()
    setDragging(true)
    if (!event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.setPointerCapture(event.pointerId)
    setViewport((current) => ({
      ...current,
      x: drag.originX + event.clientX - drag.x,
      y: drag.originY + event.clientY - drag.y
    }))
  }
  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    if (event.type === 'pointercancel' || event.type === 'lostpointercapture')
      panGesture.current = true
    const click = !panGesture.current && event.button === 0
    if (click && reviewNavigation?.enabled && activeSlide) {
      const region = reviewRegionAt(document.elementFromPoint(event.clientX, event.clientY))
      if (region) reviewNavigation.navigate(region.id)
    }
    finishPan()
    setHoveringElement(
      !!selectionFilePath &&
        !!document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-nc-shape-id]')
    )
  }

  if (loading)
    return (
      <div className="flex h-full items-center justify-center">
        <Spin />
      </div>
    )
  if (error || !slides.length)
    return (
      <div className="flex h-full items-center justify-center">
        <Empty description={error || emptyText} />
      </div>
    )

  const surface = (
    url: string | undefined,
    label?: string,
    testId?: string,
    side: 'before' | 'after' = 'after'
  ) => (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 select-none items-center justify-center overflow-hidden bg-[var(--notion-surface)] p-3"
      style={{
        cursor: dragging ? 'grabbing' : hoveringElement && !spacePressed ? 'pointer' : 'grab'
      }}
      data-testid={testId}
      onClickCapture={(event) => {
        if (pageView && panGesture.current && event.detail) {
          event.stopPropagation()
          event.preventDefault()
        }
      }}
      onWheel={onWheel}
      onPointerDownCapture={onPointerDown}
      onPointerMoveCapture={onPointerMove}
      onPointerUpCapture={onPointerUp}
      onPointerCancelCapture={onPointerUp}
      onLostPointerCapture={onPointerUp}
      onPointerLeave={() => {
        if (!dragRef.current) setHoveringElement(false)
      }}
      onDoubleClick={selectionFilePath ? undefined : resetViewport}
    >
      {label ? (
        <span className="pointer-events-none absolute left-3 top-2 z-10 rounded-[3px] bg-[var(--notion-page)]/90 px-1.5 py-0.5 text-[10px] text-[var(--notion-text-soft)]">
          {pageView ? pageView.label(activeSlide.id, side) : label}
        </span>
      ) : null}
      {url || pageView ? (
        <div
          className="flex h-full w-full items-center justify-center"
          style={{
            transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
            transformOrigin: 'center center',
            willChange: 'transform'
          }}
        >
          {pageView ? (
            pageView.render(activeSlide.id, side)
          ) : reviewNavigation &&
            (label === t(($) => $.editors.before)
              ? reviewMarkup.before
              : reviewMarkup.after || reviewMarkup.before) ? (
            <div
              className="h-full w-full [&>svg]:h-full [&>svg]:w-full"
              dangerouslySetInnerHTML={{
                __html:
                  (label === t(($) => $.editors.before)
                    ? reviewMarkup.before
                    : reviewMarkup.after || reviewMarkup.before) || ''
              }}
            />
          ) : !isReview && activeSlide?.svg ? (
            <div
              ref={slideContent}
              data-ppt-interactive
              className="h-full w-full [&>svg]:h-full [&>svg]:w-full [&>svg]:select-none"
              onClick={(event) => event.preventDefault()}
              dangerouslySetInnerHTML={interactiveMarkup}
            />
          ) : (
            <img
              src={url}
              className="block max-h-full max-w-full border border-[var(--notion-line-strong)] bg-[var(--notion-page)] object-contain shadow-sm"
              draggable={false}
            />
          )}
        </div>
      ) : (
        <div className="aspect-video w-full max-w-[960px] border border-dashed border-[var(--notion-line-strong)] bg-[var(--notion-page)]" />
      )}
      {pageView?.detail(activeSlide.id, side)}
    </div>
  )

  return (
    <div
      className="flex h-full w-full min-h-0 bg-[var(--notion-page)]"
      data-testid={testId}
      ref={setSelectionContainer}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && dragRef.current) {
          panGesture.current = true
          finishPan()
          event.preventDefault()
          return
        }
        if (
          event.shiftKey ||
          (event.target instanceof Element &&
            event.target.closest('input,textarea,[contenteditable="true"]'))
        )
          return
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        const next =
          visibleSlides[
            Math.max(
              0,
              Math.min(visibleSlides.length - 1, activeIndex + (event.key === 'ArrowLeft' ? -1 : 1))
            )
          ]
        if (next) selectSlide(next.id)
      }}
    >
      {selectionAdapter && selectionFilePath && (
        <DocumentSelectionLayer
          container={selectionContainer}
          filePath={selectionFilePath}
          revision={contentRevision}
          adapter={selectionAdapter}
          testPrefix="ppt"
          manageCursor={false}
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-[36px] shrink-0 items-center justify-end gap-1 border-b border-[var(--notion-line)] bg-[var(--notion-page)] px-2">
          {pageView?.toolbar(activeSlide.id, selectSlide)}
          {selectionFilePath && activeSlide && (
            <Tooltip
              placement="bottomLeft"
              title={t(($) => $.editors.referenceWholeSlide, { value1: activeSlide.index })}
            >
              <button
                type="button"
                data-ppt-reference-page
                data-selection-trigger
                className="mr-auto inline-flex h-[26px] shrink-0 items-center gap-[5px] rounded-[6px] border border-[var(--notion-line-strong)] bg-[var(--notion-sidebar)] px-[8px] text-[12px] font-medium text-[var(--notion-text)] transition-colors hover:border-[var(--nc-reference-active)] hover:bg-[var(--notion-blue-bg)] hover:text-[var(--notion-blue)] focus-visible:bg-[var(--notion-blue-bg)] focus-visible:text-[var(--notion-blue)] active:bg-[var(--nc-reference-active)]"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                  className="size-[14px]"
                >
                  <path d="M1.4 11.7V8.2c0-2.85 1.62-4.76 4.75-5.43l.54 1.75c-1.81.57-2.78 1.6-2.92 3.02h2.24c.53 0 .92.43.92.94v3.22c0 .52-.39.92-.92.92H2.34a.93.93 0 0 1-.94-.92Zm7.35 0V8.2c0-2.85 1.62-4.76 4.75-5.43l.54 1.75c-1.81.57-2.78 1.6-2.92 3.02h2.24c.53 0 .92.43.92.94v3.22c0 .52-.39.92-.92.92H9.69a.93.93 0 0 1-.94-.92Z" />
                </svg>
                {t(($) => $.editors.referenceThisSlide)}
              </button>
            </Tooltip>
          )}
          <button
            type="button"
            title={t(($) => $.common.zoomOut)}
            aria-label={t(($) => $.common.zoomOut)}
            className="rounded p-1 text-[var(--notion-text-soft)] hover:bg-[var(--notion-surface)]"
            onClick={() => changeZoom(0.8)}
          >
            <HiMinus className="h-4 w-4" />
          </button>
          <button
            type="button"
            title={t(($) => $.editors.fitToWindow)}
            aria-label={t(($) => $.editors.fitToWindow)}
            className="min-w-[48px] rounded px-1.5 py-0.5 text-[11px] text-[var(--notion-text-soft)] hover:bg-[var(--notion-surface)]"
            onClick={resetViewport}
          >
            {Math.round(viewport.scale * 100)}%
          </button>
          <button
            type="button"
            title={t(($) => $.common.zoomIn)}
            aria-label={t(($) => $.common.zoomIn)}
            className="rounded p-1 text-[var(--notion-text-soft)] hover:bg-[var(--notion-surface)]"
            onClick={() => changeZoom(1.25)}
          >
            <HiPlus className="h-4 w-4" />
          </button>
        </div>
        <div className="relative flex min-h-0 flex-1">
          {diff ? (
            <div className="flex min-w-0 flex-1 divide-x divide-[var(--notion-line)]">
              {surface(
                activeSlide?.primaryUrl,
                t(($) => $.editors.before),
                beforeTestId,
                'before'
              )}
              {surface(
                activeSlide?.secondaryUrl,
                t(($) => $.editors.after),
                afterTestId
              )}
            </div>
          ) : (
            surface(activeSlide?.primaryUrl || activeSlide?.secondaryUrl, undefined, afterTestId)
          )}
          <div
            className="pointer-events-none absolute bottom-3 left-1/2 z-10 flex w-max -translate-x-1/2 whitespace-nowrap items-center gap-3 rounded-full border border-[var(--notion-line)] bg-[var(--notion-page)]/90 px-3 py-1.5 text-[11px] text-[var(--notion-text-soft)] shadow-[0_8px_24px_rgba(15,15,15,0.08)]"
            data-testid={hintTestId}
          >
            {selectionFilePath && <span>{t(($) => $.editors.clickAnElementToReferenceIt)}</span>}
            {selectionFilePath && <span className="h-3 w-px bg-[var(--notion-line-strong)]" />}
            <span className="flex items-center gap-1.5">
              <MouseScrollIcon />
              <span>{t(($) => $.editors.scrollToZoom)}</span>
            </span>
            <span className="h-3 w-px bg-[var(--notion-line-strong)]" />
            <span className="flex items-center gap-1.5">
              <HiHandRaised className="h-4 w-4" />
              <span>{t(($) => $.editors.dragToPan)}</span>
            </span>
          </div>
        </div>
      </div>
      <div className="flex w-[136px] shrink-0 flex-col border-l border-[var(--notion-line)] bg-[var(--notion-surface-sunken)]">
        {filter ? (
          <div className="flex h-[36px] shrink-0 items-center justify-center gap-0.5 border-b border-[var(--notion-line)] p-1">
            <button
              type="button"
              aria-label={t(($) => $.editors.showChangedSlidesOnly)}
              className={`rounded px-2 py-1 text-[11px] ${filter.changedOnly ? 'bg-[var(--notion-surface-hover)] font-medium text-[var(--notion-text)]' : 'text-[var(--notion-text-faint)]'}`}
              onClick={() => filter.onChange(true)}
            >
              {t(($) => $.editors.changes)}
            </button>
            <button
              type="button"
              aria-label={t(($) => $.editors.showAllSlides)}
              className={`rounded px-2 py-1 text-[11px] ${!filter.changedOnly ? 'bg-[var(--notion-surface-hover)] font-medium text-[var(--notion-text)]' : 'text-[var(--notion-text-faint)]'}`}
              onClick={() => filter.onChange(false)}
            >
              {t(($) => $.common.all)}
            </button>
          </div>
        ) : null}
        <div
          className="min-h-0 flex-1 overflow-y-auto p-2"
          ref={thumbnails}
          data-testid={thumbnailsTestId}
        >
          <div className="space-y-2">
            {visibleSlides.map((slide) => (
              <button
                key={slide.id}
                aria-current={slide.id === activeSlide.id ? 'page' : undefined}
                type="button"
                aria-label={t(($) => $.editors.slide, {
                  value1: slide.index,
                  value2: slide.label ? `：${slide.label}` : ''
                })}
                className={`relative block box-border w-full overflow-hidden rounded border-2 bg-[var(--notion-page)] ${slide.id === activeSlide?.id ? 'border-[var(--notion-accent)]' : 'border-transparent'}`}
                onClick={() => selectSlide(slide.id)}
              >
                {pageView ? (
                  pageView.thumbnail(slide.id)
                ) : slide.primaryUrl || slide.secondaryUrl ? (
                  <img
                    src={slide.secondaryUrl || slide.primaryUrl}
                    className="aspect-video w-full object-cover"
                    draggable={false}
                  />
                ) : (
                  <span className="block aspect-video w-full bg-[var(--notion-page)]" />
                )}
                <span className="absolute bottom-0.5 left-1 rounded bg-black/60 px-1 text-[9px] text-[var(--notion-accent-contrast)]">
                  {slide.index || '···'}
                </span>
                {slide.marker ? (
                  <span
                    title={slide.label}
                    aria-label={slide.label}
                    className={`absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full ${slide.marker === 'deleted' ? 'bg-[#DC2626]' : 'bg-[#16A34A]'}`}
                  />
                ) : null}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

export default PptSlideDeckViewer
