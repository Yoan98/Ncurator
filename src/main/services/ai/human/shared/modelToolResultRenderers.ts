import type { JsonObject, JsonValue } from '../../../../../shared/types'
import type { ModelResultRenderer, ModelResultRendererInput } from '../tools/types'
import { resolveToolErrorMessage } from './toolError'
import {
  formatReadRangeFooter,
  renderFileEnvelope,
  renderNumberedFileLines
} from './renderFamilies/envelope'
import { joinGroupedSections, renderGroupedHeader } from './renderFamilies/grouped'
import { renderUntrustedWebContent } from './renderFamilies/markdownWeb'
import {
  renderFileMutationProse,
  renderPlainConfirmation,
  renderProse
} from './renderFamilies/prose'
import { formatTerminalMarker, renderTerminalStream } from './renderFamilies/terminal'
import {
  indentBlock,
  isObject,
  readNumber,
  readString,
  wrapModelTextLines
} from './renderFamilies/shared'

export const renderGenericModelResult: ModelResultRenderer = ({ toolName }) =>
  wrapModelTextLines(`${toolName} 执行成功。`)

export const renderAskUserQuestionModelResult: ModelResultRenderer = () =>
  '提问已发送给用户，用户稍后会回复你，你可以先继续其他事项'

export const renderDelegateToSubagentModelResult: ModelResultRenderer = ({ data }) => {
  const children = isObject(data) && Array.isArray(data.children) ? data.children : []
  const names = children.flatMap(child => isObject(child) && typeof child.name === 'string' ? [child.name] : [])
  return `已将任务派发给子 agent${names.map(name => `「${name}」`).join('、')}，完成后会收到结果，你可以先继续其他事项。`
}

export const renderGenericModelError: ModelResultRenderer = ({ toolName, data }) =>
  resolveToolErrorMessage(toolName, data)

export const renderSkillConfigModelResult: ModelResultRenderer = ({ args, data }) => {
  if (args.action === 'update') return renderPlainConfirmation('修改成功。')
  if (!Array.isArray(data) || !data.length) return '暂无可配置的 skill。'
  return data
    .filter(isObject)
    .map((item) => `- ${readString(item.name)}：${item.enabled === true ? '已启用' : '未启用'}`)
    .join('\n')
}

const readBoolean = (value: JsonValue | undefined): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined

export const renderScheduledTaskListModelResult: ModelResultRenderer = ({ data }) => {
  const tasks = isObject(data) && Array.isArray(data.tasks) ? data.tasks.filter(isObject) : []
  if (tasks.length === 0) return '当前伙伴没有定时任务。'
  const weekdayLabels = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  const lines = tasks.map((task, index) => {
    const scheduleType = readString(task.scheduleType) === 'weekly' ? '每周' : '每天'
    const weekday = readNumber(task.weekday)
    const schedule =
      scheduleType === '每周' && weekday !== undefined
        ? `每周 ${weekdayLabels[weekday] || String(weekday)} ${readString(task.timeOfDay) || ''}`
        : `每天 ${readString(task.timeOfDay) || ''}`
    const state = readBoolean(task.enabled) === true ? '已启用' : '已停用'
    const description = (readString(task.description) || '').replace(/\r?\n/gu, '\n   ')
    return `${index + 1}. ${readString(task.name) || ''}｜${schedule}｜${state}｜id=${readString(task.id) || ''}\n   描述：${description}`
  })
  return ['当前伙伴的定时任务：', ...lines].join('\n')
}

export const renderScheduledTaskMutationModelResult: ModelResultRenderer = ({ args, data }) => {
  const id = isObject(data) ? readString(data.id) : undefined
  const action = readString(args.action)
  const verb = action === 'create' ? '创建' : action === 'update' ? '更新' : '删除'
  return `已${verb}定时任务${id ? `，id=${id}` : ''}。`
}

export const renderScheduledTaskModelError: ModelResultRenderer = renderGenericModelError

const buildTerminalMarkers = (
  entries: Array<[string, string | number | boolean | undefined]>
): string[] =>
  entries
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => formatTerminalMarker(key, value as string | number | boolean))

const renderTerminalResult: ModelResultRenderer = ({ data, toolName }) => {
  const obj = isObject(data) ? data : {}
  const status = readString(obj.status) || 'succeeded'
  const readable = status === 'running' || obj.hasMoreOutput === true
  return renderTerminalStream({
    output: readString(obj.output) || '',
    markers: buildTerminalMarkers([
      ['status', status],
      ['exitCode', status !== 'running' ? readNumber(obj.exitCode) : undefined],
      ['terminalId', readable && toolName === 'terminal_run' ? readString(obj.terminalId) : undefined],
      ['readEndPosition', readable ? readNumber(obj.readEndPosition) : undefined],
      ['hasMoreOutput', obj.hasMoreOutput === true ? true : undefined],
      ['skippedChars', readNumber(obj.skippedChars) || undefined]
    ])
  })
}

export const renderTerminalRunModelResult = renderTerminalResult
export const renderTerminalReadModelResult = renderTerminalResult

export const renderTerminalRunModelError: ModelResultRenderer = ({ toolName, data }) => {
  const obj = isObject(data) ? data : {}
  if (readString(obj.error) !== 'terminal_session_limit_reached') {
    return resolveToolErrorMessage(toolName, data)
  }
  const sessions = Array.isArray(obj.sessions) ? obj.sessions.filter(isObject) : []
  if (sessions.length === 0) {
    return [
      '错误：terminal_session_limit_reached',
      '当前批次仍在启动终端会话。请等待启动完成后重试，或使用返回的 terminalId 调用 terminal_stop。'
    ].join('\n')
  }
  const lines = [
    '错误：terminal_session_limit_reached',
    '当前对话的终端会话：',
    ...sessions.map((session) => {
      const terminalId = readString(session.terminalId) || ''
      const status = readString(session.status) || 'running'
      const command = readString(session.command) || '（空闲）'
      const runningSeconds = readNumber(session.runningSeconds) ?? 0
      return `- terminalId=${terminalId}; status=${status}; command=${command}; running=${String(runningSeconds)}s`
    }),
    '请使用上述任一 terminalId 调用 terminal_stop，释放一个会话名额后重试。'
  ]
  return lines.join('\n')
}

export const renderTerminalStopModelResult: ModelResultRenderer = ({ data }) => {
  const obj = isObject(data) ? data : {}
  return `已停止终端会话 ${readString(obj.terminalId) || ''}。`
}

export const renderTextFileReadModelResult: ModelResultRenderer = ({ args, data }) => {
  const obj = isObject(data) ? data : {}
  const path = readString(args.sourcePath) || ''
  const content = readString(obj.content) || ''
  const startLine = readNumber(obj.startLine) ?? 1
  const endLine = readNumber(obj.endLine) ?? startLine
  const totalLines = readNumber(obj.totalLines) ?? endLine
  const nextStartLine = readNumber(obj.nextStartLine)
  return renderFileEnvelope({
    path,
    type: 'text',
    bodyLines: renderNumberedFileLines({ content, startLine }),
    footer: formatReadRangeFooter({
      startLine,
      endLine,
      totalLines,
      nextStartLine,
      outputLimit: readNumber(obj.outputLimit)
    })
  })
}

export const renderTextFileEditModelResult: ModelResultRenderer = ({ args }) => {
  const path = readString(args.sourcePath) || ''
  const action = readString(args.action)
  return renderFileMutationProse({
    path,
    verb: action === 'create' ? 'created' : 'updated'
  })
}

export const renderTextFileSearchModelResult: ModelResultRenderer = ({ data }) => {
  const obj = isObject(data) ? data : {}
  const matches = Array.isArray(obj.matches) ? obj.matches.filter(isObject) : []
  return joinGroupedSections([
    renderGroupedHeader('文本搜索完成。'),
    `匹配总数：${readNumber(obj.totalMatchCount) ?? 0}`,
    '返回的匹配项：',
    ...(matches.length
      ? matches.flatMap((item, index) => [
          `  ${index + 1}. line=${readNumber(item.line) ?? ''}; match=${JSON.stringify(readString(item.matchText) || '')}; truncated=${String(item.truncated === true)}`,
          indentBlock(readString(item.textContext) || '', 2)
        ])
      : ['  无'])
  ])
}

export const renderGenerateImageModelResult: ModelResultRenderer = ({ args, data }) => {
  const actualSize = isObject(data) ? readString(data.actualSize) : undefined
  const size = actualSize && args.size ? `（实际尺寸 ${actualSize}，请求尺寸 ${args.size}）` : ''
  return renderPlainConfirmation(`已生成图片：${args.outputPath}${size}`)
}

export const renderVideoEditModelResult: ModelResultRenderer = ({ data }) => {
  if (isObject(data) && Array.isArray(data.createdIds) && data.createdIds.length) {
    return renderPlainConfirmation(`已创建对象：${data.createdIds.join('、')}`)
  }
  return renderPlainConfirmation('剪辑工程已更新。')
}

export const renderVideoExportModelResult: ModelResultRenderer = ({ args, data }) => {
  if (isObject(data) && Array.isArray(data.frames)) {
    return renderProse(
      data.frames.filter(isObject).map((frame) => `${frame.time} 秒 ${frame.path}`)
    )
  }
  return renderPlainConfirmation(`已导出：${args.outputPath}`)
}

const normalizeKbSearchItems = (data: JsonValue | undefined): JsonObject[] => {
  if (!isObject(data) || !Array.isArray(data.items)) return []
  return data.items.filter(isObject)
}

export const renderKbModelError: ModelResultRenderer = ({ toolName, data }) =>
  `${resolveToolErrorMessage(toolName, data)}\n在此问题解决前，请勿再次调用知识库工具。向用户说明原因，并使用其他可用能力继续处理。`

export const renderKbSearchModelResult: ModelResultRenderer = ({ data }) => {
  const items = normalizeKbSearchItems(data)
  const sourceKeys = new Map<string, string>()
  const sources: Array<{ ref: string; item: JsonObject }> = []
  items.forEach((item) => {
    const key =
      readString(item.documentId) ||
      `${readString(item.documentName) || ''}\u0000${readString(item.filePath) || readString(item.sourceUrl) || ''}`
    if (sourceKeys.has(key)) return
    const ref = `d${sources.length + 1}`
    sourceKeys.set(key, ref)
    sources.push({ ref, item })
  })

  const sourceLines = sources.length
    ? sources.map(({ ref, item }) => {
        const fields = [
          `[${ref}] name=${readString(item.documentName) || ''}`,
          readString(item.documentId) ? `documentId=${readString(item.documentId)}` : '',
          readString(item.sourceType) ? `type=${readString(item.sourceType)}` : '',
          readString(item.filePath)
            ? `path=${readString(item.filePath)}`
            : readString(item.sourceUrl)
              ? `url=${readString(item.sourceUrl)}`
              : ''
        ].filter(Boolean)
        return `  ${fields.join('; ')}`
      })
    : ['  无']

  const matchLines = items.length
    ? items.flatMap((item, index) => {
        const key =
          readString(item.documentId) ||
          `${readString(item.documentName) || ''}\u0000${readString(item.filePath) || readString(item.sourceUrl) || ''}`
        const ref = sourceKeys.get(key) || 'unknown'
        return [
          `  ${index + 1}. source=${ref}`,
          '     content:',
          indentBlock(readString(item.text) || '', 3)
        ]
      })
    : ['  无']

  return joinGroupedSections([
    renderGroupedHeader('知识库检索完成。'),
    `返回的匹配项数：${items.length}`,
    '来源：',
    ...sourceLines,
    '匹配项：',
    ...matchLines
  ])
}

export const renderKbListDocumentsModelResult: ModelResultRenderer = ({ data }) => {
  const obj = isObject(data) ? data : {}
  const items = Array.isArray(obj.items) ? obj.items.filter(isObject) : []
  return joinGroupedSections([
    renderGroupedHeader('知识库文档列表读取完成。'),
    `文档总数：${readNumber(obj.total) ?? items.length}`,
    '文档：',
    ...(items.length
      ? items.map((item, index) =>
          `  ${index + 1}. id=${readString(item.id) || ''}; name=${readString(item.name) || ''}; type=${readString(item.sourceType) || ''}; ${
            readString(item.filePath)
              ? `path=${readString(item.filePath)}`
              : readString(item.sourceUrl)
                ? `url=${readString(item.sourceUrl)}`
                : ''
          }`.trimEnd()
        )
      : ['  无'])
  ])
}

export const renderDocxOutlineModelResult: ModelResultRenderer = ({ data }) => {
  const obj = isObject(data) ? data : {}
  const renderSegments = (segments: JsonValue | undefined) =>
    (Array.isArray(segments) ? segments.filter(isObject) : []).flatMap((segment, index) => [
      `  ${index + 1}. story=${readString(segment.story) || ''}; nodeIndex=${readNumber(segment.fromNodeIndex) ?? ''}-${readNumber(segment.toNodeIndex) ?? ''}`,
      indentBlock(readString(segment.textMap) || '', 2)
    ])
  const sections = Array.isArray(obj.sections) ? obj.sections.filter(isObject) : []
  const segments = renderSegments(obj.segments)
  return joinGroupedSections([
    renderGroupedHeader('Word 文档大纲读取完成。'),
    `范围：${readNumber(obj.fromPercent) ?? ''}-${readNumber(obj.toPercent) ?? ''}%；nodeIndex=${readNumber(obj.fromNodeIndex) ?? ''}-${readNumber(obj.toNodeIndex) ?? ''}；totalRootCount=${readNumber(obj.totalRootCount) ?? ''}`,
    ...sections.flatMap((section, index) => [
      `第 ${index + 1} 节：type=section; nodeId=${readString(section.nodeId)}`,
      ...renderSegments(section.segments)
    ]),
    '分段：',
    ...(segments.length ? segments : ['  无'])
  ])
}

const renderDocxNeighbor = (value: JsonValue | undefined, label: string): string[] => {
  const items = Array.isArray(value) ? value.filter(isObject) : []
  if (!items.length) return []
  return [
    `    ${label}:`,
    ...items.flatMap((item) => [
      `      - nodeId=${readString(item.nodeId) || ''}; nodeIndex=${readNumber(item.nodeIndex) ?? ''}; type=${readString(item.type) || ''}`,
      indentBlock(readString(item.textPreview) || '', 4)
    ])
  ]
}

export const renderDocxSearchModelResult: ModelResultRenderer = ({ data }) => {
  const obj = isObject(data) ? data : {}
  const matches = Array.isArray(obj.matches) ? obj.matches.filter(isObject) : []
  const totalMatchCount = readNumber(obj.totalMatchCount) ?? 0
  const returnedMatchCount = readNumber(obj.returnedMatchCount) ?? matches.length
  return joinGroupedSections([
    renderGroupedHeader('Word 文档搜索完成。'),
    `匹配总数：${totalMatchCount}`,
    `返回的匹配项数：${returnedMatchCount}`,
    ...(totalMatchCount > returnedMatchCount ? ['（部分匹配项未返回）'] : []),
    '匹配项：',
    ...(matches.length
      ? matches.flatMap((item, index) => [
          `  ${index + 1}. nodeId=${readString(item.nodeId) || ''}; nodeIndex=${readNumber(item.nodeIndex) ?? ''}; type=${readString(item.type) || ''}; story=${readString(item.story) || ''}${readString(item.tableNodeId) ? `; tableNodeId=${readString(item.tableNodeId)}` : ''}`,
          ...(Array.isArray(item.sectionNodeIds)
            ? [`    sectionNodeIds=${item.sectionNodeIds.join(', ')}`]
            : []),
          `    matchText=${JSON.stringify(readString(item.matchText) || '')}`,
          '    context:',
          indentBlock(readString(item.textContext) || '', 3),
          ...renderDocxNeighbor(item.before, 'before'),
          ...renderDocxNeighbor(item.after, 'after')
        ])
      : ['  无'])
  ])
}

type StyleCatalog = {
  ids: Map<string, string>
  values: Array<{ id: string; style: JsonObject }>
}

const stableJson = (value: JsonValue): string => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

const buildDocxStyleCatalog = (value: JsonValue | undefined): StyleCatalog => {
  const catalog: StyleCatalog = { ids: new Map(), values: [] }
  const visit = (item: JsonValue | undefined): void => {
    if (Array.isArray(item)) {
      item.forEach(visit)
      return
    }
    if (!isObject(item)) return
    if (isObject(item.style)) {
      const key = stableJson(item.style)
      if (!catalog.ids.has(key)) {
        const id = `S${catalog.values.length + 1}`
        catalog.ids.set(key, id)
        catalog.values.push({ id, style: item.style })
      }
    }
    Object.values(item).forEach(visit)
  }
  visit(value)
  return catalog
}

const mergeAdjacentTextChildren = (items: JsonValue[]): JsonValue[] => {
  const merged: JsonValue[] = []
  for (const item of items) {
    const previous = merged.at(-1)
    if (
      isObject(previous) &&
      previous.type === 'text' &&
      isObject(item) &&
      item.type === 'text' &&
      typeof previous.text === 'string' &&
      typeof item.text === 'string'
    ) {
      previous.text += item.text
    } else if (isObject(item)) {
      merged.push({ ...item })
    } else {
      merged.push(item)
    }
  }
  return merged
}

const renderDocxNodeFieldValue = (value: JsonValue, depth: number): string => {
  if (typeof value === 'string') {
    if (!value.includes('\n') && Array.from(value).length <= 160) return JSON.stringify(value)
    return `\n${indentBlock(value, depth + 1)}`
  }
  if (Array.isArray(value) || isObject(value)) {
    return `\n${indentBlock(JSON.stringify(value), depth + 1)}`
  }
  return String(value)
}

const renderDocxNode = (value: JsonValue, depth: number, styles: StyleCatalog): string[] => {
  if (!isObject(value)) return [`${'  '.repeat(depth)}- ${String(value)}`]
  const indent = '  '.repeat(depth)
  const fields = Object.entries(value).filter(([key]) => key !== 'children' && key !== 'style')
  const headerFields: string[] = []
  const blockFields: Array<[string, string]> = []
  fields.forEach(([key, item]) => {
    if (typeof item === 'string' && (item.includes('\n') || Array.from(item).length > 160)) {
      blockFields.push([key, item])
      return
    }
    if (Array.isArray(item) || isObject(item)) {
      blockFields.push([key, renderDocxNodeFieldValue(item, depth + 1).trimStart()])
      return
    }
    headerFields.push(`${key}=${typeof item === 'string' ? JSON.stringify(item) : String(item)}`)
  })
  if (isObject(value.style)) {
    headerFields.push(`style=${styles.ids.get(stableJson(value.style)) || ''}`)
  }
  const lines = [`${indent}- ${headerFields.join('; ')}`]
  blockFields.forEach(([key, item]) => {
    lines.push(`${indent}  ${key}:`, indentBlock(item, depth + 2))
  })
  if (Array.isArray(value.children)) {
    lines.push(`${indent}  children:`)
    mergeAdjacentTextChildren(value.children).forEach((child) => {
      lines.push(...renderDocxNode(child, depth + 2, styles))
    })
  }
  return lines
}

export const renderDocxReadNodesModelResult: ModelResultRenderer = ({ data }) => {
  const obj = isObject(data) ? data : {}
  const styles = buildDocxStyleCatalog(obj.nodes)
  const nodes = Array.isArray(obj.nodes) ? obj.nodes : []
  return joinGroupedSections([
    renderGroupedHeader('Word 文档节点读取完成。'),
    '样式：',
    ...(styles.values.length
      ? styles.values.flatMap(({ id, style }) => [
          `  ${id}:`,
          indentBlock(JSON.stringify(style), 2)
        ])
      : ['  无']),
    '节点：',
    ...(nodes.length ? nodes.flatMap((node) => renderDocxNode(node, 1, styles)) : ['  无'])
  ])
}

const readCreatedIds = (data: JsonValue | undefined): string[] => {
  if (!isObject(data) || !Array.isArray(data.createdIds)) return []
  return data.createdIds.filter((item): item is string => typeof item === 'string')
}

export const renderDocxContentEditModelResult: ModelResultRenderer = ({ args, data }) => {
  const path = readString(args.sourcePath) || ''
  const createdIds = readCreatedIds(data)
  return renderFileMutationProse({
    path,
    suffix: createdIds.length ? `新建节点 ID：${createdIds.join(', ')}` : undefined
  })
}

export const renderDocxMutationModelResult: ModelResultRenderer = ({ args, data }) => {
  const path = readString(args.sourcePath) || ''
  const createdIds = readCreatedIds(data)
  return renderFileMutationProse({
    path,
    suffix: createdIds.length
      ? `${['add_comment', 'reply_comment'].includes(readString(args.type) ?? '') ? '新建批注 ID' : '新建节点 ID'}：${createdIds.join(', ')}`
      : undefined
  })
}

const formatExcelRangeCell = (value: JsonValue | undefined): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  if (!isObject(value)) return ''
  const formula = readString(value.formula)
  if (!formula) return ''
  const result = value.value
  const serialized =
    result === null || result === undefined
      ? undefined
      : typeof result === 'string' || typeof result === 'number' || typeof result === 'boolean'
        ? String(result)
        : undefined
  return serialized ? `=${formula} => ${serialized}` : `=${formula}`
}

const columnLettersFromIndex = (column: number): string => {
  let value = column
  let result = ''
  while (value > 0) {
    const remainder = (value - 1) % 26
    result = String.fromCharCode(65 + remainder) + result
    value = Math.floor((value - 1) / 26)
  }
  return result
}

const parseExcelRange = (
  range: string
): { top: number; left: number; bottom: number; right: number } | undefined => {
  const match = range.trim().match(/^\$?([A-Za-z]+)\$?(\d+)(?::\$?([A-Za-z]+)\$?(\d+))?$/)
  if (!match) return undefined
  const left = match[1]
    .toUpperCase()
    .split('')
    .reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0)
  const top = Number(match[2])
  const right = match[3]
    ? match[3]
        .toUpperCase()
        .split('')
        .reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0)
    : left
  const bottom = match[4] ? Number(match[4]) : top
  if (bottom < top || right < left) return undefined
  return { top, left, bottom, right }
}

const formatExcelRangeMetadata = (range: string): string => {
  const parsed = parseExcelRange(range)
  if (!parsed) return range
  const startCol = columnLettersFromIndex(parsed.left)
  const endCol = columnLettersFromIndex(parsed.right)
  const rangeLabel =
    parsed.top === parsed.bottom && parsed.left === parsed.right
      ? `${startCol}${parsed.top}`
      : `${startCol}${parsed.top}:${endCol}${parsed.bottom}`
  const columnPart =
    parsed.left === parsed.right ? `第 ${startCol} 列` : `第 ${startCol}–${endCol} 列`
  const rowPart =
    parsed.top === parsed.bottom ? `第 ${parsed.top} 行` : `第 ${parsed.top}–${parsed.bottom} 行`
  return `${rangeLabel} (${columnPart}, ${rowPart})`
}

const formatExcelStyleField = (value: JsonValue | undefined): string => {
  if (value === true) return 'true'
  if (value === false) return 'false'
  if (value === null || value === undefined) return ''
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  return ''
}

export const renderExcelReadModelResult: ModelResultRenderer = ({ args, data }) => {
  const obj = isObject(data) ? data : {}
  const type = typeof args.type === 'string' ? args.type : undefined
  if (type === 'workbook' || Array.isArray(obj.sheets)) {
    const sheets = Array.isArray(obj.sheets) ? obj.sheets.filter(isObject) : []
    return joinGroupedSections([
      renderGroupedHeader('Excel 工作簿读取完成。'),
      '工作表：',
      ...(sheets.length
        ? sheets.map((sheet, index) => {
            const range = readString(sheet.range) || '空'
            return `  ${index + 1}. ${readString(sheet.name) || ''}  ${range}  rows=${readNumber(sheet.rowCount) ?? 0} cols=${readNumber(sheet.columnCount) ?? 0}`
          })
        : ['  无'])
    ])
  }
  if (type === 'search' || Array.isArray(obj.matches)) {
    const matches = Array.isArray(obj.matches) ? obj.matches.filter(isObject) : []
    const totalMatchCount = readNumber(obj.totalMatchCount) ?? matches.length
    const returnedMatchCount = readNumber(obj.returnedMatchCount) ?? matches.length
    return joinGroupedSections([
      renderGroupedHeader('Excel 搜索完成。'),
      `匹配总数：${totalMatchCount}`,
      `返回的匹配项数：${returnedMatchCount}`,
      ...(totalMatchCount > returnedMatchCount ? ['（部分匹配项未返回）'] : []),
      '匹配项：',
      ...(matches.length
        ? matches.map((item) => {
            const formula = readString(item.formula)
            const value =
              typeof item.value === 'string' ||
              typeof item.value === 'number' ||
              typeof item.value === 'boolean'
                ? String(item.value)
                : item.value === null
                  ? ''
                  : ''
            const sheet = readString(item.sheetName) || ''
            const cell = readString(item.address) || ''
            const detail = formula ? `formula=${formula}` : `value=${value}`
            return `  sheet=${sheet} cell=${cell} ${detail}`.trimEnd()
          })
        : ['  无'])
    ])
  }
  const sheetName = readString(obj.sheetName) || ''
  const range = readString(obj.range) || ''
  const rows = Array.isArray(obj.rows) ? obj.rows : []
  const origin = parseExcelRange(range)
  const rangeMetadata = formatExcelRangeMetadata(range)
  if (type === 'style') {
    const styleRows: string[] = []
    rows.forEach((row, rowIndex) => {
      if (!Array.isArray(row) || !origin) return
      row.forEach((cell, columnIndex) => {
        if (!isObject(cell)) return
        const hasStyle =
          cell.bold === true ||
          typeof cell.fontColor === 'string' ||
          typeof cell.fillColor === 'string' ||
          typeof cell.numberFormat === 'string'
        if (!hasStyle) return
        const address = `${columnLettersFromIndex(origin.left + columnIndex)}${origin.top + rowIndex}`
        styleRows.push(
          `| ${address} | ${formatExcelStyleField(cell.bold)} | ${formatExcelStyleField(cell.fontColor)} | ${formatExcelStyleField(cell.fillColor)} | ${formatExcelStyleField(cell.numberFormat)} |`
        )
      })
    })
    return joinGroupedSections([
      renderGroupedHeader('Excel 样式读取完成。'),
      `工作表：${sheetName}`,
      `范围：${rangeMetadata}`,
      '| 单元格 | bold | fontColor | fillColor | numberFormat |',
      '| --- | --- | --- | --- | --- |',
      ...(styleRows.length ? styleRows : ['| 无 | | | | |'])
    ])
  }
  return joinGroupedSections([
    renderGroupedHeader('Excel 区域读取完成。'),
    `工作表：${sheetName}`,
    `范围：${rangeMetadata}`,
    ...(rows.length
      ? rows.map((row, rowIndex) => {
          if (!Array.isArray(row)) return ''
          const rowNumber = origin ? origin.top + rowIndex : rowIndex + 1
          return `| ${rowNumber} | ${row.map((cell) => formatExcelRangeCell(cell)).join(' | ')} |`
        })
      : ['  无'])
  ])
}

export const renderExcelEditModelResult: ModelResultRenderer = ({ args }) => {
  const type = typeof args.type === 'string' ? args.type : 'edit'
  return renderPlainConfirmation(`Excel 操作 ${type} 已完成。`)
}

export const renderPdfOutlineModelResult: ModelResultRenderer = ({ data }) => {
  const obj = isObject(data) ? data : {}
  const metadata = isObject(obj.metadata) ? obj.metadata : {}
  const outline = Array.isArray(obj.outline) ? obj.outline.filter(isObject) : []
  return joinGroupedSections([
    renderGroupedHeader('PDF 大纲读取完成。'),
    `页数：${readNumber(obj.pageCount) ?? 0}`,
    readString(metadata.title) ? `标题：${readString(metadata.title)}` : '',
    readString(metadata.author) ? `作者：${readString(metadata.author)}` : '',
    '大纲：',
    ...(outline.length
      ? outline.map((item, index) => {
          const depth = readNumber(item.depth) ?? 1
          const indent = '  '.repeat(Math.max(0, depth - 1))
          const page = readNumber(item.pageNumber)
          return `${indent}${index + 1}. ${readString(item.title) || ''}${page ? ` (p.${page})` : ''}`
        })
      : ['  无'])
  ])
}

export const renderPdfSearchModelResult: ModelResultRenderer = ({ data }) => {
  const obj = isObject(data) ? data : {}
  const matches = Array.isArray(obj.matches) ? obj.matches.filter(isObject) : []
  return joinGroupedSections([
    renderGroupedHeader('PDF 搜索完成。'),
    `匹配总数：${readNumber(obj.totalMatchCount) ?? 0}`,
    `返回的匹配项数：${readNumber(obj.returnedMatchCount) ?? matches.length}`,
    '匹配项：',
    ...(matches.length
      ? matches.map((item, index) => {
          const pageNumber = readNumber(item.pageNumber) ?? ''
          const matchedText = readString(item.matchedText) || ''
          const snippet = readString(item.snippet) || ''
          return [
            `  ${index + 1}. p.${pageNumber}: matched=${JSON.stringify(matchedText)}`,
            indentBlock(snippet, 2)
          ].join('\n')
        })
      : ['  无'])
  ])
}

export const renderPdfReadPagesModelResult: ModelResultRenderer = ({ args, data }) => {
  const obj = isObject(data) ? data : {}
  const path = readString(args.sourcePath) || readString(obj.sourcePath) || ''
  const pages = Array.isArray(obj.pages) ? obj.pages.filter(isObject) : []
  const bodyLines = pages.length
    ? pages.flatMap((page) => {
        const pageNumber = readNumber(page.pageNumber) ?? ''
        const textStatus = readString(page.textStatus) || ''
        const imageCount = readNumber(page.imageCount) ?? 0
        const pageImagePath = readString(page.pageImagePath) || ''
        const text = readString(page.text) || ''
        const lines = [`第 ${pageNumber} 页 [${textStatus}，${imageCount} 张图片]`]
        if (pageImagePath) lines.push(`pageImagePath: ${pageImagePath}`)
        if (text) lines.push(...renderNumberedFileLines({ content: text, startLine: 1 }))
        else if (textStatus === 'empty') lines.push('（无文本层）')
        return lines
      })
    : ['（无页面）']
  return renderFileEnvelope({ path, type: 'pdf', bodyLines })
}

export const renderWebSearchModelResult: ModelResultRenderer = ({ args, data }) => {
  const type = readString(args.type)
  const obj = isObject(data) ? data : {}
  if (type === 'fetch') {
    const title = readString(obj.title) || readString(obj.requestedUrl) || ''
    const requestedUrl = readString(obj.requestedUrl) || readString(args.url) || ''
    const finalUrl = readString(obj.finalUrl) || requestedUrl
    const markdown = readString(obj.markdown) || ''
    const pageLabel = [title, finalUrl].filter(Boolean).join(' — ')
    return renderUntrustedWebContent([
      '网页抓取完成。',
      pageLabel ? `页面：${pageLabel}` : '',
      markdown || '（空）'
    ])
  }

  const query = readString(obj.query) || readString(args.query) || ''
  const results = Array.isArray(obj.results) ? obj.results.filter(isObject) : []
  return joinGroupedSections([
    renderGroupedHeader('网页搜索完成。'),
    query ? `查询：${query}` : '',
    `结果数：${results.length}`,
    ...(results.length
      ? results.flatMap((item, index) => {
          const rank = readNumber(item.rank) ?? index + 1
          const title = readString(item.title) || ''
          const url = readString(item.url) || ''
          const snippet = readString(item.snippet) || ''
          return [
            `  ${index + 1}. [${rank}] ${title}`,
            url ? `     url: ${url}` : '',
            snippet ? indentBlock(snippet, 2) : '     摘要：（无）'
          ].filter(Boolean)
        })
      : ['  无'])
  ])
}

export const renderBrowserUseModelResult: ModelResultRenderer = ({ data }) => {
  const obj = isObject(data) ? data : {}
  const error = readString(obj.error)
  if (error) return error
  const action = readString(obj.action) || ''
  const tabId = readString(obj.tabId) || ''
  const page = isObject(obj.page) ? obj.page : {}
  const pageLabel = [readString(page.title), readString(page.url)].filter(Boolean).join(' — ')
  const tabLine = tabId ? `标签页：${tabId}` : ''
  if (action === 'navigate') {
    const title = readString(page.title)
    const url = readString(page.url)
    const note = readString(obj.note)
    return renderProse([
      '浏览器导航完成。',
      tabLine,
      title ? `标题：${title}` : '',
      url ? `URL: ${url}` : '',
      note ? `备注：${note}` : ''
    ])
  }
  if (action === 'list_tabs') {
    const tabs = Array.isArray(obj.tabs) ? obj.tabs.filter(isObject) : []
    return renderProse([
      '浏览器标签页列表读取完成。',
      '标签页：',
      ...(tabs.length
        ? tabs.flatMap((tab, index) => {
            const id = readString(tab.tabId) || ''
            const active = tab.active === true
            const label = [readString(tab.title), readString(tab.url)].filter(Boolean).join(' — ')
            return [
              `  ${index + 1}. tabId=${id}; active=${active ? 'true' : 'false'}`,
              label ? `     ${label}` : ''
            ]
          })
        : ['  无'])
    ])
  }
  if (action === 'extract') {
    const content = readString(obj.content) || ''
    return renderUntrustedWebContent([
      '网页内容提取完成。',
      tabLine,
      pageLabel ? `页面：${pageLabel}` : '',
      '内容：',
      content || '（空）'
    ])
  }
  if (action === 'observe') {
    const actions = Array.isArray(obj.actions) ? obj.actions.filter(isObject) : []
    return renderProse([
      '网页观察完成。',
      tabLine,
      pageLabel ? `页面：${pageLabel}` : '',
      '可用操作：',
      ...(actions.length
        ? actions.flatMap((item, index) => {
            const actionId = readString(item.actionId) || ''
            const method = readString(item.method) || ''
            const args = Array.isArray(item.arguments)
              ? item.arguments.map((value) => String(value))
              : []
            const selector = readString(item.selector) || ''
            const description = readString(item.description) || ''
            return [
              `  ${index + 1}. actionId=${actionId}; method=${method}; arguments=${JSON.stringify(args)}`,
              selector ? `     selector: ${selector}` : '',
              description ? `     ${description}` : ''
            ]
          })
        : ['  无'])
    ])
  }
  if (action === 'act') {
    const executed = isObject(obj.executed) ? obj.executed : {}
    const executedArgs = Array.isArray(executed.arguments)
      ? executed.arguments.map((value) => String(value))
      : []
    const executedLine = [
      readString(executed.actionId) ? `actionId=${readString(executed.actionId)}` : '',
      readString(executed.method) ? `method=${readString(executed.method)}` : '',
      `arguments=${JSON.stringify(executedArgs)}`
    ]
      .filter(Boolean)
      .join('; ')
    return renderProse([
      '浏览器操作已执行。',
      tabLine,
      pageLabel ? `页面：${pageLabel}` : '',
      readString(obj.message) ? `消息：${readString(obj.message)}` : '',
      readString(obj.actionDescription) ? `操作：${readString(obj.actionDescription)}` : '',
      executedLine ? `已执行：${executedLine}` : '',
      readString(executed.selector) ? `selector: ${readString(executed.selector)}` : ''
    ])
  }
  if (action === 'act_instruction') {
    return renderProse([
      '浏览器操作指令已执行。',
      tabLine,
      pageLabel ? `页面：${pageLabel}` : '',
      readString(obj.message) ? `消息：${readString(obj.message)}` : '',
      readString(obj.actionDescription) ? `操作：${readString(obj.actionDescription)}` : ''
    ])
  }
  if (action === 'screenshot') {
    return renderProse([
      '浏览器截图完成。',
      tabLine,
      pageLabel ? `页面：${pageLabel}` : '',
      readString(obj.path) ? `路径：${readString(obj.path)}` : ''
    ])
  }
  if (action === 'scroll') {
    return renderProse([
      '页面滚动完成。',
      tabLine,
      pageLabel ? `页面：${pageLabel}` : '',
      readString(obj.message) ? `结果：${readString(obj.message)}` : ''
    ])
  }
  return renderProse([
    '浏览器操作完成。',
    action ? `操作：${action}` : '',
    tabLine,
    pageLabel ? `页面：${pageLabel}` : ''
  ])
}

export const renderBrowserUseModelError: ModelResultRenderer = (input) => {
  const obj = isObject(input.data) ? input.data : {}
  const error = resolveToolErrorMessage(input.toolName, input.data)
  const action = readString(obj.action) || ''
  const tabId = readString(obj.tabId) || ''
  const page = isObject(obj.page) ? obj.page : {}
  const pageLabel = [readString(page.title), readString(page.url)].filter(Boolean).join(' — ')
  if (action === 'act') {
    const executed = isObject(obj.executed) ? obj.executed : {}
    const executedArgs = Array.isArray(executed.arguments)
      ? executed.arguments.map((value) => String(value))
      : []
    const executedLine = [
      readString(executed.actionId) ? `actionId=${readString(executed.actionId)}` : '',
      readString(executed.method) ? `method=${readString(executed.method)}` : '',
      `arguments=${JSON.stringify(executedArgs)}`
    ]
      .filter(Boolean)
      .join('; ')
    return [
      error,
      tabId ? `标签页：${tabId}` : '',
      pageLabel ? `页面：${pageLabel}` : '',
      readString(obj.error) && readString(obj.message) && obj.error !== obj.message
        ? `消息：${readString(obj.message)}`
        : '',
      readString(obj.actionDescription) ? `操作：${readString(obj.actionDescription)}` : '',
      executedLine ? `已执行：${executedLine}` : '',
      readString(executed.selector) ? `selector: ${readString(executed.selector)}` : ''
    ].filter(Boolean).join('\n')
  }
  return tabId ? `${error}\n标签页：${tabId}` : error
}

export const renderPlanUpdateModelResult: ModelResultRenderer = () =>
  renderPlainConfirmation('计划已更新。')

export const renderPptOutlineModelResult: ModelResultRenderer = ({ data }) => {
  const obj = isObject(data) ? data : {}
  const slides = Array.isArray(obj.slides) ? obj.slides.filter(isObject) : []
  return joinGroupedSections([
    renderGroupedHeader('PPT 大纲读取完成。'),
    `幻灯片总数：${readNumber(obj.slideCount) ?? slides.length}`,
    '幻灯片：',
    ...(slides.length
      ? slides.map((slide, index) => {
          const slideId = readString(slide.slideId) || ''
          const slideIndex = readNumber(slide.slideIndex) ?? index + 1
          const title = readString(slide.title) || ''
          return `  ${index + 1}. slideIndex=${slideIndex}; slideId=${slideId}${title ? `; title=${JSON.stringify(title)}` : ''}`
        })
      : ['  无'])
  ])
}

export const renderPptReadSlidesModelResult: ModelResultRenderer = ({ data }) => {
  const obj = isObject(data) ? data : {}
  const slides = Array.isArray(obj.slides) ? obj.slides.filter(isObject) : []
  return joinGroupedSections([
    renderGroupedHeader('PPT 幻灯片读取完成。'),
    `返回的幻灯片数：${slides.length}`,
    ...(slides.length
      ? slides.flatMap((slide, index) => {
          const slideId = readString(slide.slideId) || ''
          const slideIndex = readNumber(slide.slideIndex) ?? index + 1
          const slideImagePath = readString(slide.slideImagePath) || ''
          const lines = [
            `  ${index + 1}. slideIndex=${slideIndex}; slideId=${slideId}`,
            slideImagePath ? `     slideImagePath: ${slideImagePath}` : ''
          ]
          const elements = Array.isArray(slide.elements) ? slide.elements.filter(isObject) : []
          if (elements.length) {
            lines.push('     elements:')
            elements.forEach((element, elementIndex) => {
              lines.push(
                `       ${elementIndex + 1}. type=${readString(element.type) || ''}; elementId=${readString(element.elementId) || ''}`
              )
              if (isObject(element.bounds)) {
                lines.push(`          bounds: ${JSON.stringify(element.bounds)}`)
              }
              const text = readString(element.text)
              if (text) lines.push('          text:', indentBlock(text, 6))
              const latex = readString(element.latex)
              if (latex) lines.push(`          latex: ${latex}`)
              if (isObject(element.details)) {
                // Cell paragraph formatting is not needed to understand source content.
                const details = Object.fromEntries(
                  Object.entries(element.details).filter(([key]) => key !== 'paragraphs')
                )
                if (Object.keys(details).length) {
                  lines.push(`          details: ${JSON.stringify(details)}`)
                }
              }
            })
          }
          return lines.filter(Boolean)
        })
      : ['  无'])
  ])
}

export const renderPptSearchModelResult: ModelResultRenderer = ({ data }) => {
  const obj = isObject(data) ? data : {}
  const matches = Array.isArray(obj.matches) ? obj.matches.filter(isObject) : []
  return joinGroupedSections([
    renderGroupedHeader('PPT 搜索完成。'),
    `匹配总数：${readNumber(obj.totalMatchCount) ?? 0}`,
    `返回的匹配项数：${readNumber(obj.returnedMatchCount) ?? matches.length}`,
    ...(obj.truncated === true ? ['（已截断）'] : []),
    '匹配项：',
    ...(matches.length
      ? matches.map((item, index) => {
          const slideIndex = readNumber(item.slideIndex) ?? ''
          const slideId = readString(item.slideId) || ''
          const source = readString(item.source) || ''
          const text = readString(item.text) || ''
          return [
            `  ${index + 1}. slideIndex=${slideIndex}; slideId=${slideId}; source=${source}; matchedText=${JSON.stringify(readString(item.matchedText) || '')}`,
            indentBlock(text, 2)
          ].join('\n')
        })
      : ['  无'])
  ])
}

export const renderPptEditModelResult: ModelResultRenderer = ({ args, data }) => {
  const path = readString(args.sourcePath) || ''
  const obj = isObject(data) ? data : {}
  const createdElementIds = Array.isArray(obj.createdElementIds)
    ? obj.createdElementIds.filter((item): item is string => typeof item === 'string')
    : []
  return renderFileMutationProse({
    path,
    suffix: createdElementIds.length
      ? `新建元素 ID：${createdElementIds.join(', ')}`
      : undefined
  })
}

export const renderReadImageModelResult: ModelResultRenderer = ({ data }) => {
  const obj = isObject(data) ? data : {}
  const images = Array.isArray(obj.images) ? obj.images.filter(isObject) : []
  if (images.length === 0) return renderPlainConfirmation('未加载图片。')
  if (images.length === 1) {
    const image = images[0]
    const imagePath = readString(image.path) || ''
    const width = readNumber(image.width)
    const height = readNumber(image.height)
    const mimeType = readString(image.mimeType) || ''
    const bodyLines = [
      ...(width && height ? [`dimensions: ${width}x${height}`] : []),
      ...(mimeType ? [`mimeType: ${mimeType}`] : [])
    ]
    return renderFileEnvelope({
      path: imagePath,
      type: 'image',
      bodyLines: bodyLines.length ? bodyLines : ['（已加载）']
    })
  }
  return joinGroupedSections([
    renderGroupedHeader(`已加载 ${images.length} 张图片：`),
    ...images.map((image, index) => {
      const imagePath = readString(image.path) || ''
      const width = readNumber(image.width) ?? ''
      const height = readNumber(image.height) ?? ''
      const mimeType = readString(image.mimeType) || ''
      const sizeLabel = width && height ? `${width}x${height}` : ''
      const meta = [sizeLabel, mimeType.replace(/^image\//u, '')].filter(Boolean).join(' ')
      return `  ${index + 1}. ${imagePath}${meta ? ` ${meta}` : ''}`
    })
  ])
}

export const renderLoadSkillModelResult: ModelResultRenderer = ({ data }) => {
  const outcome = isObject(data) ? data : {}
  const names = (key: string): string[] =>
    Array.isArray(outcome[key])
      ? outcome[key].filter((value): value is string => typeof value === 'string')
      : []
  const loaded = names('loadedSkillNames')
  const duplicates = names('skippedDuplicateSkillNames')
  const unavailable = Array.isArray(outcome.unavailableSkills)
    ? outcome.unavailableSkills.filter(isObject)
    : []
  return [
    loaded.length ? `已加载：${loaded.join(', ')}。` : '',
    duplicates.length ? `已加载，跳过重复项：${duplicates.join(', ')}。` : '',
    ...unavailable.map((item) => `${readString(item.name)} 不可用：${readString(item.error)}`)
  ]
    .filter(Boolean)
    .join(' ')
}

export const renderLoadToolsetModelResult: ModelResultRenderer = ({ args }) => {
  const requested = Array.isArray(args.toolsetNames)
    ? args.toolsetNames.filter((item): item is string => typeof item === 'string')
    : []
  return renderPlainConfirmation(
    `工具组加载成功：${requested.join(', ') || '请求的工具组'}。`
  )
}

export const renderModelResultWith = (
  renderer: ModelResultRenderer | undefined,
  input: ModelResultRendererInput
): string => (renderer || renderGenericModelResult)(input)
