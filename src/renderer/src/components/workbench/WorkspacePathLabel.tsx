import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Popover, Tooltip } from 'antd'
import { LuChevronRight } from 'react-icons/lu'
import type { WorkspaceSource } from '../../../../shared/types'
import {
  getWorkspacePathLabelParts,
  type WorkspacePathSeparator
} from '../../../../shared/workbench/pathDisplay'

type WorkspacePathLabelProps = {
  filePath: string | undefined
  workspaces: WorkspaceSource[]
  className?: string
  prefixClassName?: string
  fileNameClassName?: string
  separator?: WorkspacePathSeparator
  toolbar?: boolean
}

const segments = new Intl.Segmenter()

function fitPathPart(
  context: CanvasRenderingContext2D,
  text: string,
  available: number,
  keepExtension = false
): string {
  const fits = (value: string) => context.measureText(value).width <= available
  if (fits(text)) return text
  if (!fits('…')) return ''

  const dot = keepExtension ? text.lastIndexOf('.') : -1
  const suffix = dot > 0 && fits('…' + text.slice(dot)) ? text.slice(dot) : ''
  const stem = text.slice(0, text.length - suffix.length)
  const chars = Array.from(segments.segment(stem), (part) => part.segment)
  const shorten = (count: number) => {
    const tail = Math.floor(count / 3)
    return (
      chars.slice(0, count - tail).join('') +
      '…' +
      chars.slice(chars.length - tail).join('') +
      suffix
    )
  }
  let low = 0
  let high = chars.length - 1
  while (low < high) {
    const count = Math.ceil((low + high) / 2)
    if (fits(shorten(count))) low = count
    else high = count - 1
  }
  return shorten(low)
}

function ToolbarPath({
  display,
  fullPath
}: {
  display: ReturnType<typeof getWorkspacePathLabelParts>
  fullPath: string
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [visible, setVisible] = useState<{ folders: string[]; name: string }>({
    folders: [],
    name: display.fileName
  })
  useLayoutEffect(() => {
    const button = ref.current!
    const context = document.createElement('canvas').getContext('2d')!
    const folders = display.prefix.split('/').filter(Boolean)
    const style = getComputedStyle(button)
    const filenameFont = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily
    const folderFont = '400 12px ' + style.fontFamily
    const chevronWidth = 20 // 12px icon and 4px on each side
    const fit = () => {
      const available =
        button.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 1
      context.font = filenameFont
      const name = fitPathPart(context, display.fileName, available, true)
      let remaining = available - context.measureText(display.fileName).width
      const shown: string[] = []
      context.font = folderFont
      for (let i = folders.length - 1; i >= 0 && remaining > chevronWidth; i--) {
        const folder = fitPathPart(context, folders[i], remaining - chevronWidth)
        if (!folder) break
        shown.unshift(folder)
        if (folder !== folders[i]) break
        remaining -= context.measureText(folder).width + chevronWidth
      }
      setVisible({ folders: shown, name })
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(button)
    return () => observer.disconnect()
  }, [display])
  return (
    <Popover
      arrow={false}
      trigger="click"
      placement="bottomLeft"
      open={expanded}
      onOpenChange={setExpanded}
      content={
        <div className="max-w-[min(420px,80vw)] select-text text-xs [overflow-wrap:anywhere]">
          {fullPath}
        </div>
      }
    >
      <Tooltip title={expanded ? null : fullPath} placement="bottomLeft">
        <button
          type="button"
          ref={ref}
          className="nc-document-path"
          aria-label={fullPath}
          aria-expanded={expanded}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setExpanded(false)
          }}
        >
          {visible.folders.map((name, index) => (
            <span key={index} className="nc-path-prefix">
              {name}
              <LuChevronRight className="mx-1 h-3 w-3 opacity-80" aria-hidden />
            </span>
          ))}
          {visible.name}
        </button>
      </Tooltip>
    </Popover>
  )
}

const WorkspacePathLabel: React.FC<WorkspacePathLabelProps> = ({
  filePath,
  workspaces,
  className,
  prefixClassName,
  fileNameClassName,
  separator = ' > ',
  toolbar
}) => {
  const display = useMemo(
    () => getWorkspacePathLabelParts(filePath, workspaces, toolbar ? '/' : separator),
    [filePath, separator, toolbar, workspaces]
  )

  if (toolbar)
    return <ToolbarPath key={filePath} display={display} fullPath={filePath || display.label} />
  if (!display.prefix) {
    return (
      <span title={display.label} className={`block min-w-0 truncate ${className || ''}`}>
        <span className={fileNameClassName || 'text-[var(--notion-text)]'}>{display.fileName}</span>
      </span>
    )
  }

  return (
    <span title={display.label} className={`block min-w-0 truncate ${className || ''}`}>
      <span className={prefixClassName || 'text-[var(--notion-text-faint)]'}>{display.prefix}</span>
      <span className={fileNameClassName || 'text-[var(--notion-text)]'}>{display.fileName}</span>
    </span>
  )
}

export default WorkspacePathLabel
