import { browserMenuCommand, browserMenuPosition } from '../../../../shared/browserActions'
import BrowserImportDialog from './BrowserImportDialog'
import ClearBrowserDataDialog from './ClearBrowserDataDialog'
import { useFindTarget } from './useFindTarget'
import type { FindTarget } from './findText'
import { t } from '../../i18n'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Tooltip } from 'antd'
import {
  LuArrowLeft,
  LuRotateCw,
  LuArrowRight,
  LuArrowUpRight,
  LuEllipsis,
  LuGlobe,
  LuX
} from 'react-icons/lu'
import './browser.css'
import type { BrowserTabState } from '../../../../shared/types'
import { workbenchSelectors } from '../../testing/selectors'

type WorkbenchBrowserPanelProps = {
  tabId: string
  presentationEnabled: boolean
  transitionImage?: string | null
  onStateChange?: (state: BrowserTabState) => void
}

const createEmptyState = (tabId: string): BrowserTabState => ({
  id: tabId,
  ownerId: '',
  url: '',
  zoomPercent: 100,
  canGoBack: false,
  canGoForward: false,
  isLoading: false
})

const notifyBounds = (
  tabId: string,
  presentationId: number,
  element: HTMLDivElement | null
): void => {
  if (!element) return
  const rect = element.getBoundingClientRect()
  void window.api.browserPanelSetBounds({
    tabId,
    presentationId,
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height
  })
}

const WorkbenchBrowserPanel: React.FC<WorkbenchBrowserPanelProps> = ({
  tabId,
  presentationEnabled,
  transitionImage,
  onStateChange
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  // Third-party dialogs and dropdowns sometimes portal directly into the parent
  // document. Detach the native surface only while they overlap its viewport.
  const [covered, setCovered] = useState(false)
  useEffect(() => {
    if (!presentationEnabled) return
    let frame = 0
    const inspect = () => {
      frame = 0
      const viewport = viewportRef.current?.getBoundingClientRect()
      if (!viewport) return
      const hosts = document.querySelectorAll<HTMLElement>(
        '.ant-modal-wrap,.ant-drawer-open,.ant-dropdown:not(.ant-dropdown-hidden),.ant-popover:not(.ant-popover-hidden),.ant-select-dropdown:not(.ant-select-dropdown-hidden),.nc-ask-bar'
      )
      setCovered(
        Array.from(hosts).some((host) => {
          const box = host.getBoundingClientRect()
          return (
            box.width > 0 &&
            box.height > 0 &&
            box.right > viewport.left &&
            box.left < viewport.right &&
            box.bottom > viewport.top &&
            box.top < viewport.bottom &&
            getComputedStyle(host).visibility !== 'hidden'
          )
        })
      )
    }
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(inspect)
    }
    const observer = new MutationObserver(schedule)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'hidden']
    })
    window.addEventListener('resize', schedule)
    document.addEventListener('transitionend', schedule)
    inspect()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', schedule)
      document.removeEventListener('transitionend', schedule)
    }
  }, [presentationEnabled])
  const boundsFrameRef = useRef<number | null>(null)
  const [state, setState] = useState<BrowserTabState>(() => createEmptyState(tabId))
  const [address, setAddress] = useState('')
  const [editing, setEditing] = useState(false)
  const [dialog, setDialog] = useState<'clear' | 'import' | null>(null)
  const host = React.useMemo(() => {
    try {
      return new URL(state.url).host
    } catch {
      return state.url
    }
  }, [state.url])
  useEffect(() => {
    setDialog(null)
    return window.api.onBrowserCommand((id, action) => {
      const command = browserMenuCommand(tabId, id, action)
      if (!command) return
      if (command === 'find') {
        window.dispatchEvent(new Event('ncurator:find-resource'))
        return
      }
      window.dispatchEvent(new Event('ncurator:close-find'))
      setDialog(command)
    })
  }, [tabId])
  useFindTarget(
    React.useMemo<FindTarget>(
      () => (query, report) => {
        if (!state.url || state.isLoading) {
          report(0, 0)
          return { move: () => {}, dispose: () => {} }
        }
        let sequence = 0
        let request: Promise<number>
        const stop = window.api.onBrowserFindResult((result) => {
          if (result.tabId !== tabId) return
          const version = sequence
          void request.then((id) => {
            if (version === sequence && id === result.requestId)
              report(Math.max(0, result.current), result.total)
          })
        })
        const run = (direction?: 'next' | 'previous') => {
          sequence++
          request = window.api.browserFind({ tabId, query, direction }).catch(() => -1)
        }
        run()
        return {
          move(backward) {
            run(backward ? 'previous' : 'next')
          },
          dispose() {
            sequence++
            stop()
            void window.api.browserFind({ tabId, query: '' })
          }
        }
      },
      [tabId, state.url, state.isLoading]
    )
  )
  const [error, setError] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [progress, setProgress] = useState(0)
  const [progressVisible, setProgressVisible] = useState(false)
  const progressShownRef = useRef(false)

  const applyState = useCallback(
    (next: BrowserTabState): void => {
      if (next.id !== tabId) return
      setState(next)

      onStateChange?.(next)
    },
    [onStateChange, tabId]
  )

  useEffect(() => {
    void window.api.browserTabActivate({ tabId })
    void window.api.browserPanelStateGet({ tabId }).then((response) => {
      if (response.success && response.state) applyState(response.state)
    })
    const unsubscribe = window.api.onBrowserPanelStateChange(applyState)
    return () => {
      unsubscribe()
    }
  }, [applyState, tabId])

  useEffect(() => {
    if (state.isLoading) {
      progressShownRef.current = true
      setProgressVisible(true)
      setProgress((current) => (current < 12 ? 12 : current))
      const timer = window.setInterval(() => {
        setProgress((current) => {
          if (current >= 85) return 85
          return current + Math.max(0.6, (85 - current) * 0.08)
        })
      }, 200)
      return () => window.clearInterval(timer)
    }
    if (!progressShownRef.current) return
    setProgress(100)
    const hide = window.setTimeout(() => {
      progressShownRef.current = false
      setProgressVisible(false)
      setProgress(0)
    }, 220)
    return () => window.clearTimeout(hide)
  }, [state.isLoading])

  useEffect(() => {
    if (!presentationEnabled || dialog || covered) return
    let cancelled = false
    let activePresentationId: number | null = null
    let observer: ResizeObserver | null = null

    const flushBounds = (): void => {
      if (activePresentationId === null) return
      // 窗口 live-resize 期间交给 Main follow-layout，分栏拖拽期间使用快照占位，避免与系统缩放或拖拽抢同一帧 IPC。
      if (
        document.body.classList.contains('workbench-window-resizing') ||
        document.body.classList.contains('workbench-content-panel-resizing')
      ) {
        return
      }
      notifyBounds(tabId, activePresentationId, viewportRef.current)
    }

    // 每帧实时跟随：resize/scroll 触发时用 rAF 合并成一次 setBounds，
    // 保证原生 view 与 DOM 布局同步移动，不冻结、不整段延迟。
    const scheduleBounds = (): void => {
      if (boundsFrameRef.current !== null) return
      boundsFrameRef.current = window.requestAnimationFrame(() => {
        boundsFrameRef.current = null
        flushBounds()
      })
    }

    void window.api.browserPanelShow({ tabId }).then((response) => {
      if (!response.success || response.presentationId === undefined) return
      activePresentationId = response.presentationId
      if (cancelled) {
        void window.api.browserPanelHide({ presentationId: activePresentationId })
        return
      }
      flushBounds()
      // 布局可能在 show 当帧尚未稳定（右侧面板 ratio/动画），下一帧再对齐一次。
      window.requestAnimationFrame(() => {
        if (cancelled) return
        flushBounds()
        window.requestAnimationFrame(() => {
          if (!cancelled) flushBounds()
        })
      })
      observer = new ResizeObserver(scheduleBounds)
      if (viewportRef.current) observer.observe(viewportRef.current)
      window.addEventListener('resize', scheduleBounds)
      window.addEventListener('scroll', scheduleBounds, true)
      window.addEventListener(
        'ncurator:workbench-window-resize-settled',
        flushBounds as EventListener
      )
    })

    return () => {
      cancelled = true
      observer?.disconnect()
      window.removeEventListener('resize', scheduleBounds)
      window.removeEventListener('scroll', scheduleBounds, true)
      window.removeEventListener(
        'ncurator:workbench-window-resize-settled',
        flushBounds as EventListener
      )
      if (boundsFrameRef.current !== null) {
        window.cancelAnimationFrame(boundsFrameRef.current)
        boundsFrameRef.current = null
      }
      if (activePresentationId !== null) {
        void window.api.browserPanelHide({ presentationId: activePresentationId })
      }
    }
  }, [presentationEnabled, tabId, dialog, covered])

  const runStateAction = async (
    action: () => Promise<{ success: boolean; state?: BrowserTabState; error?: string }>
  ): Promise<void> => {
    const response = await action()
    if (response.success && response.state) applyState(response.state)
    if (!response.success) setError(response.error || t(($) => $.workbench.browserOperationFailed))
  }

  const navigate = async (): Promise<void> => {
    const url = address.trim()
    if (!url) return
    setError('')
    await runStateAction(() => window.api.browserTabNavigate({ tabId, url }))
  }

  const openMenu = async (button: HTMLButtonElement): Promise<void> => {
    const rect = button.getBoundingClientRect()
    setMenuOpen(true)
    const response = await window.api.browserPanelOpenMenu({
      tabId,
      ...browserMenuPosition(rect, 'browserImportPasswords' in window.api)
    })
    setMenuOpen(false)
    if (!response.success)
      setError(response.error || t(($) => $.workbench.couldNotOpenTheBrowserMenu))
  }

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-[var(--notion-page)]"
      data-testid={workbenchSelectors.browserPanel}
    >
      <div className="nc-browser-toolbar">
        <div className="nc-browser-nav">
          <Tooltip title={t(($) => $.workbench.back)}>
            <button
              type="button"
              disabled={!state.canGoBack}
              aria-label={t(($) => $.workbench.back)}
              onClick={() => void runStateAction(() => window.api.browserTabBack({ tabId }))}
            >
              <LuArrowLeft />
            </button>
          </Tooltip>
          <Tooltip title={t(($) => $.workbench.forward)}>
            <button
              type="button"
              disabled={!state.canGoForward}
              aria-label={t(($) => $.workbench.forward)}
              onClick={() => void runStateAction(() => window.api.browserTabForward({ tabId }))}
            >
              <LuArrowRight />
            </button>
          </Tooltip>
          <span className="mx-0.5 h-4 border-l border-[var(--notion-line)]" />
          <Tooltip title={state.isLoading ? t(($) => $.common.stop) : t(($) => $.common.refresh)}>
            <button
              type="button"
              disabled={!state.url}
              aria-label={
                state.isLoading ? t(($) => $.workbench.stopLoading) : t(($) => $.common.refresh)
              }
              onClick={() =>
                void (state.isLoading
                  ? window.api.browserPanelStop({ tabId })
                  : window.api.browserPanelReload({ tabId }))
              }
            >
              {state.isLoading ? <LuX /> : <LuRotateCw />}
            </button>
          </Tooltip>
        </div>
        <form
          className="nc-browser-address"
          onSubmit={(event) => {
            event.preventDefault()
            void navigate()
            event.currentTarget.querySelector('input')?.blur()
          }}
        >
          <LuGlobe className="nc-browser-globe" />
          <input
            value={editing ? address : state.url}
            onChange={(event) => setAddress(event.target.value)}
            onFocus={(event) => {
              setEditing(true)
              setAddress(state.url)
              event.currentTarget.select()
            }}
            onBlur={() => setEditing(false)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') event.currentTarget.blur()
            }}
            placeholder={t(($) => $.workbench.enterAUrl)}
            aria-label={t(($) => $.workbench.browserAddress)}
            className="truncate"
          />
          {!editing && host && (
            <span aria-hidden="true" className="nc-browser-host truncate">
              {host}
            </span>
          )}
          <Tooltip title={t(($) => $.workbench.opensInAnExternalBrowser)}>
            <button
              type="button"
              className="nc-browser-external"
              aria-label={t(($) => $.workbench.opensInAnExternalBrowser)}
              data-testid={workbenchSelectors.browserOpenExternal}
              disabled={!/^https?:\/\//i.test(state.url)}
              onClick={async () => {
                setError('')
                const response = await window.api.browserPanelOpenExternal({ tabId })
                if (!response.success)
                  setError(response.error || t(($) => $.workbench.couldNotOpenTheExternalBrowser))
              }}
            >
              <LuArrowUpRight />
            </button>
          </Tooltip>
        </form>
        <button
          type="button"
          className="nc-browser-more"
          aria-label={t(($) => $.workbench.moreBrowserActions)}
          aria-expanded={menuOpen}
          data-testid={workbenchSelectors.browserMenu}
          onClick={(event) => void openMenu(event.currentTarget)}
        >
          <LuEllipsis />
        </button>
        <div
          className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2px] overflow-hidden"
          aria-hidden={!progressVisible}
        >
          <div
            data-testid={workbenchSelectors.browserProgress}
            className="h-full bg-[var(--notion-accent-blue)] transition-[width,opacity] duration-150 ease-linear"
            style={{
              width: `${progress}%`,
              opacity: progressVisible ? 1 : 0
            }}
          />
        </div>
      </div>
      {dialog === 'import' && <BrowserImportDialog onClose={() => setDialog(null)} />}
      {dialog === 'clear' && <ClearBrowserDataDialog onClose={() => setDialog(null)} />}
      {error ? (
        <div className="shrink-0 border-b border-[var(--notion-red)] px-3 py-1.5 text-xs text-[var(--notion-red)]">
          {error}
        </div>
      ) : null}
      <div
        ref={viewportRef}
        className="relative min-h-0 flex-1 bg-[var(--notion-page)]"
        data-testid={workbenchSelectors.browserViewport}
      >
        {transitionImage ? (
          <img
            src={transitionImage}
            alt=""
            className="absolute inset-0 h-full w-full object-none object-left-top select-none pointer-events-none"
            draggable={false}
          />
        ) : !state.url ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="text-center">
              <LuGlobe
                size={32}
                strokeWidth={1.5}
                className="mx-auto text-[var(--notion-text-faint)]"
              />
              <div className="mt-4 text-[18px] font-semibold text-[var(--notion-text)]">
                {t(($) => $.workbench.startBrowsing)}
              </div>
              <div className="mt-2 text-sm text-[var(--notion-text-faint)]">
                {t(($) => $.workbench.enterAUrlAboveToOpenAPage)}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}

export default WorkbenchBrowserPanel
