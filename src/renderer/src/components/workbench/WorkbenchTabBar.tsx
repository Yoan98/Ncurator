import { t } from '../../i18n'
import { useCallback, useEffect, useRef, useState, type WheelEvent } from 'react'
import { Tooltip } from 'antd'
import { HiXMark } from 'react-icons/hi2'
import { LuPlus, LuSquareTerminal } from 'react-icons/lu'
import FileIcon from '../FileIcon'
import { getFileIconKind, getFileVisualSpec } from '../../utils/fileIcons'
import type { WorkbenchResourceTab } from './types'
import { workbenchSelectors } from '../../testing/selectors'
import SidebarPanelIcon from '../SidebarPanelIcon'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'
import { BackgroundTaskIcon } from './BackgroundTaskPanel'

type WorkbenchTabBarProps = {
  tabs: WorkbenchResourceTab[]
  activeTabId: string | null
  backgroundTasks?: BackgroundTask[]
  onActivateTab: (tabId: string) => void
  onCloseTab: (tabId: string) => void
  onAddTab: () => void
  onCollapse: () => void
}

const tabIconSize = 'size-[16px] shrink-0'
const tabOutlineIcon = `${tabIconSize} stroke-[1.5] ${getFileVisualSpec('file').iconClassName}`

const getTabIcon = (tab: WorkbenchResourceTab, backgroundTasks: BackgroundTask[]) => {
  if (tab.kind === 'new_tab') return <LuPlus className={tabOutlineIcon} aria-hidden />
  if (tab.kind === 'browser') return <FileIcon kind="web" className={tabOutlineIcon} />
  if (tab.state.kind === 'background_task') {
    const id = tab.state.taskId
    const task = backgroundTasks.find((item) => item.id === id)
    if (task?.kind === 'terminal' || tab.state.terminalNumber != null) {
      return <LuSquareTerminal className={tabOutlineIcon} aria-hidden />
    }
    return task ? <BackgroundTaskIcon task={task} size={16} /> : null
  }
  const kind = tab.filePath ? getFileIconKind(tab.filePath) : 'directory'
  return (
    <FileIcon kind={kind} className={`${tabIconSize} ${getFileVisualSpec(kind).iconClassName}`} />
  )
}

const WorkbenchTabBar = ({
  tabs,
  activeTabId,
  backgroundTasks = [],
  onActivateTab,
  onCloseTab,
  onAddTab,
  onCollapse
}: WorkbenchTabBarProps) => {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const tabRefs = useRef(new Map<string, HTMLDivElement>())
  const [scrollEdges, setScrollEdges] = useState({ left: false, right: false })

  const updateScrollEdges = useCallback(() => {
    const element = scrollRef.current
    if (!element) return
    const maxScrollLeft = Math.max(0, element.scrollWidth - element.clientWidth)
    setScrollEdges({
      left: element.scrollLeft > 1,
      right: element.scrollLeft < maxScrollLeft - 1
    })
  }, [])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    updateScrollEdges()
    const observer = new ResizeObserver(updateScrollEdges)
    observer.observe(element)
    return () => observer.disconnect()
  }, [tabs, updateScrollEdges])

  useEffect(() => {
    if (!activeTabId) return
    tabRefs.current.get(activeTabId)?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
      inline: 'nearest'
    })
    requestAnimationFrame(updateScrollEdges)
  }, [activeTabId, updateScrollEdges])

  const handleWheel = (event: WheelEvent<HTMLDivElement>): void => {
    const element = event.currentTarget
    if (element.scrollWidth <= element.clientWidth) return
    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX
    if (!delta) return
    element.scrollLeft += delta
    updateScrollEdges()
  }

  return (
    <div
      className="nc-resource-tabbar workbench-no-drag flex h-11 shrink-0 items-center bg-[var(--notion-page)] px-2"
      data-testid={workbenchSelectors.resourceTabBar}
    >
      <div className="relative min-w-0 shrink self-stretch" style={{ width: tabs.length * 170 }}>
        <div
          ref={scrollRef}
          className="h-full min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          data-testid={workbenchSelectors.resourceTabScroller}
          onScroll={updateScrollEdges}
          onWheel={handleWheel}
        >
          <div className="flex h-full min-w-full items-center gap-1">
            {tabs.map((tab) => {
              const active = tab.id === activeTabId
              const numberedTerminal =
                tab.state.kind === 'background_task' && tab.state.terminalNumber
              const tabNode = (
                <div
                  ref={(element) => {
                    if (element) tabRefs.current.set(tab.id, element)
                    else tabRefs.current.delete(tab.id)
                  }}
                  className={`group flex h-8 flex-1 basis-0 items-center gap-1.5 overflow-hidden rounded-[8px] px-2 text-left text-[13px] transition-colors ${numberedTerminal ? 'min-w-[128px]' : 'min-w-[90px]'} ${
                    active
                      ? 'bg-[var(--notion-surface)] font-medium text-[var(--notion-text)]'
                      : 'text-[var(--notion-text-soft)] hover:bg-[var(--notion-surface-sunken)] hover:text-[var(--notion-text)]'
                  }`}
                  data-testid={`${workbenchSelectors.resourceTabPrefix}-${tab.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`}
                  onClick={() => onActivateTab(tab.id)}
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    aria-current={active ? 'page' : undefined}
                  >
                    {getTabIcon(tab, backgroundTasks)}
                    <span className="min-w-0 flex-1 truncate">{tab.title}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={t(($) => $.workbench.close2, { value1: tab.title })}
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] hover:bg-[var(--notion-line)] ${
                      active ? 'opacity-100' : 'hidden group-hover:flex group-focus-within:flex'
                    }`}
                    onClick={(event) => {
                      event.stopPropagation()
                      onCloseTab(tab.id)
                    }}
                  >
                    <HiXMark className="h-4 w-4" />
                  </button>
                </div>
              )
              return (
                <Tooltip
                  key={tab.id}
                  title={tab.kind === 'browser' ? tab.title : tab.filePath || tab.title}
                  placement="bottom"
                  mouseEnterDelay={0.4}
                  align={{ offset: [0, 2] }}
                  autoAdjustOverflow={false}
                  overlayClassName="nc-tab-tooltip"
                >
                  {tabNode}
                </Tooltip>
              )
            })}
          </div>
        </div>
        {scrollEdges.left ? (
          <div className="pointer-events-none absolute inset-y-0 left-0 w-5 bg-gradient-to-r from-[var(--notion-page)] to-transparent" />
        ) : null}
        {scrollEdges.right ? (
          <div className="pointer-events-none absolute inset-y-0 right-0 w-5 bg-gradient-to-l from-[var(--notion-page)] to-transparent" />
        ) : null}
      </div>
      <button
        type="button"
        className="nc-resource-tabbar-action ml-1"
        aria-label={t(($) => $.workbench.newTab)}
        title={t(($) => $.workbench.newTab)}
        data-testid={workbenchSelectors.resourceTabAddButton}
        onClick={onAddTab}
      >
        <LuPlus className="h-[18px] w-[18px]" aria-hidden="true" />
      </button>
      <div
        className="nc-resource-tabbar-drag-region"
        data-testid={workbenchSelectors.resourceTabDragRegion}
        aria-hidden="true"
      />
      <button
        type="button"
        className="nc-resource-tabbar-action ml-1"
        aria-label={t(($) => $.workbench.collapseRightSidebar)}
        title={t(($) => $.workbench.collapseRightSidebar)}
        data-testid={workbenchSelectors.contentPanelToggle}
        onClick={onCollapse}
      >
        <SidebarPanelIcon variant="collapse" />
      </button>
    </div>
  )
}

export default WorkbenchTabBar
