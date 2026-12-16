import { t } from '../../i18n'
import { useCallback, useEffect, useRef, useState, type WheelEvent } from 'react'
import { Tooltip } from 'antd'
import { HiXMark } from 'react-icons/hi2'
import { LuCopyMinus, LuCopyX, LuPlus, LuSquareTerminal } from 'react-icons/lu'
import {
  PiFileAudio,
  PiFileCode,
  PiFileDoc,
  PiFileJs,
  PiFileMd,
  PiFilePdf,
  PiFilePpt,
  PiFileText,
  PiFileTs,
  PiFileXls,
  PiFolderOpen,
  PiGlobe,
  PiImage,
  PiVideoCamera
} from 'react-icons/pi'
import { getFileIconKind, type FileIconKind } from '../../utils/fileIcons'
import type { WorkbenchResourceTab } from './types'
import { workbenchSelectors } from '../../testing/selectors'
import SidebarPanelIcon from '../SidebarPanelIcon'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'
import { BackgroundTaskIcon } from './BackgroundTaskPanel'
import { useWorkbenchContextMenu } from './useWorkbenchContextMenu'

type WorkbenchTabBarProps = {
  tabs: WorkbenchResourceTab[]
  activeTabId: string | null
  backgroundTasks?: BackgroundTask[]
  onActivateTab: (tabId: string) => void
  onCloseTabs: (tabs: WorkbenchResourceTab[]) => void
  onAddTab: () => void
  onCollapse: () => void
}

const tabIconSize = 'size-[16px] shrink-0'
const tabOutlineIcon = `${tabIconSize} stroke-[1.7]`
const tabIcons = {
  directory: PiFolderOpen,
  web: PiGlobe,
  pdf: PiFilePdf,
  docx: PiFileDoc,
  xlsx: PiFileXls,
  ppt: PiFilePpt,
  audio: PiFileAudio,
  video: PiVideoCamera,
  image: PiImage,
  markdown: PiFileMd,
  html: PiFileCode,
  file: PiFileText
} satisfies Record<FileIconKind, typeof PiFileText>

const getTabIcon = (tab: WorkbenchResourceTab, backgroundTasks: BackgroundTask[]) => {
  if (tab.kind === 'new_tab') return <LuPlus className={tabOutlineIcon} aria-hidden />
  if (tab.state.kind === 'background_task') {
    const id = tab.state.taskId
    const task = backgroundTasks.find((item) => item.id === id)
    if (task?.kind === 'terminal' || tab.state.terminalNumber != null) {
      return <LuSquareTerminal className={tabOutlineIcon} aria-hidden />
    }
    return task ? <BackgroundTaskIcon task={task} size={16} /> : null
  }
  const path = tab.filePath ?? ''
  const kind = tab.kind === 'browser' ? 'web' : path ? getFileIconKind(path) : 'directory'
  const Icon = /\.[cm]?tsx?$/i.test(path)
    ? PiFileTs
    : /\.[cm]?jsx?$/i.test(path)
      ? PiFileJs
      : /\.(json|css|py|sh|vue|rs|go|xml)$/i.test(path)
        ? PiFileCode
        : tabIcons[kind]
  return <Icon data-file-icon={kind} className={tabIconSize} aria-hidden />
}

const WorkbenchTabBar = ({
  tabs,
  activeTabId,
  backgroundTasks = [],
  onActivateTab,
  onCloseTabs,
  onAddTab,
  onCollapse
}: WorkbenchTabBarProps) => {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const tabRefs = useRef(new Map<string, HTMLDivElement>())
  const [scrollEdges, setScrollEdges] = useState({ left: false, right: false })
  const menu = useWorkbenchContextMenu<string>()

  const showMenu = (tabId: string, tab: HTMLElement, x?: number, y?: number) => {
    const trigger = tab.querySelector('button')
    if (!trigger) return
    const rect = tab.getBoundingClientRect()
    const browserToolbar = tab.closest('aside')?.querySelector('.nc-browser-toolbar')
    menu.open({
      value: tabId,
      trigger,
      keyboard: x === undefined,
      x: x ?? rect.left,
      y: (y ?? rect.bottom) + 3,
      bottom: browserToolbar?.getBoundingClientRect().bottom
    })
  }

  const closeTabs = (keepTarget: boolean) => {
    menu.close()
    if (!tabs.some((tab) => tab.id === menu.target)) return
    onCloseTabs(keepTarget ? tabs.filter((tab) => tab.id !== menu.target) : tabs)
  }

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
      className="nc-resource-tabbar flex h-11 shrink-0 items-center bg-[var(--notion-page)] px-2"
      data-testid={workbenchSelectors.resourceTabBar}
    >
      <div
        className="relative min-w-0 shrink self-stretch"
        style={{ width: tabs.length * 176 - 4 }}
      >
        <div
          ref={scrollRef}
          className="h-full min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          data-testid={workbenchSelectors.resourceTabScroller}
          onScroll={updateScrollEdges}
          onWheel={handleWheel}
        >
          <div className="flex h-full min-w-full items-center gap-[4px]">
            {tabs.map((tab) => {
              const active = tab.id === activeTabId
              const targeted = tab.id === menu.target
              const tabNode = (
                <div
                  ref={(element) => {
                    if (element) tabRefs.current.set(tab.id, element)
                    else tabRefs.current.delete(tab.id)
                  }}
                  className={`group flex h-[28px] min-w-[148px] flex-1 basis-0 items-center gap-1.5 overflow-hidden rounded-[8px] pl-[9px] pr-1.5 text-left text-[13px] transition-colors ${
                    active
                      ? 'bg-[var(--notion-surface)] font-medium text-[var(--notion-text)]'
                      : targeted
                        ? 'bg-[var(--notion-surface-sunken)] text-[var(--notion-text)]'
                        : 'text-[var(--notion-text-soft)] hover:bg-[var(--notion-surface-sunken)] hover:text-[var(--notion-text)]'
                  }`}
                  data-testid={`${workbenchSelectors.resourceTabPrefix}-${tab.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`}
                  onClick={() => onActivateTab(tab.id)}
                  onMouseDown={(event) => {
                    if (event.button === 2 || event.ctrlKey) event.preventDefault()
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    showMenu(tab.id, event.currentTarget, event.clientX, event.clientY)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                      event.preventDefault()
                      showMenu(tab.id, event.currentTarget)
                    }
                  }}
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    aria-current={active ? 'page' : undefined}
                    aria-haspopup="menu"
                  >
                    {getTabIcon(tab, backgroundTasks)}
                    <span className="min-w-0 flex-1 truncate">{tab.title}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={t(($) => $.workbench.close2, { value1: tab.title })}
                    className={`flex size-[19px] shrink-0 items-center justify-center rounded-[5px] text-[var(--notion-text-soft)] hover:bg-[var(--notion-line)] ${
                      active
                        ? 'opacity-100'
                        : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                    }`}
                    onClick={(event) => {
                      event.stopPropagation()
                      onCloseTabs([tab])
                    }}
                  >
                    <HiXMark className="size-3.5" />
                  </button>
                </div>
              )
              return (
                <Tooltip
                  key={tab.id}
                  title={menu.target ? null : tab.filePath || tab.title}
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
      {menu.target && (
        <div
          {...menu.menuProps}
          className="nc-context-menu min-w-[144px]"
          aria-label={t(($) => $.workbench.tabActions)}
        >
          <button
            type="button"
            role="menuitem"
            disabled={tabs.length === 1}
            onClick={() => closeTabs(true)}
          >
            <LuCopyMinus aria-hidden />
            {t(($) => $.workbench.closeOtherTabs)}
          </button>
          <button type="button" role="menuitem" onClick={() => closeTabs(false)}>
            <LuCopyX aria-hidden />
            {t(($) => $.workbench.closeAllTabs)}
          </button>
        </div>
      )}
    </div>
  )
}

export default WorkbenchTabBar
