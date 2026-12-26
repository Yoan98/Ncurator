import type { JsonObject, JsonValue } from '../../../../../shared/types'
import type { ModelResultRenderer, ModelResultRendererInput, ModelResultSpec } from '../tools/types'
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
  const names = children.flatMap((child) =>
    isObject(child) && typeof child.name === 'string'
      ? [child.name + (typeof child.agentId === 'string' ? `（agentId=${child.agentId}）` : '')]
      : []
  )
  return `已将任务派发给子 agent${names.map((name) => `「${name}」`).join('、')}，完成后会收到结果，你可以先继续其他事项。`
}

export const renderGenericModelError: ModelResultRenderer = ({ toolName, data }) =>
  resolveToolErrorMessage(toolName, data)

export const renderSkillConfigModelResult: ModelResultRenderer = ({ toolName, data }) => {
  if (toolName === 'skill_update') return renderPlainConfirmation('修改成功。')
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

export const renderScheduledTaskMutationModelResult: ModelResultRenderer = ({ toolName, data }) => {
  const id = isObject(data) ? readString(data.id) : undefined
  const action = toolName.slice('scheduled_task_'.length)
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

export const renderTerminalRunModelResult = ({
  data,
  toolName,
  args
}: ModelResultRendererInput) => {
  const obj = isObject(data) ? data : {}
  const status = readString(obj.status) || 'succeeded'
  const readable = status === 'running' || obj.hasMoreOutput === true
  return renderTerminalStream({
    output:
      readString(obj.output) ||
      (toolName === 'terminal_write_stdin' && args.readEndPosition === undefined
        ? '（无新增输出）'
        : '（无输出）'),
    markers: buildTerminalMarkers([
      ['status', status],
      ['exitCode', status !== 'running' ? readNumber(obj.exitCode) : undefined],
      ['terminalId', readable ? readString(obj.terminalId) : undefined],
      ['readEndPosition', readable ? readNumber(obj.readEndPosition) : undefined],
      ['hasMoreOutput', obj.hasMoreOutput === true ? true : undefined],
      ['skippedChars', readNumber(obj.skippedChars) || undefined]
    ])
  })
}

export const renderTerminalRunModelError: ModelResultRenderer = ({ toolName, data }) => {
  const obj = isObject(data) ? data : {}
  if (readString(obj.error) !== 'terminal_session_limit_reached') {
    return resolveToolErrorMessage(toolName, data)
  }
  const sessions = Array.isArray(obj.sessions) ? obj.sessions.filter(isObject) : []
  const scope = readString(obj.scope)
  const limit = readNumber(obj.limit)
  const header =
    '错误：terminal_session_limit_reached' +
    (scope && limit ? ` (scope=${scope}, limit=${limit})` : '')
  if (sessions.length === 0) {
    return [
      header,
      '当前批次仍在启动终端会话。请等待启动完成后重试，或使用返回的 terminalId 调用 terminal_write_stdin（action="close"）。'
    ].join('\n')
  }
  const lines = [
    header,
    '当前对话的终端会话：',
    ...sessions.map((session) => {
      const terminalId = readString(session.terminalId) || ''
      const status = readString(session.status) || 'running'
      const command = readString(session.command) || '（已退出）'
      const seconds = readNumber(session.runningSeconds)
      const duration = status === 'exited' || seconds == null ? '' : `; running=${seconds}s`
      return `- terminalId=${terminalId}; status=${status}; command=${command}${duration}`
    }),
    '请确认哪些终端已不再需要，使用 terminal_write_stdin（action="close"）关闭后重试。避免关闭仍在使用的终端。'
  ]
  return lines.join('\n')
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

export const renderTextFileEditModelResult: ModelResultRenderer = ({ args, data, toolName }) => {
  const path = readString(args.sourcePath) || ''
  const action = readString(args.mode)
  if (toolName === 'file_edit' && isObject(data) && typeof data.changeCount === 'number')
    return renderPlainConfirmation(`已在 ${path} 中替换 ${data.changeCount} 处内容。`)
  return renderFileMutationProse({
    path,
    verb: action === 'create' ? 'created' : 'updated'
  })
}

export const renderGenerateImageModelResult: ModelResultRenderer = ({ args, data }) => {
  const actualSize = isObject(data) ? readString(data.actualSize) : undefined
  const size = actualSize && args.size ? `（实际尺寸 ${actualSize}，请求尺寸 ${args.size}）` : ''
  return renderPlainConfirmation(`已生成图片：${args.outputPath}${size}`)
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

export const renderWebSearchModelResult: ModelResultRenderer = ({ args, data, toolName }) => {
  const obj = isObject(data) ? data : {}
  if (toolName === 'web_fetch') {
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
    ]
      .filter(Boolean)
      .join('\n')
  }
  return tabId ? `${error}\n标签页：${tabId}` : error
}

export const renderPlanUpdateModelResult: ModelResultRenderer = () =>
  renderPlainConfirmation('计划已更新。')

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

export const renderLoadToolsetModelResult: ModelResultRenderer = ({ data }) => {
  if (!isObject(data)) return '未获得工具组加载结果。'
  const names = (items: JsonValue | undefined) => (Array.isArray(items) ? items.join('、') : '')
  const added = names(data.loadedToolsetIds)
  const existing = names(data.skippedDuplicateToolsetIds)
  const evicted = names(data.evictedToolsetIds)
  const unknown = names(data.skippedUnknownToolsetNames)
  return [
    added ? '已加载 ' + added + '，下一轮可用。' : '未加载新工具组。',
    existing ? '已在使用 ' + existing + '。' : '',
    evicted ? '已移出 ' + evicted + '。' : '',
    unknown ? '不可用的工具组为 ' + unknown + '。' : ''
  ].join('')
}

export const renderModelResultWith = (
  renderer: ModelResultSpec['renderSuccess'] | undefined,
  input: ModelResultRendererInput
) => {
  const result = (renderer || renderGenericModelResult)(input)
  return typeof result === 'string' ? { content: result } : result
}
