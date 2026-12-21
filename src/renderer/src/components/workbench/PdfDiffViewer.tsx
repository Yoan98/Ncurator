import { useEffect, useMemo, useRef, useState } from 'react'
import { Empty, Spin, message } from 'antd'
import { LuChevronLeft, LuChevronRight, LuFileText } from 'react-icons/lu'
import type { AiFileChangeRecord } from '../../../../shared/types'
import type {
  PdfBox,
  PdfReview,
  PdfReviewPair,
  PdfReviewRegion
} from '../../../../shared/pdfReview'
import { t } from '../../i18n'
import { workbenchSelectors } from '../../testing/selectors'
import PageDeck, { type PptViewerSlide } from '../fileRenders/PptSlideDeckViewer'

const unavailable = () => t(($) => $.workbench.reviewDataIsMissingOrUsesAnUnsupportedFormat)
const kindLabel = (kind: PdfReviewRegion['kind']) => t(($) => $.workbench.pdfReview[kind])

function Snapshot({ file, thumbnail = false }: { file: string; thumbnail?: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let disposed = false
    let objectUrl = ''
    const load = async () => {
      try {
        const bytes = await window.api.readFile(file)
        if (disposed) return
        objectUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/png' }))
        setUrl(objectUrl)
      } catch {
        if (!disposed) setFailed(true)
      }
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          observer.disconnect()
          void load()
        }
      },
      { rootMargin: '180px' }
    )
    if (thumbnail && host.current) observer.observe(host.current)
    else void load()
    return () => {
      disposed = true
      observer.disconnect()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [file, thumbnail])
  return (
    <div ref={host} className="flex h-full w-full items-center justify-center bg-white">
      {failed ? (
        <span role="alert" className="text-xs text-red-600">
          {unavailable()}
        </span>
      ) : url ? (
        <img
          src={url}
          className="h-full w-full object-contain"
          draggable={false}
          onError={() => setFailed(true)}
          alt=""
        />
      ) : (
        <Spin size="small" />
      )}
    </div>
  )
}

type Side = 'before' | 'after'
type Props = { record: AiFileChangeRecord; onNavigate: (page: number, box?: PdfBox) => void }
const metadata = 'properties'
function markerFor(pair: PdfReviewPair): PptViewerSlide['marker'] {
  if (!pair.before) return 'added'
  if (!pair.after) return 'deleted'
  if (pair.moved) return 'moved'
  if (pair.regions.length) return 'modified'
  return undefined
}
function caption(pair: PdfReviewPair) {
  if (!pair.after) return t(($) => $.common.deleted)
  if (!pair.before) return t(($) => $.workbench.newSlide)
  if (pair.moved) return t(($) => $.workbench.positionChanged)
  return pair.regions.length ? t(($) => $.workbench.contentChanged) : ''
}

export function PdfDiffViewer({ record, onNavigate }: Props) {
  const [review, setReview] = useState<PdfReview>()
  const [failed, setFailed] = useState(false)
  const [changedOnly, setChangedOnly] = useState(record.operation !== 'created')
  const [selected, setSelected] = useState(0)
  const path = record.previewPath!
  const dir = path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  useEffect(() => {
    let disposed = false
    void window.api
      .getFileReview({ changeRecordId: record.id })
      .then((result) => {
        if (disposed) return
        if (!result.success || result.content.kind !== 'pdf') setFailed(true)
        else setReview(result.content.review)
      })
      .catch(() => {
        if (!disposed) setFailed(true)
      })
    return () => {
      disposed = true
    }
  }, [record.id, path])
  const slides = useMemo(() => {
    const items: PptViewerSlide[] =
      review?.pages.map((pair, i) => ({
        id: String(i),
        index: (pair.after ?? pair.before)!.page,
        label: review.created ? '' : caption(pair),
        marker: review.created ? undefined : markerFor(pair)
      })) ?? []
    if (review?.properties.length)
      items.push({ id: metadata, index: 0, label: kindLabel('property'), marker: 'modified' })
    return items
  }, [review])
  const steps = useMemo(
    () =>
      slides.flatMap((s) => {
        if (!s.marker || !review) return []
        const count =
          s.id === metadata
            ? review.properties.length
            : Math.max(1, review.pages[Number(s.id)].regions.length)
        return Array.from({ length: count }, (_, index) => ({ id: s.id, index }))
      }),
    [slides, review]
  )

  if (failed) return <Empty description={unavailable()} />
  if (!review)
    return (
      <div className="flex h-full items-center justify-center">
        <Spin />
      </div>
    )
  const navigate = async (page: number, box?: PdfBox) => {
    const version = await window.api
      .getFileReviewVersion({ changeRecordId: record.id })
      .catch(() => 'unknown')
    if (version !== 'same') {
      message.info(t(($) => $.workbench.pdfReview.changed))
      return
    }
    onNavigate(page, box)
  }
  const title = (id: string, side: Side) => {
    const label = side === 'before' ? t(($) => $.editors.before) : t(($) => $.editors.after)
    if (id === metadata) return label
    const page = review.pages[Number(id)][side]
    return page ? label + ' · ' + t(($) => $.editors.referencePages, { value: page.page }) : label
  }
  const render = (id: string, side: Side) => {
    const before = side === 'before'
    const value = (region: PdfReviewRegion) => (before ? region.from : region.to)
    if (id === metadata) {
      const region = review.properties[selected] ?? review.properties[0]
      return (
        <div className="max-h-[85%] w-full overflow-auto rounded-md border border-[var(--notion-line)] bg-[var(--notion-page)] p-4 text-sm">
          <strong>
            {kindLabel(region.kind)} {region.name}
          </strong>
          <div className="mt-3 whitespace-pre-wrap break-all">{value(region) ?? '—'}</div>
        </div>
      )
    }
    const pair = review.pages[Number(id)]
    const frame = pair[side]
    if (!frame)
      return (
        <div className="aspect-[1/1.414] max-h-full w-full border border-dashed border-[var(--notion-line-strong)]" />
      )
    const ratio = frame.width / frame.height
    return (
      <div
        data-pdf-side={side}
        className="flex h-full w-full flex-col items-center gap-2 pt-5 pb-16"
      >
        <div className="flex min-h-0 w-full flex-1 items-center justify-center [container-type:size]">
          <div
            className="relative shadow-sm"
            style={{ width: 'min(100cqw, ' + ratio * 100 + 'cqh)', aspectRatio: ratio }}
          >
            <Snapshot key={frame.image} file={dir + frame.image} />
            {pair.regions.map((item, index) => {
              const box = item[side]
              if (!box) return null
              const active = index === selected
              const canLocate = !!(pair.after && item.after)
              return (
                <button
                  key={index}
                  type="button"
                  data-pdf-region={index}
                  aria-current={active ? 'step' : undefined}
                  title={[kindLabel(item.kind), item.name, value(item)].filter(Boolean).join(' · ')}
                  aria-label={kindLabel(item.kind) + ' ' + (index + 1)}
                  className={
                    'absolute min-h-[5px] min-w-[5px] rounded-[2px] border ' +
                    (before
                      ? 'border-red-600 bg-red-500/15'
                      : 'border-emerald-600 bg-emerald-500/15') +
                    (active
                      ? ' outline outline-1 outline-offset-2 ' +
                        (before ? 'outline-red-500' : 'outline-emerald-500')
                      : '')
                  }
                  style={{
                    left: box.x * 100 + '%',
                    top: box.y * 100 + '%',
                    width: box.width * 100 + '%',
                    height: box.height * 100 + '%',
                    cursor: canLocate ? 'pointer' : 'default'
                  }}
                  onClick={() => {
                    setSelected(index)
                    if (canLocate) void navigate(pair.after!.page, item.after)
                  }}
                />
              )
            })}
          </div>
        </div>
      </div>
    )
  }
  return (
    <PageDeck
      slides={slides}
      diff={!review.created}
      filter={
        review.created
          ? undefined
          : {
              changedOnly,
              onChange: (v) => {
                setSelected(0)
                setChangedOnly(v)
              }
            }
      }
      testId={workbenchSelectors.pdfDiffViewer}
      thumbnailsTestId={workbenchSelectors.pdfDiffThumbnails}
      pageView={{
        onSelect: () => setSelected(0),
        label: title,
        detail: (id, side) => {
          if (id === metadata) return null
          const item = review.pages[Number(id)].regions[selected]
          if (!item || !(item.name || item.from !== undefined || item.to !== undefined)) return null
          const value = side === 'before' ? item.from : item.to
          return (
            <div
              data-review-detail
              onWheel={(e) => e.stopPropagation()}
              className="absolute inset-x-3 bottom-12 max-h-[18%] cursor-text select-text overflow-auto break-words rounded bg-[var(--notion-page)] px-2 py-1 text-xs"
            >
              <span className="mr-2 text-[var(--notion-text-soft)]">
                {kindLabel(item.kind)} {item.name}
              </span>
              <span
                className={
                  side === 'before'
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-emerald-700 dark:text-emerald-400'
                }
              >
                {value || '—'}
              </span>
            </div>
          )
        },
        render,
        thumbnail: (id) => {
          if (id === metadata)
            return (
              <span className="flex flex-col items-center gap-2 p-4 text-xs">
                <LuFileText />
                {kindLabel('property')}
              </span>
            )
          const p = review.pages[Number(id)]
          const frame = p.after ?? p.before!
          return (
            <div style={{ aspectRatio: Math.max(0.5, frame.width / frame.height) }}>
              <Snapshot thumbnail file={dir + 'thumb-' + frame.image} />
            </div>
          )
        },
        toolbar: (id, select) => {
          if (steps.length < 2) return null
          const at = steps.findIndex((step) => step.id === id && step.index === selected)
          const jump = (offset: number) => {
            const next =
              steps[
                (at < 0 ? (offset === 1 ? 0 : steps.length - 1) : at + offset + steps.length) %
                  steps.length
              ]
            select(next.id)
            setSelected(next.index)
          }
          return (
            <div className="mr-auto flex items-center gap-1 text-xs tabular-nums text-[var(--notion-text-soft)]">
              <button
                type="button"
                aria-label={t(($) => $.workbench.previousDifference)}
                className="rounded p-1 hover:bg-[var(--notion-surface)]"
                onClick={() => jump(-1)}
              >
                <LuChevronLeft />
              </button>
              <span>
                {at < 0 ? '–' : at + 1} / {steps.length}
              </span>
              <button
                type="button"
                aria-label={t(($) => $.workbench.nextDifference)}
                className="rounded p-1 hover:bg-[var(--notion-surface)]"
                onClick={() => jump(1)}
              >
                <LuChevronRight />
              </button>
            </div>
          )
        }
      }}
    />
  )
}
